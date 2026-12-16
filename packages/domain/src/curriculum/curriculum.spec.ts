import { describe, expect, it } from 'vitest';
import { contentChanges } from './changes.js';
import { contentsProblem, curriculumChecks, EMPTY_CONTENTS, type CheckFrame, type Contents } from './checks.js';
import { cohortProblem, suggestLabel, versionFor, versionLabelProblem, type Entry, type Group } from './curriculum.js';
import { evaluateCondition, evaluateRule, prerequisiteCycle, ruleProblem, type Condition, type Rule, type StudyRecord } from './rules.js';

const S1 = { semester: 1 } as const;
const S2 = { semester: 2 } as const;
const entry = (courseId: string, level: number, period: Entry['period'] = S1, kind: Entry['kind'] = 'COMPULSORY', group: string | null = null): Entry => ({ courseId, level, period, kind, group, optionIds: [] });
const group = (key: string, level: number, period: Group['period'], bounds: Partial<Pick<Group, 'minCourses' | 'maxCourses' | 'minUnits' | 'maxUnits'>>): Group => ({
  key,
  name: `Group ${key}`,
  level,
  period,
  minCourses: null,
  maxCourses: null,
  minUnits: null,
  maxUnits: null,
  optionIds: [],
  ...bounds,
});
const pre = (courseId: string, condition: Condition): Rule => ({ courseId, kind: 'PREREQUISITE', condition });
const passed = (courseId: string): Condition => ({ kind: 'PASSED', courseId });
const contents = (c: Partial<Contents>): Contents => ({ ...EMPTY_CONTENTS, ...c });
const FRAME = { levels: 4, periodTypes: ['siwes', 'summer'], optionIds: new Set(['opt-a', 'opt-b']) };

describe('[S5] versions and cohorts (Q3, Q4)', () => {
  it('suggests the next label free for the cohort’s year', () => {
    expect(suggestLabel('2025/2026', [])).toBe('2025.1');
    expect(suggestLabel('2025/2026', ['2025.1', '2025.2', '2024.1'])).toBe('2025.3');
  });

  it('takes labels of letters, digits, dots and hyphens, and checks the cohort as a session', () => {
    expect(versionLabelProblem('2025.1')).toBeNull();
    expect(versionLabelProblem('ND-CSC-2025')).toBeNull();
    expect(versionLabelProblem(' 2025')?.code).toBe('curriculum.label_invalid');
    expect(versionLabelProblem('a'.repeat(21))?.code).toBe('curriculum.label_invalid');
    expect(cohortProblem('2025/2026')).toBeNull();
    expect(cohortProblem('2025/2027')?.code).toBe('curriculum.cohort_invalid');
  });

  it('gives a cohort the latest published version from its cohort or before, and none before the first', () => {
    const published = [
      { id: 'v2023', cohort: '2023/2024' },
      { id: 'v2025', cohort: '2025/2026' },
      { id: 'v2021', cohort: '2021/2022' },
    ];
    expect(versionFor(published, '2020/2021')).toBeNull();
    expect(versionFor(published, '2021/2022')?.id).toBe('v2021');
    expect(versionFor(published, '2022/2023')?.id).toBe('v2021');
    expect(versionFor(published, '2024/2025')?.id).toBe('v2023');
    expect(versionFor(published, '2025/2026')?.id).toBe('v2025');
    expect(versionFor(published, '2030/2031')?.id).toBe('v2025');
  });
});

