// Spec 0044 Q2: the institution's staff catalogues, offices and governance bodies, projected from its profile once, in
// five groups. Each group is all or nothing (one transaction, the caller's) and only into an institution with none of
// that group, so a second run adds nothing and the institution's own edits are never overwritten.
import type { TenantTx } from './tenant.js';

/** What packages/domain's `staffProjection` returns: the profile's staff part with the defaults by key applied. */
export interface ProjectableStaff {
  readonly categories: readonly { readonly key: string; readonly name: string }[];
  readonly cadres: readonly {
    readonly key: string;
    readonly name: string;
    readonly category: string;
    readonly ranks: readonly { readonly key: string; readonly name: string; readonly otherTitles: readonly string[] }[];
  }[];
  readonly employmentTypes: readonly { readonly key: string; readonly name: string }[];
  readonly employmentStatuses: readonly { readonly key: string; readonly name: string; readonly statusClass: 'IN_SERVICE' | 'AWAY' | 'SUSPENDED' | 'SEPARATED'; readonly isFinal: boolean }[];
  readonly offices: readonly {
    readonly key: string;
    readonly name: string;
    readonly scope: 'INSTITUTION' | 'UNIT';
    readonly onProgramme: boolean;
    readonly singleHolder: boolean;
    readonly unitTypes: readonly string[];
    readonly role: string | null;
  }[];
  readonly governanceBodies: readonly {
    readonly key: string;
    readonly name: string;
    readonly kind: 'ACADEMIC' | 'ADMINISTRATIVE' | 'ASSEMBLY';
    readonly function: string | null;
    readonly scope: 'INSTITUTION' | 'UNIT';
  }[];
}

/** The groups written, by name; a group the institution already had is left out. */
export type StaffGroup = 'classification' | 'employment_types' | 'employment_statuses' | 'offices' | 'governance_bodies';

/** Writes each group the institution has none of, in `tx` (scoped to `tenantId`). Unit types first (offices link them). */
export async function projectStaff(tx: TenantTx, tenantId: string, p: ProjectableStaff): Promise<StaffGroup[]> {
  const written: StaffGroup[] = [];

  if ((await tx.staffCategory.count()) === 0 && (await tx.staffCadre.count()) === 0) {
    const categories = new Map<string, string>();
    for (const [i, c] of p.categories.entries()) {
      categories.set(c.key, (await tx.staffCategory.create({ data: { tenantId, key: c.key, name: c.name, sortOrder: i }, select: { id: true } })).id);
    }
    for (const [i, c] of p.cadres.entries()) {
      const categoryId = categories.get(c.category);
      if (categoryId === undefined) continue;
      const cadre = await tx.staffCadre.create({ data: { tenantId, categoryId, key: c.key, name: c.name, sortOrder: i }, select: { id: true } });
      if (c.ranks.length > 0) {
        await tx.staffRank.createMany({
          data: c.ranks.map((r, position) => ({ tenantId, cadreId: cadre.id, key: r.key, name: r.name, otherTitles: [...r.otherTitles], position })),
        });
      }
    }
    written.push('classification');
  }

  if ((await tx.employmentType.count()) === 0) {
    await tx.employmentType.createMany({ data: p.employmentTypes.map((t, i) => ({ tenantId, key: t.key, name: t.name, sortOrder: i })) });
    written.push('employment_types');
  }

  if ((await tx.employmentStatus.count()) === 0) {
    await tx.employmentStatus.createMany({
      data: p.employmentStatuses.map((s, i) => ({ tenantId, key: s.key, name: s.name, statusClass: s.statusClass, isFinal: s.isFinal, sortOrder: i })),
    });
    written.push('employment_statuses');
  }

  if ((await tx.office.count()) === 0) {
    const roleKeys = [...new Set(p.offices.flatMap((o) => (o.role === null ? [] : [o.role])))];
    const roles = new Map((await tx.role.findMany({ where: { key: { in: roleKeys } }, select: { id: true, key: true } })).map((r) => [r.key, r.id]));
    const typeKeys = [...new Set(p.offices.flatMap((o) => o.unitTypes))];
    const types = new Map((await tx.unitType.findMany({ where: { key: { in: typeKeys } }, select: { id: true, key: true } })).map((t) => [t.key, t.id]));
    for (const [i, o] of p.offices.entries()) {
      const office = await tx.office.create({
        data: { tenantId, key: o.key, name: o.name, scope: o.scope, onProgramme: o.onProgramme, singleHolder: o.singleHolder, roleId: o.role === null ? null : (roles.get(o.role) ?? null), sortOrder: i },
        select: { id: true },
      });
      const links = o.unitTypes.flatMap((k) => {
        const unitTypeId = types.get(k);
        return unitTypeId === undefined ? [] : [{ tenantId, officeId: office.id, unitTypeId }];
      });
      if (links.length > 0) await tx.officeUnitType.createMany({ data: links });
    }
    written.push('offices');
  }

  if ((await tx.governanceBody.count()) === 0) {
    await tx.governanceBody.createMany({
      data: p.governanceBodies.map((b, i) => ({ tenantId, key: b.key, name: b.name, kind: b.kind, function: b.function, scope: b.scope, sortOrder: i })),
    });
    written.push('governance_bodies');
  }

  return written;
}
