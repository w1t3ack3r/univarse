// Spec 0044 Q23, Q24 (P2-S3): the staff importer's plan, as a pure function. Given the file's rows, the person's
// mapping and the institution as it is (its units, catalogues, offices, staff numbers, emails and appointments), it
// decides each row's outcome and the people to create, one group of rows per person. It never changes anyone already
// there: a staff number UniVarse knows is "already there", whatever differs a warning (spec 0043 Q9's rule).
//
// What it proposes is only what can't be wrong (the owner's review): a rank's other title or an abbreviation of that same
// rank, a name split by a comma or by the part in capitals. Anything else (an employment term, a unit's other name, a
// name split by guess) is the person's to map or confirm, and holds the commit until they do.
import {
  applyCleanups,
  applyValueMap,
  cellValue,
  collapseSpaces,
  isNoneMarker,
  tidyCode,
  type Cleanup,
  type SourceRow,
  type ValueMapEntry,
} from './cells.js';
import {
  appointmentProblem,
  isDay,
  type AppointmentRef,
  type OfficeRef,
} from '../staff/authority.js';
import type { StatusClass } from '../staff/defaults.js';
import { normaliseStaffNumber, SUGGESTED_TITLES, staffNumberProblem } from '../staff/profile.js';

export interface StaffFieldMap {
  readonly column: number;
  readonly cleanups?: readonly Cleanup[];
  readonly values?: readonly ValueMapEntry[];
}

export interface StaffLayout {
  readonly kind: 'staff';
  readonly staffNumber: StaffFieldMap;
  readonly title?: StaffFieldMap;
  readonly surname?: StaffFieldMap;
  readonly firstName?: StaffFieldMap;
  readonly otherNames?: StaffFieldMap;
  readonly fullName?: StaffFieldMap;
  readonly email?: StaffFieldMap;
  readonly phone?: StaffFieldMap;
  readonly unit: StaffFieldMap;
  readonly category?: StaffFieldMap;
  readonly cadre?: StaffFieldMap;
  readonly rank?: StaffFieldMap;
  readonly grade?: StaffFieldMap;
  readonly employmentType?: StaffFieldMap;
  readonly status?: StaffFieldMap;
  readonly office?: StaffFieldMap;
  readonly appointedFrom?: StaffFieldMap;
}

export interface CatalogueEntryRef {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly status: 'ACTIVE' | 'ARCHIVED';
}
export interface CadreEntryRef extends CatalogueEntryRef {
  readonly categoryId: string;
}
export interface RankEntryRef extends CatalogueEntryRef {
  readonly cadreId: string;
  readonly otherTitles: readonly string[];
}
export interface StatusEntryRef extends CatalogueEntryRef {
  readonly statusClass: StatusClass;
}
export interface OfficeEntryRef extends CatalogueEntryRef, OfficeRef {}

export interface StaffPlanUnit {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly code: string | null;
  readonly typeId: string | null;
  readonly state: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
}

/** A staff number UniVarse already knows: its holder, and whether it's their number now (an old one is never reused). */
export interface KnownNumber {
  readonly staffId: string;
  readonly current: boolean;
  readonly profile: {
    readonly title: string | null;
    readonly surname: string;
    readonly firstName: string;
    readonly otherNames: string | null;
    readonly rankId: string | null;
    readonly primaryUnitId: string;
    readonly email: string | null;
  };
}

export interface StaffSnapshot {
  readonly units: readonly StaffPlanUnit[];
  /** Every code the institution has used, current or not, and its unit (spec 0042: a code is never reused). */
  readonly codes: ReadonlyMap<string, string>;
  readonly categories: readonly CatalogueEntryRef[];
  readonly cadres: readonly CadreEntryRef[];
  readonly ranks: readonly RankEntryRef[];
  readonly grades: readonly CatalogueEntryRef[];
  readonly employmentTypes: readonly CatalogueEntryRef[];
  readonly statuses: readonly StatusEntryRef[];
  readonly offices: readonly OfficeEntryRef[];
  /** The file's staff numbers that UniVarse knows (normalised). */
  readonly numbers: ReadonlyMap<string, KnownNumber>;
  /** The file's emails (lower case) that an account in UniVarse holds, and whose. */
  readonly emails: ReadonlyMap<string, string>;
  /** Appointments not cancelled, of the offices and units the file names (Q12's single-holder rule). */
  readonly appointments: readonly (AppointmentRef & {
    readonly officeId: string;
    readonly unitId: string | null;
  })[];
  /** The status a profile takes when the file gives none ("Active"). */
  readonly defaultStatusId: string | null;
}

export interface NameSplit {
  readonly title: string | null;
  readonly surname: string;
  readonly firstName: string;
  readonly otherNames: string | null;
}

