// Spec 0044 Q11, Q12, Q21: appointments. Each write runs in one transaction: the appointment checked against the rules
// (packages/domain), its row and change written, its grant rows and those of any cover it touches brought in line
// (Q13), audited, and its holders told (Q28).
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { calendarDay, type TenantTx } from '@univarse/db';
import { addDays, appointmentProblem, isDay, type ProgrammeStatus, type StatusClass } from '@univarse/domain';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { decodeCursor, encodeCursor } from '../../shared/http/cursor.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { ProgrammeClosing, ProgrammeDirectory } from '../catalogue/programme-directory.js';
import { enforceOn } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { holds, holdsSomewhere, INSTITUTION, orgUnit, scopeRoots } from '../identity/policy.js';
import type { SessionMeta } from '../identity/session.service.js';
import { asRef, StaffAuthority, type Ctx } from './authority.js';
import { StaffDirectory } from './directory.js';
import { dayOf, holdSeats, holdStaff, makeOnce, notFound, notifyHolder, placeOf, problem, PROGRAMME_BRIEF, programmeRef, refuse, requireSameRequest, startOf, syncAppointmentGrants, today, UNIT_BRIEF, unitRef, UUID, type ProgrammeBrief } from './staff-support.js';
import { Outbox } from '../../shared/outbox/outbox.js';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { SessionService } from '../identity/session.service.js';

export interface AppointmentRowView {
  id: string;
  office: { id: string; key: string; name: string };
  staff: { id: string; staffNumber: string; name: string };
  unit: { id: string; name: string; code: string | null } | null;
  programme: { id: string; code: string | null; name: string } | null;
  startsOn: string;
  endsOn: string | null;
  acting: boolean;
  coversAppointmentId?: string | null;
  endedAt?: string | null;
  cancelled?: boolean;
  reason?: string;
  version: number;
}

const SELECT = {
  id: true,
  officeId: true,
  staffId: true,
  unitId: true,
  programmeId: true,
  startsOn: true,
  endsOn: true,
  endedAt: true,
  acting: true,
  coversAppointmentId: true,
  cancelledAt: true,
  reason: true,
  version: true,
  office: { select: { id: true, key: true, name: true, scope: true } },
  staff: { select: { id: true, userId: true, staffNumber: true, title: true, firstName: true, surname: true } },
  unit: { select: UNIT_BRIEF },
  programme: { select: PROGRAMME_BRIEF },
} as const;

type Loaded = NonNullable<Awaited<ReturnType<TenantTx['appointment']['findUnique']>>> & {
  office: { id: string; key: string; name: string; scope: 'INSTITUTION' | 'UNIT' };
  staff: { id: string; userId: string; staffNumber: string; title: string | null; firstName: string; surname: string };
  unit: { id: string; name: string; code: string | null; path: string } | null;
  programme: ProgrammeBrief | null;
};

const name = (s: { title: string | null; firstName: string; surname: string }) => [s.title, s.firstName, s.surname].filter(Boolean).join(' ');

