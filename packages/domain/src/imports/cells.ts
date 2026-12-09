// Spec 0043 (P2-S2): reading a spreadsheet's cells the way people keep them, as pure functions. The readers (CSV,
// XLSX) give every cell as the text it shows; everything after that (none markers, clean-ups, value maps, the header
// row) happens here, so it's tested once for every file type.

/** One source row: its number in the sheet (1-based, as the person sees it) and its cells as text. */
export interface SourceRow {
  readonly n: number;
  readonly cells: readonly string[];
  /** The columns whose cell is struck through, in a file that can say so (XLSX). */
  readonly struck?: readonly number[];
}

/**
 * Q5: alone in a cell, these mean "nothing here", not a value. Compared after trimming; the dashes are the hyphen, the
 * en dash and the em dash, as typed by hand or by Word's autocorrect.
 */
const NONE_MARKERS: ReadonlySet<string> = new Set(['-', '–', '—', 'n/a', 'na', 'nil', 'none']);

/** A cell as text: trimmed, and null when empty or a none marker. */
export function cellValue(raw: string | undefined): string | null {
  const v = (raw ?? '').trim();
  if (v === '' || NONE_MARKERS.has(v.toLowerCase())) return null;
  return v;
}

/** Whether a cell holds a none marker (explicitly "nothing here"), as opposed to being blank. */
export function isNoneMarker(raw: string | undefined): boolean {
  const v = (raw ?? '').trim();
  return v !== '' && NONE_MARKERS.has(v.toLowerCase());
}

/** Q6: the clean-ups a person may choose for a field. A fixed list, never typed as code. */
export const CLEANUPS = ['collapse_spaces', 'upper_case', 'tidy_code'] as const;
export type Cleanup = (typeof CLEANUPS)[number];

/** Spaces collapsed to one, the ends trimmed (`\s` includes non-breaking spaces). */
export const collapseSpaces = (v: string): string => v.replace(/\s+/g, ' ').trim();

/** A code as offices type it (`csc-101`, `CSC  101`, ` csc.101 `) tidied to letters and digits (`CSC101`). */
export const tidyCode = (v: string): string => v.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Q6: "Faculty of Science (SCI)" → the name and the code in its last brackets. A cell without trailing brackets is
 * all name. Only a bracket of 2 to 12 letters and digits counts as a code: "B.Sc. (Software Engineering)" stays a name.
 */
export function splitNameCode(v: string): { name: string; code: string | null } {
  const m = /^(.*\S)\s*\(\s*([A-Za-z][A-Za-z0-9]{1,11})\s*\)\s*$/.exec(v);
  if (!m?.[1] || !m[2]) return { name: v.trim(), code: null };
  return { name: m[1].trim(), code: m[2].toUpperCase() };
}

/** Applies a field's clean-ups in their fixed order. */
export function applyCleanups(v: string, cleanups: readonly Cleanup[]): string {
  let out = v;
  if (cleanups.includes('collapse_spaces')) out = collapseSpaces(out);
  if (cleanups.includes('upper_case')) out = out.toUpperCase();
  if (cleanups.includes('tidy_code')) out = tidyCode(out);
  return out;
}

/** Q6: a value map, matched ignoring case and spacing; the first match wins. */
export interface ValueMapEntry {
  readonly from: string;
  /** The value meant; null means "nothing here". */
  readonly to: string | null;
}

const key = (v: string) => collapseSpaces(v).toLowerCase();

export function applyValueMap(v: string, map: readonly ValueMapEntry[]): string | null {
  const k = key(v);
  const hit = map.find((e) => key(e.from) === k);
  return hit ? hit.to : v;
}

/** A header as compared with field names and synonyms: lower case, letters and digits only. */
export const headerKey = (v: string): string => v.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Q5: the header row's suggestion: of the first 20 rows, the first where at least two cells match a field name or
 * synonym. Null when none does (the person picks it).
 */
export function suggestHeaderRow(rows: readonly SourceRow[], names: readonly string[]): number | null {
  const wanted = new Set(names.map(headerKey));
  for (const r of rows.slice(0, 20)) {
    const hits = r.cells.filter((c) => wanted.has(headerKey(c))).length;
    if (hits >= 2) return r.n;
  }
  return null;
}

/**
 * Q6: a saved mapping applies to a file whose header row has the same headers, in the same columns. Empty headers at
 * the end don't count (a sheet's used range often runs past its last column). Trimmed as a list, not by a regex over
 * the joined text, which would be slow on a row of many empty cells.
 */
export function headerSignature(headers: readonly string[]): string {
  const keys = headers.map(headerKey);
  let end = keys.length;
  while (end > 0 && keys[end - 1] === '') end--;
  return keys.slice(0, end).join('|');
}
