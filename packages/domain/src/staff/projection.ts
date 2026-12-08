// Spec 0044 Q2: what an institution's profile snapshot gives its staff tables, with the defaults by key applied. Pure;
// packages/db writes it (and the migration's SQL does the same for institutions already live).
import type { InstitutionProfile } from '../platform/profiles.js';
import { FINAL_STATUS_KEYS, officeDefaultsFor, PROGRAMME_OFFICE_DEFAULTS, statusClassFor, type StatusClass } from './defaults.js';

export interface StaffProjection {
  readonly categories: readonly { readonly key: string; readonly name: string }[];
  readonly cadres: readonly {
    readonly key: string;
    readonly name: string;
    readonly category: string;
    readonly ranks: readonly { readonly key: string; readonly name: string; readonly otherTitles: readonly string[] }[];
  }[];
  readonly employmentTypes: readonly { readonly key: string; readonly name: string }[];
  readonly employmentStatuses: readonly { readonly key: string; readonly name: string; readonly statusClass: StatusClass; readonly isFinal: boolean }[];
  readonly offices: readonly {
    readonly key: string;
    readonly name: string;
    readonly scope: 'INSTITUTION' | 'UNIT';
    /**
     * Spec 0047 Q26: held on a programme. Its stored scope is UNIT with no unit types, so no existing enum gains a value:
     * an earlier release lists the office and refuses to appoint to it.
     */
    readonly onProgramme: boolean;
    readonly singleHolder: boolean;
    /** Unit type keys; the institution's types of those keys are linked, the rest skipped. */
    readonly unitTypes: readonly string[];
    /** A role key, or null. */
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

export function staffProjection(p: InstitutionProfile): StaffProjection {
  return {
    categories: p.staff.categories.map(({ key, name }) => ({ key, name })),
    cadres: p.staff.cadres.map((c) => ({
      key: c.key,
      name: c.name,
      category: c.category,
      ranks: c.ranks.map((r) => ({ key: r.key, name: r.name, otherTitles: r.alsoTitled ?? [] })),
    })),
    employmentTypes: p.staff.employmentTypes.map(({ key, name }) => ({ key, name })),
    employmentStatuses: p.staff.employmentStatuses.map(({ key, name }) => ({ key, name, statusClass: statusClassFor(key), isFinal: FINAL_STATUS_KEYS.has(key) })),
    offices: p.offices.flatMap((o): StaffProjection['offices'][number][] => {
      if (o.scope === 'programme') {
        const d = PROGRAMME_OFFICE_DEFAULTS[o.key];
        return d ? [{ key: o.key, name: o.name, scope: 'UNIT' as const, onProgramme: true, singleHolder: d.singleHolder, unitTypes: [], role: d.role }] : [];
      }
      const d = officeDefaultsFor(o.key);
      const scope = o.scope === 'unit' ? ('UNIT' as const) : ('INSTITUTION' as const);
      return [{ key: o.key, name: o.name, scope, onProgramme: false, singleHolder: d.singleHolder, unitTypes: scope === 'UNIT' ? d.unitTypes : [], role: d.role }];
    }),
    governanceBodies: p.governanceBodies.map((b) => ({
      key: b.key,
      name: b.name,
      kind: b.kind.toUpperCase() as 'ACADEMIC' | 'ADMINISTRATIVE' | 'ASSEMBLY',
      function: b.function,
      scope: b.scope === 'unit' ? ('UNIT' as const) : ('INSTITUTION' as const),
    })),
  };
}
