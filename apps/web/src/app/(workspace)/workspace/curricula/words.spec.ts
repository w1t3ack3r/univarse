import { describe, expect, it } from 'vitest';
import {
  admittingNow,
  bodyOf,
  boundsWords,
  conditionWords,
  needsCondition,
  nextSession,
  periodName,
  periodsOf,
  sessionProblem,
  simpleNeeds,
  type Condition,
  type Version,
} from './words';

const LEVELS = [
  { position: 1, label: '100 Level' },
  { position: 2, label: '200 Level' },
];
const TYPES = [{ key: 'siwes', name: 'SIWES' }];
const code = (id: string) => ({ a: 'CSC 101', b: 'CSC 102', c: 'MTH 101' })[id] ?? 'a course';

describe('the words for a curriculum', () => {
  it('names a period: a semester by its order, a special period by the institution’s name', () => {
    expect([periodName({ semester: 1 }, TYPES), periodName({ semester: 3 }, TYPES), periodName({ special: 'siwes' }, TYPES), periodName({ special: 'gone' }, TYPES)]).toEqual([
      'First semester',
      'Third semester',
      'SIWES',
      'gone',
    ]);
  });

  it('says a condition plainly, with brackets only where they’re needed', () => {
    const c: Condition = { kind: 'ALL', of: [{ kind: 'PASSED', courseId: 'a' }, { kind: 'ANY', of: [{ kind: 'PASSED', courseId: 'b' }, { kind: 'UNITS', atLeast: 30 }] }] };
    expect(conditionWords(c, code, LEVELS)).toBe('CSC 101 and (CSC 102 or 30 units passed)');
    expect(conditionWords({ kind: 'ONE_OF', courseIds: ['a', 'c'] }, code, LEVELS)).toBe('one of CSC 101 or MTH 101');
    expect(conditionWords({ kind: 'LEVEL', level: 1 }, code, LEVELS)).toBe('100 Level completed');
    expect(conditionWords({ kind: 'TAKEN', courseId: 'b' }, code, LEVELS)).toBe('CSC 102 taken');
  });

  it('says an elective group’s bounds', () => {
    const none = { minCourses: null, maxCourses: null, minUnits: null, maxUnits: null };
    expect(boundsWords({ ...none, minCourses: 1, maxCourses: 1 })).toBe('Choose 1 course');
    expect(boundsWords({ ...none, minUnits: 2, maxUnits: 4 })).toBe('Choose 2 to 4 units');
    expect(boundsWords({ ...none, minCourses: 2, maxUnits: 6 })).toBe('Choose at least 2 courses, and at most 6 units');
    expect(boundsWords(none)).toBe('Choose any');
  });

  it('reads and writes the editor’s simple prerequisite: passed, every one of the chosen courses', () => {
    expect(simpleNeeds({ kind: 'PASSED', courseId: 'a' })).toEqual(['a']);
    expect(simpleNeeds({ kind: 'ALL', of: [{ kind: 'PASSED', courseId: 'a' }, { kind: 'PASSED', courseId: 'b' }] })).toEqual(['a', 'b']);
    expect(simpleNeeds({ kind: 'ONE_OF', courseIds: ['a', 'b'] })).toBeNull();
    expect(simpleNeeds({ kind: 'ALL', of: [{ kind: 'PASSED', courseId: 'a' }, { kind: 'UNITS', atLeast: 3 }] })).toBeNull();
    expect(needsCondition([])).toBeNull();
    expect(needsCondition(['a'])).toEqual({ kind: 'PASSED', courseId: 'a' });
    expect(needsCondition(['a', 'b'])).toEqual({ kind: 'ALL', of: [{ kind: 'PASSED', courseId: 'a' }, { kind: 'PASSED', courseId: 'b' }] });
  });

  it('shows a level’s first two semesters always, then the periods it holds', () => {
    const v = { entries: [], groups: [], requirements: [] } as unknown as Version;
    expect(periodsOf(1, v)).toEqual([{ semester: 1 }, { semester: 2 }]);
    const held = {
      entries: [{ level: 2, period: { semester: 3 } }],
      groups: [],
      requirements: [{ level: 2, period: { special: 'siwes' } }],
    } as unknown as Version;
    expect(periodsOf(2, held)).toEqual([{ semester: 1 }, { semester: 2 }, { semester: 3 }, { special: 'siwes' }]);
  });

  it('writes back exactly what it read, as the whole contents', () => {
    const v = {
      entries: [{ course: { id: 'a', code: 'CSC 101', title: 'T', units: 3, status: 'ACTIVE' }, level: 1, period: { semester: 1 }, kind: 'ELECTIVE', group: 'L1-S1', optionIds: ['o'] }],
      groups: [{ key: 'L1-S1', name: 'G', level: 1, period: { semester: 1 }, minCourses: 1, maxCourses: null, minUnits: null, maxUnits: null, optionIds: [] }],
      rules: [{ courseId: 'a', kind: 'PREREQUISITE', condition: { kind: 'PASSED', courseId: 'b' }, courses: [{ id: 'b', code: 'CSC 102', title: 'U' }] }],
      requirements: [{ kind: 'SIWES', level: 2, period: { special: 'siwes' }, duration: { amount: 6, per: 'MONTHS' }, courseId: null, conditions: null }],
    } as unknown as Version;
    expect(bodyOf(v)).toEqual({
      entries: [{ courseId: 'a', level: 1, period: { semester: 1 }, kind: 'ELECTIVE', group: 'L1-S1', optionIds: ['o'] }],
      groups: [{ key: 'L1-S1', name: 'G', level: 1, period: { semester: 1 }, minCourses: 1, maxCourses: null, minUnits: null, maxUnits: null, optionIds: [] }],
      rules: [{ courseId: 'a', kind: 'PREREQUISITE', condition: { kind: 'PASSED', courseId: 'b' } }],
      requirements: [{ kind: 'SIWES', level: 2, period: { special: 'siwes' }, duration: { amount: 6, per: 'MONTHS' }, courseId: null, conditions: null }],
    });
  });

  it('checks and steps a cohort: two years in a row', () => {
    expect([sessionProblem('2025/2026'), sessionProblem(' 2025/2026 ')]).toEqual([null, null]);
    expect([sessionProblem('2025/2027'), sessionProblem('2025-2026'), sessionProblem('')].every((x) => x !== null)).toBe(true);
    expect(nextSession('2025/2026')).toBe('2026/2027');
    expect(admittingNow(new Date('2026-09-01T12:00:00Z'))).toBe('2026/2027');
    expect(admittingNow(new Date('2026-08-31T12:00:00Z'))).toBe('2025/2026');
  });
});
