// Spec 0044 Q6, Q7, Q22: reading a staff member as the rules need them: their current units (and so their policy
// context), and their status class now or as at a day, from the field history.
import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import { valueAsAt, type StatusClass } from '@univarse/domain';
import type { ResourceContext } from '../identity/policy.js';
import { currentUnitWhere, dayOf, notFound, staffContext, today, UNIT_BRIEF, UUID, type UnitBrief } from './staff-support.js';

export interface LoadedStaff {
  readonly id: string;
  readonly userId: string;
  readonly statusClass: StatusClass;
  readonly units: readonly (UnitBrief & { readonly primary: boolean; readonly startsOn: string })[];
  readonly context: ResourceContext;
}

@Injectable()
export class StaffDirectory {
  /** The staff member, with their current units; 404 (`code`) for a malformed or unknown id. Scope is the caller's. */
  async load(tx: TenantTx, id: string, now: Date, code = 'resource.not_found'): Promise<LoadedStaff> {
    if (!UUID.test(id)) throw notFound(code);
    const s = await tx.staffProfile.findUnique({ where: { id }, select: { id: true, userId: true, status: { select: { statusClass: true } } } });
    if (!s) throw notFound(code);
    const units = await this.currentUnits(tx, s.id, now);
    return { id: s.id, userId: s.userId, statusClass: s.status.statusClass, units, context: staffContext(units) };
  }

  /** Q6: the units the person is in today, primary first. */
  async currentUnits(tx: TenantTx, staffId: string, now: Date): Promise<(UnitBrief & { primary: boolean; startsOn: string })[]> {
    const rows = await tx.staffUnit.findMany({
      where: { staffId, ...currentUnitWhere(today(now)) },
      orderBy: [{ isPrimary: 'desc' }, { startsOn: 'asc' }],
      select: { isPrimary: true, startsOn: true, unit: { select: UNIT_BRIEF } },
    });
    return rows.map((r) => ({ ...r.unit, primary: r.isPrimary, startsOn: dayOf(r.startsOn) }));
  }

  /** Q7: the person's status class as at `day`, read from the history (the current status if none is recorded). */
  async statusClassAt(tx: TenantTx, staffId: string, day: string): Promise<StatusClass> {
    const changes = await tx.staffChange.findMany({ where: { staffId, field: 'status' }, select: { after: true, effectiveOn: true, seq: true } });
    const statusId = valueAsAt(
      changes.map((c) => ({ field: 'status' as const, after: c.after, effectiveOn: dayOf(c.effectiveOn), seq: Number(c.seq) })),
      'status',
      day,
    );
    if (typeof statusId === 'string' && UUID.test(statusId)) {
      const s = await tx.employmentStatus.findUnique({ where: { id: statusId }, select: { statusClass: true } });
      if (s) return s.statusClass;
    }
    const p = await tx.staffProfile.findUniqueOrThrow({ where: { id: staffId }, select: { status: { select: { statusClass: true } } } });
    return p.status.statusClass;
  }
}
