// Spec 0048 Q8 to Q15: what a version's contents must be to be saved, and what's checked before it's submitted.
import {
  comparePeriods,
  CURRICULUM_LIMITS,
  curriculumProblem,
  periodKey,
  CURRICULUM_SEMESTERS,
  type CurriculumProblem,
  type Entry,
  type Group,
  type CurriculumPeriod,
  type Requirement,
} from './curriculum.js';
import { coursesIn, prerequisiteCycle, ruleProblem, type Rule } from './rules.js';

export interface Contents {
  readonly entries: readonly Entry[];
  readonly groups: readonly Group[];
  readonly rules: readonly Rule[];
  readonly requirements: readonly Requirement[];
}

export const EMPTY_CONTENTS: Contents = Object.freeze({ entries: [], groups: [], rules: [], requirements: [] });

/** What the checks need to know about the programme and the institution. */
export interface CurriculumFrame {
  /** How many levels the programme's qualification has. */
  readonly levels: number;
  /** The institution's special period types, by key (Q8). */
  readonly periodTypes: readonly string[];
  /** The programme's options and combinations (Q12). */
  readonly optionIds: ReadonlySet<string>;
}

export interface CourseFacts {
  readonly units: number;
  readonly active: boolean;
}

/** What the submission checks also need: the courses as the catalogue has them, and the limits to compare with. */
export interface CheckFrame extends CurriculumFrame {
  readonly courses: ReadonlyMap<string, CourseFacts>;
  /** The units a student may register in a semester (`registration.unitLimits`). */
  readonly unitLimits: { readonly min: number; readonly max: number };
  /** The programme's units to graduate, when it has them (spec 0047 Q5). */
  readonly graduationUnits: number | null;
  /** The levels the programme spans (its normal duration, two semesters a level); an empty one past these isn't warned of. */
  readonly spannedLevels?: number;
}

const at = (level: number, period: CurriculumPeriod) => `${String(level)}|${periodKey(period)}`;

function periodProblem(p: CurriculumPeriod, frame: CurriculumFrame): CurriculumProblem | null {
  if (p.special === undefined) return (CURRICULUM_SEMESTERS as readonly number[]).includes(p.semester) ? null : curriculumProblem('curriculum.period_invalid', 'A semester is the first, second or third.');
  return frame.periodTypes.includes(p.special) ? null : curriculumProblem('curriculum.period_invalid', 'That kind of period isn’t one of the institution’s.');
}
const levelProblem = (level: number, frame: CurriculumFrame) =>
  Number.isInteger(level) && level >= 1 && level <= frame.levels ? null : curriculumProblem('curriculum.level_invalid', 'That level isn’t one of the programme’s.');
const optionsProblem = (ids: readonly string[], frame: CurriculumFrame) =>
  ids.some((o) => !frame.optionIds.has(o))
    ? curriculumProblem('curriculum.option_invalid', 'That option isn’t one of the programme’s.')
    : new Set(ids).size !== ids.length
      ? curriculumProblem('curriculum.option_repeated', 'An option is listed twice.')
      : null;
const bound = (n: number | null, max: number) => n === null || (Number.isInteger(n) && n >= 0 && n <= max);

function groupProblem(g: Group, frame: CurriculumFrame): CurriculumProblem | null {
  if (g.key.length === 0 || g.key.length > 40) return curriculumProblem('curriculum.group_invalid', 'Each group needs a key.');
  if (g.name.trim().length === 0 || g.name.length > CURRICULUM_LIMITS.groupName) return curriculumProblem('curriculum.group_name_invalid', 'Give each group a name of up to 80 characters.');
  const p = levelProblem(g.level, frame) ?? periodProblem(g.period, frame) ?? optionsProblem(g.optionIds, frame);
  if (p) return p;
  if (!bound(g.minCourses, CURRICULUM_LIMITS.courses) || !bound(g.maxCourses, CURRICULUM_LIMITS.courses) || !bound(g.minUnits, CURRICULUM_LIMITS.units) || !bound(g.maxUnits, CURRICULUM_LIMITS.units)) {
    return curriculumProblem('curriculum.group_bound_invalid', 'A group’s bounds are whole numbers.');
  }
  if (g.minCourses === null && g.maxCourses === null && g.minUnits === null && g.maxUnits === null) {
    return curriculumProblem('curriculum.group_unbounded', `Say how many courses or units to choose in ${g.name}.`);
  }
  if ((g.minCourses !== null && g.maxCourses !== null && g.minCourses > g.maxCourses) || (g.minUnits !== null && g.maxUnits !== null && g.minUnits > g.maxUnits)) {
    return curriculumProblem('curriculum.group_bound_order', `In ${g.name}, the least is more than the most.`);
  }
  return null;
}

