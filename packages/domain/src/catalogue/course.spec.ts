import { describe, expect, it } from 'vitest';
import { contactHours, courseCodeSearch, courseOwnerProblem, creditUnitsProblem, normaliseCourseCode, normaliseHours, usualSemesterProblem, type ContactHours } from './course.js';
import { countsByEquivalence, endSessionProblem, equivalenceProblem, sameEquivalence, type EquivalenceTerms } from './equivalence.js';

const code = (p: { code: string } | null) => p?.code ?? null;

describe('Q15: a course’s code', () => {
  it.each(['CSC 101', 'csc-101', 'CSC101', 'CSC  101', ' csc 101 ', 'C S C 1 0 1', 'CSC 101', 'CSC–101'])('%j is CSC 101', (raw) => expect(normaliseCourseCode(raw)).toBe('CSC 101'));
  it.each([
    ['gns101a', 'GNS 101A'],
    ['ed 11', 'ED 11'],
    ['AGRBUS 4012', 'AGRBUS 4012'],
  ])('%j is %j', (raw, want) => expect(normaliseCourseCode(raw)).toBe(want));
  it.each(['', 'CSC', '101', 'C 101', 'CSCCSCC 101', 'CSC 1', 'CSC 10101', 'CSC 101AB', '101 CSC', 'CSC/101', 'CSC 101.1', 'ÇSC 101'])('%j isn’t a code', (raw) => expect(normaliseCourseCode(raw)).toBeNull());

  it.each([
    ['csc101', 'CSC 101'],
    ['csc-1', 'CSC 1'],
    ['csc', 'CSC'],
    ['101', '101'],
    ['101a', '101A'],
    ['Introduction', null],
    ['data base 2 systems', null],
    ['-', null],
  ])('a search for %j looks for %j in the codes', (typed, want) => expect(courseCodeSearch(typed)).toBe(want));
});

describe('Q15: units, semester and owner', () => {
  it('units are whole, from 0 to 60', () => {
    for (const ok of [0, 3, 60]) expect(creditUnitsProblem(ok)).toBeNull();
    for (const bad of [-1, 61, 1.5, Number.NaN]) expect(code(creditUnitsProblem(bad))).toBe('catalogue.course.units_invalid');
  });
  it('the usual semester is 1 to 3', () => {
    for (const ok of [1, 2, 3]) expect(usualSemesterProblem(ok)).toBeNull();
    for (const bad of [0, 4, 1.5]) expect(code(usualSemesterProblem(bad))).toBe('catalogue.course.semester_invalid');
  });
  it('any active unit but the root owns one, an administrative one too', () => {
    for (const kind of ['ACADEMIC', 'RESEARCH', 'ADMINISTRATIVE'] as const) {
      expect(courseOwnerProblem({ kind, state: 'ACTIVE' })).toBeNull();
      expect(code(courseOwnerProblem({ kind, state: 'INACTIVE' }))).toBe('catalogue.course.owner_inactive');
    }
    expect(code(courseOwnerProblem({ kind: null, state: 'ACTIVE' }))).toBe('catalogue.course.owner_root');
  });
});

describe('Q17: contact hours', () => {
  it.each([
    ['3', '3'],
    ['3.0', '3'],
    ['03', '3'],
    ['1.5', '1.5'],
    ['0.5', '0.5'],
    ['10', '10'],
    ['9999.9', '9999.9'],
    ['0', null],
    ['0.0', null],
    ['1.25', null],
    ['-1', null],
    ['10000', null],
    ['1,5', null],
    ['', null],
  ])('%j is %j', (raw, want) => expect(normaliseHours(raw)).toBe(want));

  it('keeps each as stated, in the order shown, each component once', () => {
    const lab: ContactHours = { component: 'LABORATORY', hours: '45.0', per: 'SEMESTER' };
    const theory: ContactHours = { component: 'THEORY', hours: '2', per: 'WEEK' };
    expect(contactHours([lab, theory])).toEqual({ ok: [theory, { ...lab, hours: '45' }] });
    expect(contactHours([])).toEqual({ ok: [] });
    expect(contactHours([theory, { ...theory, per: 'SEMESTER' }])).toMatchObject({ problem: { code: 'catalogue.course.hours_repeated' } });
    expect(contactHours([{ ...theory, hours: '0' }])).toMatchObject({ problem: { code: 'catalogue.course.hours_invalid' } });
  });
});

const terms = (t: Partial<EquivalenceTerms> = {}): EquivalenceTerms => ({ passed: ['A'], countsAs: ['B'], oneWay: false, appliesFrom: '2025/2026', endsFrom: null, programmeIds: [], ...t });

