// Spec 0044 Q4 to Q10, Q20, Q22: staff profiles and their accounts. Each write runs in one transaction: the profile
// locked and its version checked, the rules checked (packages/domain), the history written with both times (Q7), the
// account's holds, sessions and codes changed as the transition table says (Q5), and the audit (ids, never names or
// contacts). Nothing here emails a person on creation (Q9); invitations are their own action.
import { Inject, Injectable } from '@nestjs/common';
import { calendarDay, type TenantTx } from '@univarse/db';
import {
  addDays,
  displayName,
  isProblem,
  normaliseStaffNumber,
  staffEffectiveDateProblem,
  staffNumberProblem,
  transition,
  valueAsAt,
  type StaffField,
  type StatusClass,
} from '@univarse/domain';
import { APP_CONFIG, type AppConfig } from '../../config/config.js';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { decodeCursor, encodeCursor } from '../../shared/http/cursor.js';
import { stale } from '../../shared/http/etag.js';
import { Outbox } from '../../shared/outbox/outbox.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { enforceOn } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { holds, holdsSomewhere, orgUnit, scopeRoots } from '../identity/policy.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { StaffAuthority, type Ctx } from './authority.js';
import { StaffDirectory, type LoadedStaff } from './directory.js';
import {
  bearsAuthority,
  currentUnitWhere,
  dayOf,
  endSessions,
  liftHold,
  makeOnce,
  notFound,
  notifyHolder,
  placeHold,
  placeOf,
  problem,
  PROGRAMME_BRIEF,
  refuse,
  requireSameRequest,
  requireStepUp,
  serviceState,
  staffContext,
  startOf,
  today,
  UNIT_BRIEF,
  unitRef,
  UUID,
  voidCodes,
} from './staff-support.js';

type ServiceState = 'IN_SERVICE' | 'AWAY' | 'SEPARATED';
const CLASSES: Record<ServiceState, StatusClass[]> = { IN_SERVICE: ['IN_SERVICE'], AWAY: ['AWAY', 'SUSPENDED'], SEPARATED: ['SEPARATED'] };
/** PR C: waiting for a first invitation (the desk's count and the roll's `invitable` filter say the same thing). */
const INVITABLE = { lastInvitedAt: null, user: { status: 'PENDING_ACTIVATION', email: { not: null } }, status: { statusClass: { not: 'SEPARATED' } } } as const;
/** Staff currently in one of these units or a unit under it. */
const inUnitsOn = (day: string, ids: readonly string[]) => ({ units: { some: { ...currentUnitWhere(day), unit: { OR: ids.map((id) => ({ path: { contains: `/${id}/` } })) } } } });
/** PR C: the desk's window for terms ending. */
export const DESK_ENDING_DAYS = 60;

const PROFILE_SELECT = {
  id: true,
  userId: true,
  staffNumber: true,
  title: true,
  surname: true,
  firstName: true,
  otherNames: true,
  categoryId: true,
  cadreId: true,
  rankId: true,
  gradeId: true,
  employmentTypeId: true,
  statusId: true,
  primaryUnitId: true,
  lastInvitedAt: true,
  version: true,
  category: { select: { id: true, name: true } },
  cadre: { select: { id: true, name: true } },
  rank: { select: { id: true, name: true } },
  grade: { select: { id: true, name: true } },
  employmentType: { select: { id: true, name: true } },
  status: { select: { id: true, key: true, name: true, statusClass: true, isFinal: true } },
  user: { select: { id: true, email: true, phone: true, status: true, passwordHash: true } },
} as const;

/** The fields whose history is kept, and the profile column each caches (Q7). */
const FIELD_COLUMN: Record<Exclude<StaffField, 'staff_number'>, string> = {
  title: 'title',
  surname: 'surname',
  first_name: 'firstName',
  other_names: 'otherNames',
  category: 'categoryId',
  cadre: 'cadreId',
  rank: 'rankId',
  grade: 'gradeId',
  employment_type: 'employmentTypeId',
  status: 'statusId',
};
const BODY_FIELD: Record<string, Exclude<StaffField, 'staff_number'>> = {
  title: 'title',
  surname: 'surname',
  firstName: 'first_name',
  otherNames: 'other_names',
  categoryId: 'category',
  cadreId: 'cadre',
  rankId: 'rank',
  gradeId: 'grade',
  employmentTypeId: 'employment_type',
  statusId: 'status',
};
/** Q7: a reason is required for these. */
const NEEDS_REASON = new Set<StaffField>(['status', 'rank', 'staff_number']);

export interface CatalogueIds {
  categoryId?: string | null | undefined;
  cadreId?: string | null | undefined;
  rankId?: string | null | undefined;
  gradeId?: string | null | undefined;
  employmentTypeId?: string | null | undefined;
  statusId?: string | undefined;
}

export interface CreateStaffInput extends CatalogueIds {
  staffNumber: string;
  title?: string | null | undefined;
  surname: string;
  firstName: string;
  otherNames?: string | null | undefined;
  email?: string | null | undefined;
  phone?: string | null | undefined;
  primaryUnitId: string;
  /** Spec 0044 Q24: units of a joint appointment, started with the primary one (the staff import's groups). */
  jointUnitIds?: readonly string[] | undefined;
  effectiveOn?: string | undefined;
}

const fullName = (p: { title: string | null; firstName: string; otherNames: string | null; surname: string }) => displayName(p);

@Injectable()
export class StaffService {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
    private readonly outbox: Outbox,
    private readonly directory: StaffDirectory,
    private readonly authority: StaffAuthority,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ─── Reads

