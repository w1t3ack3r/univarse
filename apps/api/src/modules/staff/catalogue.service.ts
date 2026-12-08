// Spec 0044 Q2, Q3, Q5, Q11, Q15: the staff catalogues and the offices, the institution's own. An entry is created
// (If-Match "v0") or edited one at a time; a key never changes, nothing in use is deleted (archived instead), a status's
// class never changes once used (Q5), and an office's role is a grant decision (Q15): setting it needs
// identity.role.assign as well, and changing it brings every current and future holder's grants in line at once (Q13).
import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import { officeRoleProblem } from '@univarse/domain';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { stale } from '../../shared/http/etag.js';
import { Outbox } from '../../shared/outbox/outbox.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import type { Actor } from '../identity/actor.js';
import { holds, INSTITUTION } from '../identity/policy.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { notFound, notifyHolder, problem, refuse, syncAppointmentGrants, today } from './staff-support.js';
import { calendarDay } from '@univarse/db';

export type CatalogueListKey = 'categories' | 'cadres' | 'ranks' | 'grades' | 'employment-types' | 'employment-statuses';
type StatusClass = 'IN_SERVICE' | 'AWAY' | 'SUSPENDED' | 'SEPARATED';

export interface SaveEntry {
  name: string;
  status: 'ACTIVE' | 'ARCHIVED';
  sortOrder?: number | undefined;
  parentKey?: string | undefined;
  otherTitles?: string[] | undefined;
  statusClass?: StatusClass | undefined;
  isFinal?: boolean | undefined;
}

const KEY = /^[a-z][a-z0-9_]{1,39}$/;
const ENTRY = { id: true, key: true, name: true, sortOrder: true, status: true, version: true } as const;

