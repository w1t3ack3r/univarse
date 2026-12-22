// Spec 0048 (P2-S5): a programme's curriculum, for an admission cohort and the ones after it. Pure: the use cases load,
// these decide. Rules are the institution's data, never `if (tenant === …)` (CLAUDE.md invariant 4).
import { isSessionName, sessionProblem } from '../catalogue/programme.js';

export interface CurriculumProblem {
  readonly code: string;
  readonly message: string;
}
export const curriculumProblem = (code: string, message: string): CurriculumProblem => ({ code, message });

/** Q5: the six states. `RETIRED` isn't one: a newer version supersedes, and the older stays for its cohorts (Q4). */
export const CURRICULUM_STATES = ['DRAFT', 'IN_REVIEW', 'RETURNED', 'REJECTED', 'APPROVED', 'PUBLISHED'] as const;
export type CurriculumState = (typeof CURRICULUM_STATES)[number];
/** Q6: the states whose contents can change. */
export const EDITABLE_STATES: readonly CurriculumState[] = ['DRAFT', 'RETURNED'];

/** Q9: what an entry is to its programme. */
export const ENTRY_KINDS = ['COMPULSORY', 'REQUIRED', 'ELECTIVE'] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

/**
 * Q8: a period is a semester by number, or a special period of one of the institution's period types (by key:
 * `siwes`, `teaching_practice`, `summer`, `industrial_attachment`). S6 creates the actual periods.
 */
export type CurriculumPeriod = { readonly semester: number; readonly special?: undefined } | { readonly semester?: undefined; readonly special: string };
export const CURRICULUM_SEMESTERS = [1, 2, 3] as const;
export const periodKey = (p: CurriculumPeriod): string => (p.special === undefined ? `S${String(p.semester)}` : `P:${p.special}`);
/** Semesters first, in order, then special periods by key: the order a page lists them in. */
export const comparePeriods = (a: CurriculumPeriod, b: CurriculumPeriod): number => {
  if (a.special === undefined && b.special === undefined) return a.semester - b.semester;
  if (a.special === undefined) return -1;
  if (b.special === undefined) return 1;
  return a.special.localeCompare(b.special);
};

/** Q8: a level is its position in the qualification's labels, from 1. A label can be renamed; its position stays. */
export interface Entry {
  readonly courseId: string;
  readonly level: number;
  readonly period: CurriculumPeriod;
  readonly kind: EntryKind;
  /** Q11: the elective group, by its key within the version. Only an elective has one, and every elective does. */
  readonly group: string | null;
  /** Q12: limited to these options; empty is every option. */
  readonly optionIds: readonly string[];
}

/** Q11: at least one bound. Courses are counted, units summed. */
export interface Group {
  readonly key: string;
  readonly name: string;
  readonly level: number;
  readonly period: CurriculumPeriod;
  readonly minCourses: number | null;
  readonly maxCourses: number | null;
  readonly minUnits: number | null;
  readonly maxUnits: number | null;
  readonly optionIds: readonly string[];
}

/** Q14: configuration only. The duration is as stated, never converted. */
export const REQUIREMENT_KINDS = ['SIWES', 'TEACHING_PRACTICE', 'PROJECT', 'PRACTICAL'] as const;
export type RequirementKind = (typeof REQUIREMENT_KINDS)[number];
export interface Requirement {
  readonly kind: RequirementKind;
  readonly level: number;
  readonly period: CurriculumPeriod;
  readonly duration: { readonly amount: number; readonly per: 'WEEKS' | 'MONTHS' } | null;
  /** A course that is also this requirement (a SIWES course, a project course). It must be one of the version's entries. */
  readonly courseId: string | null;
  readonly conditions: string | null;
}

export const CURRICULUM_LIMITS = Object.freeze({
  entries: 600,
  groups: 120,
  rules: 600,
  requirements: 40,
  groupName: 80,
  conditions: 500,
  label: 20,
  edition: 60,
  notes: 2000,
  /** Units in a group's bound, and in a rule's "at least" (a programme's whole load is under this). */
  units: 600,
  courses: 60,
  durationWeeks: 104,
  durationMonths: 24,
});

// ─── Versions (Q3, Q4)

/** `2025.1`: digits, a dot, digits; or anything the institution already uses, letters, digits, dots, hyphens. */
const LABEL = /^[A-Za-z0-9][A-Za-z0-9.-]{0,19}$/;

export function versionLabelProblem(label: string): CurriculumProblem | null {
  return LABEL.test(label) ? null : curriculumProblem('curriculum.label_invalid', 'Give the version a label of letters, digits, dots and hyphens, such as 2025.1.');
}

/** Q3: the cohort a version applies from, written `2025/2026` until S6 (spec 0047 Q21). */
export function cohortProblem(cohort: string): CurriculumProblem | null {
  const p = sessionProblem(cohort);
  return p ? curriculumProblem('curriculum.cohort_invalid', p.message) : null;
}

/** Q3: the label suggested for a new version: the cohort's first year, then the next number free for it (`2025.1`, `2025.2`). */
export function suggestLabel(cohort: string, taken: readonly string[]): string {
  const year = isSessionName(cohort) ? cohort.slice(0, 4) : 'v';
  const used = new Set(taken.map((t) => t.toLowerCase()));
  let n = 1;
  while (used.has(`${year}.${String(n)}`)) n += 1;
  return `${year}.${String(n)}`;
}

export interface PublishedVersion {
  readonly id: string;
  readonly cohort: string;
}

/**
 * Q4: the version for a cohort is the latest published one whose cohort is that one or earlier. Null before the first.
 * Sessions written `YYYY/YYYY` sort as text in time order.
 */
export function versionFor<T extends PublishedVersion>(published: readonly T[], cohort: string): T | null {
  let best: T | null = null;
  for (const v of published) if (v.cohort <= cohort && (best === null || v.cohort > best.cohort)) best = v;
  return best;
}

/**
 * Q25: the cohort being admitted on a day (`YYYY-MM-DD`), for "the version new students get now", when the institution has
 * no active session (spec 0049 Q5: otherwise it's the active one). A session is taken to begin in September `[VERIFY]`.
 */
export function admissionSessionOn(day: string): string {
  const year = Number(day.slice(0, 4));
  const start = Number(day.slice(5, 7)) >= 9 ? year : year - 1;
  return `${String(start)}/${String(start + 1)}`;
}