  /** Q20, Q22: staff in scope; the scope is filtered in the query (docs/06 §6). */
  async list(
    tenant: TenantContext,
    actor: Actor,
    q: {
      q?: string | undefined;
      unitId?: string | undefined;
      categoryId?: string | undefined;
      rankId?: string | undefined;
      serviceState?: ServiceState | undefined;
      statusId?: string | undefined;
      invited?: 'true' | 'false' | undefined;
      invitable?: 'true' | 'false' | undefined;
      cursor?: string | undefined;
      limit?: number | undefined;
    },
    now = new Date(),
  ) {
    const limit = q.limit ?? 50;
    const t = today(now);
    const roots = scopeRoots(actor, 'staff.profile.view');
    const manager = holdsSomewhere(actor, 'staff.profile.manage');
    const after = q.cursor === undefined ? null : decodeCursor(q.cursor);
    if (q.cursor !== undefined && after === null) throw problem(400, 'request.invalid', 'That cursor isn’t one of ours.');
    const inUnits = (ids: readonly string[]) => inUnitsOn(t, ids);
    const and: object[] = [];
    if (roots !== 'all') and.push(inUnits(roots));
    if (q.unitId !== undefined) and.push(UUID.test(q.unitId) ? inUnits([q.unitId]) : { id: { in: [] } });
    if (q.q !== undefined) {
      and.push({
        OR: [
          { surname: { contains: q.q, mode: 'insensitive' } },
          { firstName: { contains: q.q, mode: 'insensitive' } },
          { otherNames: { contains: q.q, mode: 'insensitive' } },
          { staffNumber: { contains: q.q.toUpperCase() } },
        ],
      });
    }
    if (q.categoryId !== undefined) and.push({ categoryId: q.categoryId });
    if (q.rankId !== undefined) and.push({ rankId: q.rankId });
    if (q.serviceState !== undefined) and.push({ status: { statusClass: { in: CLASSES[q.serviceState] } } });
    // Q20: the exact status and the invitation are a manager's filters.
    if (manager && q.statusId !== undefined) and.push({ statusId: q.statusId });
    if (manager && q.invited !== undefined) and.push(q.invited === 'true' ? { lastInvitedAt: { not: null } } : { lastInvitedAt: null });
    if (manager && q.invitable !== undefined) {
      // The desk's count is over the staff the caller manages; the list it links to is the same set.
      const managed = scopeRoots(actor, 'staff.profile.manage');
      if (managed !== 'all') and.push(inUnits(managed));
      and.push(q.invitable === 'true' ? INVITABLE : { NOT: INVITABLE });
    }
    if (after !== null) and.push({ id: { gt: after } });
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const rows = await tx.staffProfile.findMany({
        where: { AND: and },
        orderBy: { id: 'asc' },
        take: limit + 1,
        select: { ...PROFILE_SELECT, units: { where: currentUnitWhere(t), select: { isPrimary: true, unit: { select: UNIT_BRIEF } } } },
      });
      const page = rows.slice(0, limit);
      const holdsOf = await this.openHolds(tx, page.map((r) => r.userId));
      const held = await this.heldChanges(tx, page.map((r) => r.id));
      return {
        data: page.map((r) => {
          const units = r.units.map((u) => u.unit);
          const primary = r.units.find((u) => u.isPrimary)?.unit ?? null;
          const row = {
            id: r.id,
            staffNumber: r.staffNumber,
            title: r.title,
            surname: r.surname,
            firstName: r.firstName,
            otherNames: r.otherNames,
            primaryUnit: primary ? unitRef(primary) : null,
            category: r.category,
            rank: r.rank,
            serviceState: serviceState(r.status.statusClass),
          };
          return holds(actor, 'staff.profile.manage', staffContext(units)) ? { ...row, ...this.managerFields(r, holdsOf.get(r.userId) ?? [], held.has(r.id)) } : row;
        }),
        page: { nextCursor: rows.length > limit && page.length > 0 ? encodeCursor(page.at(-1)?.id ?? '') : null, limit, hasMore: rows.length > limit },
      };
    });
  }

  /**
   * PR C, the Staff page's desk: counts of what waits on the caller, in their scope; null where they can't act on it.
   * An email change waits on a second person, so the caller's own requests aren't counted.
   */
  async desk(tenant: TenantContext, actor: Actor, now = new Date()): Promise<{ emailChanges: number | null; termsEnding: number | null; notInvited: number | null }> {
    const t = today(now);
    const manager = holdsSomewhere(actor, 'staff.profile.manage');
    const appointer = holdsSomewhere(actor, 'staff.appointment.manage');
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      let emailChanges: number | null = null;
      let notInvited: number | null = null;
      let termsEnding: number | null = null;
      if (manager) {
        const held = await tx.staffEmailChange.findMany({ where: { state: 'HELD', requestedById: { not: actor.userId } }, take: 500, select: { staffId: true } });
        emailChanges = 0;
        for (const h of held) if (holds(actor, 'staff.profile.manage', (await this.directory.load(tx, h.staffId, now)).context)) emailChanges += 1;
        const managed = scopeRoots(actor, 'staff.profile.manage');
        notInvited = await tx.staffProfile.count({ where: { AND: [...(managed === 'all' ? [] : [inUnitsOn(t, managed)]), INVITABLE] } });
      }
      if (appointer) {
        const day = calendarDay(t);
        const ending = await tx.appointment.findMany({
          where: { cancelledAt: null, endedAt: null, startsOn: { lte: day }, endsOn: { gte: day, lte: calendarDay(addDays(t, DESK_ENDING_DAYS)) } },
          select: { unit: { select: { path: true } }, programme: { select: PROGRAMME_BRIEF } },
        });
        termsEnding = ending.filter((a) => holds(actor, 'staff.appointment.manage', placeOf(a))).length;
      }
      return { emailChanges, termsEnding, notInvited };
    });
  }

  async view(tenant: TenantContext, actor: Actor, id: string, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const s = await this.directory.load(tx, id, now);
      enforceOn(actor, 'staff.profile.view', s.context);
      return this.toView(tx, actor, s, now);
    });
  }

  private async toView(tx: TenantTx, actor: Actor, s: LoadedStaff, now: Date) {
    const p = await tx.staffProfile.findUniqueOrThrow({ where: { id: s.id }, select: PROFILE_SELECT });
    const t = calendarDay(today(now));
    const manager = holds(actor, 'staff.profile.manage', s.context);
    const appointer = holds(actor, 'staff.appointment.manage', s.context);
    const appointments = await tx.appointment.findMany({
      where: { staffId: s.id, cancelledAt: null, endedAt: null, startsOn: { lte: t }, OR: [{ endsOn: null }, { endsOn: { gte: t } }], ...(appointer ? {} : { coversAppointmentId: null }) },
      orderBy: { startsOn: 'asc' },
      select: { id: true, acting: true, startsOn: true, endsOn: true, office: { select: { id: true, name: true } }, unit: { select: { id: true, name: true, code: true } }, programme: { select: { id: true, code: true, name: true } } },
    });
    const memberships = await tx.governanceMembership.findMany({
      where: { staffId: s.id, endedAt: null, startsOn: { lte: t }, OR: [{ endsOn: null }, { endsOn: { gte: t } }] },
      orderBy: { startsOn: 'asc' },
      select: { id: true, position: true, startsOn: true, endsOn: true, body: { select: { id: true, name: true } }, unit: { select: { id: true, name: true, code: true } } },
    });
    const base = {
      id: p.id,
      staffNumber: p.staffNumber,
      title: p.title,
      surname: p.surname,
      firstName: p.firstName,
      otherNames: p.otherNames,
      units: s.units.map((u) => ({ unit: unitRef(u), primary: u.primary, startsOn: u.startsOn })),
      category: p.category,
      cadre: p.cadre,
      rank: p.rank,
      serviceState: serviceState(p.status.statusClass),
      offices: appointments.map((a) => ({ appointmentId: a.id, office: a.office, unit: a.unit, programme: a.programme, acting: a.acting, startsOn: dayOf(a.startsOn), endsOn: a.endsOn === null ? null : dayOf(a.endsOn) })),
      memberships: memberships.map((m) => ({ membershipId: m.id, body: m.body, unit: m.unit, position: m.position, startsOn: dayOf(m.startsOn), endsOn: m.endsOn === null ? null : dayOf(m.endsOn) })),
    };
    const extra = manager ? this.managerFields(p, (await this.openHolds(tx, [p.userId])).get(p.userId) ?? [], (await this.heldChanges(tx, [p.id])).has(p.id)) : {};
    return { ...base, ...extra, version: p.version, can: { manage: manager, appoint: appointer, grant: holds(actor, 'identity.role.assign', s.context) } };
  }

  /** Q20: what only a manager sees. */
  private managerFields(
    p: {
      user: { email: string | null; phone: string | null; status: 'PENDING_ACTIVATION' | 'ACTIVE' | 'LOCKED' | 'DISABLED'; passwordHash: string | null };
      status: { id: string; key: string; name: string; statusClass: StatusClass };
      employmentType: { id: string; name: string } | null;
      grade: { id: string; name: string } | null;
      lastInvitedAt: Date | null;
    },
    openHolds: { reason: string; placedAt: Date }[],
    heldEmailChange: boolean,
  ) {
    return {
      email: p.user.email,
      phone: p.user.phone,
      status: { id: p.status.id, key: p.status.key, name: p.status.name, statusClass: p.status.statusClass },
      employmentType: p.employmentType,
      grade: p.grade,
      account: {
        state: p.user.status,
        activated: p.user.passwordHash !== null,
        invitedAt: p.lastInvitedAt?.toISOString() ?? null,
        holds: openHolds.map((h) => ({ reason: h.reason, placedAt: h.placedAt.toISOString() })),
        heldEmailChange,
      },
    };
  }

  private async openHolds(tx: TenantTx, userIds: string[]) {
    const rows = await tx.accountHold.findMany({ where: { userId: { in: userIds }, liftedAt: null }, select: { userId: true, reason: true, placedAt: true } });
    const m = new Map<string, { reason: string; placedAt: Date }[]>();
    for (const r of rows) m.set(r.userId, [...(m.get(r.userId) ?? []), r]);
    return m;
  }

  private async heldChanges(tx: TenantTx, staffIds: string[]) {
    return new Set((await tx.staffEmailChange.findMany({ where: { staffId: { in: staffIds }, state: 'HELD' }, select: { staffId: true } })).map((r) => r.staffId));
  }

  /** Q7, Q13: the history, with the integrity signals of back-dated status changes. */
  async history(tenant: TenantContext, actor: Actor, id: string, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const s = await this.directory.load(tx, id, now);
      enforceOn(actor, 'staff.profile.manage', s.context);
      const [changes, units, holdsRows] = await Promise.all([
        tx.staffChange.findMany({ where: { staffId: s.id }, orderBy: [{ effectiveOn: 'desc' }, { seq: 'desc' }] }),
        tx.staffUnit.findMany({ where: { staffId: s.id }, orderBy: [{ startsOn: 'desc' }, { recordedAt: 'desc' }], include: { unit: { select: { id: true, name: true, code: true } } } }),
        tx.accountHold.findMany({ where: { userId: s.userId }, orderBy: { placedAt: 'desc' } }),
      ]);
      const integritySignals = [];
      for (const h of holdsRows) {
        if (h.effectiveOn === null || h.reason === 'ADMINISTRATIVE') continue;
        const from = startOf(dayOf(h.effectiveOn));
        if (from >= h.placedAt) continue;
        const actions = await tx.auditEvent.findMany({
          where: { actorId: s.userId, occurredAt: { gte: from, lt: h.placedAt } },
          orderBy: { occurredAt: 'asc' },
          take: 500,
          select: { action: true, occurredAt: true, entityType: true, entityId: true },
        });
        integritySignals.push({ effectiveOn: dayOf(h.effectiveOn), recordedAt: h.placedAt.toISOString(), actions: actions.map((a) => ({ ...a, occurredAt: a.occurredAt.toISOString() })) });
      }
      return {
        changes: changes.map((c) => ({ id: c.id, field: c.field, before: c.before, after: c.after, effectiveOn: dayOf(c.effectiveOn), recordedAt: c.recordedAt.toISOString(), actorId: c.actorId, reason: c.reason })),
        units: units.map((u) => ({
          id: u.id,
          unit: u.unit,
          primary: u.isPrimary,
          startsOn: dayOf(u.startsOn),
          recordedAt: u.recordedAt.toISOString(),
          reason: u.reason,
          endsOn: u.endsOn === null ? null : dayOf(u.endsOn),
          endedRecordedAt: u.endedRecordedAt?.toISOString() ?? null,
          endReason: u.endReason,
        })),
        holds: holdsRows.map((h) => ({ id: h.id, reason: h.reason, effectiveOn: h.effectiveOn === null ? null : dayOf(h.effectiveOn), placedAt: h.placedAt.toISOString(), liftedAt: h.liftedAt?.toISOString() ?? null, liftReason: h.liftReason })),
        integritySignals,
      };
    });
  }

  // ─── Create

  async create(tenant: TenantContext, actor: Actor, body: CreateStaffInput, creationKey: string, meta: SessionMeta, now = new Date()) {
    const made = async (tx: TenantTx) => {
      const existing = await tx.staffProfile.findUnique({ where: { tenantId_creationKey: { tenantId: tenant.tenantId, creationKey } }, select: { id: true } });
      if (!existing) return null;
      // The number they were added with, and who added them: the first of their history (the number may be corrected since).
      const first = await tx.staffChange.findFirst({ where: { staffId: existing.id, field: 'staff_number' }, orderBy: { seq: 'asc' }, select: { after: true, actorId: true } });
      requireSameRequest(actor, first?.actorId, first?.after === normaliseStaffNumber(body.staffNumber));
      const s = await this.directory.load(tx, existing.id, now);
      enforceOn(actor, 'staff.profile.view', s.context);
      return { view: await this.toView(tx, actor, s, now), replayed: true };
    };
    try {
      return await makeOnce(
        () =>
          this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
            const before = await made(tx);
            if (before) return before;
            const id = await this.createWithin(tx, tenant, actor, body, { creationKey, meta, now });
            return { view: await this.toView(tx, actor, await this.directory.load(tx, id, now), now), replayed: false };
          }),
        () => this.shards.tx(tenant.shardId, tenant.tenantId, made),
      );
    } catch (err) {
      throw this.uniqueProblem(err) ?? err;
    }
  }

  /** Q4, Q8: a profile and its account (PENDING_ACTIVATION, no password, nothing emailed), in the caller's transaction. */
  async createWithin(tx: TenantTx, tenant: { tenantId: string }, actor: Actor, body: CreateStaffInput, opts: { creationKey: string | null; meta: SessionMeta | undefined; now: Date; importId?: string }): Promise<string> {
    const { now } = opts;
    const t = today(now);
    const effectiveOn = body.effectiveOn ?? t;
    const dp = staffEffectiveDateProblem(effectiveOn, t);
    if (dp) throw refuse(dp);
    const staffNumber = normaliseStaffNumber(body.staffNumber);
    const np = staffNumberProblem(staffNumber);
    if (np) throw refuse(np);
    if (!UUID.test(body.primaryUnitId)) throw notFound('staff.unit_not_found');
    const unit = await tx.orgUnit.findUnique({ where: { id: body.primaryUnitId }, select: UNIT_BRIEF });
    if (!unit) throw notFound('staff.unit_not_found');
    enforceOn(actor, 'staff.profile.manage', orgUnit(unit), 'staff.unit_not_found');
    if (unit.parentId === null)
      throw problem(
        422,
        'staff.unit_root',
        'A staff member belongs to a unit within the institution.',
      );
    if (unit.state !== 'ACTIVE')
      throw problem(422, 'staff.unit_inactive', 'That unit isn’t active.');
    // Joint units, each held to the primary one's rules (Q6).
    const joint: string[] = [];
    for (const jid of body.jointUnitIds ?? []) {
      if (!UUID.test(jid)) throw notFound('staff.unit_not_found');
      const j = await tx.orgUnit.findUnique({ where: { id: jid }, select: UNIT_BRIEF });
      if (!j) throw notFound('staff.unit_not_found');
      enforceOn(actor, 'staff.profile.manage', orgUnit(j), 'staff.unit_not_found');
      if (j.parentId === null)
        throw problem(
          422,
          'staff.unit_root',
          'A staff member belongs to a unit within the institution.',
        );
      if (j.state !== 'ACTIVE')
        throw problem(422, 'staff.unit_inactive', 'That unit isn’t active.');
      if (j.id === unit.id || joint.includes(j.id))
        throw problem(422, 'staff.unit_already', 'They’re already in that unit.');
      joint.push(j.id);
    }
    const ids = await this.catalogue(tx, body, null);
    const statusId = ids.statusId ?? (await tx.employmentStatus.findUniqueOrThrow({ where: { tenantId_key: { tenantId: tenant.tenantId, key: 'active' } }, select: { id: true } })).id;
    if (await tx.staffNumber.findUnique({ where: { tenantId_number: { tenantId: tenant.tenantId, number: staffNumber } }, select: { id: true } })) {
      throw problem(409, 'staff.number_taken', 'That staff number is used, or was used, by someone else.');
    }
    const user = await tx.userAccount.create({
      data: { tenantId: tenant.tenantId, username: staffNumber, email: body.email ?? null, phone: body.phone ?? null, displayName: fullName({ title: body.title ?? null, firstName: body.firstName, otherNames: body.otherNames ?? null, surname: body.surname }) },
      select: { id: true },
    });
    const profile = await tx.staffProfile.create({
      data: {
        tenantId: tenant.tenantId,
        userId: user.id,
        staffNumber,
        title: body.title ?? null,
        surname: body.surname,
        firstName: body.firstName,
        otherNames: body.otherNames ?? null,
        categoryId: ids.categoryId ?? null,
        cadreId: ids.cadreId ?? null,
        rankId: ids.rankId ?? null,
        gradeId: ids.gradeId ?? null,
        employmentTypeId: ids.employmentTypeId ?? null,
        statusId,
        primaryUnitId: unit.id,
        creationKey: opts.creationKey,
      },
      select: { id: true },
    });
    await tx.staffNumber.create({
      data: { tenantId: tenant.tenantId, number: staffNumber, staffId: profile.id },
    });
    await tx.staffUnit.create({
      data: {
        tenantId: tenant.tenantId,
        staffId: profile.id,
        unitId: unit.id,
        isPrimary: true,
        startsOn: calendarDay(effectiveOn),
        recordedAt: now,
        addedById: actor.userId,
      },
    });
    for (const jid of joint) {
      await tx.staffUnit.create({
        data: {
          tenantId: tenant.tenantId,
          staffId: profile.id,
          unitId: jid,
          isPrimary: false,
          startsOn: calendarDay(effectiveOn),
          recordedAt: now,
          addedById: actor.userId,
        },
      });
    }
    const initial: [StaffField, string | null | undefined][] = [
      ['staff_number', staffNumber],
      ['title', body.title],
      ['surname', body.surname],
      ['first_name', body.firstName],
      ['other_names', body.otherNames],
      ['category', ids.categoryId],
      ['cadre', ids.cadreId],
      ['rank', ids.rankId],
      ['grade', ids.gradeId],
      ['employment_type', ids.employmentTypeId],
      ['status', statusId],
    ];
    await tx.staffChange.createMany({
      data: initial.filter(([, v]) => v !== undefined && v !== null).map(([field, after]) => ({ tenantId: tenant.tenantId, staffId: profile.id, field, after: after ?? null, effectiveOn: calendarDay(effectiveOn), recordedAt: now, actorId: actor.userId })),
    });
    // Someone recorded as suspended or separated from the start has their account held as the table says.
    const status = await tx.employmentStatus.findUniqueOrThrow({ where: { id: statusId }, select: { statusClass: true } });
    if (status.statusClass === 'SUSPENDED') await placeHold(tx, tenant.tenantId, user.id, 'EMPLOYMENT_SUSPENDED', effectiveOn, actor.userId, now);
    if (status.statusClass === 'SEPARATED') await placeHold(tx, tenant.tenantId, user.id, 'EMPLOYMENT_SEPARATED', effectiveOn, actor.userId, now);
    await this.audit.write(tx, tenant.tenantId, {
      actorType: 'USER',
      actorId: actor.userId,
      action: 'staff.created',
      entityType: 'staff_profile',
      entityId: profile.id,
      after: {
        userId: user.id,
        unitId: unit.id,
        ...(joint.length ? { jointUnitIds: joint } : {}),
        statusId,
        rankId: ids.rankId ?? null,
        effectiveOn,
        hasEmail: (body.email ?? null) !== null,
        ...(opts.importId ? { importId: opts.importId } : {}),
      },
      ...SessionService.auditMeta(opts.meta),
    });
    return profile.id;
  }

  /**
   * The catalogue ids a write names, checked: each exists and isn't archived, and a rank sits in its cadre, a cadre in
   * its category (Q23: a cadre and category may come from the rank). `current` is the profile's, for a PATCH.
   */
  private async catalogue(tx: TenantTx, body: CatalogueIds, current: { categoryId: string | null; cadreId: string | null; rankId: string | null } | null): Promise<CatalogueIds> {
    const out: CatalogueIds = {};
    const check = async <T extends { status: 'ACTIVE' | 'ARCHIVED' }>(v: string | null | undefined, find: (id: string) => Promise<T | null>): Promise<T | null | undefined> => {
      if (v === undefined || v === null) return v;
      if (!UUID.test(v)) throw notFound('staff.catalogue_not_found');
      const row = await find(v);
      if (!row) throw notFound('staff.catalogue_not_found');
      if (row.status !== 'ACTIVE') throw problem(422, 'staff.catalogue_archived', 'That entry is archived.');
      return row;
    };
    const rank = await check(body.rankId, (id) => tx.staffRank.findUnique({ where: { id }, select: { status: true, cadreId: true, cadre: { select: { categoryId: true } } } }));
    let cadreId = body.cadreId;
    if (rank && cadreId === undefined) cadreId = rank.cadreId;
    if (rank && cadreId !== rank.cadreId) throw problem(422, 'staff.rank_cadre', 'That rank isn’t in that cadre.');
    const cadre = await check(cadreId, (id) => tx.staffCadre.findUnique({ where: { id }, select: { status: true, categoryId: true } }));
    let categoryId = body.categoryId;
    if (cadre && categoryId === undefined) categoryId = cadre.categoryId;
    if (cadre && categoryId !== cadre.categoryId) throw problem(422, 'staff.cadre_category', 'That cadre isn’t in that category.');
    await check(categoryId, (id) => tx.staffCategory.findUnique({ where: { id }, select: { status: true } }));
    // A PATCH changing the category alone keeps a cadre and rank only if they still fit.
    if (current && body.categoryId !== undefined && cadreId === undefined && current.cadreId !== null && body.categoryId !== null) {
      const c = await tx.staffCadre.findUniqueOrThrow({ where: { id: current.cadreId }, select: { categoryId: true } });
      if (c.categoryId !== body.categoryId) throw problem(422, 'staff.cadre_category', 'Their cadre isn’t in that category: change the cadre too.');
    }
    if (current && body.cadreId !== undefined && body.rankId === undefined && current.rankId !== null) {
      const r = await tx.staffRank.findUniqueOrThrow({ where: { id: current.rankId }, select: { cadreId: true } });
      if (r.cadreId !== body.cadreId) throw problem(422, 'staff.rank_cadre', 'Their rank isn’t in that cadre: change the rank too.');
    }
    await check(body.gradeId, (id) => tx.staffGrade.findUnique({ where: { id }, select: { status: true } }));
    await check(body.employmentTypeId, (id) => tx.employmentType.findUnique({ where: { id }, select: { status: true } }));
    await check(body.statusId, (id) => tx.employmentStatus.findUnique({ where: { id }, select: { status: true } }));
    if (body.rankId !== undefined) out.rankId = body.rankId;
    if (cadreId !== undefined) out.cadreId = cadreId;
    if (categoryId !== undefined) out.categoryId = categoryId;
    if (body.gradeId !== undefined) out.gradeId = body.gradeId;
    if (body.employmentTypeId !== undefined) out.employmentTypeId = body.employmentTypeId;
    if (body.statusId !== undefined) out.statusId = body.statusId;
    return out;
  }

  // ─── Update (Q5, Q7, Q8)

  async update(
    tenant: TenantContext,
    actor: Actor,
    id: string,
    expected: number,
    body: CatalogueIds & {
      title?: string | null | undefined;
      surname?: string | undefined;
      firstName?: string | undefined;
      otherNames?: string | null | undefined;
      phone?: string | null | undefined;
      staffNumber?: string | undefined;
      effectiveOn?: string | undefined;
      reason?: string | undefined;
      correction?: boolean | undefined;
    },
    meta: SessionMeta,
    now = new Date(),
  ) {
    try {
      return await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
        const s = await this.lockStaff(tx, actor, id, now);
        const p = await tx.staffProfile.findUniqueOrThrow({ where: { id: s.id }, select: PROFILE_SELECT });
        if (p.version !== expected) throw stale();
        const t = today(now);
        const effectiveOn = body.effectiveOn ?? t;
        const dp = staffEffectiveDateProblem(effectiveOn, t);
        if (dp) throw refuse(dp);
        const ids = await this.catalogue(tx, body, p);
        const wanted: Partial<Record<Exclude<StaffField, 'staff_number'>, string | null>> = {};
        for (const [k, field] of Object.entries(BODY_FIELD)) {
          const v = k in ids ? (ids as Record<string, string | null | undefined>)[k] : (body as Record<string, string | null | undefined>)[k];
          if (v !== undefined) wanted[field] = v;
        }
        const history = await tx.staffChange.findMany({ where: { staffId: s.id }, select: { field: true, after: true, effectiveOn: true, seq: true } });
        const asRead = history.map((h) => ({ field: h.field as StaffField, after: h.after, effectiveOn: dayOf(h.effectiveOn), seq: Number(h.seq) }));
        const changed = (Object.entries(wanted) as [Exclude<StaffField, 'staff_number'>, string | null][]).filter(([f, v]) => (valueAsAt(asRead, f, effectiveOn) ?? null) !== v);
        const number = body.staffNumber === undefined ? null : normaliseStaffNumber(body.staffNumber);
        if (number !== null) {
          const np = staffNumberProblem(number);
          if (np) throw refuse(np);
          if (number === p.staffNumber) throw problem(422, 'staff.number_same', 'That’s their staff number already.');
        }
        const fields = [...changed.map(([f]) => f), ...(number === null ? [] : (['staff_number'] as const))];
        if (fields.some((f) => NEEDS_REASON.has(f)) && body.reason === undefined) throw problem(422, 'staff.reason_required', 'Give a reason for a status, rank or staff-number change.');
        if (number !== null) requireStepUp(actor, now);

        // Q5: the status's class, now and after; the table says what else happens.
        const statusChange = changed.find(([f]) => f === 'status');
        let effects: ReturnType<typeof transition> | null = null;
        let newClass: StatusClass | null = null;
        if (statusChange) {
          const to = await tx.employmentStatus.findUniqueOrThrow({ where: { id: statusChange[1] ?? '' }, select: { statusClass: true } });
          newClass = to.statusClass;
          effects = transition(p.status.statusClass, to.statusClass, { final: p.status.isFinal, correction: body.correction === true });
          if (isProblem(effects)) throw refuse(effects);
          if (effects.stepUp) requireStepUp(actor, now);
        }

        if (changed.length > 0) {
          await tx.staffChange.createMany({
            data: changed.map(([field, after]) => ({ tenantId: tenant.tenantId, staffId: s.id, field, before: valueAsAt(asRead, field, effectiveOn) ?? null, after, effectiveOn: calendarDay(effectiveOn), recordedAt: now, actorId: actor.userId, reason: body.reason ?? null })),
          });
        }
        // The cache is each field's value as at today: a back-dated change before a later one changes nothing here (Q7).
        const after = [...asRead, ...changed.map(([field, v], i) => ({ field, after: v, effectiveOn, seq: Number.MAX_SAFE_INTEGER - changed.length + i }))];
        const cache: Record<string, string | null> = {};
        for (const [field] of changed) cache[FIELD_COLUMN[field]] = valueAsAt(after, field, t) ?? null;
        const statusNow = cache.statusId !== undefined && cache.statusId !== p.statusId;
        if (number !== null) {
          const taken = await tx.staffNumber.findUnique({ where: { tenantId_number: { tenantId: tenant.tenantId, number } }, select: { id: true } });
          if (taken) throw problem(409, 'staff.number_taken', 'That staff number is used, or was used, by someone else.');
          await tx.staffNumber.create({ data: { tenantId: tenant.tenantId, number, staffId: s.id } });
          await tx.staffChange.create({ data: { tenantId: tenant.tenantId, staffId: s.id, field: 'staff_number', before: p.staffNumber, after: number, effectiveOn: calendarDay(effectiveOn), recordedAt: now, actorId: actor.userId, reason: body.reason ?? null } });
          cache.staffNumber = number;
        }
        const nameChanged = ['title', 'surname', 'firstName', 'otherNames'].some((k) => k in cache);
        await tx.staffProfile.update({ where: { id: s.id }, data: { ...cache, version: { increment: 1 } }, select: { id: true } });
        const fresh = await tx.staffProfile.findUniqueOrThrow({ where: { id: s.id }, select: { title: true, firstName: true, otherNames: true, surname: true } });
        const userData: Record<string, unknown> = {};
        if (number !== null) userData.username = number;
        if (nameChanged) userData.displayName = fullName(fresh);
        if (body.phone !== undefined) userData.phone = body.phone;
        if (Object.keys(userData).length > 0) await tx.userAccount.update({ where: { id: s.userId }, data: { ...userData, version: { increment: 1 } }, select: { id: true } });
        if (number !== null) {
          // Q8: a code issued against the old username mustn't work after it changes.
          await voidCodes(tx, s.userId, now);
          await endSessions(tx, s.userId, 'staff_number_changed', now);
          if (p.user.status === 'ACTIVE') {
            await notifyHolder(this.outbox, tx, tenant, s.userId, 'your username has changed', [`Your staff number, which is your username, is now ${number}. Sign in with it from now on.`]);
          }
        }
        const c: Ctx = { tenant, actorId: actor.userId, meta, now };
        if (effects && !isProblem(effects) && statusNow && newClass !== null) await this.applyTransition(tx, c, s, effects, effectiveOn, newClass);
        await this.audit.write(tx, tenant.tenantId, {
          actorType: 'USER',
          actorId: actor.userId,
          action: 'staff.changed',
          entityType: 'staff_profile',
          entityId: s.id,
          // Ids and field names only, never names or contacts.
          after: { fields, effectiveOn, statusId: wanted.status ?? undefined, rankId: wanted.rank ?? undefined, phoneChanged: body.phone !== undefined, correction: body.correction === true },
          reason: body.reason ?? null,
          ...SessionService.auditMeta(meta),
        });
        return this.toView(tx, actor, await this.directory.load(tx, s.id, now), now);
      });
    } catch (err) {
      throw this.uniqueProblem(err) ?? err;
    }
  }

  /** Q5's table, one row, applied when the record is made (an account can't be disabled in the past). */
  private async applyTransition(tx: TenantTx, c: Ctx, s: LoadedStaff, e: Exclude<ReturnType<typeof transition>, { code: string }>, effectiveOn: string, newClass: StatusClass): Promise<void> {
    if (e.placeHold) {
      await placeHold(tx, c.tenant.tenantId, s.userId, e.placeHold, effectiveOn, c.actorId, c.now);
      await notifyHolder(this.outbox, tx, c.tenant, s.userId, 'your account is on hold', [
        newClass === 'SEPARATED'
          ? `Your employment record shows you separated from the institution from ${effectiveOn}. Your account is disabled and your appointments and roles have ended.`
          : `Your employment record shows you suspended from ${effectiveOn}. Your account is disabled until the suspension ends.`,
      ]);
    }
    for (const l of e.liftHolds) {
      // A suspension superseded by a separation isn't news: the separation's own email says the account is held.
      if ((await liftHold(tx, s.userId, l.reason, l.why, c.actorId, c.now)) && l.why !== 'superseded_by_separation') {
        await notifyHolder(this.outbox, tx, c.tenant, s.userId, 'a hold on your account is lifted', [`A hold on your account has been lifted from ${effectiveOn}.`]);
      }
    }
    if (e.endSessions) await endSessions(tx, s.userId, newClass === 'SEPARATED' ? 'separated' : 'suspended', c.now);
    if (e.endAuthority) await this.authority.separate(tx, c, s.id, s.userId, effectiveOn);
    if (e.endCoversOfThem) {
      const theirs = await tx.appointment.findMany({ where: { staffId: s.id, acting: false, cancelledAt: null }, select: { id: true } });
      if (theirs.length > 0) await this.authority.endCovers(tx, c, { kind: 'holder_returned', coveredIds: theirs.map((a) => a.id), returnOn: effectiveOn });
    }
  }

  // ─── Units (Q6, Q16)

  async addUnit(tenant: TenantContext, actor: Actor, id: string, body: { unitId: string; primary?: boolean | undefined; keepOldAsJoint?: boolean | undefined; startsOn?: string | undefined; reason?: string | undefined }, meta: SessionMeta, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const s = await this.lockStaff(tx, actor, id, now);
      const t = today(now);
      const startsOn = body.startsOn ?? t;
      const dp = staffEffectiveDateProblem(startsOn, t);
      if (dp) throw refuse(dp);
      if (!UUID.test(body.unitId)) throw notFound('staff.unit_not_found');
      const unit = await tx.orgUnit.findUnique({ where: { id: body.unitId }, select: UNIT_BRIEF });
      if (!unit) throw notFound('staff.unit_not_found');
      enforceOn(actor, 'staff.profile.manage', orgUnit(unit), 'staff.unit_not_found');
      if (unit.parentId === null) throw problem(422, 'staff.unit_root', 'A staff member belongs to a unit within the institution.');
      if (unit.state !== 'ACTIVE') throw problem(422, 'staff.unit_inactive', 'That unit isn’t active.');
      const open = await tx.staffUnit.findMany({ where: { staffId: s.id, endsOn: null }, select: { id: true, unitId: true, isPrimary: true, startsOn: true } });
      const already = open.find((u) => u.unitId === unit.id);
      const c: Ctx = { tenant, actorId: actor.userId, meta, now };
      const end = async (row: { id: string; startsOn: Date }, reason: string) => {
        if (startsOn < dayOf(row.startsOn)) throw problem(422, 'staff.effective_date_invalid', 'That’s before their current unit started.');
        await tx.staffUnit.update({ where: { id: row.id }, data: { endsOn: calendarDay(startsOn), endedRecordedAt: now, endedById: actor.userId, endReason: reason }, select: { id: true } });
      };
      if (!body.primary) {
        if (already) throw problem(422, 'staff.unit_already', 'They’re already in that unit.');
        await tx.staffUnit.create({ data: { tenantId: tenant.tenantId, staffId: s.id, unitId: unit.id, isPrimary: false, startsOn: calendarDay(startsOn), recordedAt: now, addedById: actor.userId, reason: body.reason ?? null } });
      } else {
        const oldPrimary = open.find((u) => u.isPrimary);
        if (already?.isPrimary) throw problem(422, 'staff.unit_already', 'That’s their primary unit already.');
        const why = body.reason ?? 'primary_unit_changed';
        if (oldPrimary) await end(oldPrimary, why);
        if (already) await end(already, why);
        await tx.staffUnit.create({ data: { tenantId: tenant.tenantId, staffId: s.id, unitId: unit.id, isPrimary: true, startsOn: calendarDay(startsOn), recordedAt: now, addedById: actor.userId, reason: body.reason ?? null } });
        if (oldPrimary && body.keepOldAsJoint) {
          await tx.staffUnit.create({ data: { tenantId: tenant.tenantId, staffId: s.id, unitId: oldPrimary.unitId, isPrimary: false, startsOn: calendarDay(startsOn), recordedAt: now, addedById: actor.userId, reason: why } });
        } else if (oldPrimary) {
          await this.authority.leaveUnit(tx, c, s.userId, oldPrimary.unitId, startsOn);
        }
        await tx.staffProfile.update({ where: { id: s.id }, data: { primaryUnitId: unit.id, version: { increment: 1 } }, select: { id: true } });
      }
      await this.audit.write(tx, tenant.tenantId, { actorType: 'USER', actorId: actor.userId, action: 'staff.unit_added', entityType: 'staff_profile', entityId: s.id, after: { unitId: unit.id, primary: body.primary === true, startsOn, keepOldAsJoint: body.keepOldAsJoint === true }, reason: body.reason ?? null, ...SessionService.auditMeta(meta) });
      return this.toView(tx, actor, await this.directory.load(tx, s.id, now), now);
    });
  }

  async endUnit(tenant: TenantContext, actor: Actor, id: string, unitId: string, body: { endsOn?: string | undefined; reason: string }, meta: SessionMeta, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const s = await this.lockStaff(tx, actor, id, now);
      const t = today(now);
      const endsOn = body.endsOn ?? t;
      const dp = staffEffectiveDateProblem(endsOn, t);
      if (dp) throw refuse(dp);
      if (!UUID.test(unitId)) throw notFound();
      const row = await tx.staffUnit.findFirst({ where: { staffId: s.id, unitId, endsOn: null }, select: { id: true, isPrimary: true, startsOn: true, unit: { select: UNIT_BRIEF } } });
      if (!row) throw problem(422, 'staff.unit_not_current', 'They aren’t in that unit.');
      enforceOn(actor, 'staff.profile.manage', orgUnit(row.unit));
      if (row.isPrimary) throw problem(422, 'staff.unit_primary', 'Change their primary unit instead.');
      if (endsOn < dayOf(row.startsOn)) throw problem(422, 'staff.unit_before_start', 'That’s before they joined it.');
      await tx.staffUnit.update({ where: { id: row.id }, data: { endsOn: calendarDay(endsOn), endedRecordedAt: now, endedById: actor.userId, endReason: body.reason }, select: { id: true } });
      const revoked = await this.authority.leaveUnit(tx, { tenant, actorId: actor.userId, meta, now }, s.userId, unitId, endsOn);
      await tx.staffProfile.update({ where: { id: s.id }, data: { version: { increment: 1 } }, select: { id: true } });
      await this.audit.write(tx, tenant.tenantId, { actorType: 'USER', actorId: actor.userId, action: 'staff.unit_ended', entityType: 'staff_profile', entityId: s.id, after: { unitId, endsOn, grantsRevoked: revoked }, reason: body.reason, ...SessionService.auditMeta(meta) });
      return this.toView(tx, actor, await this.directory.load(tx, s.id, now), now);
    });
  }

  // ─── Email (Q10)

  async changeEmail(tenant: TenantContext, actor: Actor, id: string, body: { email: string | null; reason?: string | undefined }, meta: SessionMeta, now = new Date()) {
    try {
      return await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
        const s = await this.lockStaff(tx, actor, id, now);
        const user = await tx.userAccount.findUniqueOrThrow({ where: { id: s.userId }, select: { email: true, passwordHash: true } });
        if (user.email === body.email) throw problem(422, 'staff.email_same', 'That’s their email already.');
        // An activated account's address is corrected through spec 0032's route, which tells the old address.
        if (user.passwordHash !== null) throw problem(422, 'staff.email_active_account', 'This account is activated: correct its email from the account’s contact details.');
        if (await tx.staffEmailChange.findFirst({ where: { staffId: s.id, state: 'HELD' }, select: { id: true } })) throw problem(409, 'staff.email_change_held', 'A change to this email is waiting for approval.');
        if (body.email !== null && (await tx.userAccount.findFirst({ where: { email: body.email, id: { not: s.userId } }, select: { id: true } }))) throw problem(409, 'staff.email_taken', 'Another account has that email.');
        await voidCodes(tx, s.userId, now);
        if (await bearsAuthority(tx, s.id, s.userId, now)) {
          requireStepUp(actor, now);
          if (body.email === null) {
            await tx.userAccount.update({ where: { id: s.userId }, data: { email: null, emailVerifiedAt: null, version: { increment: 1 } }, select: { id: true } });
            await this.auditEmail(tx, tenant, actor, s.id, 'staff.email_changed', meta, { removed: true });
            return { applied: true, heldChangeId: null };
          }
          const held = await tx.staffEmailChange.create({ data: { tenantId: tenant.tenantId, staffId: s.id, newEmail: body.email, requestedById: actor.userId, requestedAt: now }, select: { id: true } });
          await this.auditEmail(tx, tenant, actor, s.id, 'staff.email_change.held', meta, { changeId: held.id });
          return { applied: false, heldChangeId: held.id };
        }
        await tx.userAccount.update({ where: { id: s.userId }, data: { email: body.email, emailVerifiedAt: null, version: { increment: 1 } }, select: { id: true } });
        await this.auditEmail(tx, tenant, actor, s.id, 'staff.email_changed', meta, { removed: body.email === null });
        return { applied: true, heldChangeId: null };
      });
    } catch (err) {
      throw this.uniqueProblem(err) ?? err;
    }
  }

  async listEmailChanges(tenant: TenantContext, actor: Actor, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const rows = await tx.staffEmailChange.findMany({ where: { state: 'HELD' }, orderBy: { requestedAt: 'asc' }, take: 500, select: { id: true, staffId: true, newEmail: true, requestedById: true, requestedAt: true, staff: { select: { staffNumber: true, title: true, firstName: true, otherNames: true, surname: true } } } });
      const data = [];
      for (const r of rows) {
        const s = await this.directory.load(tx, r.staffId, now);
        if (!holds(actor, 'staff.profile.manage', s.context)) continue;
        data.push({ id: r.id, staff: { id: r.staffId, staffNumber: r.staff.staffNumber, name: fullName(r.staff) }, newEmail: r.newEmail, requestedBy: r.requestedById, requestedAt: r.requestedAt.toISOString(), mine: r.requestedById === actor.userId });
      }
      return { data };
    });
  }

  async decideEmailChange(tenant: TenantContext, actor: Actor, changeId: string, approve: boolean, meta: SessionMeta, now = new Date()) {
    if (!UUID.test(changeId)) throw notFound();
    try {
      return await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM staff_email_change WHERE id = ${changeId}::uuid FOR UPDATE`;
        const ch = await tx.staffEmailChange.findUnique({ where: { id: changeId }, select: { id: true, staffId: true, newEmail: true, state: true, requestedById: true } });
        if (!ch) throw notFound();
        const s = await this.directory.load(tx, ch.staffId, now);
        enforceOn(actor, 'staff.profile.manage', s.context);
        if (ch.state !== 'HELD') throw problem(409, 'staff.email_change_decided', 'That change has been decided.');
        if (approve && ch.requestedById === actor.userId) throw problem(422, 'staff.email_change_own', 'Another person approves a change you asked for.');
        if (approve) {
          requireStepUp(actor, now);
          if (await tx.userAccount.findFirst({ where: { email: ch.newEmail, id: { not: s.userId } }, select: { id: true } })) throw problem(409, 'staff.email_taken', 'Another account has that email.');
          await tx.userAccount.update({ where: { id: s.userId }, data: { email: ch.newEmail, emailVerifiedAt: null, version: { increment: 1 } }, select: { id: true } });
          await voidCodes(tx, s.userId, now);
        }
        await tx.staffEmailChange.update({ where: { id: ch.id }, data: { state: approve ? 'APPROVED' : 'REJECTED', decidedById: actor.userId, decidedAt: now, version: { increment: 1 } }, select: { id: true } });
        await this.auditEmail(tx, tenant, actor, s.id, approve ? 'staff.email_change.approved' : 'staff.email_change.rejected', meta, { changeId: ch.id });
        return { applied: approve, heldChangeId: approve ? null : ch.id };
      });
    } catch (err) {
      throw this.uniqueProblem(err) ?? err;
    }
  }

  private async auditEmail(tx: TenantTx, tenant: { tenantId: string }, actor: Actor, staffId: string, action: string, meta: SessionMeta, after: Record<string, unknown>) {
    await this.audit.write(tx, tenant.tenantId, { actorType: 'USER', actorId: actor.userId, action, entityType: 'staff_profile', entityId: staffId, after, ...SessionService.auditMeta(meta) });
  }

  // ─── Invitations (Q9)

  async invite(tenant: TenantContext, actor: Actor, target: { staffIds: string[] } | { unitId: string }, meta: SessionMeta, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      let ids: string[];
      if ('unitId' in target) {
        if (!UUID.test(target.unitId)) throw notFound('staff.unit_not_found');
        const unit = await tx.orgUnit.findUnique({ where: { id: target.unitId }, select: UNIT_BRIEF });
        if (!unit) throw notFound('staff.unit_not_found');
        enforceOn(actor, 'staff.profile.manage', orgUnit(unit), 'staff.unit_not_found');
        const rows = await tx.staffProfile.findMany({
          where: { user: { status: 'PENDING_ACTIVATION', email: { not: null } }, units: { some: { ...currentUnitWhere(today(now)), unit: { path: { contains: `/${unit.id}/` } } } } },
          select: { id: true },
          take: 5000,
        });
        ids = rows.map((r) => r.id);
      } else {
        ids = [...new Set(target.staffIds)];
      }
      const result = { sent: 0, skipped: { noEmail: 0, recent: 0, activated: 0, held: 0, separated: 0 }, bearingAuthority: 0 };
      const host = `${tenant.slug}.${this.config.TENANT_DOMAIN}`;
      const origin = this.config.TENANT_LINK_ORIGIN.replace('{host}', host);
      for (const id of ids) {
        const s = await this.directory.load(tx, id, now);
        enforceOn(actor, 'staff.profile.manage', s.context);
        const p = await tx.staffProfile.findUniqueOrThrow({ where: { id: s.id }, select: { staffNumber: true, lastInvitedAt: true, title: true, firstName: true, otherNames: true, surname: true, user: { select: { email: true, status: true, passwordHash: true } } } });
        if (s.statusClass === 'SEPARATED') result.skipped.separated += 1;
        else if (p.user.passwordHash !== null) result.skipped.activated += 1;
        else if (p.user.email === null) result.skipped.noEmail += 1;
        else if (p.user.status !== 'PENDING_ACTIVATION' || (await tx.staffEmailChange.count({ where: { staffId: s.id, state: 'HELD' } })) > 0) result.skipped.held += 1;
        else if (p.lastInvitedAt !== null && now.getTime() - p.lastInvitedAt.getTime() < 24 * 3_600_000) result.skipped.recent += 1;
        else {
          await this.outbox.enqueueEmail(tx, tenant.tenantId, {
            to: p.user.email,
            subject: `Your UniVarse account at ${tenant.legalName}`,
            text: [
              `Hello ${fullName(p)},`,
              '',
              `An account has been set up for you at ${tenant.legalName} on UniVarse.`,
              '',
              `Your username: ${p.staffNumber}`,
              '',
              `To activate it, open ${origin}/activate and enter your username. We'll email you a 6-digit code, then you choose a password.`,
              '',
              'If you weren’t expecting this, ignore this email: nothing happens until the account is activated.',
            ].join('\n'),
          });
          await tx.staffProfile.update({ where: { id: s.id }, data: { lastInvitedAt: now }, select: { id: true } });
          result.sent += 1;
          if (await bearsAuthority(tx, s.id, s.userId, now)) result.bearingAuthority += 1;
          if (!('unitId' in target) && ids.length === 1) {
            await this.audit.write(tx, tenant.tenantId, { actorType: 'USER', actorId: actor.userId, action: 'staff.invited', entityType: 'staff_profile', entityId: s.id, after: { count: 1 }, ...SessionService.auditMeta(meta) });
          }
        }
      }
      if ('unitId' in target || ids.length > 1) {
        await this.audit.write(tx, tenant.tenantId, { actorType: 'USER', actorId: actor.userId, action: 'staff.invited', entityType: 'staff_profile', entityId: null, after: { count: result.sent, ...('unitId' in target ? { unitId: target.unitId } : { asked: ids.length }) }, ...SessionService.auditMeta(meta) });
      }
      return result;
    });
  }

  // ─── Helpers

  /** Loads, locks and checks the caller manages the staff member (404 otherwise). */
  private async lockStaff(tx: TenantTx, actor: Actor, id: string, now: Date): Promise<LoadedStaff> {
    if (!UUID.test(id)) throw notFound();
    await tx.$queryRaw`SELECT 1 FROM staff_profile WHERE id = ${id}::uuid FOR UPDATE`;
    const s = await this.directory.load(tx, id, now);
    enforceOn(actor, 'staff.profile.manage', s.context);
    return s;
  }

  private uniqueProblem(err: unknown) {
    if (typeof err !== 'object' || err === null || (err as { code?: unknown }).code !== 'P2002') return null;
    const target = JSON.stringify((err as { meta?: unknown }).meta ?? '');
    if (target.includes('creation_key')) return problem(409, 'staff.key_reused', 'Idempotency key reused');
    if (target.includes('email')) return problem(409, 'staff.email_taken', 'Another account has that email.');
    if (target.includes('username') || target.includes('staff_number') || target.includes('number')) return problem(409, 'staff.number_taken', 'That staff number is used, or was used, by someone else.');
    return null;
  }
}