export interface StaffPlanOptions {
  /** `staff.profile.manage` covers this unit (Q13 of spec 0043, Q18). */
  readonly mayManage: (unitId: string) => boolean;
  /** `staff.appointment.manage` covers this unit, or the institution (null). */
  readonly mayAppoint: (unitId: string | null) => boolean;
  /** The day appointments start on when the file gives none: the import's "Takes effect" (today in a preview). */
  readonly startsOn: string;
  readonly today: string;
  /** What the person confirmed for a row (Q23), when they did. */
  readonly confirmed: (n: number) => NameSplit | null;
}

export interface PlanNote {
  readonly code: string;
  /** What the person needs to read it (a field's label, the proposed split). Data, never logged. */
  readonly detail?: string;
}

export type StaffRowOutcome = 'create' | 'exists' | 'skipped' | 'error';
export type NameSource = 'columns' | 'comma' | 'capitals' | 'proposed';

export interface StaffRowPreview {
  readonly staffNumber: string;
  readonly title: string | null;
  readonly surname: string | null;
  readonly firstName: string | null;
  readonly otherNames: string | null;
  readonly nameFrom: NameSource | null;
  readonly confirmed: boolean;
  readonly unit: { readonly id: string; readonly name: string } | null;
  readonly primary: boolean;
  readonly rank: string | null;
  readonly cadre: string | null;
  readonly category: string | null;
  readonly employmentType: string | null;
  readonly status: string | null;
  readonly offices: readonly {
    readonly office: string;
    readonly unit: { readonly id: string; readonly name: string } | null;
  }[];
}

export interface StaffRowPlan {
  readonly n: number;
  readonly outcome: StaffRowOutcome;
  readonly errors: readonly PlanNote[];
  readonly warnings: readonly PlanNote[];
  readonly preview: StaffRowPreview | null;
  /** A name split the person must confirm (Q23), or null. */
  readonly proposal: NameSplit | null;
  /** The staff number of the person this row belongs to (Q24's group), or null for a row not read. */
  readonly group: string | null;
}

export interface PlannedAppointment {
  readonly officeId: string;
  readonly unitId: string | null;
  /** Null: the import's "Takes effect" day. */
  readonly startsOn: string | null;
  readonly row: number;
}

/** One person to create (Q24): their group's rows, their profile, their units and their appointments. */
export interface PlannedStaff {
  readonly key: string;
  readonly rows: readonly number[];
  readonly staffNumber: string;
  readonly title: string | null;
  readonly surname: string;
  readonly firstName: string;
  readonly otherNames: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly primaryUnitId: string;
  readonly jointUnitIds: readonly string[];
  readonly categoryId: string | null;
  readonly cadreId: string | null;
  readonly rankId: string | null;
  readonly gradeId: string | null;
  readonly employmentTypeId: string | null;
  readonly statusId: string | null;
  readonly appointments: readonly PlannedAppointment[];
}

export type ValueField =
  'unit' | 'category' | 'cadre' | 'rank' | 'grade' | 'employmentType' | 'status' | 'office';
export type ValueStatus = 'exact' | 'mapped' | 'suggested' | 'unknown';

export interface ValueRow {
  readonly field: ValueField;
  readonly value: string;
  readonly rows: number;
  readonly status: ValueStatus;
  readonly to: string | null;
  readonly suggestion: string | null;
}

export interface StaffPlan {
  readonly rows: readonly StaffRowPlan[];
  readonly creates: readonly PlannedStaff[];
  readonly counts: {
    readonly rows: number;
    readonly create: number;
    readonly exists: number;
    readonly skipped: number;
    readonly errors: number;
  };
  readonly values: readonly ValueRow[];
  /** Q23: what holds the commit back: distinct values not mapped, and rows whose name split isn't confirmed. */
  readonly held: { readonly values: number; readonly names: number };
}

export const FIELD_LABELS: Readonly<Record<keyof Omit<StaffLayout, 'kind'>, string>> =
  Object.freeze({
    staffNumber: 'Staff number',
    title: 'Title',
    surname: 'Surname',
    firstName: 'First name',
    otherNames: 'Other names',
    fullName: 'Full name',
    email: 'Email',
    phone: 'Phone',
    unit: 'Unit',
    category: 'Category',
    cadre: 'Cadre',
    rank: 'Rank',
    grade: 'Grade',
    employmentType: 'Employment type',
    status: 'Status',
    office: 'Office',
    appointedFrom: 'Appointed from',
  });

const MAX_NAME = 80;
const MAX_TITLE = 30;
const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;

