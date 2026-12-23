// Spec 0048 PR D1: the words and shapes the curriculum screens use. Facts and rules come from the API; these only say
// them, and turn a version as read into the whole contents the editor writes back (PUT replaces everything).
import type { ResponseBody } from '@/lib/client-api';

export type Version = ResponseBody<'/api/v1/curricula/{id}', 'get'>;
export type VersionRow = ResponseBody<'/api/v1/curricula', 'get'>['data'][number];
export type Changes = ResponseBody<'/api/v1/curricula/{id}/changes', 'get'>;
export type Entry = Version['entries'][number];
export type Group = Version['groups'][number];
export type Rule = Version['rules'][number];
export type Requirement = Version['requirements'][number];
export type Condition = Rule['condition'];
export type Period = Entry['period'];
export type Kind = Entry['kind'];
export type Status = Version['status'];

export const STATUSES: Readonly<Record<Status, string>> = {
  DRAFT: 'Draft',
  IN_REVIEW: 'In review',
  RETURNED: 'Returned for correction',
  REJECTED: 'Turned down',
  APPROVED: 'Approved',
  PUBLISHED: 'Published',
};

/** Q9: what a course is in this curriculum. Required is the one set for every programme (General Studies). */
export const KINDS: Readonly<Record<Kind, string>> = { COMPULSORY: 'Compulsory', REQUIRED: 'Required', ELECTIVE: 'Elective' };
export const KIND_HINTS: Readonly<Record<Kind, string>> = {
  COMPULSORY: 'Every student of the programme takes it.',
  REQUIRED: 'Set for every programme, such as General Studies.',
  ELECTIVE: 'One of a choice, within the bounds of its group.',
};

export const REQUIREMENTS: Readonly<Record<Requirement['kind'], string>> = {
  SIWES: 'SIWES',
  TEACHING_PRACTICE: 'Teaching Practice',
  PROJECT: 'Project',
  PRACTICAL: 'Practical',
};

const ORDINAL = ['First', 'Second', 'Third'];

/** A semester by its number, or a special period by the institution's name for it. */
export function periodName(p: Period, types: readonly { key: string; name: string }[]): string {
  if ('special' in p) return types.find((t) => t.key === p.special)?.name ?? p.special;
  return `${ORDINAL[p.semester - 1] ?? String(p.semester)} semester`;
}
export const periodKey = (p: Period): string => ('special' in p ? `P:${p.special}` : `S${String(p.semester)}`);
export const samePeriod = (a: Period, b: Period) => periodKey(a) === periodKey(b);

export const levelName = (position: number, levels: readonly { position: number; label: string }[]) =>
  levels.find((l) => l.position === position)?.label ?? `Level ${String(position)}`;

/** The periods a level shows: its semesters (the first two always), then any special period it holds. */
export function periodsOf(level: number, v: Pick<Version, 'entries' | 'groups' | 'requirements'>): Period[] {
  const held = [...v.entries, ...v.groups, ...v.requirements].filter((x) => x.level === level).map((x) => x.period);
  const semesters = new Set<number>([1, 2]);
  const specials = new Set<string>();
  for (const p of held) {
    if ('special' in p) specials.add(p.special);
    else semesters.add(p.semester);
  }
  return [...[...semesters].sort().map((semester): Period => ({ semester })), ...[...specials].sort().map((special): Period => ({ special }))];
}

/** Q4: the cohort it applies from, as people say it. */
export const appliesFrom = (cohort: string) => `Students admitted from ${cohort} onward`;

/** A session as the API takes it: two years in a row, the second one after the first. */
export const sessionProblem = (s: string): string | null => {
  const m = /^(\d{4})\/(\d{4})$/.exec(s.trim());
  return m && Number(m[2]) === Number(m[1]) + 1 ? null : 'Write the cohort as two years in a row, such as 2026/2027.';
};

/** The next session after this one: 2025/2026 → 2026/2027. */
export function nextSession(s: string): string {
  const m = /^(\d{4})\/(\d{4})$/.exec(s);
  return m ? `${String(Number(m[1]) + 1)}/${String(Number(m[2]) + 1)}` : s;
}

/** The session being admitted today, with sessions starting in September (spec 0048 A5, until S6 makes sessions). */
export function admittingNow(now = new Date()): string {
  const [y, mo] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: 'numeric' }).format(now).split('-').map(Number);
  const start = (mo ?? 1) >= 9 ? (y ?? 2025) : (y ?? 2025) - 1;
  return `${String(start)}/${String(start + 1)}`;
}

/** A condition, said plainly: "CSC 201 and CSC 202", "one of MTH 101 or MTH 102", "30 units passed". */
export function conditionWords(c: Condition, code: (id: string) => string, levels: readonly { position: number; label: string }[]): string {
  switch (c.kind) {
    case 'PASSED':
      return code(c.courseId);
    case 'TAKEN':
      return `${code(c.courseId)} taken`;
    case 'ONE_OF':
      return `one of ${c.courseIds.map(code).join(' or ')}`;
    case 'UNITS':
      return `${String(c.atLeast)} units passed`;
    case 'LEVEL':
      return `${levelName(c.level, levels)} completed`;
    case 'ALL':
    case 'ANY': {
      const parts = c.of.map((x) => {
        const w = conditionWords(x, code, levels);
        return x.kind === 'ALL' || x.kind === 'ANY' ? `(${w})` : w;
      });
      return parts.join(c.kind === 'ALL' ? ' and ' : ' or ');
    }
  }
}

