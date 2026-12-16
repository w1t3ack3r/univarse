// Spec 0048 Q24 (P2-S5 PR C): a curriculum sheet read into one programme's draft. One sheet is one draft; the plan says what
// each row is (a course, a heading, a total or a note) and what the draft would hold. It never decides anything a person
// should: an asterisk's meaning, units that differ from the catalogue's (Q10) and each level's elective bounds hold the
// commit until the person answers. It only ever makes a draft, which still goes through the chain (T49).
import { normaliseCourseCode } from '../catalogue/course.js';
import { contentsProblem, type Contents } from '../curriculum/checks.js';
import { periodKey, type CurriculumPeriod, type Entry, type EntryKind, type Group } from '../curriculum/curriculum.js';
import { coursesIn, prerequisiteCycle, RULE_LIMITS, type Condition, type Rule } from '../curriculum/rules.js';
import { cellValue, collapseSpaces, type SourceRow } from './cells.js';
import { compactKey, readCell, wordKey, type FieldMapping, type PlanNote } from './plan-support.js';

export interface CurriculumBlockLayout {
  readonly code: FieldMapping;
  readonly title?: FieldMapping | undefined;
  readonly units?: FieldMapping | undefined;
  readonly status?: FieldMapping | undefined;
  readonly prerequisites?: FieldMapping | undefined;
}

export interface ElectiveBounds {
  readonly level: number;
  readonly period: CurriculumPeriod;
  readonly minCourses: number | null;
  readonly maxCourses: number | null;
  readonly minUnits: number | null;
  readonly maxUnits: number | null;
}

export interface CurriculumLayout {
  readonly programmeId: string;
  readonly cohort: string;
  readonly label?: string | undefined;
  readonly blocks: readonly CurriculumBlockLayout[];
  readonly level?: FieldMapping | undefined;
  readonly semester?: FieldMapping | undefined;
  readonly prerequisiteSheet?: { readonly sheet: number; readonly headerRow: number; readonly code: number; readonly prerequisites: number } | undefined;
  readonly slash?: 'ALL' | 'ONE_OF' | undefined;
  readonly asterisk?: EntryKind | undefined;
  readonly withoutStatus?: EntryKind | undefined;
  readonly catalogueUnits?: true | undefined;
  readonly electives?: readonly ElectiveBounds[] | undefined;
}

/** A catalogue course, by its code, as the importer looked it up (ADR-041: through the catalogue's directory). */
export interface CatalogueCourse {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly units: number;
  readonly status: 'ACTIVE' | 'RETIRED';
}

export interface CurriculumImportFrame {
  /** The programme's qualification's levels, in order (position 1 is the first). */
  readonly levels: readonly { readonly position: number; readonly label: string }[];
  /** The institution's special period types (Q8). */
  readonly periodTypes: readonly { readonly key: string; readonly name: string }[];
  /** The programme's options, for the contents' own checks. */
  readonly optionIds: ReadonlySet<string>;
  /** The catalogue's courses the sheet names, by code. */
  readonly courses: ReadonlyMap<string, CatalogueCourse>;
  /** The sheet's rows above its header row, read for the first headings. */
  readonly above: readonly SourceRow[];
  /** The prerequisite sheet's rows below its header row, when the layout names one. */
  readonly prerequisiteRows: readonly SourceRow[];
  /** The entries of the programme's versions for this cohort, each as `entriesSignature` gives it. */
  readonly existing: ReadonlySet<string>;
}

export type CurriculumRowOutcome = 'create' | 'exists' | 'skipped' | 'error';

export interface CurriculumPreviewEntry {
  readonly code: string;
  readonly title: string | null;
  readonly units: number | null;
  readonly level: number | null;
  readonly period: CurriculumPeriod | null;
  readonly kind: EntryKind | null;
  readonly asterisk: boolean;
  readonly prerequisites: readonly string[];
}

export interface CurriculumPreview {
  readonly entries: readonly CurriculumPreviewEntry[];
  readonly heading: { readonly level: number | null; readonly period: CurriculumPeriod | null } | null;
}

export interface CurriculumPlanRow {
  readonly n: number;
  readonly outcome: CurriculumRowOutcome;
  readonly errors: readonly PlanNote[];
  readonly warnings: readonly PlanNote[];
  readonly preview: CurriculumPreview;
}