function requirementProblem(r: Requirement, frame: CurriculumFrame, courses: ReadonlySet<string>): CurriculumProblem | null {
  const p = levelProblem(r.level, frame) ?? periodProblem(r.period, frame);
  if (p) return p;
  if (r.duration) {
    const max = r.duration.per === 'WEEKS' ? CURRICULUM_LIMITS.durationWeeks : CURRICULUM_LIMITS.durationMonths;
    if (!Number.isInteger(r.duration.amount) || r.duration.amount < 1 || r.duration.amount > max) {
      return curriculumProblem('curriculum.requirement_duration_invalid', `Give the duration as whole ${r.duration.per === 'WEEKS' ? 'weeks' : 'months'}, up to ${String(max)}.`);
    }
  }
  if (r.courseId !== null && !courses.has(r.courseId)) return curriculumProblem('curriculum.requirement_course_invalid', 'A requirement’s course must be one of this curriculum’s.');
  if (r.conditions !== null && r.conditions.length > CURRICULUM_LIMITS.conditions) return curriculumProblem('curriculum.requirement_conditions_long', 'Keep the conditions to 500 characters.');
  return null;
}

/**
 * Q8 to Q14: whether the contents can be saved at all. A draft in progress may still have an empty group or a bound it
 * can't reach yet (Q15 stops those at submission); it may not have anything that isn't true of its programme.
 */
export function contentsProblem(c: Contents, frame: CurriculumFrame): CurriculumProblem | null {
  if (c.entries.length > CURRICULUM_LIMITS.entries || c.groups.length > CURRICULUM_LIMITS.groups || c.rules.length > CURRICULUM_LIMITS.rules || c.requirements.length > CURRICULUM_LIMITS.requirements) {
    return curriculumProblem('curriculum.too_large', 'That’s more than a curriculum can hold.');
  }
  const groups = new Map<string, Group>();
  for (const g of c.groups) {
    const p = groupProblem(g, frame);
    if (p) return p;
    if (groups.has(g.key)) return curriculumProblem('curriculum.group_repeated', 'Two groups have the same key.');
    groups.set(g.key, g);
  }
  const courses = new Set<string>();
  for (const e of c.entries) {
    if (courses.has(e.courseId)) return curriculumProblem('curriculum.course_repeated', 'A course appears twice. Each course has one place in a curriculum.');
    courses.add(e.courseId);
    const p = levelProblem(e.level, frame) ?? periodProblem(e.period, frame) ?? optionsProblem(e.optionIds, frame);
    if (p) return p;
    if (e.kind === 'ELECTIVE') {
      const g = e.group === null ? undefined : groups.get(e.group);
      if (!g) return curriculumProblem('curriculum.elective_no_group', 'Every elective belongs to one of its level and period’s groups.');
      if (g.level !== e.level || periodKey(g.period) !== periodKey(e.period)) return curriculumProblem('curriculum.elective_wrong_group', 'An elective’s group is in the same level and period.');
    } else if (e.group !== null) {
      return curriculumProblem('curriculum.group_not_elective', 'Only an elective belongs to a group: a course everyone takes is compulsory.');
    }
  }
  const ruled = new Set<string>();
  for (const r of c.rules) {
    if (!courses.has(r.courseId)) return curriculumProblem('curriculum.rule_course_absent', 'A rule is on one of this curriculum’s courses.');
    const key = `${r.kind}|${r.courseId}`;
    if (ruled.has(key)) return curriculumProblem('curriculum.rule_repeated', 'A course has one prerequisite rule and one corequisite rule at most: join the conditions with “all of” or “any of”.');
    ruled.add(key);
    const p = ruleProblem(r, frame.levels);
    if (p) return p;
  }
  const cycle = prerequisiteCycle(c.rules);
  if (cycle) return curriculumProblem('curriculum.rule_cycle', 'These prerequisites go round in a circle, so none could ever be taken first.');
  for (const r of c.requirements) {
    const p = requirementProblem(r, frame, courses);
    if (p) return p;
  }
  return null;
}

/** The courses a version's rules and requirements name outside its entries: the use case checks they exist. */
export const coursesNamed = (c: Contents): string[] => [...new Set([...c.entries.map((e) => e.courseId), ...c.rules.flatMap((r) => coursesIn(r.condition))])];

export interface CheckResult {
  /** Q15: these stop submission. */
  readonly errors: readonly CurriculumProblem[];
  /** Q15: these go to the reviewers, and never block. */
  readonly warnings: readonly CurriculumProblem[];
}

const unitsOf = (frame: CheckFrame, courseId: string) => frame.courses.get(courseId)?.units ?? 0;

/** Q11: the fewest units a group can be satisfied with: its least courses, the smallest first, or its least units. */
function leastUnits(g: Group, entries: readonly Entry[], frame: CheckFrame): number {
  const units = entries.map((e) => unitsOf(frame, e.courseId)).sort((a, b) => a - b);
  const byCourses = units.slice(0, g.minCourses ?? 0).reduce((n, u) => n + u, 0);
  return Math.max(byCourses, g.minUnits ?? 0);
}