const key = (v: string) => collapseSpaces(v).toLowerCase();
/** A value as a key: runs of other characters become one `_`, so at most one is left at each end, and it's dropped. */
const keyAsKey = (v: string) => {
  const k = key(v).replace(/[^a-z0-9]+/g, '_');
  return k.slice(k.startsWith('_') ? 1 : 0, k.endsWith('_') ? -1 : undefined);
};

// ─── Cells

interface Cell {
  /** The value after the clean-ups and the value map; null when blank or emptied. */
  readonly value: string | null;
  /** The value before the value map (what the person maps), or null when blank. */
  readonly raw: string | null;
  /** A value map entry matched it. */
  readonly mapped: boolean;
}

function cell(row: SourceRow, f: StaffFieldMap | undefined): Cell {
  if (!f) return { value: null, raw: null, mapped: false };
  const c = row.cells[f.column];
  if (isNoneMarker(c)) return { value: null, raw: null, mapped: false };
  const v = cellValue(c);
  if (v === null) return { value: null, raw: null, mapped: false };
  const cleaned = applyCleanups(v, f.cleanups ?? ['collapse_spaces']);
  const map = f.values ?? [];
  const hit = map.some((e) => key(e.from) === key(cleaned));
  return { value: applyValueMap(cleaned, map), raw: cleaned, mapped: hit };
}

// ─── Names (Q23)

const TITLE_WORDS = new Map<string, string>([
  ...SUGGESTED_TITLES.map((t) => [t.toLowerCase().replace(/\.$/, ''), t] as const),
  ['professor', 'Prof.'],
  ['doctor', 'Dr'],
]);

/** Leading titles ("Prof. Dr", "Mrs"), peeled off a name as typed. */
function peelTitles(words: readonly string[]): { title: string | null; rest: string[] } {
  const titles: string[] = [];
  let i = 0;
  while (i < words.length - 1) {
    const t = TITLE_WORDS.get((words[i] ?? '').toLowerCase().replace(/\.$/, ''));
    if (!t) break;
    titles.push(t);
    i++;
  }
  return { title: titles.length ? titles.join(' ') : null, rest: words.slice(i) };
}

const isCaps = (w: string) =>
  /\p{L}/u.test(w) &&
  w === w.toUpperCase() &&
  w !== w.toLowerCase() &&
  w.replace(/[^\p{L}]/gu, '').length >= 2;

/**
 * Q23: a full name split into its parts. Certain: the surname is the part before a comma, or the part in capitals
 * (one run of words) when the rest isn't. Anything else is a proposal (the last word as the surname) for the person to
 * confirm: an all-capitals name, a compound surname, a name in another order. One word is no name.
 */
export function splitFullName(
  v: string,
): { split: NameSplit; from: 'comma' | 'capitals' | 'proposed' } | null {
  const text = collapseSpaces(v);
  const comma = text.indexOf(',');
  if (comma >= 0) {
    const surname = collapseSpaces(text.slice(0, comma));
    const { title, rest } = peelTitles(
      collapseSpaces(text.slice(comma + 1).replace(/,/g, ' '))
        .split(' ')
        .filter(Boolean),
    );
    const [first, ...others] = rest;
    if (!surname || !first) return null;
    return {
      split: {
        title,
        surname,
        firstName: first,
        otherNames: others.length ? others.join(' ') : null,
      },
      from: 'comma',
    };
  }
  const { title, rest } = peelTitles(text.split(' ').filter(Boolean));
  if (rest.length < 2) return null;
  const caps = rest.map(isCaps);
  const firstCap = caps.indexOf(true);
  const lastCap = caps.lastIndexOf(true);
  const run = firstCap >= 0 && caps.slice(firstCap, lastCap + 1).every(Boolean);
  if (run && caps.some((c) => !c)) {
    const surname = rest.slice(firstCap, lastCap + 1).join(' ');
    const others = [...rest.slice(0, firstCap), ...rest.slice(lastCap + 1)];
    const [first, ...more] = others;
    if (first)
      return {
        split: {
          title,
          surname,
          firstName: first,
          otherNames: more.length ? more.join(' ') : null,
        },
        from: 'capitals',
      };
  }
  const surname = rest[rest.length - 1] ?? '';
  const [first, ...middle] = rest.slice(0, -1);
  if (!first) return null;
  return {
    split: {
      title,
      surname,
      firstName: first,
      otherNames: middle.length ? middle.join(' ') : null,
    },
    from: 'proposed',
  };
}

const sameSplit = (a: NameSplit, b: NameSplit) =>
  a.title === b.title &&
  a.surname === b.surname &&
  a.firstName === b.firstName &&
  a.otherNames === b.otherNames;

// ─── Contact details

/** An email as an account holds it (lower case), or null when it isn't one. */
export function importEmail(v: string): string | null {
  const e = v.trim().toLowerCase();
  return EMAIL.test(e) && e.length <= 254 ? e : null;
}

