// Spec 0044 Q17: governance bodies and their members. A body is the institution's; a membership is a staff member, a
// position and dates (and the unit a unit body sits for). Membership grants no role: S5's approvals read it.
import { Injectable } from '@nestjs/common';
import { calendarDay, type TenantTx } from '@univarse/db';
import { addDays, isDay } from '@univarse/domain';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { stale } from '../../shared/http/etag.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import type { Actor } from '../identity/actor.js';
import { holds, INSTITUTION } from '../identity/policy.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { StaffDirectory } from './directory.js';
import { dayOf, holdStaff, makeOnce, notFound, problem, requireSameRequest, today, UNIT_BRIEF, unitRef, UUID } from './staff-support.js';

const BODY = { id: true, key: true, name: true, kind: true, function: true, scope: true, status: true, version: true } as const;
const MEMBER = {
  id: true,
  position: true,
  exOfficio: true,
  startsOn: true,
  endsOn: true,
  endedAt: true,
  staffId: true,
  staff: { select: { id: true, staffNumber: true, title: true, firstName: true, surname: true } },
  unit: { select: UNIT_BRIEF },
} as const;

const keyFrom = (name: string) =>
  (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .replace(/^[^a-z]+/, '') || 'body'
  ).slice(0, 36);

@Injectable()
export class GovernanceService {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
    private readonly directory: StaffDirectory,
  ) {}

  async list(tenant: TenantContext, actor: Actor) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => ({
      data: await tx.governanceBody.findMany({ orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }], select: BODY }),
      canManage: holds(actor, 'governance.body.manage', INSTITUTION),
    }));
  }

  async view(tenant: TenantContext, actor: Actor, id: string, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, (tx) => this.load(tx, actor, id, now));
  }

  /** The body, with its current members whom the caller may see (staff.profile.view over them, Q20). */
  private async load(tx: TenantTx, actor: Actor, id: string, now: Date) {
    if (!UUID.test(id)) throw notFound();
    const body = await tx.governanceBody.findUnique({ where: { id }, select: BODY });
    if (!body) throw notFound();
    const t = calendarDay(today(now));
    const rows = await tx.governanceMembership.findMany({ where: { bodyId: id, endedAt: null, startsOn: { lte: t }, OR: [{ endsOn: null }, { endsOn: { gte: t } }] }, orderBy: [{ position: 'asc' }, { startsOn: 'asc' }], select: MEMBER });
    const members = [];
    for (const m of rows) {
      const s = await this.directory.load(tx, m.staffId, now);
      if (holds(actor, 'staff.profile.view', s.context)) members.push(toMember(m));
    }
    return { ...body, members };
  }

  async create(tenant: TenantContext, actor: Actor, input: { name: string; kind: 'ACADEMIC' | 'ADMINISTRATIVE' | 'ASSEMBLY'; function?: string | null | undefined; scope: 'INSTITUTION' | 'UNIT' }, creationKey: string, meta: SessionMeta, now = new Date()) {
    const made = async (tx: TenantTx) => {
      const found = await tx.governanceBody.findUnique({ where: { tenantId_creationKey: { tenantId: tenant.tenantId, creationKey } }, select: BODY });
      if (!found) return null;
      const by = await tx.auditEvent.findFirst({ where: { entityType: 'governance_body', entityId: found.id, action: 'governance.body.created' }, select: { actorId: true } });
      requireSameRequest(actor, by?.actorId, found.name === input.name && found.kind === input.kind && found.scope === input.scope && found.function === (input.function ?? null));
      return { view: await this.load(tx, actor, found.id, now), replayed: true };
    };
    const make = async (tx: TenantTx) => {
      const before = await made(tx);
      if (before) return before;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`governance:${tenant.tenantId}`}, 0))`;
      const all = await tx.governanceBody.findMany({ select: { key: true, name: true } });
      if (all.some((b) => b.name.toLowerCase() === input.name.toLowerCase())) throw problem(409, 'staff.body.name_taken', 'Another body has that name.');
      const base = keyFrom(input.name);
      let key = base.length >= 2 ? base : `${base}_body`;
      for (let i = 2; all.some((b) => b.key === key); i += 1) key = `${base}_${String(i)}`;
      const created = await tx.governanceBody.create({
        data: { tenantId: tenant.tenantId, key, name: input.name, kind: input.kind, function: input.function ?? null, scope: input.scope, sortOrder: all.length, creationKey },
        select: { id: true },
      });
      await this.audit.write(tx, tenant.tenantId, { actorType: 'USER', actorId: actor.userId, action: 'governance.body.created', entityType: 'governance_body', entityId: created.id, after: { key, kind: input.kind, scope: input.scope }, ...SessionService.auditMeta(meta) });
      return { view: await this.load(tx, actor, created.id, now), replayed: false };
    };
    return makeOnce(
      () => this.shards.tx(tenant.shardId, tenant.tenantId, make),
      () => this.shards.tx(tenant.shardId, tenant.tenantId, made),
    );
  }

  async update(tenant: TenantContext, actor: Actor, id: string, expected: number, input: { name?: string | undefined; status?: 'ACTIVE' | 'ARCHIVED' | undefined }, meta: SessionMeta, now = new Date()) {
    if (!UUID.test(id)) throw notFound();
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`governance:${tenant.tenantId}`}, 0))`;
      const body = await tx.governanceBody.findUnique({ where: { id }, select: BODY });
      if (!body) throw notFound();
      if (body.version !== expected) throw stale();
      if (input.name !== undefined && (await tx.governanceBody.count({ where: { id: { not: id }, name: { equals: input.name, mode: 'insensitive' } } })) > 0) throw problem(409, 'staff.body.name_taken', 'Another body has that name.');
      await tx.governanceBody.update({ where: { id }, data: { ...(input.name === undefined ? {} : { name: input.name }), ...(input.status === undefined ? {} : { status: input.status }), version: { increment: 1 } }, select: { id: true } });
      await this.audit.write(tx, tenant.tenantId, { actorType: 'USER', actorId: actor.userId, action: 'governance.body.changed', entityType: 'governance_body', entityId: id, before: { name: body.name, status: body.status }, after: input, ...SessionService.auditMeta(meta) });
      return this.load(tx, actor, id, now);
    });
  }

  async addMember(
    tenant: TenantContext,
    actor: Actor,
    bodyId: string,
    input: { staffId: string; unitId?: string | null | undefined; position: 'CHAIR' | 'SECRETARY' | 'MEMBER'; exOfficio?: boolean | undefined; startsOn: string; endsOn?: string | null | undefined; reason?: string | undefined },
    creationKey: string,
    meta: SessionMeta,
    now = new Date(),
  ) {
    if (!UUID.test(bodyId)) throw notFound();
    const made = async (tx: TenantTx) => {
      const found = await tx.governanceMembership.findUnique({ where: { tenantId_creationKey: { tenantId: tenant.tenantId, creationKey } }, select: { ...MEMBER, bodyId: true, unitId: true, reason: true, addedById: true } });
      if (!found) return null;
      // Its end isn't compared: it may have ended since.
      requireSameRequest(
        actor,
        found.addedById,
        found.bodyId === bodyId.toLowerCase() &&
          found.staffId === input.staffId.toLowerCase() &&
          found.unitId === (input.unitId?.toLowerCase() ?? null) &&
          found.position === input.position &&
          found.exOfficio === (input.exOfficio ?? false) &&
          dayOf(found.startsOn) === input.startsOn &&
          found.reason === (input.reason ?? null),
      );
      return { row: toMember(found), replayed: true };
    };
    const make = async (tx: TenantTx) => {
      const before = await made(tx);
      if (before) return before;
      const body = await tx.governanceBody.findUnique({ where: { id: bodyId }, select: BODY });
      if (!body) throw notFound();
      if (body.status !== 'ACTIVE') throw problem(422, 'staff.body.archived', 'That body is archived.');
      await holdStaff(tx, [input.staffId]);
      const s = await this.directory.load(tx, input.staffId, now, 'staff.not_found');
      if (s.statusClass === 'SEPARATED') throw problem(422, 'staff.separated', 'Someone separated from the institution can’t be a member.');
      const unitId = input.unitId ?? null;
      if (body.scope === 'UNIT' && unitId === null) throw problem(422, 'staff.body.unit_required', 'Name the unit this board sits for.');
      if (body.scope === 'INSTITUTION' && unitId !== null) throw problem(422, 'staff.body.no_unit', 'This body sits for the institution.');
      if (unitId !== null) {
        if (!UUID.test(unitId)) throw notFound('staff.unit_not_found');
        if (!(await tx.orgUnit.findUnique({ where: { id: unitId }, select: { id: true } }))) throw notFound('staff.unit_not_found');
      }
      const endsOn = input.endsOn ?? null;
      if (!isDay(input.startsOn) || (endsOn !== null && (!isDay(endsOn) || endsOn < input.startsOn))) throw problem(422, 'staff.member.dates', 'Give the dates as calendar days, the end no earlier than the start.');
      const overlapping = await tx.governanceMembership.count({
        where: { bodyId, staffId: s.id, unitId, endedAt: null, OR: [{ endsOn: null }, { endsOn: { gte: calendarDay(input.startsOn) } }], ...(endsOn === null ? {} : { startsOn: { lte: calendarDay(endsOn) } }) },
      });
      if (overlapping > 0) throw problem(422, 'staff.member.already', 'They’re already a member for those dates.');
      const created = await tx.governanceMembership.create({
        data: { tenantId: tenant.tenantId, bodyId, staffId: s.id, unitId, position: input.position, exOfficio: input.exOfficio ?? false, startsOn: calendarDay(input.startsOn), endsOn: endsOn === null ? null : calendarDay(endsOn), reason: input.reason ?? null, addedById: actor.userId, recordedAt: now, creationKey },
        select: MEMBER,
      });
      await this.audit.write(tx, tenant.tenantId, { actorType: 'USER', actorId: actor.userId, action: 'governance.member.added', entityType: 'governance_membership', entityId: created.id, after: { bodyId, staffId: s.id, unitId, position: input.position, startsOn: input.startsOn, endsOn }, reason: input.reason ?? null, ...SessionService.auditMeta(meta) });
      return { row: toMember(created), replayed: false };
    };
    return makeOnce(
      () => this.shards.tx(tenant.shardId, tenant.tenantId, make),
      () => this.shards.tx(tenant.shardId, tenant.tenantId, made),
    );
  }

  async endMember(tenant: TenantContext, actor: Actor, bodyId: string, memberId: string, input: { lastDay?: string | undefined; reason: string }, meta: SessionMeta, now = new Date()) {
    if (!UUID.test(bodyId) || !UUID.test(memberId)) throw notFound();
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM governance_membership WHERE id = ${memberId}::uuid FOR UPDATE`;
      const m = await tx.governanceMembership.findUnique({ where: { id: memberId }, select: { ...MEMBER, bodyId: true } });
      if (!m || m.bodyId !== bodyId) throw notFound();
      if (m.endedAt !== null) throw problem(422, 'staff.member.ended', 'That membership has ended.');
      const lastDay = input.lastDay ?? today(now);
      if (!isDay(lastDay) || lastDay < addDays(dayOf(m.startsOn), -1) || (m.endsOn !== null && lastDay > dayOf(m.endsOn))) {
        throw problem(422, 'staff.member.dates', 'The last day is no earlier than the day before it started, and no later than its end.');
      }
      const updated = await tx.governanceMembership.update({ where: { id: memberId }, data: { endsOn: calendarDay(lastDay), endedAt: now, endedById: actor.userId, endReason: input.reason }, select: MEMBER });
      await this.audit.write(tx, tenant.tenantId, { actorType: 'USER', actorId: actor.userId, action: 'governance.member.ended', entityType: 'governance_membership', entityId: memberId, after: { lastDay }, reason: input.reason, ...SessionService.auditMeta(meta) });
      return toMember(updated);
    });
  }
}

const toMember = (m: { id: string; position: 'CHAIR' | 'SECRETARY' | 'MEMBER'; exOfficio: boolean; startsOn: Date; endsOn: Date | null; staff: { id: string; staffNumber: string; title: string | null; firstName: string; surname: string }; unit: { id: string; name: string; code: string | null } | null }) => ({
  id: m.id,
  staff: { id: m.staff.id, staffNumber: m.staff.staffNumber, name: [m.staff.title, m.staff.firstName, m.staff.surname].filter(Boolean).join(' ') },
  unit: m.unit ? unitRef(m.unit) : null,
  position: m.position,
  exOfficio: m.exOfficio,
  startsOn: dayOf(m.startsOn),
  endsOn: m.endsOn === null ? null : dayOf(m.endsOn),
});
