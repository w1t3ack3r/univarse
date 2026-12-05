// Spec 0044 Q11, Q12, Q21: appointments. Each write runs in one transaction: the appointment checked against the rules
// (packages/domain), its row and change written, its grant rows and those of any cover it touches brought in line
// (Q13), audited, and its holders told (Q28).
import { Injectable } from '@nestjs/common';
import { calendarDay, type TenantTx } from '@univarse/db';
import { addDays, appointmentProblem, isDay, type StatusClass } from '@univarse/domain';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { decodeCursor, encodeCursor } from '../../shared/http/cursor.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { enforceOn } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { holds, holdsSomewhere, INSTITUTION, orgUnit, scopeRoots } from '../identity/policy.js';
import type { SessionMeta } from '../identity/session.service.js';
import { asRef, StaffAuthority, type Ctx } from './authority.js';
import { StaffDirectory } from './directory.js';
import { dayOf, notFound, notifyHolder, problem, refuse, startOf, syncAppointmentGrants, today, UNIT_BRIEF, unitRef, UUID } from './staff-support.js';
import { Outbox } from '../../shared/outbox/outbox.js';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { SessionService } from '../identity/session.service.js';

export interface AppointmentRowView {
  id: string;
  office: { id: string; key: string; name: string };
  staff: { id: string; staffNumber: string; name: string };
  unit: { id: string; name: string; code: string | null } | null;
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
} as const;

type Loaded = NonNullable<Awaited<ReturnType<TenantTx['appointment']['findUnique']>>> & {
  office: { id: string; key: string; name: string; scope: 'INSTITUTION' | 'UNIT' };
  staff: { id: string; userId: string; staffNumber: string; title: string | null; firstName: string; surname: string };
  unit: { id: string; name: string; code: string | null; path: string } | null;
};

const name = (s: { title: string | null; firstName: string; surname: string }) => [s.title, s.firstName, s.surname].filter(Boolean).join(' ');