/**
 * A phone in E.164 (`+2348031234567`), from the two ways rolls write them: with the country code (spaces, dashes and
 * brackets dropped) or as a Nigerian number starting with 0 (11 digits: the 0 becomes +234). Null when it's neither.
 */
export function importPhone(v: string): string | null {
  const t = v.trim().replace(/[\s\-().]/g, '');
  if (/^\+[1-9][0-9]{7,14}$/.test(t)) return t;
  if (/^00[1-9][0-9]{7,14}$/.test(t)) return `+${t.slice(2)}`;
  if (/^0[0-9]{10}$/.test(t)) return `+234${t.slice(1)}`;
  return null;
}

// ─── Catalogue values (Q23)

function entryByWord<T extends CatalogueEntryRef>(
  entries: readonly T[],
  word: string,
  otherTitles?: (e: T) => readonly string[],
): T | null {
  const k = key(word);
  const kk = keyAsKey(word);
  return (
    entries.find(
      (e) =>
        key(e.name) === k || e.key === kk || (otherTitles?.(e) ?? []).some((t) => key(t) === k),
    ) ?? null
  );
}

const ROMAN: Readonly<Record<string, string>> = {
  '1': 'i',
  '2': 'ii',
  '3': 'iii',
  '4': 'iv',
  '5': 'v',
};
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
function abbreviationOf(value: string, title: string): boolean {
  const v = tokens(value);
  const w = tokens(title);
  if (
    v.length === 1 &&
    w.length >= 2 &&
    v[0] === w.map((x) => x[0]).join('') &&
    /^[a-z]+$/.test(v[0])
  )
    return true;
  return v.length === w.length && v.every((t, i) => abbreviates(t, w[i] ?? ''));
}

/**
 * Q23: the rank a value certainly means, when it isn't one as written: an abbreviation of exactly one active rank's name
 * or other title (`SL`, `Snr. Lecturer` → Senior Lecturer; `Lecturer 1` → Lecturer I). More than one candidate is no
 * suggestion.
 */
export function suggestRank(value: string, ranks: readonly RankEntryRef[]): RankEntryRef | null {
  const hits = ranks.filter(
    (r) =>
      r.status === 'ACTIVE' && [r.name, ...r.otherTitles].some((t) => abbreviationOf(value, t)),
  );
  return hits.length === 1 ? (hits[0] ?? null) : null;
}

// ─── Units

function unitIndex(s: StaffSnapshot) {
  const byId = new Map(s.units.map((u) => [u.id, u]));
  const byName = new Map<string, StaffPlanUnit[]>();
  for (const u of s.units) {
    if (u.state === 'ARCHIVED') continue;
    const k = key(u.name);
    byName.set(k, [...(byName.get(k) ?? []), u]);
  }
  return {
    byId,
    find(
      word: string,
    ):
      | { unit: StaffPlanUnit }
      | { code: 'import.staff.unit_unknown' | 'import.staff.unit_ambiguous' } {
      const byCode = s.codes.get(tidyCode(word));
      const coded = byCode !== undefined ? byId.get(byCode) : undefined;
      if (coded) return { unit: coded };
      const named = byName.get(key(word)) ?? [];
      if (named.length === 1 && named[0]) return { unit: named[0] };
      return {
        code: named.length > 1 ? 'import.staff.unit_ambiguous' : 'import.staff.unit_unknown',
      };
    },
  };
}

// ─── The plan

interface Parsed {
  readonly n: number;
  readonly number: string;
  readonly errors: PlanNote[];
  readonly warnings: PlanNote[];
  readonly name: { split: NameSplit; from: NameSource } | null;
  readonly proposal: NameSplit | null;
  readonly confirmed: boolean;
  readonly email: string | null;
  readonly phone: string | null;
  readonly unit: StaffPlanUnit | null;
  readonly categoryId: string | null;
  readonly cadreId: string | null;
  readonly rankId: string | null;
  readonly gradeId: string | null;
  readonly employmentTypeId: string | null;
  readonly statusId: string | null;
  readonly offices: { office: OfficeEntryRef; unit: StaffPlanUnit | null }[];
  readonly appointedFrom: string | null;
}

class Values {
  private readonly seen = new Map<
    string,
    {
      field: ValueField;
      value: string;
      rows: number;
      status: ValueStatus;
      to: string | null;
      suggestion: string | null;
    }
  >();
  note(
    field: ValueField,
    value: string,
    status: ValueStatus,
    to: string | null,
    suggestion: string | null,
  ): void {
    const k = `${field}\u0000${key(value)}`;
    const v = this.seen.get(k);
    if (v) v.rows++;
    else this.seen.set(k, { field, value, rows: 1, status, to, suggestion });
  }
  rows(): ValueRow[] {
    return [...this.seen.values()].sort(
      (a, b) => a.field.localeCompare(b.field) || a.value.localeCompare(b.value),
    );
  }
}