describe('[S5] prerequisite and corequisite rules (Q13)', () => {
  it('refuses a rule that names its own course, is too deep or too long, or is malformed', () => {
    expect(ruleProblem(pre('A', passed('B')), 4)).toBeNull();
    expect(ruleProblem(pre('A', passed('A')), 4)?.code).toBe('curriculum.rule.own_course');
    expect(ruleProblem(pre('A', { kind: 'ONE_OF', courseIds: ['B'] }), 4)?.code).toBe('curriculum.rule.one_of_short');
    expect(ruleProblem(pre('A', { kind: 'ONE_OF', courseIds: ['B', 'B'] }), 4)?.code).toBe('curriculum.rule.course_repeated');
    expect(ruleProblem(pre('A', { kind: 'UNITS', atLeast: 0 }), 4)?.code).toBe('curriculum.rule.units_invalid');
    expect(ruleProblem(pre('A', { kind: 'LEVEL', level: 5 }), 4)?.code).toBe('curriculum.rule.level_invalid');
    expect(ruleProblem(pre('A', { kind: 'ALL', of: [passed('B')] }), 4)?.code).toBe('curriculum.rule.group_short');
    const three: Condition = { kind: 'ALL', of: [passed('B'), { kind: 'ANY', of: [passed('C'), { kind: 'ALL', of: [passed('D'), passed('E')] }] }] };
    expect(ruleProblem(pre('A', three), 4)).toBeNull();
    const four: Condition = { kind: 'ALL', of: [passed('B'), { kind: 'ANY', of: [passed('C'), { kind: 'ALL', of: [passed('D'), { kind: 'ANY', of: [passed('E'), passed('F')] }] }] }] };
    expect(ruleProblem(pre('A', four), 4)?.code).toBe('curriculum.rule.too_deep');
    const long: Condition = { kind: 'ALL', of: Array.from({ length: 21 }, (_, i) => passed(`C${String(i)}`)) };
    expect(ruleProblem(pre('A', long), 4)?.code).toBe('curriculum.rule.too_long');
  });

  it('finds a cycle of three among prerequisites, and ignores corequisites that name each other', () => {
    expect(prerequisiteCycle([pre('A', passed('B')), pre('B', passed('C')), pre('C', passed('A'))])).toEqual(['A', 'B', 'C']);
    expect(prerequisiteCycle([pre('A', passed('B')), pre('B', passed('C'))])).toBeNull();
    expect(prerequisiteCycle([pre('A', { kind: 'ANY', of: [passed('X'), passed('B')] }), pre('B', { kind: 'ONE_OF', courseIds: ['Y', 'A'] })])).toEqual(['A', 'B']);
    expect(prerequisiteCycle([{ courseId: 'A', kind: 'COREQUISITE', condition: passed('B') }, { courseId: 'B', kind: 'COREQUISITE', condition: passed('A') }])).toBeNull();
  });

  const record = (over: Partial<StudyRecord> = {}): StudyRecord => ({ passed: new Set(['MTH101', 'CSC101']), taken: new Set(['MTH101', 'CSC101', 'PHY101']), unitsPassed: 30, levelCompleted: 1, ...over });

  it('evaluates each condition', () => {
    expect(evaluateCondition(passed('MTH101'), record())).toBe(true);
    expect(evaluateCondition(passed('PHY101'), record())).toBe(false);
    expect(evaluateCondition({ kind: 'TAKEN', courseId: 'PHY101' }, record())).toBe(true);
    expect(evaluateCondition({ kind: 'TAKEN', courseId: 'CHM101' }, record())).toBe(false);
    expect(evaluateCondition({ kind: 'ONE_OF', courseIds: ['PHY101', 'CSC101'] }, record())).toBe(true);
    expect(evaluateCondition({ kind: 'ONE_OF', courseIds: ['PHY101', 'CHM101'] }, record())).toBe(false);
    expect(evaluateCondition({ kind: 'UNITS', atLeast: 30 }, record())).toBe(true);
    expect(evaluateCondition({ kind: 'UNITS', atLeast: 31 }, record())).toBe(false);
    expect(evaluateCondition({ kind: 'LEVEL', level: 1 }, record())).toBe(true);
    expect(evaluateCondition({ kind: 'LEVEL', level: 2 }, record())).toBe(false);
  });

  it('evaluates AND and OR, nested', () => {
    const c: Condition = { kind: 'ALL', of: [passed('MTH101'), { kind: 'ANY', of: [passed('PHY101'), { kind: 'UNITS', atLeast: 24 }] }] };
    expect(evaluateCondition(c, record())).toBe(true);
    expect(evaluateCondition(c, record({ unitsPassed: 20 }))).toBe(false);
    expect(evaluateCondition(c, record({ passed: new Set(['CSC101']) }))).toBe(false);
  });

  it('lets a corequisite be met by a course taken alongside, and never a prerequisite', () => {
    const now = record({ takingNow: new Set(['PHY102']) });
    expect(evaluateRule({ courseId: 'PHY112', kind: 'COREQUISITE', condition: passed('PHY102') }, now)).toBe(true);
    expect(evaluateRule({ courseId: 'PHY112', kind: 'PREREQUISITE', condition: passed('PHY102') }, now)).toBe(false);
  });
});

