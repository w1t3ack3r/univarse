// Spec 0047 Q3, Q4: the institution's academic lists, projected from its profile once, in four groups. Each group is all or
// nothing (one transaction, the caller's) and only into an institution with none of that group, so a second run adds
// nothing and the institution's own edits are never overwritten.
import type { TenantTx } from './tenant.js';

/** What packages/domain's `catalogueProjection` returns. */
export interface ProjectableCatalogue {
  readonly qualifications: readonly {
    readonly key: string;
    readonly abbreviation: string;
    readonly name: string;
    readonly family: string;
    readonly award: string;
    readonly levels: readonly string[];
    readonly regulators: readonly string[];
    readonly offered: boolean;
  }[];
  readonly entryModes: readonly { readonly key: string; readonly name: string; readonly families: readonly string[] }[];
  readonly courseLevels: readonly { readonly key: string; readonly name: string }[];
  readonly courseTags: readonly { readonly key: string; readonly name: string }[];
}

export type CatalogueGroup = 'qualifications' | 'entry_modes' | 'course_levels' | 'course_tags';

/** Writes each group the institution has none of, in `tx` (scoped to `tenantId`). Returns the groups written. */
export async function projectCatalogue(tx: TenantTx, tenantId: string, p: ProjectableCatalogue): Promise<CatalogueGroup[]> {
  const written: CatalogueGroup[] = [];
  if ((await tx.qualification.count()) === 0) {
    for (const [i, q] of p.qualifications.entries()) {
      const row = await tx.qualification.create({
        data: { tenantId, key: q.key, abbreviation: q.abbreviation, name: q.name, family: q.family, award: q.award, regulators: [...q.regulators], offered: q.offered, sortOrder: i },
        select: { id: true },
      });
      await tx.qualificationLevel.createMany({ data: q.levels.map((label, l) => ({ tenantId, qualificationId: row.id, position: l + 1, label })) });
    }
    written.push('qualifications');
  }
  if ((await tx.entryMode.count()) === 0) {
    await tx.entryMode.createMany({ data: p.entryModes.map((m, i) => ({ tenantId, key: m.key, name: m.name, families: [...m.families], sortOrder: i })) });
    written.push('entry_modes');
  }
  if ((await tx.courseLevel.count()) === 0) {
    await tx.courseLevel.createMany({ data: p.courseLevels.map((l, i) => ({ tenantId, key: l.key, name: l.name, sortOrder: i })) });
    written.push('course_levels');
  }
  if ((await tx.courseTag.count()) === 0) {
    await tx.courseTag.createMany({ data: p.courseTags.map((t, i) => ({ tenantId, key: t.key, name: t.name, sortOrder: i })) });
    written.push('course_tags');
  }
  return written;
}
