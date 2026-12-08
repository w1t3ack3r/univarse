// Spec 0047 Q15 to Q18: a course's rules, as pure functions. The API checks them before it writes; the database holds the
// ones that outlast a bug here (one code per course for ever, a code's lock, the history).
import type { UnitState, UnitTypeKind } from '../org/tree.js';
import { catalogueProblem as problem, type CatalogueProblem } from './programme.js';

export const COURSE_STATUSES = Object.freeze(['ACTIVE', 'RETIRED'] as const);
export type CourseStatus = (typeof COURSE_STATUSES)[number];
/** Q17, in the order they're shown. */
export const CONTACT_COMPONENTS = Object.freeze(['THEORY', 'TUTORIAL', 'PRACTICAL', 'WORKSHOP', 'LABORATORY', 'STUDIO', 'FIELDWORK'] as const);
export type ContactComponent = (typeof CONTACT_COMPONENTS)[number];
export const CONTACT_PERIODS = Object.freeze(['WEEK', 'SEMESTER'] as const);
export type ContactPeriod = (typeof CONTACT_PERIODS)[number];

/** `[VERIFY]` until the pilot's real files test them. */
export const COURSE_LIMITS = Object.freeze({ maxCourses: 30_000, maxUnits: 60, maxTags: 20, semesters: 3 });

// ─── The code (Q15)

const separators = /[\s\-‐-―]+/g;
const compact = (raw: string) => raw.replace(separators, '').toUpperCase();

/** Q15: letters, digits, and a letter at the end if there is one: `csc-101`, `CSC101` and `CSC  101` are all `CSC 101`. Null if it isn't a code. */
export function normaliseCourseCode(raw: string): string | null {
  const m = /^([A-Z]{2,6})(\d{2,4}[A-Z]?)$/.exec(compact(raw));
  return m ? `${m[1] ?? ''} ${m[2] ?? ''}` : null;
}
export const courseCodeProblem = (): CatalogueProblem =>
  problem('catalogue.course.code_invalid', 'A course code is 2 to 6 letters, then 2 to 4 digits, and a last letter if it has one, such as CSC 101.');

/** What to look for in the codes when someone types this: `csc1` finds `CSC 101`. Null when it can't be part of one. */
export function courseCodeSearch(typed: string): string | null {
  const m = /^([A-Z]{0,6})(\d{0,4}[A-Z]?)$/.exec(compact(typed));
  if (!m || m[0] === '') return null;
  return [m[1], m[2]].filter((part) => part !== '').join(' ');
}

// ─── Units, semester and owner (Q15)

/** Q15: a whole number from 0 (a required course that earns none) to 60. */
export const creditUnitsProblem = (units: number): CatalogueProblem | null =>
  Number.isInteger(units) && units >= 0 && units <= COURSE_LIMITS.maxUnits
    ? null
    : problem('catalogue.course.units_invalid', `Credit units are a whole number from 0 to ${String(COURSE_LIMITS.maxUnits)}.`);

export const usualSemesterProblem = (semester: number): CatalogueProblem | null =>
  Number.isInteger(semester) && semester >= 1 && semester <= COURSE_LIMITS.semesters
    ? null
    : problem('catalogue.course.semester_invalid', `The usual semester is a number from 1 to ${String(COURSE_LIMITS.semesters)}.`);

/** Q15: any active unit except the root. An administrative one may own a course: a General Studies directorate does. */
export function courseOwnerProblem(u: { readonly state: UnitState; readonly kind: UnitTypeKind | null }): CatalogueProblem | null {
  if (u.kind === null) return problem('catalogue.course.owner_root', 'A course belongs to a unit, not to the institution as a whole.');
  return u.state === 'ACTIVE' ? null : problem('catalogue.course.owner_inactive', 'That unit isn’t active.');
}

// ─── Contact hours (Q17)

export interface ContactHours {
  readonly component: ContactComponent;
  /** A decimal as text, to one place at most: `3`, `1.5`. Never a float. */
  readonly hours: string;
  readonly per: ContactPeriod;
}

/** `3.0`, `03` and `3` are all `3`. Null unless it's more than 0, below 10,000, with one decimal place at most. */
export function normaliseHours(raw: string): string | null {
  const m = /^0*(\d{1,4})(?:\.(\d))?$/.exec(raw.trim());
  if (!m) return null;
  const hours = m[2] === undefined || m[2] === '0' ? (m[1] ?? '') : `${m[1] ?? ''}.${m[2]}`;
  return /[1-9]/.test(hours) ? hours : null;
}

/** Q17: each component once, as the institution's document states it, in the order shown. Never converted. */
export function contactHours(given: readonly ContactHours[]): { readonly ok: readonly ContactHours[] } | { readonly problem: CatalogueProblem } {
  const byComponent = new Map<ContactComponent, ContactHours>();
  for (const h of given) {
    const hours = normaliseHours(h.hours);
    if (hours === null) return { problem: problem('catalogue.course.hours_invalid', 'Give contact hours as a number above 0, with at most one decimal place. Leave out what the course doesn’t have.') };
    if (byComponent.has(h.component)) return { problem: problem('catalogue.course.hours_repeated', 'A kind of contact hour is listed twice.') };
    byComponent.set(h.component, { component: h.component, hours, per: h.per });
  }
  return { ok: CONTACT_COMPONENTS.flatMap((c) => byComponent.get(c) ?? []) };
}
