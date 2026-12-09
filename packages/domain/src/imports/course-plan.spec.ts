import { describe, expect, it } from 'vitest';
import type { CatalogueUnit } from './catalogue-plan.js';
import { coursePlanFor, planCourseImport, readCreditUnits, type CourseLayout, type CourseSnapshot, type KnownCourse } from './course-plan.js';

const ACTIVE = 'ACTIVE' as const;
const unit = (id: string, name: string, kind: CatalogueUnit['kind'] = 'ACADEMIC', state: CatalogueUnit['state'] = ACTIVE): CatalogueUnit => ({ id, name, kind, state });
const entry = (id: string, name: string, status: 'ACTIVE' | 'ARCHIVED' = ACTIVE) => ({ id, key: name.toLowerCase().replace(/[^a-z0-9]+/g, '_'), name, status });
const known = (o: Partial<KnownCourse> = {}): KnownCourse => ({
  id: 'c1',
  title: 'Introduction to Computing',
  creditUnits: 3,
  levelId: 'l1',
  usualSemester: 1,
  ownerId: 'u-csc',
  status: 'ACTIVE',
  ...o,
});
const snap = (o: Partial<CourseSnapshot> = {}): CourseSnapshot => ({
  units: [
    unit('u-root', 'Pilot University', null),
    unit('u-csc', 'Computer Science'),
    unit('u-gst', 'General Studies', 'ADMINISTRATIVE'),
    unit('u-old', 'Statistics', 'ACADEMIC', 'INACTIVE'),
  ],
  unitCodes: new Map([
    ['CSC', 'u-csc'],
    ['GST', 'u-gst'],
    ['STA', 'u-old'],
    ['PU', 'u-root'],
  ]),
  mayManage: () => true,
  levels: [entry('l1', '100 Level'), entry('l2', '200 Level'), entry('l9', '900 Level', 'ARCHIVED')],
  tags: [entry('t-gs', 'General Studies'), entry('t-lab', 'Laboratory'), entry('t-old', 'Remedial', 'ARCHIVED')],
  courses: new Map(),
  total: 0,
  ...o,
});
const COLUMNS = ['code', 'title', 'creditUnits', 'unit', 'unitOtherwise', 'level', 'semester', 'tag', 'status', 'description'] as const;
type Row = Partial<Record<(typeof COLUMNS)[number], string>> & { struck?: number[] };
const BASE: Row = { code: 'CSC 101', title: 'Introduction to Computing', creditUnits: '3', unit: 'CSC', level: '100 Level', semester: 'First' };
const plan = (rows: Row[], o: { snap?: Partial<CourseSnapshot>; layout?: Partial<CourseLayout> } = {}) =>
  planCourseImport(
    rows.map((r, i) => ({ n: i + 2, cells: COLUMNS.map((c) => r[c] ?? ''), ...(r.struck ? { struck: r.struck } : {}) })),
    { kind: 'courses', ...Object.fromEntries(COLUMNS.map((c, column) => [c, { column }])), ...o.layout } as CourseLayout,
    snap(o.snap),
  );
const codes = (p: ReturnType<typeof plan>, i = 0) => [p.rows[i]?.outcome, p.rows[i]?.errors.map((e) => e.code)];

describe('readCreditUnits (Q28)', () => {
  it.each([
    ['3', 3],
    ['3 units', 3],
    ['3 Credit Units', 3],
    ['1 unit', 1],
    ['0', 0],
    ['2CU', 2],
    ['61', null],
    ['2.5', null],
    ['three', null],
    ['-1', null],
  ])('%s', (v, n) => {
    expect(readCreditUnits(v)).toBe(n);
  });
});