/** What the commit writes: one draft, its contents as the version's page writes them (ids, not codes). */
export interface CurriculumDraft {
  readonly programmeId: string;
  readonly cohort: string;
  readonly label: string | undefined;
  readonly contents: Contents;
  /** The rows that make it. */
  readonly rows: readonly number[];
}

export interface CurriculumPlan {
  readonly rows: readonly CurriculumPlanRow[];
  readonly held: { readonly units: number; readonly asterisk: number; readonly electives: number };
  /** Null when nothing is to be written: every row an error, skipped, or already there. */
  readonly draft: CurriculumDraft | null;
  /** Each level and period with electives, so the person can give its bounds. */
  readonly electiveGroups: readonly { readonly level: number; readonly period: CurriculumPeriod; readonly courses: number; readonly units: number; readonly bounded: boolean }[];
}

// ─── Reading a sheet's words

const LEVEL_WORDS = '(?:LEVEL|LVL|L)';
/** A level as a heading or a cell says it: `200 LEVEL`, `200L`, `LEVEL 200`, `YEAR 2`, `2ND YEAR`, `PART 2`. */
const LEVEL_PHRASES: readonly RegExp[] = [
  new RegExp(`\\b([1-9])00\\s*${LEVEL_WORDS}\\b`, 'i'),
  new RegExp(`\\b${LEVEL_WORDS}\\s*([1-9])00\\b`, 'i'),
  /\b(?:YEAR|PART)\s*([1-9])\b/i,
  /\b([1-9])(?:ST|ND|RD|TH)\s+YEAR\b/i,
];
const ORDINALS: Readonly<Record<string, number>> = { FIRST: 1, '1ST': 1, HARMATTAN: 1, SECOND: 2, '2ND': 2, RAIN: 2, THIRD: 3, '3RD': 3 };
/** A semester as a heading says it: `FIRST SEMESTER`, `1ST SEMESTER`, `HARMATTAN SEMESTER`, `SEMESTER 1`. */
const SEMESTER_PHRASES: readonly RegExp[] = [/\b(FIRST|SECOND|THIRD|1ST|2ND|3RD|HARMATTAN|RAIN)\s+SEM(?:ESTER|\.)?(?=\s|$)/i, /\bSEM(?:ESTER|\.)?\s*([1-3])\b/i];
/** Words a heading may carry besides its level and semester. */
const HEADING_FILLER = new Set(['COURSES', 'COURSE', 'AND', 'OF', 'THE', 'FOR']);

/** A level's position from what a cell or heading says: one of the qualification's labels, or a number of hundreds. */
export function curriculumLevelOf(text: string, levels: CurriculumImportFrame['levels']): number | null {
  const t = collapseSpaces(text);
  const byLabel = levels.find((l) => wordKey(l.label) === wordKey(t) || compactKey(l.label) === compactKey(t));
  if (byLabel) return byLabel.position;
  const bare = /^([1-9])00$/.exec(t) ?? /^([1-9])$/.exec(t);
  const m = bare ?? LEVEL_PHRASES.map((r) => new RegExp(`^\\s*${r.source}\\s*$`, 'i').exec(t)).find((x) => x !== null) ?? null;
  const n = m?.[1] ? Number(m[1]) : null;
  return n !== null && levels.some((l) => l.position === n) ? n : null;
}

/** A period from what a cell says: a semester (`1`, `1st`, `First`, `Harmattan`, `First Semester`) or a special period by name. */
export function curriculumPeriodOf(text: string, periodTypes: CurriculumImportFrame['periodTypes']): CurriculumPeriod | null {
  const t = collapseSpaces(text).toUpperCase();
  const word = /^(FIRST|SECOND|THIRD|1ST|2ND|3RD|HARMATTAN|RAIN)(?:\s+SEM(?:ESTER|\.)?)?$/.exec(t);
  if (word?.[1]) return { semester: ORDINALS[word[1]] ?? 1 };
  const number = /^(?:SEM(?:ESTER|\.)?\s*)?([1-3])$/.exec(t);
  if (number?.[1]) return { semester: Number(number[1]) };
  const special = periodTypes.find((p) => wordKey(p.name) === wordKey(t) || wordKey(p.key) === wordKey(t));
  return special ? { special: special.key } : null;
}

