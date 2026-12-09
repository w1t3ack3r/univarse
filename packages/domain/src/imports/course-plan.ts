// Spec 0047 Q28: the course importer's plan, as a pure function, as the programmes' is. A course is its code: one already
// there (retired ones too) is never changed, and what differs is a warning. A struck-through row means "retired" only once
// the person has said so for the sheet; until then it holds the commit.
import { COURSE_LIMITS, courseOwnerProblem, creditUnitsProblem, normaliseCourseCode, type CourseStatus } from '../catalogue/course.js';
import { collapseSpaces, type SourceRow } from './cells.js';
import { countOutcomes, groupRows, isHeading, readEntry, readOwner, sameText, type CatalogueCounts, type CatalogueRowOutcome, type CatalogueUnit, type CatalogueUnits } from './catalogue-plan.js';
import { entryByWord, onlyOne, readCell, splitCell, unitIndex, Values, valuesHeld, wordKey, type EntryRef, type FieldMapping, type PlanNote, type ValueRow } from './plan-support.js';

export interface CourseLayout {
  readonly kind: 'courses';
  readonly code: FieldMapping;
  readonly title: FieldMapping;
  readonly creditUnits: FieldMapping;
  readonly unit: FieldMapping;
  readonly unitOtherwise?: FieldMapping;
  readonly level?: FieldMapping;
  readonly semester?: FieldMapping;
  readonly tag?: FieldMapping;
  readonly status?: FieldMapping;
  readonly description?: FieldMapping;
  /** The person's answer for the sheet: its struck-through rows are retired courses, or the line means nothing. */
  readonly struckRetired?: boolean;
}
export type CourseField = keyof Omit<CourseLayout, 'kind' | 'struckRetired'>;

export const COURSE_FIELD_LABELS: Readonly<Record<CourseField, string>> = Object.freeze({
  code: 'Course code',
  title: 'Course title',
  creditUnits: 'Credit units',
  unit: 'Department',
  unitOtherwise: 'Faculty, when there’s no department',
  level: 'Level',
  semester: 'Semester',
  tag: 'Tags',
  status: 'Status',
  description: 'Description',
});

const fixed = <K extends string>(id: K, name: string) => Object.freeze({ id, key: name.toLowerCase(), name, status: 'ACTIVE' as const });
const SEMESTERS: readonly (EntryRef & { readonly titles: readonly string[] })[] = Object.freeze([
  { ...fixed('1', 'First'), titles: ['1', '1st', 'First semester', '1st semester', 'Semester 1'] },
  { ...fixed('2', 'Second'), titles: ['2', '2nd', 'Second semester', '2nd semester', 'Semester 2'] },
  { ...fixed('3', 'Third'), titles: ['3', '3rd', 'Third semester', '3rd semester', 'Semester 3'] },
]);
/** What the template offers, and what a value is mapped to. */
export const SEMESTER_NAMES: readonly string[] = Object.freeze(SEMESTERS.map((s) => s.name));
export const COURSE_STATUS_ENTRIES: readonly (EntryRef & { readonly id: CourseStatus })[] = Object.freeze([fixed('ACTIVE', 'Active'), fixed('RETIRED', 'Retired')]);

export interface KnownCourse {
  readonly id: string;
  readonly title: string;
  readonly creditUnits: number;
  readonly levelId: string | null;
  readonly usualSemester: number | null;
  readonly ownerId: string;
  readonly status: CourseStatus;
}
export interface CourseSnapshot extends CatalogueUnits {
  readonly levels: readonly EntryRef[];
  readonly tags: readonly EntryRef[];
  /** The file's codes that are courses already, retired ones too. */
  readonly courses: ReadonlyMap<string, KnownCourse>;
  /** Every course the institution has. */
  readonly total: number;
}

export interface CoursePreview {
  readonly code: string;
  readonly title: string | null;
  readonly creditUnits: number | null;
  readonly level: string | null;
  readonly semester: number | null;
  readonly owner: { readonly id: string; readonly name: string } | null;
  readonly tags: readonly string[];
  readonly status: CourseStatus;
  /** Its code or its title is struck through in the file. */
  readonly struck: boolean;
}
export interface CourseRowPlan {
  readonly n: number;
  readonly outcome: CatalogueRowOutcome;
  readonly errors: readonly PlanNote[];
  readonly warnings: readonly PlanNote[];
  readonly preview: CoursePreview | null;
}
export interface PlannedCourse {
  readonly key: string;
  readonly rows: readonly number[];
  readonly code: string;
  readonly title: string;
  readonly creditUnits: number;
  readonly levelId: string | null;
  readonly usualSemester: number | null;
  readonly ownerId: string;
  readonly tagIds: readonly string[];
  readonly status: CourseStatus;
  readonly description: string | null;
}
export interface CoursePlan {
  readonly rows: readonly CourseRowPlan[];
  readonly creates: readonly PlannedCourse[];
  readonly counts: CatalogueCounts;
  readonly values: readonly ValueRow<CourseField>[];
  readonly held: { readonly values: number; readonly struck: number };
}

