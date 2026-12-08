// Spec 0044 Q13, Q14, Q16: a staff member's grants, and direct grants. One rule for both paths: dated, scoped by the
// role's own list (Q14; the trigger and the policy hold it too), reasoned, stepped up (the permission's flag), audited,
// never self-granted, and a grant from an appointment changes only through it.
import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import { addDays, directGrantProblem, isDay, NOT_STAFF_ROLES, type UnitKindKey } from '@univarse/domain';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { Outbox } from '../../shared/outbox/outbox.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { enforceOn } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { INSTITUTION, orgUnit } from '../identity/policy.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { StaffDirectory } from './directory.js';
import { holdStaff, notFound, notifyHolder, problem, programmeRef, refuse, startOf, today, UNIT_BRIEF, unitRef, UUID } from './staff-support.js';

const GRANT_SELECT = {
  id: true,
  scopeType: true,
  scopeId: true,
  validFrom: true,
  validTo: true,
  appointmentId: true,
  reason: true,
  revokedAt: true,
  revokedEffectiveAt: true,
  revokeReason: true,
  userId: true,
  role: { select: { id: true, key: true, name: true } },
} as const;

@Injectable()
export class StaffGrantsService {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
    private readonly outbox: Outbox,
    private readonly directory: StaffDirectory,
  ) {}

  /** PR C: the roles staff may hold (never a student's or an applicant's), for the grant form and an office's role. */
  async roleOptions(tenant: TenantContext) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const roles = await tx.role.findMany({ orderBy: { name: 'asc' }, select: { id: true, key: true, name: true, permissions: true, grantableAt: true, directGrant: true } });
      return {
        data: roles
          .filter((r) => !NOT_STAFF_ROLES.has(r.key))
          .map((r) => ({ id: r.id, key: r.key, name: r.name, grantableAt: r.grantableAt, directGrant: r.directGrant, grantsGrants: r.permissions.includes('identity.role.assign') })),
      };
    });
  }

  async list(tenant: TenantContext, actor: Actor, id: string, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const s = await this.directory.load(tx, id, now);
      enforceOn(actor, 'staff.profile.manage', s.context);
      const rows = await tx.roleAssignment.findMany({ where: { userId: s.userId }, orderBy: [{ validFrom: 'desc' }, { id: 'asc' }], take: 1000, select: GRANT_SELECT });
      return { data: await this.toRows(tx, rows) };
    });
  }

  async grant(
    tenant: TenantContext,
    actor: Actor,
    id: string,
    body: { roleId: string; scope: 'INSTITUTION' | 'ORG_UNIT'; unitId?: string | undefined; validFrom?: string | undefined; validTo?: string | null | undefined; reason: string },
    meta: SessionMeta,
    now = new Date(),
  ) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      await holdStaff(tx, [id]);
      const s = await this.directory.load(tx, id, now);
      enforceOn(actor, 'identity.role.assign', s.context);
      if (!UUID.test(body.roleId)) throw notFound('staff.role_not_found');
      const role = await tx.role.findUnique({ where: { id: body.roleId }, select: { id: true, key: true, name: true, permissions: true, grantableAt: true, directGrant: true, grantableUnitKinds: true } });
      if (!role) throw notFound('staff.role_not_found');
      let unit: { id: string; path: string; parentId: string | null; kind: UnitKindKey | null } | null = null;
      if (body.unitId !== undefined) {
        if (!UUID.test(body.unitId)) throw notFound('staff.unit_not_found');
        const u = await tx.orgUnit.findUnique({ where: { id: body.unitId }, select: { id: true, path: true, parentId: true, unitType: { select: { kind: true } } } });
        if (!u) throw notFound('staff.unit_not_found');
        unit = { id: u.id, path: u.path, parentId: u.parentId, kind: u.unitType?.kind ?? null };
      }
      // The grantor holds the power to grant over the target scope, not only over the person (Q14).
      enforceOn(actor, 'identity.role.assign', unit ? orgUnit(unit) : INSTITUTION, 'staff.unit_not_found');
      if (s.statusClass === 'SEPARATED') throw problem(422, 'staff.separated', 'Someone separated from the institution is granted nothing.');
      const p = directGrantProblem({
        role: { key: role.key, grantableAt: role.grantableAt, directGrant: role.directGrant, unitKinds: role.grantableUnitKinds, permissions: role.permissions },
        self: s.userId === actor.userId,
        scope: body.scope,
        unit: unit === null ? null : { id: unit.id, isRoot: unit.parentId === null, kind: unit.kind },
        personUnitIds: s.units.map((u) => u.id),
      });
      if (p) throw refuse(p);
      const t = today(now);
      const fromDay = body.validFrom ?? t;
      const toDay = body.validTo ?? null;
      if (!isDay(fromDay) || (toDay !== null && !isDay(toDay)) || fromDay < t || (toDay !== null && toDay < fromDay)) {
        throw problem(422, 'staff.grant.dates', 'A grant starts today or later, and ends no earlier than it starts.');
      }
      const validFrom = fromDay === t ? now : startOf(fromDay);
      const created = await tx.roleAssignment.create({
        data: {
          tenantId: tenant.tenantId,
          userId: s.userId,
          roleId: role.id,
          scopeType: body.scope,
          scopeId: unit?.id ?? null,
          validFrom,
          validTo: toDay === null ? null : startOf(addDays(toDay, 1)),
          grantedById: actor.userId,
          reason: body.reason,
        },
        select: GRANT_SELECT,
      });
      await this.audit.write(tx, tenant.tenantId, {
        actorType: 'USER',
        actorId: actor.userId,
        action: 'role.granted',
        entityType: 'role_assignment',
        entityId: created.id,
        after: { userId: s.userId, roleId: role.id, role: role.key, scope: body.scope, unitId: unit?.id ?? null, validFrom: fromDay, validTo: toDay },
        reason: body.reason,
        ...SessionService.auditMeta(meta),
      });
      await notifyHolder(this.outbox, tx, tenant, s.userId, `you have been given the ${role.name} role`, [`You have been given the ${role.name} role from ${fromDay}${toDay ? ` to ${toDay}` : ''}.`]);
      const [row] = await this.toRows(tx, [created]);
      if (!row) throw notFound();
      return row;
    });
  }

  async revoke(tenant: TenantContext, actor: Actor, id: string, grantId: string, body: { reason: string }, meta: SessionMeta, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const s = await this.directory.load(tx, id, now);
      enforceOn(actor, 'identity.role.assign', s.context);
      if (!UUID.test(grantId)) throw notFound();
      await tx.$queryRaw`SELECT 1 FROM role_assignment WHERE id = ${grantId}::uuid FOR UPDATE`;
      const g = await tx.roleAssignment.findUnique({ where: { id: grantId }, select: GRANT_SELECT });
      if (!g || g.userId !== s.userId) throw notFound();
      if (g.appointmentId !== null) throw problem(422, 'staff.grant.from_appointment', 'That grant comes with an appointment: change the appointment.');
      if (g.revokedAt !== null) throw problem(409, 'staff.grant.revoked', 'That grant is already revoked.');
      if (s.userId === actor.userId) throw problem(422, 'staff.grant.self', 'Nobody revokes their own grant.');
      const updated = await tx.roleAssignment.update({
        where: { id: g.id },
        data: { revokedAt: now, revokedEffectiveAt: now, revokedById: actor.userId, revokeReason: body.reason },
        select: GRANT_SELECT,
      });
      await this.audit.write(tx, tenant.tenantId, {
        actorType: 'USER',
        actorId: actor.userId,
        action: 'role.revoked',
        entityType: 'role_assignment',
        entityId: g.id,
        after: { userId: s.userId, role: g.role.key },
        reason: body.reason,
        ...SessionService.auditMeta(meta),
      });
      await notifyHolder(this.outbox, tx, tenant, s.userId, `your ${g.role.name} role has ended`, [`Your ${g.role.name} role has been revoked.`]);
      const [row] = await this.toRows(tx, [updated]);
      if (!row) throw notFound();
      return row;
    });
  }

  private async toRows(tx: TenantTx, rows: { id: string; scopeType: string; scopeId: string | null; validFrom: Date; validTo: Date | null; appointmentId: string | null; reason: string | null; revokedAt: Date | null; revokedEffectiveAt: Date | null; revokeReason: string | null; role: { id: string; key: string; name: string } }[]) {
    const unitIds = [...new Set(rows.flatMap((r) => (r.scopeType === 'ORG_UNIT' && r.scopeId ? [r.scopeId] : [])))];
    const units = new Map((await tx.orgUnit.findMany({ where: { id: { in: unitIds } }, select: UNIT_BRIEF })).map((u) => [u.id, u]));
    const programmeIds = [...new Set(rows.flatMap((r) => (r.scopeType === 'PROGRAMME' && r.scopeId ? [r.scopeId] : [])))];
    const programmes = new Map((await tx.programme.findMany({ where: { id: { in: programmeIds } }, select: { id: true, code: true, name: true } })).map((p) => [p.id, p]));
    return rows.map((r) => ({
      id: r.id,
      role: r.role,
      scope: r.scopeType as 'INSTITUTION' | 'ORG_UNIT' | 'PROGRAMME' | 'COHORT' | 'COURSE_OFFERING' | 'HOSTEL',
      unit: (() => {
        const u = r.scopeId === null ? undefined : units.get(r.scopeId);
        return u ? unitRef(u) : null;
      })(),
      programme: (() => {
        const p = r.scopeId === null ? undefined : programmes.get(r.scopeId);
        return p ? programmeRef(p) : null;
      })(),
      validFrom: r.validFrom.toISOString(),
      validTo: r.validTo?.toISOString() ?? null,
      source: r.appointmentId === null ? ('DIRECT' as const) : ('APPOINTMENT' as const),
      appointmentId: r.appointmentId,
      reason: r.reason,
      revokedAt: r.revokedAt?.toISOString() ?? null,
      // An earlier image's revocation took effect when it was recorded (the migration says the same).
      revokedEffectiveAt: (r.revokedEffectiveAt ?? r.revokedAt)?.toISOString() ?? null,
      revokeReason: r.revokeReason,
    }));
  }
}
