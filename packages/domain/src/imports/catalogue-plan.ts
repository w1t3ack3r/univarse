// Spec 0047 Q28: what the programme and course importers share. A row's owner comes from one column, or from a second when
// the first is empty; a word that isn't one of the institution's entries holds the commit until the person maps it; a record
// listed twice is one record if its rows agree, and an error on each of them if they don't.
import type { UnitTypeKind } from '../org/tree.js';
import type { SourceRow } from './cells.js';
import { entryByWord, readCell, unitIndex, wordKey, type Cell, type EntryRef, type FieldMapping, type NamedUnit, type PlanNote, type Values } from './plan-support.js';

export type CatalogueRowOutcome = 'create' | 'exists' | 'skipped' | 'error';

export interface CatalogueUnit extends NamedUnit {
  /** Null for the root, which has no type. */
  readonly kind: UnitTypeKind | null;
}

export interface CatalogueUnits {
  readonly units: readonly CatalogueUnit[];
  /** Every code the institution has used, current or not, and its unit (spec 0042). */
  readonly unitCodes: ReadonlyMap<string, string>;
  /** The person may give this unit a programme, or a course. */
  readonly mayManage: (unitId: string) => boolean;
}

export interface CatalogueCounts {
  readonly rows: number;
  readonly create: number;
  readonly exists: number;
  readonly skipped: number;
  readonly errors: number;
}

export const countOutcomes = (rows: readonly { readonly outcome: CatalogueRowOutcome }[]): CatalogueCounts => {
  const n = (o: CatalogueRowOutcome) => rows.filter((r) => r.outcome === o).length;
  return { rows: rows.length, create: n('create'), exists: n('exists'), skipped: n('skipped'), errors: n('error') };
};

export interface Reading {
  readonly row: SourceRow;
  readonly errors: PlanNote[];
}

/** The unit that will own it, from `unit`, or from `unitOtherwise` when that's empty (the pilot's LL.B. belongs to its faculty). */
export function readOwner(
  { row, errors }: Reading,
  layout: { readonly unit: FieldMapping; readonly unitOtherwise?: FieldMapping | undefined },
  index: ReturnType<typeof unitIndex<CatalogueUnit>>,
  values: Pick<Values<'unit' | 'unitOtherwise'>, 'note'>,
): CatalogueUnit | null {
  for (const field of ['unit', 'unitOtherwise'] as const) {
    const c = readCell(row, layout[field]);
    if (c.raw === null) continue;
    if (c.value === null) {
      values.note(field, c.raw, 'mapped', null, null);
      continue;
    }
    const found = index.find(c.value);
    if ('unit' in found) {
      values.note(field, c.raw, c.mapped ? 'mapped' : 'exact', found.unit.name, null);
      return found.unit;
    }
    values.note(field, c.raw, 'unknown', null, null);
    errors.push({ code: `import.catalogue.unit_${found.problem}` });
    return null;
  }
  errors.push({ code: 'import.catalogue.unit_missing' });
  return null;
}

/** The entry a cell means: as written, or through the value map; otherwise noted, with the suggestion if there's one. */
export function readEntry<F extends string, T extends EntryRef>(
  errors: PlanNote[],
  values: Values<F>,
  field: F,
  label: string,
  c: Cell,
  entries: readonly T[],
  find: { readonly titles?: (e: T) => readonly string[]; readonly suggest?: (v: string) => T | null } = {},
): T | null {
  if (c.raw === null) return null;
  if (c.value === null) {
    values.note(field, c.raw, 'mapped', null, null);
    return null;
  }
  const e = entryByWord(entries, c.value, find.titles);
  if (e) {
    values.note(field, c.raw, c.mapped ? 'mapped' : 'exact', e.name, null);
    if (e.status !== 'ACTIVE') errors.push({ code: 'import.catalogue.entry_archived', detail: e.name });
    return e;
  }
  const s = c.mapped ? null : (find.suggest?.(c.value) ?? null);
  values.note(field, c.raw, s ? 'suggested' : 'unknown', null, s?.name ?? null);
  errors.push({ code: 'import.catalogue.value_unmapped', detail: label });
  return null;
}

/** A row with words in this column and nothing in any other mapped one: a heading or a note among the records. */
export const isHeading = (row: SourceRow, main: FieldMapping, others: readonly (FieldMapping | undefined)[]): boolean =>
  readCell(row, main).raw !== null && others.every((f) => f === undefined || f.column === main.column || readCell(row, f).raw === null);

/** The rows of each record, in the file's order: two rows are one record when they share any of its identities. */
export function groupRows<R extends { readonly n: number }>(rows: readonly R[], identities: (r: R) => readonly string[]): R[][] {
  const groupOf = new Map<string, R[]>();
  for (const r of rows) {
    const ids = identities(r);
    const [group = [], ...others] = new Set(ids.flatMap((id) => [groupOf.get(id)].filter((g) => g !== undefined)));
    // A row that names two records so far makes them one (and their rows can't agree).
    for (const x of others.flat()) {
      group.push(x);
      for (const id of identities(x)) groupOf.set(id, group);
    }
    group.push(r);
    for (const id of ids) groupOf.set(id, group);
  }
  return [...new Set(groupOf.values())].map((g) => g.sort((a, b) => a.n - b.n)).sort((a, b) => (a[0]?.n ?? 0) - (b[0]?.n ?? 0));
}

/** Text compared as people read it: spacing and case don't make a difference. */
export const sameText = (a: string | null, b: string | null): boolean => wordKey(a ?? '') === wordKey(b ?? '');