/** Q11: whether a group's bounds can be met by its entries at all. */
function reachable(g: Group, entries: readonly Entry[], frame: CheckFrame): boolean {
  const units = entries.map((e) => unitsOf(frame, e.courseId));
  const total = units.reduce((n, u) => n + u, 0);
  if (g.minCourses !== null && entries.length < g.minCourses) return false;
  if (g.minUnits !== null && total < g.minUnits) return false;
  // The least it can be satisfied with must fit under its most.
  if (g.maxUnits !== null && leastUnits(g, entries, frame) > g.maxUnits) return false;
  return true;
}

const levelName = (n: number) => `level ${String(n)}`;
const periodName = (p: CurriculumPeriod) => (p.special === undefined ? `semester ${String(p.semester)}` : p.special.replace(/_/g, ' '));

/** Q15: what stops a version being submitted, and what its reviewers are told. `labels` names each level for messages. */
export function curriculumChecks(c: Contents, frame: CheckFrame, labels: readonly string[] = []): CheckResult {
  const errors: CurriculumProblem[] = [];
  const warnings: CurriculumProblem[] = [];
  const label = (n: number) => labels[n - 1] ?? levelName(n);
  const structural = contentsProblem(c, frame);
  if (structural) errors.push(structural);
  if (c.entries.length === 0) errors.push(curriculumProblem('curriculum.check.empty', 'The curriculum has no courses yet.'));

  for (const e of c.entries) {
    const course = frame.courses.get(e.courseId);
    if (!course?.active) errors.push(curriculumProblem('curriculum.check.course_inactive', 'A course in it is retired. Replace it with an active course before submitting.'));
  }
  for (const g of c.groups) {
    const members = c.entries.filter((e) => e.group === g.key);
    if (members.length === 0) errors.push(curriculumProblem('curriculum.check.group_empty', `${g.name} has no courses to choose from.`));
    else if (!reachable(g, members, frame)) errors.push(curriculumProblem('curriculum.check.group_unreachable', `${g.name}’s bounds can’t be met with the courses in it.`));
  }

  // Each level and period's load: what everyone takes, against the most a student may register.
  const slots = new Map<string, { level: number; period: CurriculumPeriod; units: number }>();
  for (const e of c.entries) {
    const k = at(e.level, e.period);
    const slot = slots.get(k) ?? { level: e.level, period: e.period, units: 0 };
    if (e.kind !== 'ELECTIVE') slot.units += unitsOf(frame, e.courseId);
    slots.set(k, slot);
  }
  for (const s of [...slots.values()].sort((a, b) => a.level - b.level || comparePeriods(a.period, b.period))) {
    if (s.period.special === undefined && s.units > frame.unitLimits.max) {
      warnings.push(curriculumProblem('curriculum.check.load_high', `${label(s.level)}, ${periodName(s.period)}: ${String(s.units)} units before electives, over the ${String(frame.unitLimits.max)} a student may register.`));
    }
  }
  for (let level = 1; level <= Math.min(frame.levels, frame.spannedLevels ?? frame.levels); level += 1) {
    if (!c.entries.some((e) => e.level === level)) warnings.push(curriculumProblem('curriculum.check.level_empty', `${label(level)} has no courses.`));
  }

  // The least a student can graduate with, against the programme's units to graduate.
  if (frame.graduationUnits !== null) {
    const fixed = c.entries.filter((e) => e.kind !== 'ELECTIVE').reduce((n, e) => n + unitsOf(frame, e.courseId), 0);
    const chosen = c.groups.reduce((n, g) => n + leastUnits(g, c.entries.filter((e) => e.group === g.key), frame), 0);
    if (fixed + chosen < frame.graduationUnits) {
      warnings.push(curriculumProblem('curriculum.check.below_graduation', `The least a student can take is ${String(fixed + chosen)} units, under the programme’s ${String(frame.graduationUnits)} to graduate.`));
    }
  }

  // A prerequisite taught later than its course, or in the same period, can't be passed first.
  const place = new Map(c.entries.map((e) => [e.courseId, e]));
  for (const r of c.rules) {
    if (r.kind !== 'PREREQUISITE') continue;
    const course = place.get(r.courseId);
    if (!course) continue;
    for (const id of coursesIn(r.condition)) {
      const before = place.get(id);
      if (!before) continue;
      const later = before.level > course.level || (before.level === course.level && comparePeriods(before.period, course.period) >= 0);
      if (later) warnings.push(curriculumProblem('curriculum.check.prerequisite_later', 'A prerequisite is taught in the same period as its course, or later, so it can’t be passed first.'));
    }
  }
  return { errors: dedupe(errors), warnings: dedupe(warnings) };
}

/** The same message once: thirty retired courses are one thing to fix. */
function dedupe(ps: readonly CurriculumProblem[]): CurriculumProblem[] {
  const seen = new Set<string>();
  return ps.filter((p) => (seen.has(p.message) ? false : (seen.add(p.message), true)));
}
