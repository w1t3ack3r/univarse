// Spec 0047 Q28: what the programme and course importers share: the units as the plan reads them, a plan's rows and counts as
// the engine wants them, and the template's workbook.
import type { Permission } from '@univarse/contracts';
import type { CatalogueCounts, CatalogueRowOutcome, CatalogueUnits, PlanNote, UnitTypeKind } from '@univarse/domain';
import { holds, orgUnit, scopeRoots } from '../identity/policy.js';
import type { Checked, CheckedRow, ImportContext, RowOutcome } from '../imports/importer.js';
import { XLSX_STYLE, type XlsxCell, type XlsxSheet } from '../imports/xlsx-write.js';

/** The reason an import's records keep in their history. */
export const IMPORT_REASON = 'Recorded from an import';
/** Spec 0044 Q25: the note that means the committer's grants no longer cover a row. */
export const CATALOGUE_AUTHORITY_NOTES: ReadonlySet<string> = new Set(['import.catalogue.out_of_scope']);

const OUTCOME: Readonly<Record<CatalogueRowOutcome, RowOutcome>> = { create: 'CREATE', exists: 'EXISTS', skipped: 'SKIPPED', error: 'ERROR' };

/** Every unit with its kind, every code a unit has used, and whether the person may give a unit one of these records. */
export async function unitsSnapshot({ tx, actor }: ImportContext, permission: Permission): Promise<CatalogueUnits> {
  const units = await tx.orgUnit.findMany({ select: { id: true, name: true, state: true, path: true, unitType: { select: { kind: true } } } });
  const codes = await tx.orgUnitCode.findMany({ select: { code: true, unitId: true } });
  const byId = new Map(units.map((u) => [u.id, u]));
  return {
    units: units.map((u) => ({ id: u.id, name: u.name, state: u.state, kind: u.unitType?.kind ?? null })),
    unitCodes: new Map(codes.map((c) => [c.code, c.unitId])),
    mayManage: (id) => {
      const u = byId.get(id);
      return u !== undefined && holds(actor, permission, orgUnit(u));
    },
  };
}

interface CataloguePlan {
  readonly rows: readonly { readonly n: number; readonly outcome: CatalogueRowOutcome; readonly errors: readonly PlanNote[]; readonly warnings: readonly PlanNote[]; readonly preview: unknown }[];
  readonly counts: CatalogueCounts;
  readonly values: readonly unknown[];
  readonly held: NonNullable<Checked<unknown>['held']>;
}

export const checkedOf = <P extends CataloguePlan>(plan: P): Checked<P> => ({
  rows: plan.rows.map((r): CheckedRow => ({ ...r, outcome: OUTCOME[r.outcome] })),
  counts: { rows: plan.counts.rows, toCreate: plan.counts.create, existing: plan.counts.exists, skipped: plan.counts.skipped, errors: plan.counts.errors },
  plan,
  held: plan.held,
  values: plan.values,
});

/** The active units the person may give these records to, as the template lists them: a code if there's one, otherwise the name. */
export async function unitChoices({ tx, actor }: Omit<ImportContext, 'now'>, permission: Permission, kinds?: readonly UnitTypeKind[]): Promise<string[]> {
  const roots = scopeRoots(actor, permission);
  const units = await tx.orgUnit.findMany({
    where: {
      state: 'ACTIVE',
      parentId: { not: null },
      ...(kinds ? { unitType: { kind: { in: [...kinds] } } } : {}),
      ...(roots === 'all' ? {} : { OR: roots.map((r) => ({ path: { contains: `/${r}/` } })) }),
    },
    orderBy: { path: 'asc' },
    take: 5000,
    select: { code: true, name: true },
  });
  return units.map((u) => u.code ?? u.name);
}

export interface TemplateColumn {
  readonly heading: string;
  readonly width: number;
  /** The institution's entries for it, and what the cell's hint says. */
  readonly choices?: readonly string[];
  readonly prompt?: string;
  /** The cell also takes several entries, typed. */
  readonly orType?: boolean;
}

/** The sheet to fill in, how to, and the institution's lists, which the first sheet's drop-downs read. */
export function templateWorkbook(name: string, maxRows: number, columns: readonly TemplateColumn[], help: readonly string[]): XlsxSheet[] {
  const LISTS = 'Lists';
  const heading = (v: string): XlsxCell => ({ v, s: XLSX_STYLE.heading });
  const lists = columns.flatMap((c, column) => (c.choices && c.choices.length > 0 ? [{ ...c, choices: c.choices, column }] : []));
  const longest = Math.max(0, ...lists.map((l) => l.choices.length));
  return [
    {
      name,
      widths: columns.map((c) => c.width),
      freezeFirstRow: true,
      rows: [columns.map((c) => heading(c.heading))],
      lists: lists.map((l, i) => ({ column: l.column, lastRow: maxRows + 1, source: { sheet: LISTS, column: i, from: 2, to: l.choices.length + 1 }, prompt: l.prompt ?? '', orType: l.orType ?? false })),
    },
    {
      name: 'How to fill this in',
      widths: [110],
      rows: [[{ v: `How to fill in the ${name} sheet`, s: XLSX_STYLE.title }], ...help.map((v) => [{ v, s: XLSX_STYLE.wrap }])],
    },
    {
      name: LISTS,
      widths: lists.map(() => 28),
      freezeFirstRow: true,
      rows: [lists.map((l) => heading(l.heading)), ...Array.from({ length: longest }, (_, i) => lists.map((l) => l.choices[i] ?? ''))],
    },
  ];
}