describe('planCourseImport (Q28)', () => {
  it('plans a course, its code in its one form', () => {
    const p = plan([{ ...BASE, code: 'csc-101', creditUnits: '3 units', tag: 'Laboratory; General Studies, laboratory', description: 'One' }]);
    expect(p.creates).toEqual([
      {
        key: '2',
        rows: [2],
        code: 'CSC 101',
        title: 'Introduction to Computing',
        creditUnits: 3,
        levelId: 'l1',
        usualSemester: 1,
        ownerId: 'u-csc',
        tagIds: ['t-gs', 't-lab'],
        status: 'ACTIVE',
        description: 'One',
      },
    ]);
    expect([p.rows[0]?.warnings, p.held]).toEqual([[], { values: 0, struck: 0 }]);
  });

  it('suggests a level only when it is certain; a bare 1 and Harmattan are the person’s to map', () => {
    const p = plan([
      { ...BASE, code: 'CSC 101', level: '100L' },
      { ...BASE, code: 'CSC 102', level: '200' },
      { ...BASE, code: 'CSC 103', level: '1', semester: 'Harmattan' },
      { ...BASE, code: 'CSC 104', semester: '2nd semester' },
      { ...BASE, code: 'CSC 105', semester: '1' },
    ]);
    const found = p.values.filter((v) => v.field !== 'unit').map((v) => [v.field, v.value, v.status, v.to ?? v.suggestion]);
    expect(found).toHaveLength(8);
    expect(found).toEqual(
      expect.arrayContaining([
        ['level', '1', 'unknown', null],
        ['level', '100 Level', 'exact', '100 Level'],
        ['level', '100L', 'suggested', '100 Level'],
        ['level', '200', 'suggested', '200 Level'],
        ['semester', '1', 'exact', 'First'],
        ['semester', '2nd semester', 'exact', 'Second'],
        ['semester', 'First', 'exact', 'First'],
        ['semester', 'Harmattan', 'unknown', null],
      ]),
    );
    expect(p.held.values).toBe(4);
    expect(p.creates.map((c) => [c.code, c.usualSemester])).toEqual([
      ['CSC 104', 2],
      ['CSC 105', 1],
    ]);
    const mapped = plan([{ ...BASE, semester: 'Harmattan' }], { layout: { semester: { column: 6, values: [{ from: 'HARMATTAN', to: 'First' }] } } });
    expect([mapped.creates[0]?.usualSemester, mapped.held.values]).toEqual([1, 0]);
  });

  it.each([
    [{ code: 'Computing' }, 'catalogue.course.code_invalid'],
    [{ code: '' }, 'import.course.code_missing'],
    [{ title: '' }, 'import.course.no_title'],
    [{ title: 'x'.repeat(201) }, 'import.course.title_long'],
    [{ creditUnits: '' }, 'import.course.no_units'],
    [{ creditUnits: '2.5' }, 'catalogue.course.units_invalid'],
    [{ unit: '' }, 'import.catalogue.unit_missing'],
    [{ unit: 'Nowhere' }, 'import.catalogue.unit_unknown'],
    [{ unit: 'PU' }, 'catalogue.course.owner_root'],
    [{ unit: 'STA' }, 'catalogue.course.owner_inactive'],
    [{ level: '900 Level' }, 'import.catalogue.entry_archived'],
    [{ tag: 'Remedial' }, 'import.catalogue.entry_archived'],
    [{ status: 'Dropped' }, 'import.catalogue.value_unmapped'],
    [{ description: 'x'.repeat(4001) }, 'import.catalogue.description_long'],
  ] as const)('refuses %o', (change, code) => {
    expect(codes(plan([{ ...BASE, ...change }]))).toEqual(['error', [code]]);
  });

  it('lets an administrative unit own a course, and refuses one outside the person’s part', () => {
    expect(plan([{ ...BASE, code: 'GST 111', unit: 'GST' }]).creates[0]?.ownerId).toBe('u-gst');
    expect(codes(plan([BASE], { snap: { mayManage: (id) => id !== 'u-csc' } }))).toEqual(['error', ['import.catalogue.out_of_scope']]);
  });

  it('waits for the person to say what a struck-through row means', () => {
    const rows = [
      { ...BASE, struck: [0] },
      { ...BASE, code: 'CSC 102', struck: [1] },
      { ...BASE, code: 'CSC 103', struck: [2] },
    ];
    const asked = plan(rows);
    expect([asked.held.struck, asked.rows.map((r) => r.preview?.struck), asked.rows[0]?.warnings]).toEqual([2, [true, true, false], [{ code: 'import.course.struck' }]]);
    const yes = plan(rows, { layout: { struckRetired: true } });
    expect([yes.held.struck, yes.creates.map((c) => c.status)]).toEqual([0, ['RETIRED', 'RETIRED', 'ACTIVE']]);
    const no = plan(rows, { layout: { struckRetired: false } });
    expect([no.held.struck, no.creates.map((c) => c.status)]).toEqual([0, ['ACTIVE', 'ACTIVE', 'ACTIVE']]);
    // One already there, or in error, is nothing to ask about.
    expect(plan([{ ...BASE, struck: [0] }], { snap: { courses: new Map([['CSC 101', known()]]) } }).held.struck).toBe(0);
    expect(plan([{ ...BASE, title: '', struck: [0] }]).held.struck).toBe(0);
  });

  it('reads a retired course from a status column', () => {
    const p = plan([{ ...BASE, status: 'No longer offered' }], { layout: { status: { column: 8, values: [{ from: 'No longer offered', to: 'Retired' }] } } });
    expect(p.creates[0]?.status).toBe('RETIRED');
  });

  it('never changes a course already there, and says what differs', () => {
    const there = { snap: { courses: new Map([['CSC 101', known()]]), total: 1 } };
    const same = plan([{ ...BASE, title: 'INTRODUCTION TO  COMPUTING' }], there);
    expect([same.creates, same.rows[0]?.outcome, same.rows[0]?.warnings]).toEqual([[], 'exists', [{ code: 'import.course.exists' }]]);
    const differs = plan([{ ...BASE, title: 'Computing I', creditUnits: '2', level: '200 Level', semester: '2', unit: 'GST', status: 'Retired' }], there);
    expect(differs.rows[0]?.warnings).toEqual([{ code: 'import.course.exists_differs', detail: 'Course title, Credit units, Level, Semester, Department, Status' }]);
    // What the file leaves out says nothing.
    expect(plan([{ code: 'CSC 101', title: 'Introduction to Computing', creditUnits: '3', unit: 'CSC' }], there).rows[0]?.warnings).toEqual([{ code: 'import.course.exists' }]);
  });

  it('reads a code listed twice once if the rows agree, and refuses both if they don’t', () => {
    const agree = plan([BASE, { ...BASE, code: 'CSC101' }]);
    expect([agree.creates.map((c) => c.rows), agree.rows[1]?.warnings]).toEqual([[[2, 3]], [{ code: 'import.catalogue.listed_twice' }]]);
    const differ = plan([BASE, { ...BASE, creditUnits: '2' }]);
    expect([codes(differ), codes(differ, 1)]).toEqual([
      ['error', ['import.catalogue.listed_differs']],
      ['error', ['import.catalogue.listed_differs']],
    ]);
    expect(plan([BASE, { ...BASE, struck: [0] }], { layout: { struckRetired: true } }).counts.errors).toBe(2);
  });

  it('skips headings and rows with nothing mapped, and keeps their place', () => {
    const p = plan([{ code: 'SECOND SEMESTER' }, {}, BASE]);
    expect([p.rows.map((r) => r.outcome), p.counts]).toEqual([['skipped', 'skipped', 'create'], { rows: 3, create: 1, exists: 0, skipped: 2, errors: 0 }]);
    // A code alone is a course with its facts missing, not a heading.
    expect(codes(plan([{ code: 'CSC 101' }]))[0]).toBe('error');
  });

  it('stops at the institution’s limit', () => {
    const p = plan([BASE, { ...BASE, code: 'CSC 102' }], { snap: { total: 29_999 } });
    expect([codes(p)[0], codes(p, 1)]).toEqual(['create', ['error', ['catalogue.course.limit_reached']]]);
  });

  it('narrows to a batch, with every row of each course', () => {
    const b = coursePlanFor(plan([BASE, { ...BASE, code: 'CSC 102' }, BASE]), new Set(['2']));
    expect([b.creates.map((c) => c.code), b.rows.map((r) => r.n)]).toEqual([['CSC 101'], [2, 4]]);
  });
});