@Injectable()
export class StaffCatalogueService {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
    private readonly outbox: Outbox,
  ) {}

  async catalogues(tenant: TenantContext, actor: Actor) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const order = [{ sortOrder: 'asc' as const }, { key: 'asc' as const }];
      const [categories, cadres, grades, employmentTypes, employmentStatuses] = await Promise.all([
        tx.staffCategory.findMany({ orderBy: order, select: ENTRY }),
        tx.staffCadre.findMany({ orderBy: order, select: { ...ENTRY, categoryId: true, ranks: { orderBy: [{ position: 'asc' }, { key: 'asc' }], select: { id: true, key: true, name: true, position: true, status: true, version: true, otherTitles: true } } } }),
        tx.staffGrade.findMany({ orderBy: order, select: ENTRY }),
        tx.employmentType.findMany({ orderBy: order, select: ENTRY }),
        tx.employmentStatus.findMany({ orderBy: order, select: { ...ENTRY, statusClass: true, isFinal: true } }),
      ]);
      return {
        categories,
        cadres: cadres.map((c) => ({ ...c, ranks: c.ranks.map(({ position, ...r }) => ({ ...r, sortOrder: position })) })),
        grades,
        employmentTypes,
        employmentStatuses,
        canManage: holds(actor, 'staff.catalogue.manage', INSTITUTION),
      };
    });
  }

  async saveEntry(tenant: TenantContext, actor: Actor, list: CatalogueListKey, key: string, expected: number, body: SaveEntry, meta: SessionMeta) {
    if (!KEY.test(key)) throw notFound();
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`staff-catalogue:${tenant.tenantId}`}, 0))`;
      const t = tenant.tenantId;
      const base = { name: body.name, status: body.status } as const;
      let saved: { id: string; key: string; name: string; sortOrder: number; status: 'ACTIVE' | 'ARCHIVED'; version: number; parentId: string | null; otherTitles: string[] | null; statusClass: StatusClass | null; isFinal: boolean | null };
      const plain = (row: { id: string; key: string; name: string; sortOrder: number; status: 'ACTIVE' | 'ARCHIVED'; version: number }) => ({ ...row, parentId: null, otherTitles: null, statusClass: null, isFinal: null });
      switch (list) {
        case 'categories':
        case 'grades':
        case 'employment-types': {
          const model = (list === 'categories' ? tx.staffCategory : list === 'grades' ? tx.staffGrade : tx.employmentType) as unknown as SimpleModel;
          const existing = await model.findUnique({ where: { tenantId_key: { tenantId: t, key } }, select: ENTRY });
          if ((existing?.version ?? 0) !== expected) throw stale();
          const row = existing
            ? await model.update({ where: { id: existing.id }, data: { ...base, ...(body.sortOrder === undefined ? {} : { sortOrder: body.sortOrder }), version: { increment: 1 } }, select: ENTRY })
            : await model.create({ data: { tenantId: t, key, ...base, sortOrder: body.sortOrder ?? (await model.count()) }, select: ENTRY });
          saved = plain(row);
          break;
        }
        case 'cadres': {
          const existing = await tx.staffCadre.findUnique({ where: { tenantId_key: { tenantId: t, key } }, select: { ...ENTRY, categoryId: true, category: { select: { key: true } } } });
          if ((existing?.version ?? 0) !== expected) throw stale();
          if (existing && body.parentKey !== undefined && body.parentKey !== existing.category.key) throw problem(422, 'staff.catalogue.parent_fixed', 'A cadre stays in its category.');
          if (!existing && body.parentKey === undefined) throw problem(422, 'staff.catalogue.parent_required', 'Name the cadre’s category.');
          const category = existing || body.parentKey === undefined ? null : await tx.staffCategory.findUnique({ where: { tenantId_key: { tenantId: t, key: body.parentKey } }, select: { id: true } });
          if (!existing && !category) throw notFound('staff.catalogue_parent_not_found');
          const row = existing
            ? await tx.staffCadre.update({ where: { id: existing.id }, data: { ...base, ...(body.sortOrder === undefined ? {} : { sortOrder: body.sortOrder }), version: { increment: 1 } }, select: { ...ENTRY, categoryId: true } })
            : await tx.staffCadre.create({ data: { tenantId: t, key, ...base, categoryId: category?.id ?? '', sortOrder: body.sortOrder ?? (await tx.staffCadre.count()) }, select: { ...ENTRY, categoryId: true } });
          saved = { ...plain(row), parentId: row.categoryId };
          break;
        }
        case 'ranks': {
          if (body.parentKey === undefined) throw problem(422, 'staff.catalogue.parent_required', 'Name the rank’s cadre.');
          const cadre = await tx.staffCadre.findUnique({ where: { tenantId_key: { tenantId: t, key: body.parentKey } }, select: { id: true } });
          if (!cadre) throw notFound('staff.catalogue_parent_not_found');
          const select = { id: true, key: true, name: true, position: true, status: true, version: true, otherTitles: true, cadreId: true } as const;
          const existing = await tx.staffRank.findUnique({ where: { tenantId_cadreId_key: { tenantId: t, cadreId: cadre.id, key } }, select });
          if ((existing?.version ?? 0) !== expected) throw stale();
          const titles = body.otherTitles === undefined ? {} : { otherTitles: body.otherTitles };
          const row = existing
            ? await tx.staffRank.update({ where: { id: existing.id }, data: { ...base, ...titles, ...(body.sortOrder === undefined ? {} : { position: body.sortOrder }), version: { increment: 1 } }, select })
            : await tx.staffRank.create({ data: { tenantId: t, key, ...base, ...titles, cadreId: cadre.id, position: body.sortOrder ?? (await tx.staffRank.count({ where: { cadreId: cadre.id } })) }, select });
          saved = { id: row.id, key: row.key, name: row.name, sortOrder: row.position, status: row.status, version: row.version, parentId: row.cadreId, otherTitles: row.otherTitles, statusClass: null, isFinal: null };
          break;
        }
        case 'employment-statuses': {
          const select = { ...ENTRY, statusClass: true, isFinal: true } as const;
          const existing = await tx.employmentStatus.findUnique({ where: { tenantId_key: { tenantId: t, key } }, select });
          if ((existing?.version ?? 0) !== expected) throw stale();
          if (!existing && body.statusClass === undefined) throw problem(422, 'staff.catalogue.class_required', 'Choose what the status does: in service, away, suspended or separated.');
          if (existing && body.statusClass !== undefined && body.statusClass !== existing.statusClass && (await this.statusUsed(tx, existing.id))) {
            throw problem(422, 'staff.catalogue.class_used', 'A status’s class can’t change once anyone has held it.');
          }
          const extra = { ...(body.statusClass === undefined ? {} : { statusClass: body.statusClass }), ...(body.isFinal === undefined ? {} : { isFinal: body.isFinal }) };
          const row = existing
            ? await tx.employmentStatus.update({ where: { id: existing.id }, data: { ...base, ...extra, ...(body.sortOrder === undefined ? {} : { sortOrder: body.sortOrder }), version: { increment: 1 } }, select })
            : await tx.employmentStatus.create({ data: { tenantId: t, key, ...base, statusClass: body.statusClass ?? 'IN_SERVICE', isFinal: body.isFinal ?? false, sortOrder: body.sortOrder ?? (await tx.employmentStatus.count()) }, select });
          saved = { ...plain(row), statusClass: row.statusClass, isFinal: row.isFinal };
          break;
        }
      }
      await this.audit.write(tx, t, {
        actorType: 'USER',
        actorId: actor.userId,
        action: 'staff.catalogue.saved',
        entityType: list,
        entityId: saved.id,
        after: { key, name: saved.name, status: saved.status, statusClass: saved.statusClass, created: expected === 0 },
        ...SessionService.auditMeta(meta),
      });
      return saved;
    });
  }

  private async statusUsed(tx: TenantTx, id: string): Promise<boolean> {
    return (await tx.staffProfile.count({ where: { statusId: id } })) > 0 || (await tx.staffChange.count({ where: { field: 'status', OR: [{ after: id }, { before: id }] } })) > 0;
  }

  // ─── Offices

  async offices(tenant: TenantContext, actor: Actor) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const rows = await tx.office.findMany({ orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }], select: OFFICE_SELECT });
      return { data: rows.map(toOffice), canManage: holds(actor, 'staff.catalogue.manage', INSTITUTION) };
    });
  }

  async saveOffice(
    tenant: TenantContext,
    actor: Actor,
    key: string,
    expected: number,
    body: { name: string; scope: 'INSTITUTION' | 'UNIT'; singleHolder: boolean; unitTypes: string[]; roleKey: string | null; status: 'ACTIVE' | 'ARCHIVED'; sortOrder?: number | undefined; reason?: string | undefined },
    meta: SessionMeta,
    now = new Date(),
  ) {
    if (!KEY.test(key)) throw notFound();
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`offices:${tenant.tenantId}`}, 0))`;
      const existing = await tx.office.findUnique({ where: { tenantId_key: { tenantId: tenant.tenantId, key } }, select: OFFICE_SELECT });
      if ((existing?.version ?? 0) !== expected) throw stale();
      if (existing && existing.scope !== body.scope) throw problem(422, 'staff.office.scope_fixed', 'An office’s scope can’t change once it’s made.');
      // Spec 0047 Q26: where a programme office is held comes with it, and never from a request.
      const onProgramme = existing?.onProgramme ?? false;
      const unitTypes = await tx.unitType.findMany({ where: { key: { in: body.unitTypes } }, select: { id: true, key: true } });
      if (onProgramme && body.unitTypes.length > 0) throw problem(422, 'staff.office.unknown_unit_type', 'An office held on a programme is held in no unit.');
      if (unitTypes.length !== new Set(body.unitTypes).size || (body.scope === 'INSTITUTION' && body.unitTypes.length > 0)) {
        throw problem(422, 'staff.office.unknown_unit_type', body.scope === 'INSTITUTION' ? 'An institution office is held in no unit.' : 'One of those unit types doesn’t exist.');
      }
      const oldRole = existing?.role?.key ?? null;
      const roleChanges = body.roleKey !== oldRole;
      let role: { id: string; key: string } | null = null;
      if (body.roleKey !== null) {
        const r = await tx.role.findUnique({ where: { tenantId_key: { tenantId: tenant.tenantId, key: body.roleKey } }, select: { id: true, key: true, permissions: true, grantableAt: true, directGrant: true, grantableUnitKinds: true } });
        if (!r) throw notFound('staff.role_not_found');
        const p = officeRoleProblem(onProgramme ? 'PROGRAMME' : body.scope, { key: r.key, grantableAt: r.grantableAt, directGrant: r.directGrant, unitKinds: r.grantableUnitKinds, permissions: r.permissions });
        if (p) throw refuse(p);
        role = r;
      }
      if (roleChanges) {
        // Q15: which role an office grants is a grant decision.
        if (!holds(actor, 'identity.role.assign', INSTITUTION)) throw problem(403, 'staff.office.role_needs_grant', 'Changing an office’s role needs the permission to grant roles.');
        if (existing && body.reason === undefined) throw problem(422, 'staff.office.reason_required', 'Give a reason for changing the office’s role.');
      }
      const t = calendarDay(today(now));
      if (existing && body.singleHolder && !existing.singleHolder) {
        const live = await tx.appointment.groupBy({ by: ['unitId', 'programmeId'], where: { officeId: existing.id, acting: false, cancelledAt: null, endedAt: null, OR: [{ endsOn: null }, { endsOn: { gte: t } }] }, _count: { _all: true } });
        if (live.some((g) => g._count._all > 1)) throw problem(422, 'staff.office.held', 'More than one person holds it somewhere: end the extra appointments first.');
      }
      const data = { name: body.name, singleHolder: body.singleHolder, roleId: role?.id ?? null, status: body.status, ...(body.sortOrder === undefined ? {} : { sortOrder: body.sortOrder }) };
      const office = existing
        ? await tx.office.update({ where: { id: existing.id }, data: { ...data, version: { increment: 1 } }, select: { id: true } })
        : await tx.office.create({ data: { tenantId: tenant.tenantId, key, scope: body.scope, ...data, sortOrder: body.sortOrder ?? (await tx.office.count()) }, select: { id: true } });
      await tx.officeUnitType.deleteMany({ where: { officeId: office.id, unitTypeId: { notIn: unitTypes.map((u) => u.id) } } });
      await tx.officeUnitType.createMany({ data: unitTypes.map((u) => ({ tenantId: tenant.tenantId, officeId: office.id, unitTypeId: u.id })), skipDuplicates: true });
      let holdersAffected = 0;
      if (existing && roleChanges) {
        // Q13: past appointments keep their grants; a current one's old grant ends now and its new one starts now; a
        // future one's are replaced from its start.
        const appointments = await tx.appointment.findMany({ where: { officeId: existing.id, cancelledAt: null, endedAt: null, OR: [{ endsOn: null }, { endsOn: { gte: t } }] }, select: { id: true, staff: { select: { userId: true } } } });
        const people = new Set<string>();
        for (const a of appointments) {
          await syncAppointmentGrants(tx, tenant.tenantId, a.id, now, actor.userId, 'office_role_changed', now);
          people.add(a.staff.userId);
        }
        holdersAffected = people.size;
        for (const userId of people) {
          await notifyHolder(this.outbox, tx, tenant, userId, `what your office as ${body.name} gives has changed`, [
            body.roleKey === null ? `From now, your office as ${body.name} gives no role.` : `From now, your office as ${body.name} gives the role ${body.roleKey}.`,
          ]);
        }
      }
      await this.audit.write(tx, tenant.tenantId, {
        actorType: 'USER',
        actorId: actor.userId,
        action: 'office.saved',
        entityType: 'office',
        entityId: office.id,
        before: existing ? { role: oldRole, singleHolder: existing.singleHolder, status: existing.status } : null,
        after: { key, role: body.roleKey, singleHolder: body.singleHolder, status: body.status, unitTypes: body.unitTypes, holdersAffected },
        reason: body.reason ?? null,
        ...SessionService.auditMeta(meta),
      });
      const saved = await tx.office.findUniqueOrThrow({ where: { id: office.id }, select: OFFICE_SELECT });
      return { ...toOffice(saved), holdersAffected };
    });
  }
}

