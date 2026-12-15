// Spec 0047 PR D2: the words the course and equivalence screens use. Facts and rules come from the API; these only say them.
import type { ResponseBody } from '@/lib/client-api';

export type CourseRow = ResponseBody<'/api/v1/courses', 'get'>['data'][number];
export type Course = ResponseBody<'/api/v1/courses/{id}', 'get'>;
export type CourseChange = ResponseBody<'/api/v1/courses/{id}/history', 'get'>['data'][number];
export type Equivalence = ResponseBody<'/api/v1/equivalences/{id}', 'get'>;
export type EquivalenceCourse = Equivalence['passed'][number];
export type Show = 'TO_DECIDE' | 'WAITING' | 'APPROVED' | 'ENDED' | 'TURNED_DOWN';

export const COURSE_STATUSES = { ACTIVE: 'Active', RETIRED: 'Retired' } as const;
export const SEMESTERS: Readonly<Record<number, string>> = { 1: 'First semester', 2: 'Second semester', 3: 'Third semester' };

/** Q17: contact hours by component, as the institution's document states them. */
export const COMPONENTS = {
  THEORY: 'Theory',
  TUTORIAL: 'Tutorial',
  PRACTICAL: 'Practical',
  WORKSHOP: 'Workshop',
  LABORATORY: 'Laboratory',
  STUDIO: 'Studio',
  FIELDWORK: 'Fieldwork',
} as const;
export type Component = keyof typeof COMPONENTS;
export const PER = { WEEK: 'a week', SEMESTER: 'a semester' } as const;

export const CHANGE_WORDS: Readonly<Record<CourseChange['kinds'][number], string>> = {
  CREATED: 'Added',
  RETITLED: 'Retitled',
  DESCRIBED: 'Description changed',
  UNITS_CHANGED: 'Units changed',
  LEVEL_CHANGED: 'Level changed',
  SEMESTER_CHANGED: 'Semester changed',
  CODE_CORRECTED: 'Code corrected',
  OWNER_CHANGED: 'Given to another unit',
  TAGS_CHANGED: 'Tags changed',
  CONTACT_HOURS_CHANGED: 'Contact hours changed',
  RETIRED: 'Retired',
  REACTIVATED: 'Brought back',
};

/** The equivalence lists, in the order a decider reads them. */
export const SHOWS: Readonly<Record<Show, { tab: string; title: string; empty: string }>> = {
  TO_DECIDE: { tab: 'Yours to decide', title: 'Waiting for your decision', empty: 'Nothing is waiting for your decision.' },
  WAITING: { tab: 'Waiting', title: 'Waiting for a decision', empty: 'Nothing is waiting for a decision.' },
  APPROVED: { tab: 'Approved', title: 'Approved', empty: 'No equivalence has been approved yet.' },
  ENDED: { tab: 'Ended', title: 'Ended from a session', empty: 'No equivalence has been ended.' },
  TURNED_DOWN: { tab: 'Turned down', title: 'Turned down or withdrawn', empty: 'Nothing has been turned down or withdrawn.' },
};
export const SHOW_KEYS = Object.keys(SHOWS) as Show[];

export const EQUIVALENCE_STATUSES = { PROPOSED: 'Waiting for a decision', APPROVED: 'Approved', REJECTED: 'Turned down', WITHDRAWN: 'Withdrawn' } as const;

/** "3 units", "1 unit". */
export const creditUnits = (n: number) => `${String(n)} ${n === 1 ? 'unit' : 'units'}`;
/** "CSC 101 and CSC 102". */
export const codes = (cs: readonly { code: string }[]) => {
  const all = cs.map((c) => c.code);
  return all.length <= 1 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all.at(-1) ?? ''}`;
};

/**
 * Q21: sessions are written `2025/2026` until S6 creates them. The one today falls in begins in September `[VERIFY]`:
 * only a default for the person to change, never a rule.
 */
export function sessionOn(day: string): string {
  const [y = 0, m = 1] = day.split('-').map(Number);
  const start = m >= 9 ? y : y - 1;
  return `${String(start)}/${String(start + 1)}`;
}
/** A few sessions either side of today's, newest last: what a proposal usually applies from or ends from. */
export function sessionsAround(day: string, before = 6, after = 3): string[] {
  const start = Number(sessionOn(day).slice(0, 4));
  return Array.from({ length: before + after + 1 }, (_, i) => start - before + i).map((y) => `${String(y)}/${String(y + 1)}`);
}

/** An equivalence in a line, in the glossary's words: "CSC 101 counts for CSC 201"; "… count for one another". */
export function pairWords(e: { passed: readonly { code: string }[]; countsAs: readonly { code: string }[]; oneWay: boolean }): string {
  if (!e.oneWay) return `${codes(e.passed)} and ${codes(e.countsAs)} count for one another`;
  return `${codes(e.passed)} ${e.passed.length === 1 ? 'counts' : 'count'} for ${codes(e.countsAs)}`;
}