describe('[S5] what contents can be saved (Q8 to Q14)', () => {
  const g = group('a', 2, S1, { minCourses: 1 });
  const ok = contents({ entries: [entry('A', 1), entry('B', 2, S1, 'ELECTIVE', 'a'), entry('C', 2, S1, 'ELECTIVE', 'a')], groups: [g] });

  it('saves a well-formed draft, empty groups and all', () => {
    expect(contentsProblem(ok, FRAME)).toBeNull();
    expect(contentsProblem(contents({ groups: [group('x', 1, S2, { maxCourses: 2 })] }), FRAME)).toBeNull();
  });

  it.each<[string, Contents]>([
    ['curriculum.level_invalid', contents({ entries: [entry('A', 5)] })],
    ['curriculum.level_invalid', contents({ entries: [entry('A', 0)] })],
    ['curriculum.period_invalid', contents({ entries: [entry('A', 1, { semester: 4 })] })],
    ['curriculum.period_invalid', contents({ entries: [entry('A', 1, { special: 'teaching_practice' })] })],
    ['curriculum.course_repeated', contents({ entries: [entry('A', 1), entry('A', 2)] })],
    ['curriculum.elective_no_group', contents({ entries: [entry('A', 1, S1, 'ELECTIVE')] })],
    ['curriculum.elective_wrong_group', contents({ entries: [entry('B', 3, S1, 'ELECTIVE', 'a')], groups: [g] })],
    ['curriculum.group_not_elective', contents({ entries: [entry('B', 2, S1, 'COMPULSORY', 'a')], groups: [g] })],
    ['curriculum.group_unbounded', contents({ groups: [group('a', 2, S1, {})] })],
    ['curriculum.group_bound_order', contents({ groups: [group('a', 2, S1, { minCourses: 3, maxCourses: 2 })] })],
    ['curriculum.group_bound_order', contents({ groups: [group('a', 2, S1, { minUnits: 6, maxUnits: 4 })] })],
    ['curriculum.group_repeated', contents({ groups: [g, g] })],
    ['curriculum.option_invalid', contents({ entries: [{ ...entry('A', 1), optionIds: ['opt-z'] }] })],
    ['curriculum.rule_course_absent', contents({ entries: [entry('A', 1)], rules: [pre('Z', passed('A'))] })],
    ['curriculum.rule_repeated', contents({ entries: [entry('A', 2), entry('B', 1)], rules: [pre('A', passed('B')), pre('A', passed('B'))] })],
    ['curriculum.rule.own_course', contents({ entries: [entry('A', 2)], rules: [pre('A', passed('A'))] })],
    [
      'curriculum.rule_cycle',
      contents({ entries: [entry('A', 1), entry('B', 2), entry('C', 3)], rules: [pre('A', passed('B')), pre('B', passed('C')), pre('C', passed('A'))] }),
    ],
    ['curriculum.requirement_duration_invalid', contents({ requirements: [{ kind: 'SIWES', level: 3, period: { special: 'siwes' }, duration: { amount: 30, per: 'MONTHS' }, courseId: null, conditions: null }] })],
    ['curriculum.requirement_course_invalid', contents({ requirements: [{ kind: 'PROJECT', level: 4, period: S2, duration: null, courseId: 'Z', conditions: null }] })],
  ])('refuses %s', (code, c) => {
    expect(contentsProblem(c, FRAME)?.code).toBe(code);
  });
});

