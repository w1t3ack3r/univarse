// Spec 0047 Q11, Q18: what a programme's history and a course's share: comparing two whole states, and naming their ids.

/** Sorts by a key compared as text. */
export const by =
  <T>(key: (t: T) => string) =>
  (a: T, b: T) =>
    key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;

/** Every id a state names still exists (nothing in the catalogue or the tree is deleted): a miss is a fault. */
export function named<T extends { id: string }>(rows: readonly T[]): (id: string) => T {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return (id) => {
    const row = byId.get(id);
    if (!row) throw new Error(`a state names ${id}, which isn't there`);
    return row;
  };
}

/** What differs between two states: the kinds of change, and the changed values before and after for the audit. */
export function differenceBy<S extends object, K>(before: S, after: S, kindOf: Readonly<Record<keyof S, () => K>>) {
  const kinds = new Set<K>();
  const was: Record<string, unknown> = {};
  const now: Record<string, unknown> = {};
  for (const key of Object.keys(kindOf) as (keyof S & string)[]) {
    if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
    kinds.add(kindOf[key]());
    was[key] = before[key];
    now[key] = after[key];
  }
  return { kinds: [...kinds], before: forAudit(was), after: forAudit(now) };
}

/** The redaction blanks any key naming a code (spec 0002 A6), so the audit calls a code the identifier. */
export function forAudit(values: object): Record<string, unknown> {
  const rename = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(rename);
    if (typeof v !== 'object' || v === null) return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k === 'code' ? 'identifier' : k, rename(x)]));
  };
  return rename(values) as Record<string, unknown>;
}