export function planStaffImport(
  rows: readonly SourceRow[],
  layout: StaffLayout,
  snap: StaffSnapshot,
  opts: StaffPlanOptions,
): StaffPlan {
  const units = unitIndex(snap);
  const values = new Values();
  const nameOf = new Map<string, string>();
  for (const list of [
    snap.categories,
    snap.cadres,
    snap.ranks,
    snap.grades,
    snap.employmentTypes,
    snap.statuses,
    snap.offices,
  ])
    for (const e of list) nameOf.set(e.id, e.name);

  /** A catalogue field's entry: exact, through the value map, suggested (rank) or unknown. Notes the value. */
  const entry = <T extends CatalogueEntryRef>(
    row: SourceRow,
    field: Exclude<ValueField, 'unit' | 'office'>,
    f: StaffFieldMap | undefined,
    list: readonly T[],
    errors: PlanNote[],
    otherTitles?: (e: T) => readonly string[],
  ): T | null => {
    const c = cell(row, f);
    if (c.raw === null) return null;
    if (c.value === null) {
      values.note(field, c.raw, 'mapped', null, null);
      return null;
    }
    const e = entryByWord(list, c.value, otherTitles);
    if (e) {
      values.note(field, c.raw, c.mapped ? 'mapped' : 'exact', e.name, null);
      if (e.status !== 'ACTIVE')
        errors.push({ code: 'import.staff.catalogue_archived', detail: FIELD_LABELS[field] });
      return e;
    }
    const s = field === 'rank' && !c.mapped ? suggestRank(c.value, snap.ranks) : null;
    values.note(field, c.raw, s ? 'suggested' : 'unknown', null, s?.name ?? null);
    errors.push({ code: 'import.staff.value_unmapped', detail: FIELD_LABELS[field] });
    return null;
  };

  // 1. Each row read on its own.
  const out = new Map<number, StaffRowPlan>();
  const parsed: Parsed[] = [];
  for (const row of rows) {
    const numberCell = cell(row, layout.staffNumber);
    // Q23: a row without a staff number is a heading, a vacancy, a note or a total row: listed as not read.
    if (numberCell.value === null) {
      out.set(row.n, {
        n: row.n,
        outcome: 'skipped',
        errors: [],
        warnings: [{ code: 'import.staff.no_number' }],
        preview: null,
        proposal: null,
        group: null,
      });
      continue;
    }
    const number = normaliseStaffNumber(numberCell.value);
    const errors: PlanNote[] = [];
    const warnings: PlanNote[] = [];
    if (staffNumberProblem(number)) errors.push({ code: 'import.staff.number_invalid' });

    // The name: its parts, or one full-name column split as Q23 says.
    let name: { split: NameSplit; from: NameSource } | null = null;
    let proposal: NameSplit | null = null;
    let confirmed = true;
    const titleCell = cell(row, layout.title).value;
    const surname = cell(row, layout.surname).value;
    const first = cell(row, layout.firstName).value;
    const others = cell(row, layout.otherNames).value;
    const full = cell(row, layout.fullName).value;
    if (surname !== null || first !== null) {
      if (surname === null || first === null) errors.push({ code: 'import.staff.name_one_word' });
      else
        name = {
          split: { title: titleCell, surname, firstName: first, otherNames: others },
          from: 'columns',
        };
    } else if (full !== null) {
      const s = splitFullName(full);
      if (!s) errors.push({ code: 'import.staff.name_one_word' });
      else {
        const split = { ...s.split, title: titleCell ?? s.split.title };
        name = { split, from: s.from };
        if (s.from === 'proposed') {
          proposal = split;
          const c = opts.confirmed(row.n);
          confirmed = c !== null && sameSplit(c, split);
          if (!confirmed)
            warnings.push({
              code: 'import.staff.name_to_confirm',
              detail: `${split.surname} · ${split.firstName}${split.otherNames ? ` · ${split.otherNames}` : ''}`,
            });
        }
      }
    } else errors.push({ code: 'import.staff.name_missing' });
    if (name) {
      const parts = [name.split.surname, name.split.firstName, name.split.otherNames ?? ''];
      if (parts.some((p) => p.length > MAX_NAME)) errors.push({ code: 'import.staff.name_long' });
      if ((name.split.title ?? '').length > MAX_TITLE)
        errors.push({ code: 'import.staff.title_long' });
    }

    // Contact details.
    const emailCell = cell(row, layout.email).value;
    const email = emailCell === null ? null : importEmail(emailCell);
    if (emailCell !== null && email === null) errors.push({ code: 'import.staff.email_invalid' });
    const phoneCell = cell(row, layout.phone).value;
    const phone = phoneCell === null ? null : importPhone(phoneCell);
    if (phoneCell !== null && phone === null) errors.push({ code: 'import.staff.phone_invalid' });

    // The unit, by code or by name.
    let unit: StaffPlanUnit | null = null;
    const u = cell(row, layout.unit);
    if (u.raw === null || u.value === null) {
      if (u.raw !== null) values.note('unit', u.raw, 'mapped', null, null);
      errors.push({ code: 'import.staff.unit_missing' });
    } else {
      const found = units.find(u.value);
      if ('unit' in found) {
        unit = found.unit;
        values.note('unit', u.raw, u.mapped ? 'mapped' : 'exact', found.unit.name, null);
        if (found.unit.parentId === null) errors.push({ code: 'import.staff.unit_root' });
        else if (found.unit.state !== 'ACTIVE') errors.push({ code: 'import.staff.unit_inactive' });
        else if (!opts.mayManage(found.unit.id)) errors.push({ code: 'import.staff.out_of_scope' });
      } else {
        values.note('unit', u.raw, 'unknown', null, null);
        errors.push({ code: found.code });
      }
    }

    // The classification: a rank brings its cadre, a cadre its category (Q23).
    const rank = entry(row, 'rank', layout.rank, snap.ranks, errors, (r) => r.otherTitles);
    let cadre = entry(row, 'cadre', layout.cadre, snap.cadres, errors);
    let category = entry(row, 'category', layout.category, snap.categories, errors);
    if (rank) {
      const rc = snap.cadres.find((c) => c.id === rank.cadreId) ?? null;
      if (cadre && cadre.id !== rank.cadreId) errors.push({ code: 'import.staff.rank_cadre' });
      cadre ??= rc;
    }
    if (cadre) {
      const cc = snap.categories.find((c) => c.id === cadre.categoryId) ?? null;
      if (category && category.id !== cadre.categoryId)
        errors.push({ code: 'import.staff.cadre_category' });
      category ??= cc;
    }
    const grade = entry(row, 'grade', layout.grade, snap.grades, errors);
    const employmentType = entry(
      row,
      'employmentType',
      layout.employmentType,
      snap.employmentTypes,
      errors,
    );
    const status = entry(row, 'status', layout.status, snap.statuses, errors);

    // Offices: one or more in the cell ("Dean / HOD" is two), each its own value (Q24).
    const offices: { office: OfficeEntryRef; unit: StaffPlanUnit | null }[] = [];
    const oc = cell(row, layout.office);
    if (oc.raw !== null) {
      const parts = oc.mapped
        ? oc.value === null
          ? []
          : [oc.value]
        : oc.raw
            .split(/[/;,&+]/)
            .map((x) => x.trim())
            .filter(Boolean);
      if (oc.mapped && oc.value === null) values.note('office', oc.raw, 'mapped', null, null);
      for (const part of parts) {
        const pc = oc.mapped
          ? { value: part, raw: oc.raw, mapped: true }
          : (() => {
              const map = layout.office?.values ?? [];
              const hit = map.some((e) => key(e.from) === key(part));
              return { value: applyValueMap(part, map), raw: part, mapped: hit };
            })();
        if (pc.value === null) {
          values.note('office', pc.raw, 'mapped', null, null);
          continue;
        }
        const o = entryByWord(snap.offices, pc.value);
        if (!o) {
          values.note('office', pc.raw, 'unknown', null, null);
          errors.push({ code: 'import.staff.value_unmapped', detail: FIELD_LABELS.office });
          continue;
        }
        values.note('office', pc.raw, pc.mapped ? 'mapped' : 'exact', o.name, null);
        // A unit office is held at the row's unit, or the nearest unit above it of a type it may be held in (a Dean
        // listed in a department is Dean of its faculty).
        let at: StaffPlanUnit | null = null;
        if (o.scope === 'UNIT') {
          for (
            let cur = unit;
            cur && cur.parentId !== null;
            cur = units.byId.get(cur.parentId) ?? null
          ) {
            if (cur.typeId !== null && o.unitTypeIds.includes(cur.typeId)) {
              at = cur;
              break;
            }
          }
          if (unit && !at) {
            errors.push({ code: 'import.staff.office_unplaced', detail: o.name });
            continue;
          }
          if (!unit) continue;
        }
        if (!opts.mayAppoint(at?.id ?? null))
          errors.push({ code: 'import.staff.office_not_permitted', detail: o.name });
        offices.push({ office: o, unit: at });
      }
    }
    const fromCell = cell(row, layout.appointedFrom).value;
    const appointedFrom = fromCell !== null && isDay(fromCell) ? fromCell : null;
    if (fromCell !== null && appointedFrom === null)
      errors.push({ code: 'import.staff.date_invalid' });

    parsed.push({
      n: row.n,
      number,
      errors,
      warnings,
      name,
      proposal,
      confirmed,
      email,
      phone,
      unit,
      categoryId: category?.id ?? null,
      cadreId: cadre?.id ?? null,
      rankId: rank?.id ?? null,
      gradeId: grade?.id ?? null,
      employmentTypeId: employmentType?.id ?? null,
      statusId: status?.id ?? null,
      offices,
      appointedFrom,
    });
  }

  // 2. Rows grouped by staff number, in the order each first appears (Q24).
  const groups = new Map<string, Parsed[]>();
  for (const p of parsed) groups.set(p.number, [...(groups.get(p.number) ?? []), p]);

  // An email given to two different people in the file is neither's.
  const emailOwners = new Map<string, Set<string>>();
  for (const p of parsed)
    if (p.email) emailOwners.set(p.email, (emailOwners.get(p.email) ?? new Set()).add(p.number));

  const creates: PlannedStaff[] = [];
  const planned: (AppointmentRef & { officeId: string; unitId: string | null })[] = [];
  const statusClass = new Map(snap.statuses.map((s) => [s.id, s.statusClass]));
  const person = (p: Parsed) =>
    JSON.stringify([
      p.name?.split ?? null,
      p.email,
      p.phone,
      p.categoryId,
      p.cadreId,
      p.rankId,
      p.gradeId,
      p.employmentTypeId,
      p.statusId,
    ]);

  for (const [number, group] of groups) {
    const head = group[0];
    if (!head) continue;
    const known = snap.numbers.get(number);
    const rowsOf = (
      outcome: StaffRowOutcome,
      extra: (p: Parsed, i: number) => { errors?: PlanNote[]; warnings?: PlanNote[] } = () => ({}),
    ) => {
      group.forEach((p, i) => {
        const x = extra(p, i);
        out.set(p.n, {
          n: p.n,
          outcome,
          errors: x.errors ?? p.errors,
          warnings: x.warnings ?? p.warnings,
          preview: preview(p, i === 0),
          proposal: p.proposal,
          group: number,
        });
      });
    };
    const preview = (p: Parsed, primary: boolean): StaffRowPreview => ({
      staffNumber: number,
      title: p.name?.split.title ?? null,
      surname: p.name?.split.surname ?? null,
      firstName: p.name?.split.firstName ?? null,
      otherNames: p.name?.split.otherNames ?? null,
      nameFrom: p.name?.from ?? null,
      confirmed: p.confirmed,
      unit: p.unit ? { id: p.unit.id, name: p.unit.name } : null,
      primary,
      rank: p.rankId ? (nameOf.get(p.rankId) ?? null) : null,
      cadre: p.cadreId ? (nameOf.get(p.cadreId) ?? null) : null,
      category: p.categoryId ? (nameOf.get(p.categoryId) ?? null) : null,
      employmentType: p.employmentTypeId ? (nameOf.get(p.employmentTypeId) ?? null) : null,
      status: p.statusId ? (nameOf.get(p.statusId) ?? null) : null,
      offices: p.offices.map((o) => ({
        office: o.office.name,
        unit: o.unit ? { id: o.unit.id, name: o.unit.name } : null,
      })),
    });

    // Q23: a staff number UniVarse knows. Its holder is already there; an old number is never someone new's.
    if (known && !known.current) {
      rowsOf('error', (p) => ({ errors: [...p.errors, { code: 'import.staff.number_used' }] }));
      continue;
    }
    if (known) {
      const k = known.profile;
      const differs = new Set<string>();
      for (const p of group) {
        if (
          p.name &&
          (p.name.split.surname !== k.surname ||
            p.name.split.firstName !== k.firstName ||
            p.name.split.otherNames !== k.otherNames)
        )
          differs.add(FIELD_LABELS.fullName);
        if (p.rankId !== null && p.rankId !== k.rankId) differs.add(FIELD_LABELS.rank);
        if (p.email !== null && p.email !== k.email) differs.add(FIELD_LABELS.email);
      }
      if (head.unit && head.unit.id !== k.primaryUnitId) differs.add(FIELD_LABELS.unit);
      const note = differs.size
        ? { code: 'import.staff.exists_differs', detail: [...differs].join(', ') }
        : { code: 'import.staff.exists' };
      rowsOf('exists', () => ({ errors: [], warnings: [note] }));
      continue;
    }

    // Q24: a group is one person when its rows agree on everything but the unit and the office.
    if (group.some((p) => person(p) !== person(head))) {
      rowsOf('error', (p) => ({ errors: [...p.errors, { code: 'import.staff.group_disagrees' }] }));
      continue;
    }
    for (const p of group) {
      if (p.email && (emailOwners.get(p.email)?.size ?? 0) > 1)
        p.errors.push({ code: 'import.staff.email_twice' });
      else if (p.email && snap.emails.has(p.email))
        p.errors.push({ code: 'import.staff.email_taken' });
    }

    // Units: the first row's is the primary one; the same unit listed twice is read once.
    const unitIds: string[] = [];
    group.forEach((p) => {
      if (!p.unit) return;
      if (unitIds.includes(p.unit.id)) p.warnings.push({ code: 'import.staff.listed_twice' });
      else unitIds.push(p.unit.id);
    });

    // Appointments: each office checked as the appointment use case will check it, against the institution's and the
    // file's earlier ones (Q12's single holder).
    const cls =
      (head.statusId !== null ? statusClass.get(head.statusId) : undefined) ?? 'IN_SERVICE';
    const mine: PlannedAppointment[] = [];
    const tentative: typeof planned = [];
    for (const p of group) {
      for (const o of p.offices) {
        const startsOn = p.appointedFrom ?? opts.startsOn;
        const others = [...snap.appointments, ...planned, ...tentative].filter(
          (a) => a.officeId === o.office.id && a.unitId === (o.unit?.id ?? null),
        );
        const problem = appointmentProblem({
          office: o.office,
          unit: o.unit ? { typeId: o.unit.typeId, state: o.unit.state } : null,
          programme: null, // a staff roll names no programme, so its offices leave the programme ones out (spec 0047)
          staffClass: cls,
          self: false,
          input: { startsOn, endsOn: null, acting: false, coversAppointmentId: null },
          today: opts.today,
          others,
          covered: null,
        });
        if (problem) {
          p.errors.push({ code: problem.code, detail: o.office.name });
          continue;
        }
        mine.push({
          officeId: o.office.id,
          unitId: o.unit?.id ?? null,
          startsOn: p.appointedFrom,
          row: p.n,
        });
        tentative.push({
          id: `planned:${number}:${String(p.n)}:${o.office.id}`,
          officeId: o.office.id,
          unitId: o.unit?.id ?? null,
          startsOn,
          endsOn: null,
          acting: false,
          coversAppointmentId: null,
          cancelled: false,
        });
      }
    }

    // One person, one group: a row that can't be imported holds back the person's other rows (Q24).
    if (group.some((p) => p.errors.length > 0)) {
      rowsOf('error', (p) => ({
        errors: p.errors.length ? p.errors : [{ code: 'import.staff.group_in_error' }],
      }));
      continue;
    }
    const name = head.name;
    if (!name || !head.unit) {
      rowsOf('error', (p) => ({ errors: [...p.errors, { code: 'import.staff.name_missing' }] }));
      continue;
    }
    planned.push(...tentative);
    const [primaryUnitId, ...jointUnitIds] = unitIds;
    creates.push({
      key: number,
      rows: group.map((p) => p.n),
      staffNumber: number,
      title: name.split.title,
      surname: name.split.surname,
      firstName: name.split.firstName,
      otherNames: name.split.otherNames,
      email: head.email,
      phone: head.phone,
      primaryUnitId: primaryUnitId ?? head.unit.id,
      jointUnitIds,
      categoryId: head.categoryId,
      cadreId: head.cadreId,
      rankId: head.rankId,
      gradeId: head.gradeId,
      employmentTypeId: head.employmentTypeId,
      statusId: head.statusId ?? snap.defaultStatusId,
      appointments: mine,
    });
    rowsOf('create');
  }

  const all = rows.map((r) => out.get(r.n)).filter((r): r is StaffRowPlan => r !== undefined);
  const valueRows = values.rows();
  const counts = {
    rows: all.length,
    create: all.filter((r) => r.outcome === 'create').length,
    exists: all.filter((r) => r.outcome === 'exists').length,
    skipped: all.filter((r) => r.outcome === 'skipped').length,
    errors: all.filter((r) => r.outcome === 'error').length,
  };
  const held = {
    values: valueRows.filter((v) => v.status === 'suggested' || v.status === 'unknown').length,
    names: all.filter(
      (r) => r.outcome === 'create' && r.proposal !== null && !(r.preview?.confirmed ?? false),
    ).length,
  };
  return { rows: all, creates, counts, values: valueRows, held };
}

/** Q24: the plan narrowed to the people given (a batch), every row of each. */
export function staffPlanFor(plan: StaffPlan, keys: ReadonlySet<string>): StaffPlan {
  const creates = plan.creates.filter((c) => keys.has(c.key));
  const rows = plan.rows.filter((r) => r.group !== null && keys.has(r.group));
  return { ...plan, rows, creates };
}