@Injectable()
export class AppointmentsService {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly authority: StaffAuthority,
    private readonly directory: StaffDirectory,
    private readonly outbox: Outbox,
    private readonly audit: AuditWriter,
  ) {}

  /** Q21: holders are visible with staff.profile.view over the unit; covers, ended ones and reasons need appointment.manage. */
  async list(
    tenant: TenantContext,
    actor: Actor,
    q: { officeId?: string | undefined; unitId?: string | undefined; staffId?: string | undefined; current?: 'true' | 'false' | undefined; endingWithin?: number | undefined; cursor?: string | undefined; limit?: number | undefined },
    now = new Date(),
  ): Promise<{ data: AppointmentRowView[]; page: { nextCursor: string | null; limit: number; hasMore: boolean } }> {
    const limit = q.limit ?? 50;
    const manager = holdsSomewhere(actor, 'staff.appointment.manage');
    const roots = scopeRoots(actor, 'staff.profile.view');
    const t = today(now);
    const after = q.cursor === undefined ? null : decodeCursor(q.cursor);
    if (q.cursor !== undefined && after === null) throw problem(400, 'request.invalid', 'That cursor isn’t one of ours.');
    const current = q.current !== 'false';
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const rows = await tx.appointment.findMany({
        where: {
          ...(q.officeId && UUID.test(q.officeId) ? { officeId: q.officeId } : {}),
          ...(q.unitId && UUID.test(q.unitId) ? { unitId: q.unitId } : {}),
          ...(q.staffId && UUID.test(q.staffId) ? { staffId: q.staffId } : {}),
          ...(current || !manager
            ? {
                cancelledAt: null,
                endedAt: null,
                startsOn: { lte: calendarDay(t) },
                OR: [{ endsOn: null }, { endsOn: { gte: calendarDay(t) } }],
              }
            : {}),
          ...(q.endingWithin !== undefined ? { endsOn: { gte: calendarDay(t), lte: calendarDay(addDays(t, q.endingWithin)) } } : {}),
          // Q21: an acting cover is for those who make appointments; an acting holder of a vacancy leads the unit.
          ...(manager ? {} : { coversAppointmentId: null }),
          ...(after ? { id: { gt: after } } : {}),
        },
        orderBy: { id: 'asc' },
        take: limit * 4 + 1,
        select: SELECT,
      });
      // Scope: an institution office's holders need an institution grant; a unit office's, one covering the unit.
      const visible: (typeof rows)[number][] = [];
      for (const r of rows) {
        if (!(await this.inScope(tx, actor, r as unknown as Loaded, roots))) continue;
        visible.push(r);
        if (visible.length > limit) break;
      }
      const page = visible.slice(0, limit);
      const canManageAll = (r: (typeof rows)[number]) =>
        holds(actor, 'staff.appointment.manage', r.unit ? orgUnit(r.unit) : INSTITUTION);
      return {
        data: page.map((r) => this.toRow(r as unknown as Loaded, canManageAll(r))),
        page: { nextCursor: visible.length > limit && page.length > 0 ? encodeCursor(page.at(-1)?.id ?? '') : null, limit, hasMore: visible.length > limit },
      };
    });
  }

  /**
   * PR C: single-holder offices with no substantive holder today, at each active unit in the caller's view scope whose
   * type the office is held at; an institution office once, for those who see the institution. The acting holder of a
   * vacancy (a cover of nobody) leads the unit, so a viewer sees them (Q21).
   */
  async vacancies(tenant: TenantContext, actor: Actor, now = new Date()) {
    const day = calendarDay(today(now));
    const roots = scopeRoots(actor, 'staff.profile.view');
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const offices = await tx.office.findMany({
        where: { status: 'ACTIVE', singleHolder: true },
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
    if (r.unit) return holds(actor, 'staff.profile.view', orgUnit(r.unit));
    const units = await this.directory.currentUnits(tx, r.staffId, new Date());
    return holds(actor, 'staff.profile.view', { scope: 'ORG_UNIT', paths: units.map((u) => u.path) });
  }

  async make(
    tenant: TenantContext,
    actor: Actor,
    body: { officeId: string; staffId: string; unitId?: string | null | undefined; startsOn: string; endsOn?: string | null | undefined; acting?: boolean | undefined; coversAppointmentId?: string | null | undefined; reason: string },
    creationKey: string,
    meta: SessionMeta,
    now = new Date(),
  ): Promise<{ row: AppointmentRowView; replayed: boolean }> {
    try {
      return await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
        const existing = await tx.appointment.findUnique({ where: { tenantId_creationKey: { tenantId: tenant.tenantId, creationKey } }, select: SELECT });
        if (existing) {
          if (existing.reason !== body.reason || existing.staffId !== body.staffId) throw problem(409, 'staff.key_reused', 'Idempotency key reused');
          return { row: this.toRow(existing as unknown as Loaded, true), replayed: true };
        }
        const id = await this.makeWithin(tx, tenant, actor, body, { creationKey, meta, now });
        return { row: this.toRow((await tx.appointment.findUniqueOrThrow({ where: { id }, select: SELECT })) as unknown as Loaded, true), replayed: false };
      });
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
    body: { officeId: string; staffId: string; unitId?: string | null | undefined; startsOn: string; endsOn?: string | null | undefined; acting?: boolean | undefined; coversAppointmentId?: string | null | undefined; reason: string },
    opts: { creationKey: string | null; meta: SessionMeta | undefined; now: Date; importId?: string },
  ): Promise<string> {
    const { now } = opts;
    if (!UUID.test(body.officeId)) throw notFound('staff.office_not_found');
    const office = await tx.office.findUnique({ where: { id: body.officeId }, select: { id: true, key: true, name: true, scope: true, singleHolder: true, status: true, unitTypes: { select: { unitTypeId: true } } } });
    if (!office) throw notFound('staff.office_not_found');
    const staff = await this.directory.load(tx, body.staffId, now, 'staff.not_found');
    enforceOn(actor, 'staff.appointment.manage', staff.context, 'staff.not_found');
    const unitId = body.unitId ?? null;
    let unit: { id: string; path: string; typeId: string | null; state: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'; name: string } | null = null;
    if (unitId !== null) {
      if (!UUID.test(unitId)) throw notFound('staff.unit_not_found');
      unit = await tx.orgUnit.findUnique({ where: { id: unitId }, select: { id: true, path: true, typeId: true, state: true, name: true } });
      if (!unit) throw notFound('staff.unit_not_found');
      enforceOn(actor, 'staff.appointment.manage', orgUnit(unit), 'staff.unit_not_found');
    } else {
      enforceOn(actor, 'staff.appointment.manage', INSTITUTION, 'staff.office_not_found');
    }
    const input = { startsOn: body.startsOn, endsOn: body.endsOn ?? null, acting: body.acting ?? false, coversAppointmentId: body.coversAppointmentId ?? null };
    const others = await tx.appointment.findMany({ where: { officeId: office.id, unitId, cancelledAt: null }, select: SELECT });
    let covered: { appointment: ReturnType<typeof asRef>; holderClassAtStart: StatusClass } | null = null;
    if (input.coversAppointmentId !== null) {
      const c = others.find((o) => o.id === input.coversAppointmentId);
      if (c && isDay(input.startsOn)) covered = { appointment: asRef(c), holderClassAtStart: await this.directory.statusClassAt(tx, c.staffId, input.startsOn) };
    }
    const p = appointmentProblem({
      office: { scope: office.scope, singleHolder: office.singleHolder, status: office.status, unitTypeIds: office.unitTypes.map((u) => u.unitTypeId) },
      unit: unit === null ? null : { typeId: unit.typeId, state: unit.state },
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
    if (!input.acting && office.singleHolder) await this.authority.endCovers(tx, c, { kind: 'vacancy_filled', officeId: office.id, unitId, startsOn: input.startsOn });
    await syncAppointmentGrants(tx, tenant.tenantId, created.id, startOf(input.startsOn), actor.userId, 'appointment_made', now);
    // A cover takes its days out of the covered appointment's grant (Q13).
    if (input.coversAppointmentId !== null) await syncAppointmentGrants(tx, tenant.tenantId, input.coversAppointmentId, startOf(input.startsOn), actor.userId, 'covered', now);
    await this.audit.write(tx, tenant.tenantId, {
      actorType: 'USER',
      actorId: actor.userId,
      action: 'appointment.made',
      entityType: 'appointment',
      entityId: created.id,
      after: { officeId: office.id, staffId: staff.id, unitId, startsOn: input.startsOn, endsOn: input.endsOn, acting: input.acting, coversAppointmentId: input.coversAppointmentId, ...(opts.importId ? { importId: opts.importId } : {}) },
      reason: body.reason,
      ...SessionService.auditMeta(opts.meta),
    });
    const where = unit ? ` (${unit.name})` : '';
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
    return this.change(tenant, actor, id, meta, now, async (tx, a, c) => {
      if (a.cancelledAt !== null || a.endedAt !== null) throw problem(422, 'staff.appointment.ended', 'That appointment has ended.');
      if (a.endsOn === null) throw problem(422, 'staff.appointment.not_later', 'It has no end to extend.');
      const oldEnd = dayOf(a.endsOn);
      if (body.endsOn !== null && (!isDay(body.endsOn))) throw problem(422, 'staff.appointment.date_invalid', 'Give the date as a calendar day.');
      if (body.endsOn !== null && body.endsOn <= oldEnd) throw problem(422, 'staff.appointment.not_later', 'An extension ends after its current end.');
      const office = await tx.office.findUniqueOrThrow({ where: { id: a.officeId }, select: { scope: true, singleHolder: true, status: true, unitTypes: { select: { unitTypeId: true } } } });
      const others = (await tx.appointment.findMany({ where: { officeId: a.officeId, unitId: a.unitId, cancelledAt: null, id: { not: a.id } }, select: SELECT })).map(asRef);
      const from = addDays(oldEnd, 1);
      let covered: { appointment: ReturnType<typeof asRef>; holderClassAtStart: StatusClass } | null = null;
      if (a.coversAppointmentId !== null) {
        const cv = await tx.appointment.findUniqueOrThrow({ where: { id: a.coversAppointmentId }, select: SELECT });
        covered = { appointment: asRef(cv), holderClassAtStart: await this.directory.statusClassAt(tx, cv.staffId, from) };
      }
      const staffClass = await this.directory.statusClassAt(tx, a.staffId, today(now));
      const p = appointmentProblem({
        office: { scope: office.scope, singleHolder: office.singleHolder, status: office.status, unitTypeIds: office.unitTypes.map((u) => u.unitTypeId) },
        unit: a.unit ? { typeId: a.unit.typeId, state: a.unit.state } : null,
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

  /** The shared frame of a change to one appointment: loaded, in scope (its unit and its holder), never one's own. */
  private async change(
    tenant: TenantContext,
    actor: Actor,
    id: string,
    meta: SessionMeta,
    now: Date,
    fn: (tx: TenantTx, a: Loaded & { unit: (Loaded['unit'] & { typeId: string | null; state: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED' }) | null }, c: Ctx) => Promise<void>,
  ): Promise<AppointmentRowView> {
    if (!UUID.test(id)) throw notFound();
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM appointment WHERE id = ${id}::uuid FOR UPDATE`;
      const a = await tx.appointment.findUnique({ where: { id }, select: SELECT });
      if (!a) throw notFound();
      const staff = await this.directory.load(tx, a.staffId, now);
      enforceOn(actor, 'staff.appointment.manage', a.unit ? orgUnit(a.unit) : INSTITUTION);
      enforceOn(actor, 'staff.appointment.manage', staff.context);
      if (a.staff.userId === actor.userId) throw problem(422, 'staff.appointment.self', 'Nobody ends, extends or cancels their own appointment.');
      await fn(tx, a as never, { tenant, actorId: actor.userId, meta, now });
      return this.toRow((await tx.appointment.findUniqueOrThrow({ where: { id }, select: SELECT })) as unknown as Loaded, true);
    });
  }

  toRow(a: Loaded, manager: boolean): AppointmentRowView {
    const base: AppointmentRowView = {
      id: a.id,
      office: { id: a.office.id, key: a.office.key, name: a.office.name },
      staff: { id: a.staff.id, staffNumber: a.staff.staffNumber, name: name(a.staff) },
      unit: a.unit ? unitRef(a.unit) : null,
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