describe('Q19: an equivalence’s shape', () => {
  it('is one to one, one to several or several to one', () => {
    for (const t of [terms(), terms({ countsAs: ['B', 'C'] }), terms({ passed: ['A', 'C'] })]) expect(equivalenceProblem(t)).toBeNull();
  });
  it.each([
    [{ passed: [] }, 'side_empty'],
    [{ countsAs: [] }, 'side_empty'],
    [{ passed: ['A', 'B'], countsAs: ['C', 'D'] }, 'several_to_several'],
    [{ passed: ['A'], countsAs: ['A'] }, 'course_repeated'],
    [{ passed: ['A'], countsAs: ['B', 'B'] }, 'course_repeated'],
  ])('refuses %j', (t, want) => expect(code(equivalenceProblem(terms(t)))).toBe(`catalogue.equivalence.${want}`));
  it('applies from a session, and ends from that one or a later one', () => {
    expect(code(equivalenceProblem(terms({ appliesFrom: '2025/2027' })))).toBe('catalogue.session_invalid');
    expect(endSessionProblem('2025/2026', '2025/2026')).toBeNull();
    expect(endSessionProblem('2025/2026', '2027/2028')).toBeNull();
    expect(code(endSessionProblem('2025/2026', '2024/2025'))).toBe('catalogue.equivalence.end_before_start');
    expect(code(endSessionProblem('2025/2026', '2026'))).toBe('catalogue.session_invalid');
  });
});

describe('two equivalences that say the same thing', () => {
  it.each<[string, Partial<EquivalenceTerms>, Partial<EquivalenceTerms>, boolean]>([
    ['the same two sides', {}, {}, true],
    ['the sides the other way round', {}, { passed: ['B'], countsAs: ['A'] }, true],
    ['one way within both ways', {}, { oneWay: true }, true],
    ['one way, then the other way', { oneWay: true }, { passed: ['B'], countsAs: ['A'], oneWay: true }, false],
    ['several, in another order', { countsAs: ['B', 'C'] }, { countsAs: ['C', 'B'] }, true],
    ['fewer courses on a side', { countsAs: ['B', 'C'] }, {}, false],
    ['other courses', {}, { countsAs: ['C'] }, false],
    ['one limited, the other not', { programmeIds: ['P'] }, {}, true],
    ['a programme in common', { programmeIds: ['P', 'Q'] }, { programmeIds: ['Q'] }, true],
    ['different programmes', { programmeIds: ['P'] }, { programmeIds: ['Q'] }, false],
    ['the first ended before the second applies', { endsFrom: '2026/2027' }, { appliesFrom: '2026/2027' }, false],
    ['the first ends after the second applies', { endsFrom: '2027/2028' }, { appliesFrom: '2026/2027' }, true],
    ['the first never applied', { endsFrom: '2025/2026' }, { appliesFrom: '2024/2025' }, false],
  ])('%s', (_, a, b, same) => {
    expect(sameEquivalence(terms(a), terms(b))).toBe(same);
    expect(sameEquivalence(terms(b), terms(a))).toBe(same);
  });
});

describe('Q19: what counts as a course', () => {
  const counts = (course: string, passed: string[], approved: EquivalenceTerms[], o: { session?: string; programmeId?: string } = {}) =>
    countsByEquivalence(course, { passed: new Set(passed), session: o.session ?? '2025/2026', programmeId: o.programmeId ?? 'P' }, approved) !== null;

  it('both ways, unless it says one way', () => {
    expect(counts('B', ['A'], [terms()])).toBe(true);
    expect(counts('A', ['B'], [terms()])).toBe(true);
    expect(counts('B', ['A'], [terms({ oneWay: true })])).toBe(true);
    expect(counts('A', ['B'], [terms({ oneWay: true })])).toBe(false);
  });
  it('needs every course on a side', () => {
    const split = terms({ countsAs: ['B', 'C'] });
    expect(counts('A', ['B'], [split])).toBe(false);
    expect(counts('A', ['B', 'C'], [split])).toBe(true);
    expect(counts('B', ['A'], [split])).toBe(true);
    expect(counts('C', ['A'], [split])).toBe(true);
  });
  it('from the session it applies from until the one it ends from', () => {
    const e = terms({ endsFrom: '2027/2028' });
    expect(['2024/2025', '2025/2026', '2026/2027', '2027/2028'].map((session) => counts('B', ['A'], [e], { session }))).toEqual([false, true, true, false]);
    expect(() => counts('B', ['A'], [e], { session: '2025' })).toThrow('not a session');
  });
  it('only for the programmes it’s limited to', () => {
    const e = terms({ programmeIds: ['P'] });
    expect(counts('B', ['A'], [e])).toBe(true);
    expect(counts('B', ['A'], [e], { programmeId: 'Q' })).toBe(false);
  });
  it('never chains', () => {
    const chain = [terms(), terms({ passed: ['B'], countsAs: ['C'] })];
    expect(counts('B', ['A'], chain)).toBe(true);
    expect(counts('C', ['A'], chain)).toBe(false);
    expect(counts('C', ['A', 'B'], chain)).toBe(true);
  });
  it('says nothing of a course it doesn’t name', () => expect(counts('Z', ['A'], [terms()])).toBe(false));
});