/** The catalogues that hold only a key, a name and an order: one shape, three tables. */
interface SimpleModel {
  findUnique(args: unknown): Promise<{ id: string; key: string; name: string; sortOrder: number; status: 'ACTIVE' | 'ARCHIVED'; version: number } | null>;
  update(args: unknown): Promise<{ id: string; key: string; name: string; sortOrder: number; status: 'ACTIVE' | 'ARCHIVED'; version: number }>;
  create(args: unknown): Promise<{ id: string; key: string; name: string; sortOrder: number; status: 'ACTIVE' | 'ARCHIVED'; version: number }>;
  count(args?: unknown): Promise<number>;
}

const OFFICE_SELECT = {
  id: true,
  key: true,
  name: true,
  scope: true,
  onProgramme: true,
  singleHolder: true,
  sortOrder: true,
  status: true,
  version: true,
  role: { select: { id: true, key: true, name: true } },
  unitTypes: { select: { unitType: { select: { key: true } } } },
} as const;

const toOffice = (o: { id: string; key: string; name: string; scope: 'INSTITUTION' | 'UNIT'; onProgramme: boolean; singleHolder: boolean; sortOrder: number; status: 'ACTIVE' | 'ARCHIVED'; version: number; role: { id: string; key: string; name: string } | null; unitTypes: { unitType: { key: string } }[] }) => ({
  id: o.id,
  key: o.key,
  name: o.name,
  scope: o.scope,
  onProgramme: o.onProgramme,
  singleHolder: o.singleHolder,
  role: o.role,
  unitTypes: o.unitTypes.map((u) => u.unitType.key).sort(),
  sortOrder: o.sortOrder,
  status: o.status,
  version: o.version,
});