/**
 * A heading cell: a level, a semester, or both, and nothing else but a few filler words and separators. A note that
 * mentions a semester in a sentence isn't one.
 */
export function curriculumHeadingOf(text: string, frame: Pick<CurriculumImportFrame, 'levels' | 'periodTypes'>): { level: number | null; period: CurriculumPeriod | null } | null {
  const raw = collapseSpaces(text.replace(/[—–\-:|,/()[\]]+/g, ' '));
  if (raw === '' || raw.length > 60) return null;
  let rest = raw.toUpperCase();
  let level: number | null = null;
  for (const r of LEVEL_PHRASES) {
    const m = r.exec(rest);
    if (m?.[1]) {
      level = Number(m[1]);
      rest = rest.replace(m[0], ' ');
      break;
    }
  }
  let period: CurriculumPeriod | null = null;
  for (const r of SEMESTER_PHRASES) {
    const m = r.exec(rest);
    if (m?.[1]) {
      period = { semester: ORDINALS[m[1]] ?? Number(m[1]) };
      rest = rest.replace(m[0], ' ');
      break;
    }
  }
  const left = collapseSpaces(rest)
    .split(' ')
    .filter((w) => w !== '' && !HEADING_FILLER.has(w));
  if (level === null && period === null) {
    // The whole cell one of the qualification's labels, or a special period's name.
    const byLabel = frame.levels.find((l) => wordKey(l.label) === wordKey(raw));
    if (byLabel) return { level: byLabel.position, period: null };
    const special = frame.periodTypes.find((p) => wordKey(p.name) === wordKey(raw));
    return special ? { level: null, period: { special: special.key } } : null;
  }
  if (left.length > 0) return null;
  if (level !== null && !frame.levels.some((l) => l.position === level)) return null;
  return { level, period };
}

/** A status as offices write it: letters (C, E, R) or words (Compulsory, Core, Elective, Required, GST/ENT). */
export function curriculumKindOf(text: string): EntryKind | null {
  const k = compactKey(text);
  if (['c', 'comp', 'compulsory', 'core', 'cmp', 'compulsorycourse', 'corecourse'].includes(k)) return 'COMPULSORY';
  if (['e', 'el', 'elec', 'elective', 'optional', 'opt', 'electivecourse'].includes(k)) return 'ELECTIVE';
  if (['r', 'req', 'required', 'gst', 'ent', 'gstent', 'universityrequired', 'generalstudies'].includes(k)) return 'REQUIRED';
  return null;
}

/** A code as a cell writes it, with or without an asterisk (a footnote's mark). */
export function curriculumCodeOf(text: string): { code: string | null; asterisk: boolean } {
  const asterisk = text.includes('*');
  return { code: normaliseCourseCode(text.replace(/\*/g, '')), asterisk };
}

// No `\s*` beside the capture, which can match spaces itself: CodeQL's polynomial-ReDoS rule (the capture is trimmed instead).
// Bounded, so a title with many unclosed "(prereq" can't make each try scan to the end (CodeQL's polynomial-ReDoS rule).
const TITLE_PREREQUISITE = /\(\s{0,3}pre[\s-]{0,3}(?:req(?:uisites?|s)?|requisites?)[:.-]?([^)]{0,200})\)/i;

/** A title's own prerequisites, as some offices write them: `Data Structures (Pre-req: CSC 201)`. */
export function titlePrerequisites(title: string): { title: string; prerequisites: string | null } {
  const m = TITLE_PREREQUISITE.exec(title);
  if (!m) return { title, prerequisites: null };
  return { title: collapseSpaces(title.replace(m[0], ' ')), prerequisites: m[1]?.trim() ?? '' };
}

export interface ReadPrerequisites {
  /** Each part's codes: a part of one code is that course; of several, one of them (`/` read as either, or `or`). */
  readonly parts: readonly (readonly string[])[];
  /** Some part couldn't be read as codes. */
  readonly unread: boolean;
}

/**
 * Prerequisites as a cell writes them: `CSC 201 & CSC 202`, `ACC101/ACC102`, `MTH 101/102`, `Nil`. Parts joined by `&`,
 * `,`, `;`, `+` or "and" are each needed; `/` joins two that are each needed too, unless the person says it means
 * either; "or" means either. A bare number takes the letters of the code before it.
 */
