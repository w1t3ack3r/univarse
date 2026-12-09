// What the importers' plans share (specs 0044 and 0047): reading a mapped cell, the bridge's list of distinct values, and
// finding an entry of the institution's lists, or a unit, from the words a file uses. A suggestion is made only when the
// meaning is certain, and the person accepts it: nothing here guesses.
import { applyCleanups, applyValueMap, cellValue, collapseSpaces, isNoneMarker, tidyCode, type Cleanup, type SourceRow, type ValueMapEntry } from './cells.js';

export interface FieldMapping {
  readonly column: number;
  readonly cleanups?: readonly Cleanup[];
  readonly values?: readonly ValueMapEntry[];
}

export interface PlanNote {
  readonly code: string;
  /** What the person needs to read it (a field's label, the proposed split). Data, never logged. */
  readonly detail?: string;
}

/** A value as it's compared: spacing and case don't count. */
export const wordKey = (v: string) => collapseSpaces(v).toLowerCase();
/** Letters and digits only, so `B.Sc.`, `BSc` and `B.SC` are one. */
export const compactKey = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** A value as a key: runs of other characters become one `_`, so at most one is left at each end, and it's dropped. */
const keyAsKey = (v: string) => {
  const k = wordKey(v).replace(/[^a-z0-9]+/g, '_');
  return k.slice(k.startsWith('_') ? 1 : 0, k.endsWith('_') ? -1 : undefined);
};

// ─── Cells

export interface Cell {
  /** The value after the clean-ups and the value map; null when blank or emptied. */
  readonly value: string | null;
  /** The value before the value map (what the person maps), or null when blank. */
  readonly raw: string | null;
  /** A value map entry matched it. */
  readonly mapped: boolean;
}

export function readCell(row: SourceRow, f: FieldMapping | undefined): Cell {
  if (!f) return { value: null, raw: null, mapped: false };
  const c = row.cells[f.column];
  if (isNoneMarker(c)) return { value: null, raw: null, mapped: false };
  const v = cellValue(c);
  if (v === null) return { value: null, raw: null, mapped: false };
  const cleaned = applyCleanups(v, f.cleanups ?? ['collapse_spaces']);
  return { raw: cleaned, ...throughMap(cleaned, f.values ?? []) };
}

const throughMap = (v: string, map: readonly ValueMapEntry[]) => ({ value: applyValueMap(v, map), mapped: map.some((e) => wordKey(e.from) === wordKey(v)) });

/**
 * A cell that may list several values, each its own in the value map. A map's entry for the whole cell wins, and so does a
 * cell that is one value as it stands.
 */
export function splitCell(c: Cell, f: FieldMapping | undefined, separators: RegExp, isOne: (v: string) => boolean): Cell[] {
  if (c.raw === null) return [];
  if (c.mapped || isOne(c.raw)) return [c];
  return c.raw
    .split(separators)
    .map((x) => x.trim())
    .filter(Boolean)
    .map((raw) => ({ raw, ...throughMap(raw, f?.values ?? []) }));
}

// ─── The bridge's values (spec 0044 Q23)

export type ValueStatus = 'exact' | 'mapped' | 'suggested' | 'unknown';
export interface ValueRow<F extends string = string> {
  readonly field: F;
  readonly value: string;
  readonly rows: number;
  readonly status: ValueStatus;
  readonly to: string | null;
  readonly suggestion: string | null;
}

/** Each distinct value of the mapped list fields, with its rows and what it resolves to. */
export class Values<F extends string> {
  private readonly seen = new Map<string, { field: F; value: string; rows: number; status: ValueStatus; to: string | null; suggestion: string | null }>();

  note(field: F, value: string, status: ValueStatus, to: string | null, suggestion: string | null): void {
    const k = `${field}\u0000${wordKey(value)}`;
    const v = this.seen.get(k);
    if (v) v.rows++;
    else this.seen.set(k, { field, value, rows: 1, status, to, suggestion });
  }

  rows(): ValueRow<F>[] {
    return [...this.seen.values()].sort((a, b) => a.field.localeCompare(b.field) || a.value.localeCompare(b.value));
  }
}

/** The distinct values the person has still to map or accept: they hold the commit. */
export const valuesHeld = (rows: readonly ValueRow[]): number => rows.filter((v) => v.status === 'suggested' || v.status === 'unknown').length;

// ─── The institution's lists

export interface EntryRef {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly status: 'ACTIVE' | 'ARCHIVED';
}

/** The entry a word is, as written: its name, its key, or another of its titles. */
export function entryByWord<T extends EntryRef>(entries: readonly T[], word: string, otherTitles?: (e: T) => readonly string[]): T | null {
  const k = wordKey(word);
  const kk = keyAsKey(word);
  return entries.find((e) => wordKey(e.name) === k || e.key === kk || (otherTitles?.(e) ?? []).some((t) => wordKey(t) === k)) ?? null;
}

/** The only one of them, or null: more than one candidate is no suggestion. */
export const onlyOne = <T>(candidates: readonly T[]): T | null => (candidates.length === 1 ? (candidates[0] ?? null) : null);

const ROMAN: Readonly<Record<string, string>> = { '1': 'i', '2': 'ii', '3': 'iii', '4': 'iv', '5': 'v' };
const tokens = (v: string) =>
  v
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => ROMAN[t] ?? t);
const isNumeral = (t: string) => /^[ivx]+$/.test(t);

/** `t` abbreviates `w`: the same first letter, its letters in order within `w` (Prof → Professor, Snr → Senior). */
function abbreviates(t: string, w: string): boolean {
  if (t === w) return true;
  if (isNumeral(t) || isNumeral(w) || t.length < 2 || t[0] !== w[0]) return false;
  let j = 0;
  for (const ch of w) if (ch === t[j]) j++;
  return j === t.length;
}

/** Whether `value` is an abbreviation of `title`: word by word, or its initials (SL → Senior Lecturer). */
export function abbreviationOf(value: string, title: string): boolean {
  const v = tokens(value);
  const w = tokens(title);
  if (v.length === 1 && w.length >= 2 && v[0] === w.map((x) => x[0]).join('') && /^[a-z]+$/.test(v[0])) return true;
  return v.length === w.length && v.every((t, i) => abbreviates(t, w[i] ?? ''));
}

// ─── Units

export interface NamedUnit {
  readonly id: string;
  readonly name: string;
  readonly state: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
}

/** Units by code (every code ever used, spec 0042), or by name when only one that isn't archived has it. */
export function unitIndex<U extends NamedUnit>(units: readonly U[], codes: ReadonlyMap<string, string>) {
  const byId = new Map(units.map((u) => [u.id, u]));
  const byName = new Map<string, U[]>();
  for (const u of units) {
    if (u.state === 'ARCHIVED') continue;
    const k = wordKey(u.name);
    byName.set(k, [...(byName.get(k) ?? []), u]);
  }
  return {
    byId,
    find(word: string): { readonly unit: U } | { readonly problem: 'unknown' | 'ambiguous' } {
      const coded = byId.get(codes.get(tidyCode(word)) ?? '');
      if (coded) return { unit: coded };
      const named = byName.get(wordKey(word)) ?? [];
      if (named.length === 1 && named[0]) return { unit: named[0] };
      return { problem: named.length > 1 ? 'ambiguous' : 'unknown' };
    },
  };
}