/** The editor's simple prerequisite: passed, every one of these courses. Null when the rule is more than that. */
export function simpleNeeds(c: Condition): string[] | null {
  if (c.kind === 'PASSED') return [c.courseId];
  if (c.kind === 'ALL' && c.of.every((x) => x.kind === 'PASSED')) return c.of.map((x) => (x as { courseId: string }).courseId);
  return null;
}
export function needsCondition(ids: readonly string[]): Condition | null {
  const [first] = ids;
  if (!first) return null;
  if (ids.length === 1) return { kind: 'PASSED', courseId: first };
  return { kind: 'ALL', of: ids.map((courseId) => ({ kind: 'PASSED' as const, courseId })) };
}

export type Body = {
  entries: { courseId: string; level: number; period: Period; kind: Kind; group: string | null; optionIds: string[] }[];
  groups: { key: string; name: string; level: number; period: Period; minCourses: number | null; maxCourses: number | null; minUnits: number | null; maxUnits: number | null; optionIds: string[] }[];
  rules: { courseId: string; kind: Rule['kind']; condition: Condition }[];
  requirements: Requirement[];
};

/** The version as read, as the whole contents to write back. */
export function bodyOf(v: Pick<Version, 'entries' | 'groups' | 'rules' | 'requirements'>): Body {
  return {
    entries: v.entries.map((e) => ({ courseId: e.course.id, level: e.level, period: e.period, kind: e.kind, group: e.group, optionIds: [...e.optionIds] })),
    groups: v.groups.map((g) => ({
      key: g.key,
      name: g.name,
      level: g.level,
      period: g.period,
      minCourses: g.minCourses,
      maxCourses: g.maxCourses,
      minUnits: g.minUnits,
      maxUnits: g.maxUnits,
      optionIds: [...g.optionIds],
    })),
    rules: v.rules.map((r) => ({ courseId: r.courseId, kind: r.kind, condition: r.condition })),
    requirements: v.requirements.map((r) => ({ ...r })),
  };
}

/** A group's bounds, said plainly: "Choose 2 to 4 units", "Choose 1 course". */
export function boundsWords(g: Pick<Group, 'minCourses' | 'maxCourses' | 'minUnits' | 'maxUnits'>): string {
  const range = (min: number | null, max: number | null, one: string, many: string) => {
    const noun = (n: number) => (n === 1 ? one : many);
    if (min !== null && max !== null) return min === max ? `${String(min)} ${noun(min)}` : `${String(min)} to ${String(max)} ${many}`;
    if (min !== null) return `at least ${String(min)} ${noun(min)}`;
    if (max !== null) return `at most ${String(max)} ${noun(max)}`;
    return null;
  };
  const parts = [range(g.minCourses, g.maxCourses, 'course', 'courses'), range(g.minUnits, g.maxUnits, 'unit', 'units')].filter((x): x is string => x !== null);
  return parts.length > 0 ? `Choose ${parts.join(', and ')}` : 'Choose any';
}

/** A placement, as "200 Level, Second semester, elective". */
export const placementWords = (p: { level: number; period: Period; kind: Kind }, v: Pick<Version, 'levels' | 'periodTypes'>) =>
  `${levelName(p.level, v.levels)}, ${periodName(p.period, v.periodTypes)}, ${KINDS[p.kind].toLowerCase()}`;

// ─── The review (spec 0048 PR D2a)

export type Review = NonNullable<Version['review']>;
export type Stage = Review['stages'][number];
export type RegulatorDecision = Version['regulatorDecisions'][number];
export type Chain = ResponseBody<'/api/v1/curriculum/chain', 'get'>;
export type Desk = ResponseBody<'/api/v1/curriculum/desk', 'get'>;

/** A stage's state, as its row says it. */
export const STAGE_STATES: Readonly<Record<Stage['state'], string>> = {
  APPROVED: 'Approved',
  RETURNED: 'Returned for correction',
  REJECTED: 'Turned down',
  WAITING: 'Waiting for a decision',
  PENDING: 'Not reached yet',
};

/** A submission's status, as the review's heading says it. */
export const SUBMISSION_STATES: Readonly<Record<Review['status'], string>> = {
  OPEN: 'In review',
  APPROVED: 'Approved through every stage',
  RETURNED: 'Returned for correction',
  REJECTED: 'Turned down',
  WITHDRAWN: 'Withdrawn by its preparer',
};

export const OUTCOMES: Readonly<Record<RegulatorDecision['outcome'], string>> = {
  APPROVED: 'Approved',
  APPROVED_WITH_CONDITIONS: 'Approved with conditions',
  NOT_APPROVED: 'Not approved',
};

/** A day (YYYY-MM-DD) or an instant, as people read it in Lagos: "16 Dec 2026". */
export function dayWords(value: string): string {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00Z`) : new Date(value);
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', year: 'numeric' }).format(d);
}