export function readPrerequisites(text: string, slash: 'ALL' | 'ONE_OF' = 'ALL'): ReadPrerequisites {
  if (cellValue(text) === null) return { parts: [], unread: false };
  const parts: string[][] = [];
  let unread = false;
  let letters: string | null = null;
  const codeOf = (token: string): string | null => {
    const t = token.trim();
    if (t === '') return null;
    if (/^\d{2,4}[A-Za-z]?$/.test(t) && letters !== null) return normaliseCourseCode(`${letters}${t}`);
    const c = normaliseCourseCode(t);
    if (c) letters = c.split(' ')[0] ?? null;
    return c;
  };
  // Split on the separators alone; each piece and token is trimmed (`\s*` around a separator backtracks quadratically).
  for (const piece of text.split(/&|,|;|\+|\band\b/i)) {
    if (piece.trim() === '') continue;
    const either = /\bor\b/i.test(piece);
    const alternatives = piece.split(/\/|\bor\b/i).filter((a) => a.trim() !== '');
    const codes = alternatives.map(codeOf);
    if (codes.some((c) => c === null)) {
      unread = true;
      continue;
    }
    const found = codes as string[];
    if (found.length > 1 && (either || slash === 'ONE_OF')) parts.push(found);
    else for (const c of found) parts.push([c]);
  }
  return { parts, unread };
}

/** Each version's entries, compared whole: the same courses at the same levels, periods and kinds. */
export function entriesSignature(entries: readonly Pick<Entry, 'courseId' | 'level' | 'period' | 'kind'>[]): string {
  return entries
    .map((e) => `${e.courseId.toLowerCase()}|${String(e.level)}|${periodKey(e.period)}|${e.kind}`)
    .sort()
    .join(';');
}

/** The codes a sheet names, as the plan reads them, for the catalogue's lookup. */
export function curriculumCodes(rows: readonly SourceRow[], layout: CurriculumLayout, prerequisiteRows: readonly SourceRow[]): string[] {
  const codes = new Set<string>();
  const addAll = (text: string | null) => {
    if (text === null) return;
    for (const part of readPrerequisites(text, layout.slash).parts) for (const c of part) codes.add(c);
  };
  for (const row of rows) {
    for (const b of layout.blocks) {
      const code = readCell(row, b.code).value;
      if (code !== null) {
        const c = curriculumCodeOf(code).code;
        if (c) codes.add(c);
      }
      addAll(readCell(row, b.prerequisites).value);
      const title = readCell(row, b.title).value;
      if (title !== null) addAll(titlePrerequisites(title).prerequisites);
    }
  }
  const sheet = layout.prerequisiteSheet;
  if (sheet) {
    for (const row of prerequisiteRows) {
      const c = curriculumCodeOf(row.cells[sheet.code] ?? '').code;
      if (c) codes.add(c);
      addAll(cellValue(row.cells[sheet.prerequisites]));
    }
  }
  return [...codes];
}

// ─── The plan

interface Found {
  readonly row: number;
  readonly course: CatalogueCourse;
  readonly level: number;
  readonly period: CurriculumPeriod;
  readonly kind: EntryKind;
  readonly units: number;
  readonly prerequisites: ReadPrerequisites;
}

const sameBounds = (b: ElectiveBounds, level: number, period: CurriculumPeriod) => b.level === level && periodKey(b.period) === periodKey(period);
const groupKey = (level: number, period: CurriculumPeriod) => `L${String(level)}-${periodKey(period)}`;

