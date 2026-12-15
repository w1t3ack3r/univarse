// Spec 0048 Q13 (spec 0040 Q15): prerequisites and corequisites are rules, not a column. A rule is a tree of conditions
// joined by AND and OR, at most three deep. S5 stores and checks them; registration evaluates them in Phase 4, with
// `evaluateCondition` below, tested here against fixtures.
import { CURRICULUM_LIMITS, curriculumProblem, type CurriculumProblem } from './curriculum.js';

export type Condition =
  /** Passed the course. */
  | { readonly kind: 'PASSED'; readonly courseId: string }
  /** Registered for the course and sat it, whatever the result (docs/04 §5's `TAKEN`). */
  | { readonly kind: 'TAKEN'; readonly courseId: string }
  /** Passed one of these, at least two. */
  | { readonly kind: 'ONE_OF'; readonly courseIds: readonly string[] }
  /** At least this many units passed, in all. */
  | { readonly kind: 'UNITS'; readonly atLeast: number }
  /** Every level up to and including this one completed (by its position, as an entry's level). */
  | { readonly kind: 'LEVEL'; readonly level: number }
  /** All of these, at least two. */
  | { readonly kind: 'ALL'; readonly of: readonly Condition[] }
  /** Any of these, at least two. */
  | { readonly kind: 'ANY'; readonly of: readonly Condition[] };

export const RULE_KINDS = ['PREREQUISITE', 'COREQUISITE'] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

/** A rule on one of the version's courses. One prerequisite and one corequisite at most per course. */
export interface Rule {
  readonly courseId: string;
  readonly kind: RuleKind;
  readonly condition: Condition;
}

export const RULE_LIMITS = Object.freeze({ depth: 3, leaves: 20 });

/** Every course a condition names. */
export function coursesIn(c: Condition): string[] {
  switch (c.kind) {
    case 'PASSED':
    case 'TAKEN':
      return [c.courseId];
    case 'ONE_OF':
      return [...c.courseIds];
    case 'UNITS':
    case 'LEVEL':
      return [];
    case 'ALL':
    case 'ANY':
      return c.of.flatMap(coursesIn);
  }
}

/** How deep "all of" and "any of" nest: a single condition is 0, "all of" two courses is 1. */
const depthOf = (c: Condition): number => (c.kind === 'ALL' || c.kind === 'ANY' ? 1 + Math.max(...c.of.map(depthOf)) : 0);
const leavesOf = (c: Condition): number => (c.kind === 'ALL' || c.kind === 'ANY' ? c.of.reduce((n, x) => n + leavesOf(x), 0) : 1);

function shapeProblem(c: Condition, levels: number): CurriculumProblem | null {
  switch (c.kind) {
    case 'PASSED':
    case 'TAKEN':
      return null;
    case 'ONE_OF':
      if (c.courseIds.length < 2) return curriculumProblem('curriculum.rule.one_of_short', '“One of” needs at least two courses.');
      if (new Set(c.courseIds).size !== c.courseIds.length) return curriculumProblem('curriculum.rule.course_repeated', 'A course is named twice in one “one of”.');
      return null;
    case 'UNITS':
      return Number.isInteger(c.atLeast) && c.atLeast >= 1 && c.atLeast <= CURRICULUM_LIMITS.units
        ? null
        : curriculumProblem('curriculum.rule.units_invalid', `Give the units as a whole number from 1 to ${String(CURRICULUM_LIMITS.units)}.`);
    case 'LEVEL':
      return Number.isInteger(c.level) && c.level >= 1 && c.level <= levels ? null : curriculumProblem('curriculum.rule.level_invalid', 'That level isn’t one of the programme’s.');
    case 'ALL':
    case 'ANY':
      if (c.of.length < 2) return curriculumProblem('curriculum.rule.group_short', '“All of” and “any of” need at least two conditions.');
      for (const x of c.of) {
        const p = shapeProblem(x, levels);
        if (p) return p;
      }
      return null;
  }
}

/**
 * Q13: a rule that can be stored. Three deep at most, twenty conditions at most, never naming its own course. `levels` is how
 * many levels the programme's qualification has.
 */
export function ruleProblem(rule: Rule, levels: number): CurriculumProblem | null {
  const shape = shapeProblem(rule.condition, levels);
  if (shape) return shape;
  if (depthOf(rule.condition) > RULE_LIMITS.depth) return curriculumProblem('curriculum.rule.too_deep', 'A rule can nest “all of” and “any of” at most three deep.');
  if (leavesOf(rule.condition) > RULE_LIMITS.leaves) return curriculumProblem('curriculum.rule.too_long', `A rule can have at most ${String(RULE_LIMITS.leaves)} conditions.`);
  if (coursesIn(rule.condition).includes(rule.courseId)) return curriculumProblem('curriculum.rule.own_course', 'A course can’t be its own prerequisite or corequisite.');
  return null;
}

/**
 * Q13: a cycle among the version's prerequisites (A needs B, B needs C, C needs A), as the courses in it, in order, or null.
 * Corequisites don't count: two courses taken together may each name the other.
 */
export function prerequisiteCycle(rules: readonly Rule[]): string[] | null {
  const needs = new Map<string, string[]>();
  for (const r of rules) if (r.kind === 'PREREQUISITE') needs.set(r.courseId, [...(needs.get(r.courseId) ?? []), ...coursesIn(r.condition)]);
  const state = new Map<string, 'open' | 'done'>();
  const path: string[] = [];
  const visit = (id: string): string[] | null => {
    const s = state.get(id);
    if (s === 'done') return null;
    if (s === 'open') return path.slice(path.indexOf(id));
    state.set(id, 'open');
    path.push(id);
    for (const next of needs.get(id) ?? []) {
      const found = visit(next);
      if (found) return found;
    }
    path.pop();
    state.set(id, 'done');
    return null;
  };
  for (const id of [...needs.keys()].sort()) {
    const found = visit(id);
    if (found) return found;
  }
  return null;
}

/** What a student has done, as registration will read it (Phase 4). */
export interface StudyRecord {
  readonly passed: ReadonlySet<string>;
  /** Registered and sat, passed or not (passed courses are taken too). */
  readonly taken: ReadonlySet<string>;
  readonly unitsPassed: number;
  /** The highest level completed, by position; 0 for none. */
  readonly levelCompleted: number;
  /** For a corequisite: the courses being registered alongside it now. */
  readonly takingNow?: ReadonlySet<string>;
}

/**
 * Whether a condition holds for a record. For a corequisite (`co`), a course being taken now counts as passed or taken:
 * the two are taken together.
 */
export function evaluateCondition(c: Condition, r: StudyRecord, co = false): boolean {
  const now = (id: string) => co && (r.takingNow?.has(id) ?? false);
  switch (c.kind) {
    case 'PASSED':
      return r.passed.has(c.courseId) || now(c.courseId);
    case 'TAKEN':
      return r.taken.has(c.courseId) || r.passed.has(c.courseId) || now(c.courseId);
    case 'ONE_OF':
      return c.courseIds.some((id) => r.passed.has(id) || now(id));
    case 'UNITS':
      return r.unitsPassed >= c.atLeast;
    case 'LEVEL':
      return r.levelCompleted >= c.level;
    case 'ALL':
      return c.of.every((x) => evaluateCondition(x, r, co));
    case 'ANY':
      return c.of.some((x) => evaluateCondition(x, r, co));
  }
}

export const evaluateRule = (rule: Rule, r: StudyRecord): boolean => evaluateCondition(rule.condition, r, rule.kind === 'COREQUISITE');
