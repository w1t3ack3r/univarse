// Spec 0048 Q17: who decides a stage of a curriculum's review. Authority follows spec 0044's offices and governance bodies, so
// the chain needs no list of named people:
//   - an office's stage: whoever holds that office now, substantively or acting, at the programme's owning unit or the
//     nearest unit above it that has a holder. "Holds now" is a grant in force that came from an appointment to that office
//     there, which is exactly how spec 0044 gives an office its authority (covers, absences and ends included);
//   - a governance body's stage: the current chair or secretary of the active body with that function (for a body of a
//     unit, the one at the nearest unit above the owner that has one), who records the body's decision.
// A stage nobody holds waits (Q17: no override).
import { Injectable } from '@nestjs/common';
import { calendarDay, type TenantTx } from '@univarse/db';
import { lagosToday, type ChainHolder } from '@univarse/domain';

export interface StageHolders {
  /** Who may decide it now; empty for a stage nobody holds. */
  readonly userIds: readonly string[];
  /** What to call it: the office's name (and where), or the body's. */
  readonly name: string;
  /** Where it's held: the unit of an office's holders, or the body. Null when nobody holds it. */
  readonly at: { readonly unitId: string | null; readonly unitName: string | null; readonly bodyId: string | null };
}

/** The unit ids on a materialised path (`/root/faculty/department/`), nearest first. */
const upward = (path: string): string[] => path.split('/').filter(Boolean).reverse();

@Injectable()
export class StageHolderDirectory {
  /** The holders of each stage, in order, for a programme owned at `ownerPath`. */
  async resolve(tx: TenantTx, stages: readonly ChainHolder[], ownerPath: string, now: Date): Promise<StageHolders[]> {
    const units = upward(ownerPath);
    return Promise.all(stages.map((s) => (s.kind === 'OFFICE' ? this.office(tx, s.key, units, now) : this.body(tx, s.key, units, now))));
  }

  private async office(tx: TenantTx, key: string, units: readonly string[], now: Date): Promise<StageHolders> {
    // The institution's office by its key (row-level security keeps it to this institution).
    const office = await tx.office.findFirst({ where: { key }, select: { name: true } });
    const name = office?.name ?? key;
    if (units.length === 0) return { userIds: [], name, at: { unitId: null, unitName: null, bodyId: null } };
    const rows = await tx.$queryRaw<{ unit: string; user: string }[]>`
      SELECT a.unit_id::text AS unit, ra.user_id::text AS "user"
      FROM role_assignment ra
      JOIN appointment a ON a.tenant_id = ra.tenant_id AND a.id = ra.appointment_id
      JOIN office o ON o.tenant_id = a.tenant_id AND o.id = a.office_id
      WHERE o.key = ${key} AND a.unit_id = ANY (${[...units]}::uuid[])
        AND ra.revoked_at IS NULL AND ra.valid_from <= ${now} AND (ra.valid_to IS NULL OR ra.valid_to > ${now})`;
    for (const unitId of units) {
      const here = rows.filter((r) => r.unit === unitId);
      if (here.length > 0) {
        const unit = await tx.orgUnit.findUnique({ where: { id: unitId }, select: { name: true } });
        return { userIds: [...new Set(here.map((r) => r.user))], name, at: { unitId, unitName: unit?.name ?? null, bodyId: null } };
      }
    }
    return { userIds: [], name, at: { unitId: null, unitName: null, bodyId: null } };
  }

  private async body(tx: TenantTx, fn: string, units: readonly string[], now: Date): Promise<StageHolders> {
    const bodies = await tx.governanceBody.findMany({ where: { function: fn, status: 'ACTIVE' }, orderBy: { sortOrder: 'asc' }, select: { id: true, name: true, scope: true } });
    const today = calendarDay(lagosToday(now));
    for (const b of bodies) {
      const officers = await tx.governanceMembership.findMany({
        where: { bodyId: b.id, endedAt: null, startsOn: { lte: today }, OR: [{ endsOn: null }, { endsOn: { gte: today } }], position: { in: ['CHAIR', 'SECRETARY'] } },
        select: { unitId: true, staff: { select: { userId: true } } },
      });
      // A body of the institution: its officers. A body of a unit (a Faculty Board): the nearest one above the owner.
      const chosen = b.scope === 'INSTITUTION' ? officers : (units.map((u) => officers.filter((o) => o.unitId === u)).find((x) => x.length > 0) ?? []);
      const userIds = [...new Set(chosen.map((o) => o.staff.userId))];
      if (userIds.length > 0 || bodies.length === 1) return { userIds, name: b.name, at: { unitId: null, unitName: null, bodyId: b.id } };
    }
    return { userIds: [], name: bodies[0]?.name ?? fn, at: { unitId: null, unitName: null, bodyId: bodies[0]?.id ?? null } };
  }
}