const MAX_TITLE = 200;
const MAX_DESCRIPTION = 4000;

/** `3`, `3 units`, `3 CU`. Null when it isn't a number of units. */
export function readCreditUnits(v: string): number | null {
  const m = /^(\d{1,3}) ?(?:credit ?)?(?:units?|cu|credits?)?\.?$/i.exec(collapseSpaces(v));
  if (!m) return null;
  const n = Number(m[1]);
  return creditUnitsProblem(n) === null ? n : null;
}

/** `100`, `100L`, `100 Lvl` and `Level 100` are 100 Level; a bare `1` isn't. */
const levelDigits = (v: string): string | null => /^(?:level ?)?(\d{3,4}) ?(?:l|lvl|level)?\.?$/i.exec(collapseSpaces(v))?.[1] ?? null;

interface Parsed {
  readonly n: number;
  readonly errors: PlanNote[];
  readonly code: string;
  readonly title: string | null;
  readonly creditUnits: number | null;
  readonly level: EntryRef | null;
  readonly semester: number | null;
  readonly owner: CatalogueUnit | null;
  readonly tags: readonly EntryRef[];
  /** Null when neither the file nor the line through it says. */
  readonly status: CourseStatus | null;
  readonly struck: boolean;
  readonly description: string | null;
}

export function planCourseImport(rows: readonly SourceRow[], layout: CourseLayout, snap: CourseSnapshot): CoursePlan {
  const index = unitIndex(snap.units, snap.unitCodes);
  const values = new Values<CourseField>();
  const out = new Map<number, CourseRowPlan>();
  const parsed: Parsed[] = [];
  const { kind: _kind, struckRetired, ...fields } = layout;

  for (const row of rows) {
    const coded = readCell(row, layout.code);
    const code = coded.value === null ? null : normaliseCourseCode(coded.value);
    const alone = isHeading(row, layout.code, Object.values(fields));
    // A row with nothing to say about a course: a blank line, a total, "SECOND SEMESTER" across the sheet.
    const empty = coded.value === null && Object.values(fields).every((f) => f.column === layout.code.column || readCell(row, f).raw === null);
    if (empty || (code === null && alone)) {
      out.set(row.n, { n: row.n, outcome: 'skipped', errors: [], warnings: [{ code: 'import.course.no_code' }], preview: null });
      continue;
    }
    if (code === null) {
      out.set(row.n, { n: row.n, outcome: 'error', errors: [{ code: coded.value === null ? 'import.course.code_missing' : 'catalogue.course.code_invalid' }], warnings: [], preview: null });
      continue;
    }
    const errors: PlanNote[] = [];
    const text = (f: FieldMapping | undefined) => readCell(row, f).value;

    const title = text(layout.title);
    if (title === null) errors.push({ code: 'import.course.no_title' });
    else if (title.length > MAX_TITLE) errors.push({ code: 'import.course.title_long' });
    const units = text(layout.creditUnits);
    const creditUnits = units === null ? null : readCreditUnits(units);
    if (units === null) errors.push({ code: 'import.course.no_units' });
    else if (creditUnits === null) errors.push({ code: 'catalogue.course.units_invalid' });

    const owner = readOwner({ row, errors }, layout, index, values);
    if (owner) {
      const p = courseOwnerProblem(owner);
      if (p) errors.push({ code: p.code });
      else if (!snap.mayManage(owner.id)) errors.push({ code: 'import.catalogue.out_of_scope' });
    }
    const level = readEntry(errors, values, 'level', COURSE_FIELD_LABELS.level, readCell(row, layout.level), snap.levels, {
      suggest: (v) => {
        const digits = levelDigits(v);
        return digits === null ? null : onlyOne(snap.levels.filter((l) => l.status === 'ACTIVE' && levelDigits(l.name) === digits));
      },
    });
    const semester = readEntry(errors, values, 'semester', COURSE_FIELD_LABELS.semester, readCell(row, layout.semester), SEMESTERS, { titles: (s) => s.titles });
    const tags = new Map<string, EntryRef>();
    for (const c of splitCell(readCell(row, layout.tag), layout.tag, /[,;/]/, (v) => entryByWord(snap.tags, v) !== null)) {
      const tag = readEntry(errors, values, 'tag', COURSE_FIELD_LABELS.tag, c, snap.tags);
      if (tag) tags.set(tag.id, tag);
    }
    if (tags.size > COURSE_LIMITS.maxTags) errors.push({ code: 'import.course.too_many_tags' });
    const stated = readEntry(errors, values, 'status', COURSE_FIELD_LABELS.status, readCell(row, layout.status), COURSE_STATUS_ENTRIES)?.id ?? null;
    const struck = (row.struck ?? []).some((c) => c === layout.code.column || c === layout.title.column);
    const description = text(layout.description);
    if ((description ?? '').length > MAX_DESCRIPTION) errors.push({ code: 'import.catalogue.description_long' });

    parsed.push({
      n: row.n,
      errors,
      code,
      title,
      creditUnits,
      level,
      semester: semester ? Number(semester.id) : null,
      owner,
      tags: [...tags.values()].sort((a, b) => a.name.localeCompare(b.name)),
      status: struck && struckRetired === true ? 'RETIRED' : stated,
      struck,
      description,
    });
  }

  const row = (p: Parsed, outcome: CatalogueRowOutcome, errors: readonly PlanNote[], warnings: readonly PlanNote[] = []) => out.set(p.n, { n: p.n, outcome, errors, warnings, preview: previewOf(p) });
  const creates: PlannedCourse[] = [];
  let room = COURSE_LIMITS.maxCourses - snap.total;
  let unanswered = 0;
  for (const group of groupRows(parsed, (p) => [p.code])) {
    const [first, ...again] = group;
    if (!first) continue;
    const known = snap.courses.get(first.code);
    if (known) {
      for (const p of group) {
        const differs = differences(p, known);
        row(p, 'exists', [], [differs.length > 0 ? { code: 'import.course.exists_differs', detail: differs.join(', ') } : { code: 'import.course.exists' }]);
      }
      continue;
    }
    if (again.some((p) => facts(p) !== facts(first))) {
      for (const p of group) row(p, 'error', [...p.errors, { code: 'import.catalogue.listed_differs' }]);
      continue;
    }
    const { title, creditUnits, owner } = first;
    if (first.errors.length > 0 || title === null || creditUnits === null || !owner) {
      for (const p of group) row(p, 'error', p.errors);
      continue;
    }
    if (room-- <= 0) {
      for (const p of group) row(p, 'error', [{ code: 'catalogue.course.limit_reached' }]);
      continue;
    }
    if (struckRetired === undefined) unanswered += group.filter((p) => p.struck).length;
    group.forEach((p, i) =>
      row(p, 'create', [], [
        ...(i === 0 ? [] : [{ code: 'import.catalogue.listed_twice' }]),
        ...(p.struck ? [{ code: struckRetired === undefined ? 'import.course.struck' : struckRetired ? 'import.course.struck_retired' : 'import.course.struck_ignored' }] : []),
      ]),
    );
    creates.push({
      key: String(first.n),
      rows: group.map((p) => p.n),
      code: first.code,
      title,
      creditUnits,
      levelId: first.level?.id ?? null,
      usualSemester: first.semester,
      ownerId: owner.id,
      tagIds: first.tags.map((t) => t.id),
      status: first.status ?? 'ACTIVE',
      description: first.description,
    });
  }

  const all = rows.flatMap((r) => out.get(r.n) ?? []);
  const valueRows = values.rows();
  return { rows: all, creates, counts: countOutcomes(all), values: valueRows, held: { values: valuesHeld(valueRows), struck: unanswered } };
}