@Injectable()
export class AppointmentsService implements OnModuleInit {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly authority: StaffAuthority,
    private readonly directory: StaffDirectory,
    private readonly outbox: Outbox,
    private readonly audit: AuditWriter,
    private readonly programmes: ProgrammeDirectory,
    private readonly closing: ProgrammeClosing,
  ) {}

  /** Spec 0047 Q26: a programme's closing ends its appointments, in the same transaction. */
  onModuleInit(): void {
    this.closing.register('staff', (tx, p) => this.authority.closeProgramme(tx, { tenant: p.tenant, actorId: p.actorId, meta: p.meta, now: p.now }, p.programmeId, p.effectiveOn));
  }

  /** Q21: holders are visible with staff.profile.view over the unit; covers, ended ones and reasons need appointment.manage. */
  async list(
    tenant: TenantContext,
    actor: Actor,
    q: {
      officeId?: string | undefined;
      unitId?: string | undefined;
      programmeId?: string | undefined;
      staffId?: string | undefined;
      current?: 'true' | 'false' | undefined;
      endingWithin?: number | undefined;
      since?: string | undefined;
      withinUnitId?: string | undefined;
      openUnits?: 'true' | 'false' | undefined;
      cursor?: string | undefined;
      limit?: number | undefined;
    },
    now = new Date(),
  ): Promise<{ data: AppointmentRowView[]; page: { nextCursor: string | null; limit: number; hasMore: boolean } }> {
    const limit = q.limit ?? 50;
    const manager = holdsSomewhere(actor, 'staff.appointment.manage');
    const roots = scopeRoots(actor, 'staff.profile.view');
    const t = today(now);
    const after = q.cursor === undefined ? null : decodeCursor(q.cursor);
    if (q.cursor !== undefined && after === null) throw problem(400, 'request.invalid', 'That cursor isn’t one of ours.');
    const current = q.current !== 'false';
    const since = q.since !== undefined && isDay(q.since) ? q.since : null;
    if (q.since !== undefined && since === null) throw problem(400, 'request.invalid', 'That day isn’t one.');
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const rows = await tx.appointment.findMany({
        where: {
          ...(q.officeId && UUID.test(q.officeId) ? { officeId: q.officeId } : {}),
          ...(q.unitId && UUID.test(q.unitId) ? { unitId: q.unitId } : {}),
          ...(q.programmeId && UUID.test(q.programmeId) ? { programmeId: q.programmeId } : {}),
          ...(q.staffId && UUID.test(q.staffId) ? { staffId: q.staffId } : {}),
          ...(q.endingWithin !== undefined ? { endsOn: { gte: calendarDay(t), lte: calendarDay(addDays(t, q.endingWithin)) } } : {}),
          // Q21: an acting cover is for those who make appointments; an acting holder of a vacancy leads the unit.
          ...(manager ? {} : { coversAppointmentId: null }),
          ...(after ? { id: { gt: after } } : {}),
          AND: [
            ...(current || !manager
              ? [{ cancelledAt: null, endedAt: null, startsOn: { lte: calendarDay(t) } }, { OR: [{ endsOn: null }, { endsOn: { gte: calendarDay(t) } }] }]
              : []),
            // The Offices board's window: in force on or after the day, so years of ended terms aren't read to draw months.
            ...(since
              ? [
                  { cancelledAt: null },
                  { OR: [{ endsOn: null }, { endsOn: { gte: calendarDay(since) } }] },
                  { OR: [{ endedAt: null }, { endedAt: { gte: new Date(`${since}T00:00:00.000Z`) } }] },
                ]
              : []),
            // The unit and every unit under it: a unit's path holds its own id and every ancestor's.
            ...(q.withinUnitId && UUID.test(q.withinUnitId) ? [{ unit: { path: { contains: `/${q.withinUnitId.toLowerCase()}/` } } }] : []),
            ...(q.openUnits === 'true' ? [{ OR: [{ unitId: null }, { unit: { state: { not: 'ARCHIVED' as const } } }] }] : []),
          ],
        },
        orderBy: { id: 'asc' },
        take: limit * 4 + 1,
        select: SELECT,
      });
      // Scope: an institution office's holders need an institution grant; a unit office's, one covering the unit;
      // a programme office's, one covering its programme (spec 0047 Q22).
      const visible: (typeof rows)[number][] = [];
      for (const r of rows) {
        if (!(await this.inScope(tx, actor, r as unknown as Loaded, roots))) continue;
        visible.push(r);
        if (visible.length > limit) break;
      }
      const page = visible.slice(0, limit);
      const canManageAll = (r: (typeof rows)[number]) =>
        holds(actor, 'staff.appointment.manage', placeOf(r));
      return {
        data: page.map((r) => this.toRow(r as unknown as Loaded, canManageAll(r))),
        page: { nextCursor: visible.length > limit && page.length > 0 ? encodeCursor(page.at(-1)?.id ?? '') : null, limit, hasMore: visible.length > limit },
      };
    });
  }

  /**
   * PR C: single-holder offices with no substantive holder today, at each active unit in the caller's view scope whose
   * type the office is held at; an institution office once, for those who see the institution. The acting holder of a
   * vacancy (a cover of nobody) leads the unit, so a viewer sees them (Q21). A programme with no coordinator isn't a
   * unit's vacancy: its own page shows it (spec 0047).
   */
  async vacancies(tenant: TenantContext, actor: Actor, now = new Date()) {
    const day = calendarDay(today(now));
    const roots = scopeRoots(actor, 'staff.profile.view');
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const offices = await tx.office.findMany({
        where: { status: 'ACTIVE', singleHolder: true, onProgramme: false },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, key: true, name: true, scope: true, unitTypes: { select: { unitTypeId: true } } },
      });
      const typeIds = [...new Set(offices.flatMap((o) => o.unitTypes.map((u) => u.unitTypeId)))];
      const units =
        typeIds.length === 0
          ? []
          : await tx.orgUnit.findMany({
              where: { state: 'ACTIVE', typeId: { in: typeIds }, ...(roots === 'all' ? {} : { OR: roots.map((id) => ({ path: { contains: `/${id}/` } })) }) },
              orderBy: { name: 'asc' },
              select: UNIT_BRIEF,
            });
      const running = await tx.appointment.findMany({
        where: { officeId: { in: offices.map((o) => o.id) }, cancelledAt: null, endedAt: null, startsOn: { lte: day }, OR: [{ endsOn: null }, { endsOn: { gte: day } }] },
        select: { id: true, officeId: true, unitId: true, acting: true, coversAppointmentId: true, endsOn: true, staff: { select: { id: true, staffNumber: true, title: true, firstName: true, surname: true } } },
      });
      const at = (officeId: string, unitId: string | null) => `${officeId}:${unitId ?? ''}`;
      const held = new Set(running.filter((a) => !a.acting).map((a) => at(a.officeId, a.unitId)));
      const acting = new Map(running.filter((a) => a.acting && a.coversAppointmentId === null).map((a) => [at(a.officeId, a.unitId), a]));
      const data = [];
      for (const o of offices) {
        const places = o.scope === 'INSTITUTION' ? (roots === 'all' ? [null] : []) : units.filter((u) => o.unitTypes.some((t) => t.unitTypeId === u.typeId));
        for (const u of places) {
          const k = at(o.id, u?.id ?? null);
          if (held.has(k)) continue;
          const a = acting.get(k);
          data.push({
            office: { id: o.id, key: o.key, name: o.name },
            unit: u ? unitRef(u) : null,
            acting: a ? { appointmentId: a.id, staff: { id: a.staff.id, staffNumber: a.staff.staffNumber, name: name(a.staff) }, endsOn: a.endsOn === null ? null : dayOf(a.endsOn) } : null,
          });
        }
      }
      return { data };
    });
  }

  private async inScope(tx: TenantTx, actor: Actor, r: Loaded, roots: 'all' | readonly string[]): Promise<boolean> {
    if (roots === 'all') return true;
    if (r.unit || r.programme) return holds(actor, 'staff.profile.view', placeOf(r));
    const units = await this.directory.currentUnits(tx, r.staffId, new Date());
    return holds(actor, 'staff.profile.view', { scope: 'ORG_UNIT', paths: units.map((u) => u.path) });
  }

  async make(
    tenant: TenantContext,
    actor: Actor,
    body: { officeId: string; staffId: string; unitId?: string | null | undefined; programmeId?: string | null | undefined; startsOn: string; endsOn?: string | null | undefined; acting?: boolean | undefined; coversAppointmentId?: string | null | undefined; reason: string },
    creationKey: string,
    meta: SessionMeta,
    now = new Date(),
  ): Promise<{ row: AppointmentRowView; replayed: boolean }> {
    const made = async (tx: TenantTx) => {
      const found = await tx.appointment.findUnique({ where: { tenantId_creationKey: { tenantId: tenant.tenantId, creationKey } }, select: { ...SELECT, appointedById: true } });
      if (!found) return null;
      const id = (v: string | null | undefined) => v?.toLowerCase() ?? null;
      // Its end isn't compared: it may have been ended or extended since.
      requireSameRequest(
        actor,
        found.appointedById,
        found.staffId === id(body.staffId) &&
          found.officeId === id(body.officeId) &&
          found.unitId === id(body.unitId) &&
          found.programmeId === id(body.programmeId) &&
          found.coversAppointmentId === id(body.coversAppointmentId) &&
          found.acting === (body.acting ?? false) &&
          dayOf(found.startsOn) === body.startsOn &&
          found.reason === body.reason,
      );
      const existing = found as unknown as Loaded;
      enforceOn(actor, 'staff.appointment.manage', existing.unit || existing.programme ? placeOf(existing) : INSTITUTION, 'staff.not_found');
      return { row: this.toRow(existing, true), replayed: true };
    };
    try {
      return await makeOnce(
        () =>
          this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
            const before = await made(tx);
            if (before) return before;
            const id = await this.makeWithin(tx, tenant, actor, body, { creationKey, meta, now });
            return { row: this.toRow((await tx.appointment.findUniqueOrThrow({ where: { id }, select: SELECT })) as unknown as Loaded, true), replayed: false };
          }),
        () => this.shards.tx(tenant.shardId, tenant.tenantId, made),
      );
    } catch (err) {
      if (isUnique(err, 'creation_key')) throw problem(409, 'staff.key_reused', 'Idempotency key reused');
      throw err;
    }
  }

  /** Q12: one appointment, in the caller's transaction (the staff import's commit makes them through this too, PR B). */
  async makeWithin(
    tx: TenantTx,
    tenant: { tenantId: string; shortName: string },
    actor: Actor,
    body: { officeId: string; staffId: string; unitId?: string | null | undefined; programmeId?: string | null | undefined; startsOn: string; endsOn?: string | null | undefined; acting?: boolean | undefined; coversAppointmentId?: string | null | undefined; reason: string },
    opts: { creationKey: string | null; meta: SessionMeta | undefined; now: Date; importId?: string },
  ): Promise<string> {
    const { now } = opts;
    if (!UUID.test(body.officeId)) throw notFound('staff.office_not_found');
    const office = await tx.office.findUnique({ where: { id: body.officeId }, select: { id: true, key: true, name: true, scope: true, onProgramme: true, singleHolder: true, status: true, unitTypes: { select: { unitTypeId: true } } } });
    if (!office) throw notFound('staff.office_not_found');
    // The person, and the holder they cover, whose return to service would end the cover.
    const covers = body.coversAppointmentId && UUID.test(body.coversAppointmentId) ? await tx.appointment.findUnique({ where: { id: body.coversAppointmentId }, select: { staffId: true } }) : null;
    await holdStaff(tx, [body.staffId, ...(covers ? [covers.staffId] : [])]);
    const staff = await this.directory.load(tx, body.staffId, now, 'staff.not_found');
    enforceOn(actor, 'staff.appointment.manage', staff.context, 'staff.not_found');
    const unitId = body.unitId ?? null;
    let unit: { id: string; path: string; typeId: string | null; state: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'; name: string } | null = null;
    if (unitId !== null) {
      if (!UUID.test(unitId)) throw notFound('staff.unit_not_found');
      unit = await tx.orgUnit.findUnique({ where: { id: unitId }, select: { id: true, path: true, typeId: true, state: true, name: true } });
      if (!unit) throw notFound('staff.unit_not_found');
      enforceOn(actor, 'staff.appointment.manage', orgUnit(unit), 'staff.unit_not_found');
    }
    const programmeId = body.programmeId ?? null;
    const onProgramme = programmeId === null ? null : await this.programmes.hold(tx, programmeId, 'staff.programme_not_found');
    if (onProgramme) enforceOn(actor, 'staff.appointment.manage', onProgramme.context, 'staff.programme_not_found');
    if (!unit && !onProgramme) enforceOn(actor, 'staff.appointment.manage', INSTITUTION, 'staff.office_not_found');
    const input = { startsOn: body.startsOn, endsOn: body.endsOn ?? null, acting: body.acting ?? false, coversAppointmentId: body.coversAppointmentId ?? null };
    await holdSeats(tx, tenant.tenantId, [{ officeId: office.id, unitId, programmeId }]);
    const others = await tx.appointment.findMany({ where: { officeId: office.id, unitId, programmeId, cancelledAt: null }, select: SELECT });
    let covered: { appointment: ReturnType<typeof asRef>; holderClassAtStart: StatusClass } | null = null;
    if (input.coversAppointmentId !== null) {
      const c = others.find((o) => o.id === input.coversAppointmentId);
      if (c && isDay(input.startsOn)) covered = { appointment: asRef(c), holderClassAtStart: await this.directory.statusClassAt(tx, c.staffId, input.startsOn) };
    }
    const p = appointmentProblem({
      office: { scope: office.scope, onProgramme: office.onProgramme, singleHolder: office.singleHolder, status: office.status, unitTypeIds: office.unitTypes.map((u) => u.unitTypeId) },
      unit: unit === null ? null : { typeId: unit.typeId, state: unit.state },
      programme: onProgramme === null ? null : { status: onProgramme.status },
      staffClass: staff.statusClass,
      self: staff.userId === actor.userId,
      input,
      today: today(now),
      others: others.map(asRef),
      covered,
    });
    if (p) throw refuse(p);
    const created = await tx.appointment.create({
      data: {
        tenantId: tenant.tenantId,
        officeId: office.id,
        staffId: staff.id,
        unitId,
        programmeId,
        startsOn: calendarDay(input.startsOn),
        endsOn: input.endsOn === null ? null : calendarDay(input.endsOn),
        acting: input.acting,
        coversAppointmentId: input.coversAppointmentId,
        reason: body.reason,
        appointedById: actor.userId,
        creationKey: opts.creationKey,
      },
      select: { id: true },
    });
    await tx.appointmentChange.create({ data: { tenantId: tenant.tenantId, appointmentId: created.id, kind: 'MADE', endsOn: input.endsOn === null ? null : calendarDay(input.endsOn), actorId: actor.userId, reason: body.reason } });
    const c: Ctx = { tenant, actorId: actor.userId, meta: opts.meta, now };
    // Q12: a substantive appointment filling a vacancy ends its acting holder the day before.
    if (!input.acting && office.singleHolder) await this.authority.endCovers(tx, c, { kind: 'vacancy_filled', officeId: office.id, unitId, programmeId, startsOn: input.startsOn });
    await syncAppointmentGrants(tx, tenant.tenantId, created.id, startOf(input.startsOn), actor.userId, 'appointment_made', now);
    // A cover takes its days out of the covered appointment's grant (Q13).
    if (input.coversAppointmentId !== null) await syncAppointmentGrants(tx, tenant.tenantId, input.coversAppointmentId, startOf(input.startsOn), actor.userId, 'covered', now);
    await this.audit.write(tx, tenant.tenantId, {
      actorType: 'USER',
      actorId: actor.userId,
      action: 'appointment.made',
      entityType: 'appointment',
      entityId: created.id,
      after: { officeId: office.id, staffId: staff.id, unitId, programmeId, startsOn: input.startsOn, endsOn: input.endsOn, acting: input.acting, coversAppointmentId: input.coversAppointmentId, ...(opts.importId ? { importId: opts.importId } : {}) },
      reason: body.reason,
      ...SessionService.auditMeta(opts.meta),
    });
    const place = unit ?? onProgramme;
    const where = place ? ` (${place.name})` : '';
    await notifyHolder(this.outbox, tx, tenant, staff.userId, `you are appointed ${input.acting ? 'acting ' : ''}${office.name}`, [
      `You have been appointed ${input.acting ? 'acting ' : ''}${office.name}${where} from ${input.startsOn}${input.endsOn ? ` to ${input.endsOn}` : ''}.`,
    ]);
    if (input.coversAppointmentId !== null) {
      const coveredRow = others.find((o) => o.id === input.coversAppointmentId);
      const actingName = name(await tx.staffProfile.findUniqueOrThrow({ where: { id: staff.id }, select: { title: true, firstName: true, surname: true } }));
      if (coveredRow) {
        await notifyHolder(this.outbox, tx, tenant, coveredRow.staff.userId, `someone acts for you as ${office.name}`, [
          `${actingName} acts for you as ${office.name}${where} from ${input.startsOn}. Your appointment grants its role again when you return to service.`,
        ]);
      }
    }
    return created.id;
  }

  async end(tenant: TenantContext, actor: Actor, id: string, body: { lastDay?: string | undefined; now?: true | undefined; reason: string }, meta: SessionMeta, now = new Date()): Promise<AppointmentRowView> {
    return this.change(tenant, actor, id, meta, now, async (tx, a, c) => {
      if (a.cancelledAt !== null || a.endedAt !== null || (a.endsOn !== null && dayOf(a.endsOn) < today(now))) throw problem(422, 'staff.appointment.ended', 'That appointment has already ended.');
      if (body.now) return this.authority.end(tx, c, a.id, { lastDay: today(now), endedAt: now }, body.reason);
      const lastDay = body.lastDay ?? today(now);
      if (!isDay(lastDay)) throw problem(422, 'staff.appointment.date_invalid', 'Give the date as a calendar day.');
      if (lastDay < dayOf(a.startsOn)) throw problem(422, 'staff.appointment.before_start', 'That’s before it starts: cancel it instead.');
      if (a.endsOn !== null && lastDay >= dayOf(a.endsOn)) throw problem(422, 'staff.appointment.not_earlier', 'An early end is before its current end. Extend it instead.');
      return this.authority.end(tx, c, a.id, { lastDay, endedAt: null }, body.reason);
    });
  }

  async extend(tenant: TenantContext, actor: Actor, id: string, body: { endsOn: string | null; reason: string }, meta: SessionMeta, now = new Date()): Promise<AppointmentRowView> {
    return this.change(tenant, actor, id, meta, now, async (tx, a, c, onProgramme) => {
      if (a.cancelledAt !== null || a.endedAt !== null) throw problem(422, 'staff.appointment.ended', 'That appointment has ended.');
      if (a.endsOn === null) throw problem(422, 'staff.appointment.not_later', 'It has no end to extend.');
      const oldEnd = dayOf(a.endsOn);
      if (body.endsOn !== null && (!isDay(body.endsOn))) throw problem(422, 'staff.appointment.date_invalid', 'Give the date as a calendar day.');
      if (body.endsOn !== null && body.endsOn <= oldEnd) throw problem(422, 'staff.appointment.not_later', 'An extension ends after its current end.');
      const office = await tx.office.findUniqueOrThrow({ where: { id: a.officeId }, select: { scope: true, onProgramme: true, singleHolder: true, status: true, unitTypes: { select: { unitTypeId: true } } } });
      const others = (await tx.appointment.findMany({ where: { officeId: a.officeId, unitId: a.unitId, programmeId: a.programmeId, cancelledAt: null, id: { not: a.id } }, select: SELECT })).map(asRef);
      const from = addDays(oldEnd, 1);
      let covered: { appointment: ReturnType<typeof asRef>; holderClassAtStart: StatusClass } | null = null;
      if (a.coversAppointmentId !== null) {
        const cv = await tx.appointment.findUniqueOrThrow({ where: { id: a.coversAppointmentId }, select: SELECT });
        covered = { appointment: asRef(cv), holderClassAtStart: await this.directory.statusClassAt(tx, cv.staffId, from) };
      }
      const staffClass = await this.directory.statusClassAt(tx, a.staffId, today(now));
      const p = appointmentProblem({
        office: { scope: office.scope, onProgramme: office.onProgramme, singleHolder: office.singleHolder, status: office.status, unitTypeIds: office.unitTypes.map((u) => u.unitTypeId) },
        unit: a.unit ? { typeId: a.unit.typeId, state: a.unit.state } : null,
        programme: onProgramme === null ? null : { status: onProgramme.status },
        staffClass,
        self: false,
        input: { startsOn: from, endsOn: body.endsOn, acting: a.acting, coversAppointmentId: a.coversAppointmentId },
        today: today(now),
        others,
        covered,
      });
      // An extension's start may lie more than a year ahead (its term began long ago); that rule is for new ones.
      if (p && p.code !== 'staff.appointment.too_far') throw refuse(p);
      await tx.appointment.update({ where: { id: a.id }, data: { endsOn: body.endsOn === null ? null : calendarDay(body.endsOn), version: { increment: 1 } }, select: { id: true } });
      await tx.appointmentChange.create({ data: { tenantId: c.tenant.tenantId, appointmentId: a.id, kind: 'EXTENDED', endsOn: body.endsOn === null ? null : calendarDay(body.endsOn), actorId: actor.userId, reason: body.reason } });
      await syncAppointmentGrants(tx, c.tenant.tenantId, a.id, startOf(from), actor.userId, 'appointment_extended', now);
      await this.audit.write(tx, c.tenant.tenantId, { actorType: 'USER', actorId: actor.userId, action: 'appointment.extended', entityType: 'appointment', entityId: a.id, before: { endsOn: oldEnd }, after: { endsOn: body.endsOn }, reason: body.reason, ...SessionService.auditMeta(meta) });
      await notifyHolder(this.outbox, tx, c.tenant, a.staff.userId, `your appointment as ${a.office.name} is extended`, [`Your appointment as ${a.office.name} now runs ${body.endsOn ? `to ${body.endsOn}` : 'with no end date'}.`]);
    });
  }

  async cancel(tenant: TenantContext, actor: Actor, id: string, body: { reason: string }, meta: SessionMeta, now = new Date()): Promise<AppointmentRowView> {
    return this.change(tenant, actor, id, meta, now, async (tx, a, c) => {
      if (a.cancelledAt !== null) throw problem(422, 'staff.appointment.cancelled', 'That appointment is already cancelled.');
      await this.authority.cancel(tx, c, a.id, body.reason);
    });
  }

  /**
   * The shared frame of a change to one appointment: loaded, in scope (where it's held, and its holder), never one's own.
   * The holder (and the one they cover), its programme and its seat are held before it, in the order making one takes them.
   */
  private async change(
    tenant: TenantContext,
    actor: Actor,
    id: string,
    meta: SessionMeta,
    now: Date,
    fn: (tx: TenantTx, a: Loaded & { unit: (Loaded['unit'] & { typeId: string | null; state: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED' }) | null }, c: Ctx, onProgramme: { readonly status: ProgrammeStatus } | null) => Promise<void>,
  ): Promise<AppointmentRowView> {
    if (!UUID.test(id)) throw notFound();
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const held = await tx.appointment.findUnique({ where: { id }, select: { officeId: true, unitId: true, programmeId: true, staffId: true, covers: { select: { staffId: true } } } });
      if (held) await holdStaff(tx, [held.staffId, ...(held.covers ? [held.covers.staffId] : [])]);
      const onProgramme = held?.programmeId ? await this.programmes.hold(tx, held.programmeId, 'resource.not_found') : null;
      if (held) await holdSeats(tx, tenant.tenantId, [held]);
      await tx.$queryRaw`SELECT 1 FROM appointment WHERE id = ${id}::uuid FOR UPDATE`;
      const a = await tx.appointment.findUnique({ where: { id }, select: SELECT });
      if (!a) throw notFound();
      const staff = await this.directory.load(tx, a.staffId, now);
      enforceOn(actor, 'staff.appointment.manage', placeOf(a));
      enforceOn(actor, 'staff.appointment.manage', staff.context);
      if (a.staff.userId === actor.userId) throw problem(422, 'staff.appointment.self', 'Nobody ends, extends or cancels their own appointment.');
      await fn(tx, a as never, { tenant, actorId: actor.userId, meta, now }, onProgramme);
      return this.toRow((await tx.appointment.findUniqueOrThrow({ where: { id }, select: SELECT })) as unknown as Loaded, true);
    });
  }

  toRow(a: Loaded, manager: boolean): AppointmentRowView {
    const base: AppointmentRowView = {
      id: a.id,
      office: { id: a.office.id, key: a.office.key, name: a.office.name },
      staff: { id: a.staff.id, staffNumber: a.staff.staffNumber, name: name(a.staff) },
      unit: a.unit ? unitRef(a.unit) : null,
      programme: a.programme ? programmeRef(a.programme) : null,
      startsOn: dayOf(a.startsOn),
      endsOn: a.endsOn === null ? null : dayOf(a.endsOn),
      acting: a.acting,
      version: a.version,
    };
    if (!manager) return base;
    return { ...base, coversAppointmentId: a.coversAppointmentId, endedAt: a.endedAt?.toISOString() ?? null, cancelled: a.cancelledAt !== null, reason: a.reason };
  }
}

function isUnique(err: unknown, column: string): boolean {
  if (typeof err !== 'object' || err === null || (err as { code?: unknown }).code !== 'P2002') return false;
  return JSON.stringify((err as { meta?: unknown }).meta ?? '').includes(column);
}