describe('[S5] the checks before submission (Q15)', () => {
  const facts = (units: Record<string, number>, retired: string[] = []) => new Map(Object.entries(units).map(([id, u]) => [id, { units: u, active: !retired.includes(id) }]));
  const frame = (over: Partial<CheckFrame> = {}): CheckFrame => ({
    ...FRAME,
    levels: 2,
    courses: facts({ A: 3, B: 3, C: 2, D: 2, E: 3 }),
    unitLimits: { min: 15, max: 24 },
    graduationUnits: null,
    ...over,
  });
  const base = contents({
    entries: [entry('A', 1), entry('B', 2), entry('C', 2, S1, 'ELECTIVE', 'g'), entry('D', 2, S1, 'ELECTIVE', 'g')],
    groups: [group('g', 2, S1, { minCourses: 1 })],
  });

  it('passes a sound curriculum with no errors and no warnings', () => {
    expect(curriculumChecks(base, frame())).toEqual({ errors: [], warnings: [] });
  });

  it('stops a retired course, an empty group and a bound that can’t be met', () => {
    const codes = (c: Contents, f = frame()) => curriculumChecks(c, f).errors.map((p) => p.code);
    expect(codes(base, frame({ courses: facts({ A: 3, B: 3, C: 2, D: 2 }, ['B']) }))).toEqual(['curriculum.check.course_inactive']);
    expect(codes(contents({ ...base, groups: [...base.groups, group('h', 1, S2, { minCourses: 1 })] }))).toEqual(['curriculum.check.group_empty']);
    expect(codes(contents({ ...base, groups: [group('g', 2, S1, { minCourses: 3 })] }))).toEqual(['curriculum.check.group_unreachable']);
    expect(codes(contents({ ...base, groups: [group('g', 2, S1, { minUnits: 5 })] }))).toEqual(['curriculum.check.group_unreachable']);
    expect(codes(contents({ ...base, groups: [group('g', 2, S1, { minCourses: 2, maxUnits: 3 })] }))).toEqual(['curriculum.check.group_unreachable']);
    expect(codes(EMPTY_CONTENTS)).toContain('curriculum.check.empty');
  });

  it('warns of a heavy period, an empty level, a short path to graduation and a prerequisite taught later', () => {
    const codes = (c: Contents, f = frame()) => curriculumChecks(c, f).warnings.map((p) => p.code);
    // 3 units at each level before electives, over a most of 2: one warning for each.
    expect(codes(base, frame({ unitLimits: { min: 1, max: 2 } }))).toEqual(['curriculum.check.load_high', 'curriculum.check.load_high']);
    expect(codes(contents({ entries: [entry('A', 1)] }))).toEqual(['curriculum.check.level_empty']);
    // A programme spanning only its first level: the qualification's second isn't warned of.
    expect(codes(contents({ entries: [entry('A', 1)] }), frame({ spannedLevels: 1 }))).toEqual([]);
    // 3 + 3 fixed, and the group's least is its smallest course, 2: 8 in all.
    expect(codes(base, frame({ graduationUnits: 8 }))).toEqual([]);
    expect(codes(base, frame({ graduationUnits: 9 }))).toEqual(['curriculum.check.below_graduation']);
    expect(codes(contents({ ...base, rules: [pre('A', passed('B'))] }))).toEqual(['curriculum.check.prerequisite_later']);
    expect(codes(contents({ ...base, rules: [pre('B', passed('A'))] }))).toEqual([]);
  });

  it('names a level by its label in a warning', () => {
    const [w] = curriculumChecks(contents({ entries: [entry('A', 1)] }), frame(), ['100 Level', '200 Level']).warnings;
    expect(w?.message).toBe('200 Level has no courses.');
  });
});

describe('[S5] what changed from the version copied (Q7)', () => {
  const before = contents({
    entries: [entry('A', 1), entry('B', 2), entry('C', 2, S1, 'ELECTIVE', 'g1')],
    groups: [group('g1', 2, S1, { minCourses: 1 })],
    rules: [pre('B', passed('A'))],
  });

  it('says nothing changed for a fresh copy, even with new group keys', () => {
    const copy = contents({ ...before, entries: before.entries.map((e) => (e.group ? { ...e, group: 'x' } : e)), groups: before.groups.map((g) => ({ ...g, key: 'x' })) });
    expect(contentChanges(before, copy).none).toBe(true);
  });

  it('lists a course added, one removed, one moved, a group changed and a rule changed', () => {
    const after = contents({
      entries: [entry('A', 1, S2), entry('C', 2, S1, 'ELECTIVE', 'g1'), entry('D', 3)],
      groups: [group('g1', 2, S1, { minCourses: 2 })],
      rules: [pre('D', passed('A'))],
    });
    const c = contentChanges(before, after);
    expect(c.added.map((e) => e.courseId)).toEqual(['D']);
    expect(c.removed.map((e) => e.courseId)).toEqual(['B']);
    expect(c.moved.map((m) => [m.courseId, m.before.period, m.after.period])).toEqual([['A', S1, S2]]);
    expect(c.groupsChanged.map((g) => [g.before.minCourses, g.after.minCourses])).toEqual([[1, 2]]);
    expect(c.rulesChanged.map((r) => [r.courseId, r.before !== null, r.after !== null])).toEqual([
      ['B', true, false],
      ['D', false, true],
    ]);
    expect(c.none).toBe(false);
  });
});

describe('[S5] the cohort being admitted (Q25)', () => {
  it('takes a session to begin in September', async () => {
    const { admissionSessionOn } = await import('./curriculum.js');
    expect(admissionSessionOn('2026-08-31')).toBe('2025/2026');
    expect(admissionSessionOn('2026-09-01')).toBe('2026/2027');
    expect(admissionSessionOn('2027-01-15')).toBe('2026/2027');
  });
});