/** What two rows for one course must agree on. A struck-through row and a plain one don't, unless the line means nothing. */
const facts = (p: Parsed): string =>
  JSON.stringify([wordKey(p.title ?? ''), p.creditUnits, p.level?.id, p.semester, p.owner?.id, p.tags.map((t) => t.id), p.status ?? 'ACTIVE', p.description, p.errors]);

/** What the file says differently about a course already there, by field. A field the file leaves out says nothing. */
function differences(p: Parsed, known: KnownCourse): string[] {
  const differs: readonly (readonly [CourseField, boolean])[] = [
    ['title', p.title !== null && !sameText(p.title, known.title)],
    ['creditUnits', p.creditUnits !== null && p.creditUnits !== known.creditUnits],
    ['level', p.level !== null && p.level.id !== known.levelId],
    ['semester', p.semester !== null && p.semester !== known.usualSemester],
    ['unit', p.owner !== null && p.owner.id !== known.ownerId],
    ['status', p.status !== null && p.status !== known.status],
  ];
  return differs.flatMap(([field, d]) => (d ? [COURSE_FIELD_LABELS[field]] : []));
}

const previewOf = (p: Parsed): CoursePreview => ({
  code: p.code,
  title: p.title,
  creditUnits: p.creditUnits,
  level: p.level?.name ?? null,
  semester: p.semester,
  owner: p.owner ? { id: p.owner.id, name: p.owner.name } : null,
  tags: p.tags.map((t) => t.name),
  status: p.status ?? 'ACTIVE',
  struck: p.struck,
});

/** The plan narrowed to some of its courses (a batch), with every row of each. */
export function coursePlanFor(plan: CoursePlan, keys: ReadonlySet<string>): CoursePlan {
  const creates = plan.creates.filter((c) => keys.has(c.key));
  const kept = new Set(creates.flatMap((c) => c.rows));
  return { ...plan, creates, rows: plan.rows.filter((r) => kept.has(r.n)) };
}