/** Spec 0048 Q24: the sheet's rows, read in order, into one draft. */
export function planCurriculumImport(rows: readonly SourceRow[], layout: CurriculumLayout, frame: CurriculumImportFrame): CurriculumPlan {
  const blocks = layout.blocks;
  // Each block's columns start where its first mapped column is; a heading inside them is that block's.
  const starts = blocks.map((b) => Math.min(...[b.code, b.title, b.units, b.status, b.prerequisites].flatMap((f) => (f ? [f.column] : []))));
  const blockOf = (column: number): number => {
    let found = 0;
    starts.forEach((s, i) => {
      if (column >= s) found = i;
    });
    return found;
  };
  let level: number | null = null;
  const periods: (CurriculumPeriod | null)[] = blocks.map(() => null);
  /** A heading row, read: a level applies to every block, a semester to the block its cell is in. */
  const heading = (row: SourceRow): { level: number | null; period: CurriculumPeriod | null } | null => {
    let seenLevel: number | null = null;
    let seenPeriod: CurriculumPeriod | null = null;
    let any = false;
    for (let column = 0; column < row.cells.length; column += 1) {
      const cell = row.cells[column] ?? '';
      const h = cellValue(cell) === null ? null : curriculumHeadingOf(cell, frame);
      if (!h) continue;
      any = true;
      if (h.level !== null) {
        seenLevel = h.level;
        level = h.level;
        // A new level starts its semesters again, unless the heading says one.
        if (h.period === null) periods.fill(null);
      }
      if (h.period !== null) {
        seenPeriod = h.period;
        periods[blockOf(column)] = h.period;
      }
    }
    return any ? { level: seenLevel, period: seenPeriod } : null;
  };
  for (const row of frame.above) heading(row);

  // The prerequisite sheet, by course code: its rows for one course are each needed.
  const elsewhere = new Map<string, string[]>();
  if (layout.prerequisiteSheet) {
    const s = layout.prerequisiteSheet;
    for (const row of frame.prerequisiteRows) {
      const c = curriculumCodeOf(row.cells[s.code] ?? '').code;
      const text = cellValue(row.cells[s.prerequisites]);
      if (c && text !== null) elsewhere.set(c, [...(elsewhere.get(c) ?? []), text]);
    }
  }

  const out: { n: number; outcome: CurriculumRowOutcome; errors: PlanNote[]; warnings: PlanNote[]; preview: CurriculumPreview }[] = [];
  const found: Found[] = [];
  const seenCourses = new Map<string, number>();
  let heldUnits = 0;
  let heldAsterisk = 0;

  for (const row of rows) {
    const errors: PlanNote[] = [];
    const warnings: PlanNote[] = [];
    const entries: CurriculumPreviewEntry[] = [];
    const rowFound: Found[] = [];
    let courseCells = 0;
    blocks.forEach((b, i) => {
      const codeCell = readCell(row, b.code);
      if (codeCell.value === null) return;
      const { code, asterisk } = curriculumCodeOf(codeCell.value);
      const unitsText = readCell(row, b.units).value;
      const unitsGiven = unitsText !== null && /^\d{1,3}$/.test(unitsText) ? Number(unitsText) : null;
      if (code === null) {
        // A repeated column heading reads "Course Code" and has no units; a mistyped code has them.
        if (unitsGiven !== null) {
          courseCells += 1;
          errors.push({ code: 'import.curriculum.code_invalid', detail: codeCell.value });
        }
        return;
      }
      courseCells += 1;
      const titleText = readCell(row, b.title).value;
      const titled = titleText === null ? null : titlePrerequisites(titleText);
      const texts = [readCell(row, b.prerequisites).value, titled?.prerequisites ?? null, ...(elsewhere.get(code) ?? [])].filter((t): t is string => t !== null);
      const prerequisites = texts.map((t) => readPrerequisites(t, layout.slash)).reduce<ReadPrerequisites>((a, r) => ({ parts: [...a.parts, ...r.parts], unread: a.unread || r.unread }), { parts: [], unread: false });
      if (prerequisites.unread) warnings.push({ code: 'import.curriculum.prerequisite_unread', detail: code });

      // Where it is: a column's value, or the headings above it.
      const levelText = readCell(row, layout.level).value;
      const at = layout.level ? (levelText === null ? null : curriculumLevelOf(levelText, frame.levels)) : level;
      if (at === null) errors.push({ code: layout.level && levelText !== null ? 'import.curriculum.level_unread' : 'import.curriculum.no_level', detail: levelText ?? code });
      const semesterText = readCell(row, layout.semester).value;
      const period = layout.semester ? (semesterText === null ? null : curriculumPeriodOf(semesterText, frame.periodTypes)) : (periods[i] ?? null);
      if (period === null) errors.push({ code: layout.semester && semesterText !== null ? 'import.curriculum.semester_unread' : 'import.curriculum.no_semester', detail: semesterText ?? code });

      // What it is: its status, or the footnote's asterisk, or compulsory.
      const statusText = readCell(row, b.status).value;
      let kind: EntryKind | null;
      if (statusText !== null) {
        kind = curriculumKindOf(statusText);
        if (kind === null) errors.push({ code: 'import.curriculum.status_unread', detail: statusText });
      } else if (asterisk) {
        kind = layout.asterisk ?? null;
        if (kind === null) {
          heldAsterisk += 1;
          warnings.push({ code: 'import.curriculum.asterisk', detail: code });
        }
      } else kind = layout.withoutStatus ?? 'COMPULSORY';

      const course = frame.courses.get(code);
      if (!course) errors.push({ code: 'import.curriculum.course_unknown', detail: code });
      else if (course.status === 'RETIRED') errors.push({ code: 'import.curriculum.course_retired', detail: code });
      else {
        if (seenCourses.has(course.id)) errors.push({ code: 'import.curriculum.course_twice', detail: code });
        seenCourses.set(course.id, row.n);
        if (unitsGiven !== null && unitsGiven !== course.units) {
          warnings.push({ code: 'import.curriculum.units_differ', detail: `${code}: ${String(unitsGiven)} / ${String(course.units)}` });
          if (!layout.catalogueUnits) heldUnits += 1;
        }
        if (titled && wordKey(titled.title) !== wordKey(course.title)) warnings.push({ code: 'import.curriculum.title_differs', detail: code });
        if (at !== null && period !== null && kind !== null) rowFound.push({ row: row.n, course, level: at, period, kind, units: course.units, prerequisites });
      }
      entries.push({
        code,
        title: course?.title ?? titled?.title ?? null,
        units: course?.units ?? unitsGiven,
        level: at,
        period,
        kind,
        asterisk,
        prerequisites: prerequisites.parts.flat(),
      });
    });

    if (courseCells === 0) {
      const h = heading(row);
      out.push({ n: row.n, outcome: 'skipped', errors: [], warnings: [], preview: { entries: [], heading: h } });
      if (!h) out[out.length - 1]?.warnings.push({ code: 'import.curriculum.not_a_course' });
      else out[out.length - 1]?.warnings.push({ code: 'import.curriculum.heading' });
      continue;
    }
    if (errors.length === 0) found.push(...rowFound);
    out.push({ n: row.n, outcome: errors.length > 0 ? 'error' : 'create', errors, warnings, preview: { entries, heading: null } });
  }

  // Prerequisites, as rules: a code outside the catalogue, or the course itself, is left out with a warning.
  const rowOf = new Map(found.map((f) => [f.course.id, f.row]));
  const warn = (n: number, note: PlanNote) => out.find((r) => r.n === n)?.warnings.push(note);
  const rules: Rule[] = [];
  for (const f of found) {
    const leaves: Condition[] = [];
    for (const part of f.prerequisites.parts) {
      const ids = part.flatMap((code) => {
        const c = frame.courses.get(code);
        if (!c || c.id === f.course.id) {
          warn(f.row, { code: 'import.curriculum.prerequisite_unknown', detail: code });
          return [];
        }
        return [c.id];
      });
      const unique = [...new Set(ids)];
      if (unique.length === 1 && unique[0]) leaves.push({ kind: 'PASSED', courseId: unique[0] });
      else if (unique.length > 1) leaves.push({ kind: 'ONE_OF', courseIds: unique });
    }
    const distinct = leaves.filter((l, i) => leaves.findIndex((x) => JSON.stringify(x) === JSON.stringify(l)) === i).slice(0, RULE_LIMITS.leaves);
    const [only] = distinct;
    if (distinct.length === 1 && only) rules.push({ courseId: f.course.id, kind: 'PREREQUISITE', condition: only });
    else if (distinct.length > 1) rules.push({ courseId: f.course.id, kind: 'PREREQUISITE', condition: { kind: 'ALL', of: distinct } });
  }
  const fail = (n: number | undefined, note: PlanNote) => {
    const r = out.find((x) => x.n === n);
    if (!r) return;
    r.errors.push(note);
    r.outcome = 'error';
  };
  const cycle = prerequisiteCycle(rules);
  if (cycle) for (const id of cycle) fail(rowOf.get(id), { code: 'import.curriculum.prerequisite_cycle', detail: found.find((f) => f.course.id === id)?.course.code ?? '' });

  // Electives: one group per level and period, with the bounds the person gave (Q24).
  const electiveGroups = new Map<string, { level: number; period: CurriculumPeriod; members: Found[] }>();
  for (const f of found) {
    if (f.kind !== 'ELECTIVE') continue;
    const k = groupKey(f.level, f.period);
    const g = electiveGroups.get(k) ?? { level: f.level, period: f.period, members: [] };
    g.members.push(f);
    electiveGroups.set(k, g);
  }
  let heldElectives = 0;
  const groups: Group[] = [];
  for (const [key, g] of electiveGroups) {
    const bounds = (layout.electives ?? []).find((b) => sameBounds(b, g.level, g.period));
    if (!bounds || [bounds.minCourses, bounds.maxCourses, bounds.minUnits, bounds.maxUnits].every((x) => x === null)) {
      heldElectives += 1;
      for (const m of g.members) warn(m.row, { code: 'import.curriculum.electives_unbounded', detail: m.course.code });
      continue;
    }
    const units = g.members.reduce((s, m) => s + m.units, 0);
    if ((bounds.minCourses ?? 0) > g.members.length || (bounds.minUnits ?? 0) > units) {
      for (const m of g.members) fail(m.row, { code: 'import.curriculum.electives_unreachable', detail: m.course.code });
      continue;
    }
    const levelLabel = frame.levels.find((l) => l.position === g.level)?.label ?? `Level ${String(g.level)}`;
    const periodName = g.period.special === undefined ? `semester ${String(g.period.semester)}` : (frame.periodTypes.find((p) => p.key === g.period.special)?.name ?? g.period.special);
    groups.push({
      key,
      name: `${levelLabel}, ${periodName} electives`.slice(0, 80),
      level: g.level,
      period: g.period,
      minCourses: bounds.minCourses,
      maxCourses: bounds.maxCourses,
      minUnits: bounds.minUnits,
      maxUnits: bounds.maxUnits,
      optionIds: [],
    });
  }

  // The draft, from the rows still to create.
  const creating = new Set(out.filter((r) => r.outcome === 'create').map((r) => r.n));
  const kept = found.filter((f) => creating.has(f.row));
  const keptIds = new Set(kept.map((f) => f.course.id));
  const placed = new Set(groups.map((g) => g.key));
  const contents: Contents = {
    entries: kept.map((f) => {
      const key = groupKey(f.level, f.period);
      return { courseId: f.course.id, level: f.level, period: f.period, kind: f.kind, group: f.kind === 'ELECTIVE' && placed.has(key) ? key : null, optionIds: [] };
    }),
    groups: groups.filter((g) => kept.some((f) => f.kind === 'ELECTIVE' && groupKey(f.level, f.period) === g.key)),
    rules: rules.filter((r) => keptIds.has(r.courseId)).filter((r) => coursesIn(r.condition).length > 0),
    requirements: [],
  };
  const held = { units: heldUnits, asterisk: heldAsterisk, electives: heldElectives };
  const holding = held.units + held.asterisk + held.electives > 0;
  // While something holds the commit, an elective without bounds has no group yet: the contents' own checks wait too.
  const problem = holding || kept.length === 0 ? null : contentsProblem(contents, { levels: frame.levels.length, periodTypes: frame.periodTypes.map((p) => p.key), optionIds: frame.optionIds });
  if (problem) for (const n of creating) fail(n, { code: 'import.curriculum.contents_invalid', detail: problem.message });

  // Q-C: a version of this programme for this cohort that already holds exactly these courses: nothing new.
  const exists = kept.length > 0 && !problem && frame.existing.has(entriesSignature(contents.entries));
  if (exists) for (const r of out) if (r.outcome === 'create') {
    r.outcome = 'exists';
    r.warnings.push({ code: 'import.curriculum.exists' });
  }
  const finalRows = out.filter((r) => r.outcome === 'create').map((r) => r.n);
  const draft: CurriculumDraft | null =
    finalRows.length === 0 || exists || problem ? null : { programmeId: layout.programmeId, cohort: layout.cohort, label: layout.label, contents, rows: finalRows };
  return {
    rows: out,
    held,
    draft,
    electiveGroups: [...electiveGroups.values()].map((g) => ({
      level: g.level,
      period: g.period,
      courses: g.members.length,
      units: g.members.reduce((s, m) => s + m.units, 0),
      bounded: groups.some((x) => x.key === groupKey(g.level, g.period)),
    })),
  };
}
