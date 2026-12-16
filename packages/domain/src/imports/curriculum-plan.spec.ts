import { describe, expect, it } from 'vitest';
import type { SourceRow } from './cells.js';
import {
  curriculumCodes,
  curriculumHeadingOf,
  curriculumKindOf,
  curriculumLevelOf,
  curriculumPeriodOf,
  entriesSignature,
  planCurriculumImport,
  readPrerequisites,
  titlePrerequisites,
  type CatalogueCourse,
  type CurriculumImportFrame,
  type CurriculumLayout,
} from './curriculum-plan.js';

const LEVELS = [1, 2, 3, 4, 5].map((position) => ({ position, label: `${String(position)}00 Level` }));
const TYPES = [{ key: 'siwes', name: 'SIWES' }];

/** A course; `catalogue` gives it its id. */
const course = (code: string, units = 3, status: CatalogueCourse['status'] = 'ACTIVE', title = `Title of ${code}`): CatalogueCourse => ({
  id: '',
  code,
  title,
  units,
  status,
});
/** Distinct ids, whatever the letters. */
let serial = 0;
const catalogue = (...courses: CatalogueCourse[]) => new Map(courses.map((c) => [c.code, { ...c, id: `00000000-0000-4000-8000-${String((serial += 1)).padStart(12, '0')}` }]));

let n = 0;
const rows = (...lines: string[][]): SourceRow[] => lines.map((cells) => ({ n: (n += 1), cells }));
const frame = (over: Partial<CurriculumImportFrame> = {}): CurriculumImportFrame => ({
  levels: LEVELS.slice(0, 4),
  periodTypes: TYPES,
  optionIds: new Set(),
  courses: new Map(),
  above: [],
  prerequisiteRows: [],
  existing: new Set(),
  ...over,
});
const at = (column: number) => ({ column });
const base = { programmeId: '00000000-0000-4000-8000-0000000000aa', cohort: '2025/2026' };

describe('reading a sheet’s words', () => {
  it('reads a level from a label, a number of hundreds, or a phrase, within the programme’s levels', () => {
    expect(['100 Level', '200', '300L', 'Level 400', 'year 2', '2nd year', '3'].map((t) => curriculumLevelOf(t, LEVELS.slice(0, 4)))).toEqual([1, 2, 3, 4, 2, 2, 3]);
    expect(['500 Level', 'ND I', 'Level'].map((t) => curriculumLevelOf(t, LEVELS.slice(0, 4)))).toEqual([null, null, null]);
  });

  it('reads a semester, or a special period by its name', () => {
    expect(['1', '1st', 'First', 'Harmattan', 'second semester', 'Rain', 'Sem 3', 'SIWES', 'Summer'].map((t) => curriculumPeriodOf(t, TYPES))).toEqual([
      { semester: 1 },
      { semester: 1 },
      { semester: 1 },
      { semester: 1 },
      { semester: 2 },
      { semester: 2 },
      { semester: 3 },
      { special: 'siwes' },
      null,
    ]);
  });

  it('takes a heading only when it says a level or a semester and little else; a note mentioning a semester isn’t one', () => {
    const f = { levels: LEVELS.slice(0, 4), periodTypes: TYPES };
    expect(curriculumHeadingOf('200 LEVEL — FIRST SEMESTER', f)).toEqual({ level: 2, period: { semester: 1 } });
    expect(curriculumHeadingOf('FIRST SEMESTER COURSES', f)).toEqual({ level: null, period: { semester: 1 } });
    expect(curriculumHeadingOf('100 LEVEL', f)).toEqual({ level: 1, period: null });
    expect(curriculumHeadingOf('SIWES', f)).toEqual({ level: null, period: { special: 'siwes' } });
    expect(curriculumHeadingOf('Students take two elective units each semester', f)).toBeNull();
    expect(curriculumHeadingOf('Electives in the first semester are chosen with the HOD', f)).toBeNull();
    expect(curriculumHeadingOf('200 Level students register in the first semester', f)).toBeNull();
    expect(curriculumHeadingOf('500 LEVEL', f)).toBeNull();
    expect(curriculumHeadingOf('Total', f)).toBeNull();
  });

  it('reads a status as letters or words', () => {
    expect(['C', 'Compulsory', 'Core', 'E', 'elective', 'R', 'Required', 'GST/ENT', 'Maybe'].map(curriculumKindOf)).toEqual([
      'COMPULSORY',
      'COMPULSORY',
      'COMPULSORY',
      'ELECTIVE',
      'ELECTIVE',
      'REQUIRED',
      'REQUIRED',
      'REQUIRED',
      null,
    ]);
  });

  it('reads prerequisites joined by & or /, shorthand numbers, either-or, and none', () => {
    expect(readPrerequisites('CSC 201 & CSC 202')).toEqual({ parts: [['CSC 201'], ['CSC 202']], unread: false });
    expect(readPrerequisites('MTH 101/102')).toEqual({ parts: [['MTH 101'], ['MTH 102']], unread: false });
    expect(readPrerequisites('ACC101/ACC102', 'ONE_OF')).toEqual({ parts: [['ACC 101', 'ACC 102']], unread: false });
    expect(readPrerequisites('CSC 201 or CSC 203')).toEqual({ parts: [['CSC 201', 'CSC 203']], unread: false });
    expect(readPrerequisites('Nil')).toEqual({ parts: [], unread: false });
    expect(readPrerequisites('-')).toEqual({ parts: [], unread: false });
    expect(readPrerequisites('All 200 level courses')).toEqual({ parts: [], unread: true });
  });

  it('reads long runs of spaces and tabs in linear time (CodeQL’s polynomial-ReDoS cases)', () => {
    const started = performance.now();
    readPrerequisites(`CSC 101${'\t'.repeat(50_000)}& CSC 102`);
    readPrerequisites(`CSC 101${' '.repeat(50_000)}/ CSC 102`);
    titlePrerequisites(`Algorithms (prereq${'\t'.repeat(50_000)}`);
    titlePrerequisites(`Algorithms ${'(prereq'.repeat(20_000)}`);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(readPrerequisites(`CSC 101${'\t'.repeat(50)}& CSC 102`).parts).toEqual([['CSC 101'], ['CSC 102']]);
  });

  it('takes a title’s own prerequisites out of it', () => {
    expect(titlePrerequisites('Network Security (Pre-req: CYB 203)')).toEqual({ title: 'Network Security', prerequisites: 'CYB 203' });
    expect(titlePrerequisites('Algorithms (Prerequisite: CSC 201 & CSC 202)')).toEqual({ title: 'Algorithms', prerequisites: 'CSC 201 & CSC 202' });
    expect(titlePrerequisites('Algorithms')).toEqual({ title: 'Algorithms', prerequisites: null });
  });
});

describe('two semesters side by side, under level headings', () => {
  const courses = catalogue(course('CSC 101'), course('CSC 102'), course('GST 111', 2), course('CSC 201'), course('CSC 202'), course('CSC 203', 2), course('CSC 204', 2));
  const layout: CurriculumLayout = {
    ...base,
    blocks: [
      { code: at(0), title: at(1), units: at(2), status: at(3), prerequisites: at(4) },
      { code: at(6), title: at(7), units: at(8), status: at(9), prerequisites: at(10) },
    ],
  };
  const above = rows(['100 LEVEL'], ['FIRST SEMESTER', '', '', '', '', '', 'SECOND SEMESTER']);
  const sheet = rows(
    ['CSC 101', 'Title of CSC 101', '3', 'C', '-', '', 'CSC 102', 'Title of CSC 102', '3', 'C', 'CSC 101'],
    ['GST 111', 'Title of GST 111', '2', 'R', '-', '', '', '', '', '', ''],
    ['', 'Total', '5', '', '', '', '', 'Total', '3'],
    ['', '', '', '', '', '', '', 'Students take two elective units each semester'],
    ['200 LEVEL'],
    ['FIRST SEMESTER', '', '', '', '', '', 'SECOND SEMESTER'],
    ['Code', 'Course Title', 'Units', 'Status', 'Pre-req', '', 'Code', 'Course Title', 'Units', 'Status', 'Pre-req'],
    ['CSC 201', 'Title of CSC 201', '3', 'C', 'CSC 101 & CSC 102', '', 'CSC 202', 'Title of CSC 202', '3', 'C', 'CSC 201'],
    ['CSC 203', 'Title of CSC 203', '2', 'E', '-', '', 'CSC 204', 'Title of CSC 204', '2', 'E', '-'],
  );
  const f = frame({ courses, above });

  it('reads every course at its level and semester, skips totals, notes and repeated headings, and holds unbounded electives', () => {
    const plan = planCurriculumImport(sheet, layout, f);
    expect(plan.rows.map((r) => r.outcome)).toEqual(['create', 'create', 'skipped', 'skipped', 'skipped', 'skipped', 'skipped', 'create', 'create']);
    const where = plan.rows.flatMap((r) => r.preview.entries.map((e) => [e.code, e.level, e.period, e.kind]));
    expect(where).toEqual([
      ['CSC 101', 1, { semester: 1 }, 'COMPULSORY'],
      ['CSC 102', 1, { semester: 2 }, 'COMPULSORY'],
      ['GST 111', 1, { semester: 1 }, 'REQUIRED'],
      ['CSC 201', 2, { semester: 1 }, 'COMPULSORY'],
      ['CSC 202', 2, { semester: 2 }, 'COMPULSORY'],
      ['CSC 203', 2, { semester: 1 }, 'ELECTIVE'],
      ['CSC 204', 2, { semester: 2 }, 'ELECTIVE'],
    ]);
    expect(plan.held).toEqual({ units: 0, asterisk: 0, electives: 2 });
    expect(plan.rows[3]?.warnings.map((w) => w.code)).toEqual(['import.curriculum.not_a_course']);
    expect(plan.rows[4]?.preview.heading).toEqual({ level: 2, period: null });
    expect(plan.electiveGroups.map((g) => [g.level, g.period, g.courses, g.units, g.bounded])).toEqual([
      [2, { semester: 1 }, 1, 2, false],
      [2, { semester: 2 }, 1, 2, false],
    ]);
  });

  it('makes the draft once each elective group has bounds: entries, groups and prerequisite rules', () => {
    const bounded: CurriculumLayout = {
      ...layout,
      electives: [
        { level: 2, period: { semester: 1 }, minCourses: null, maxCourses: null, minUnits: 2, maxUnits: null },
        { level: 2, period: { semester: 2 }, minCourses: 1, maxCourses: 1, minUnits: null, maxUnits: null },
      ],
    };
    const plan = planCurriculumImport(sheet, bounded, f);
    expect(plan.held).toEqual({ units: 0, asterisk: 0, electives: 0 });
    const draft = plan.draft;
    expect(draft?.contents.entries).toHaveLength(7);
    expect(draft?.contents.groups.map((g) => [g.key, g.minUnits, g.minCourses])).toEqual([
      ['L2-S1', 2, null],
      ['L2-S2', null, 1],
    ]);
    const id = (code: string) => courses.get(code)?.id;
    expect(draft?.contents.rules).toEqual([
      { courseId: id('CSC 102'), kind: 'PREREQUISITE', condition: { kind: 'PASSED', courseId: id('CSC 101') } },
      {
        courseId: id('CSC 201'),
        kind: 'PREREQUISITE',
        condition: { kind: 'ALL', of: [{ kind: 'PASSED', courseId: id('CSC 101') }, { kind: 'PASSED', courseId: id('CSC 102') }] },
      },
      { courseId: id('CSC 202'), kind: 'PREREQUISITE', condition: { kind: 'PASSED', courseId: id('CSC 201') } },
    ]);
    expect(draft?.rows).toEqual([sheet[0]?.n, sheet[1]?.n, sheet[7]?.n, sheet[8]?.n]);
  });

  it('refuses bounds the electives can’t meet', () => {
    const plan = planCurriculumImport(sheet, { ...layout, electives: [{ level: 2, period: { semester: 1 }, minCourses: 2, maxCourses: null, minUnits: null, maxUnits: null }, { level: 2, period: { semester: 2 }, minCourses: 1, maxCourses: null, minUnits: null, maxUnits: null }] }, f);
    expect(plan.rows[8]?.errors.map((e) => e.code)).toEqual(['import.curriculum.electives_unreachable']);
  });

  it('is nothing new when a version for the cohort already holds the same courses', () => {
    const bounded: CurriculumLayout = { ...layout, electives: [2, 2].map((_, i) => ({ level: 2, period: { semester: i + 1 }, minCourses: 1, maxCourses: null, minUnits: null, maxUnits: null })) };
    const first = planCurriculumImport(sheet, bounded, f);
    const again = planCurriculumImport(sheet, bounded, { ...f, existing: new Set([entriesSignature(first.draft?.contents.entries ?? [])]) });
    expect(again.draft).toBeNull();
    expect(again.rows.filter((r) => r.outcome === 'exists')).toHaveLength(4);
  });
});

describe('a title holding its prerequisites, and a sheet with none', () => {
  it('reads the title’s prerequisites, and warns when its words differ from the catalogue’s', () => {
    const courses = catalogue(course('CYB 203', 3, 'ACTIVE', 'Networks'), course('CYB 301', 3, 'ACTIVE', 'Network Security'));
    const plan = planCurriculumImport(
      rows(['CYB 203', 'Networks', '3', 'C'], ['CYB 301', 'Network Security (Pre-req: CYB 203)', '3', 'C'], ['CYB 399', 'Industrial Training', '6', 'C']),
      { ...base, blocks: [{ code: at(0), title: at(1), units: at(2), status: at(3) }] },
      frame({ courses, above: rows(['300 LEVEL FIRST SEMESTER']) }),
    );
    expect(plan.rows.map((r) => r.outcome)).toEqual(['create', 'create', 'error']);
    expect(plan.rows[2]?.errors.map((e) => e.code)).toEqual(['import.curriculum.course_unknown']);
    expect(plan.rows[1]?.preview.entries[0]?.prerequisites).toEqual(['CYB 203']);
    expect(plan.rows[1]?.warnings).toEqual([]);
    expect(plan.draft?.contents.rules).toHaveLength(1);
  });
});

describe('one long table, level and semester merged down, prerequisites on another sheet', () => {
  const courses = catalogue(course('ACC 101'), course('ACC 102'), course('ACC 201'), course('ACC 202', 2), course('ACC 299', 3, 'RETIRED'));
  const layout: CurriculumLayout = {
    ...base,
    level: at(0),
    semester: at(1),
    blocks: [{ code: at(2), title: at(3), units: at(4), status: at(5) }],
    prerequisiteSheet: { sheet: 3, headerRow: 1, code: 0, prerequisites: 1 },
  };
  const sheet = rows(
    ['100 Level', '1st', 'ACC 101', 'Title of ACC 101', '3', 'Compulsory'],
    ['100 Level', '2nd', 'ACC 102', 'Title of ACC 102', '3', 'Compulsory'],
    ['100 Level', '', '', 'Sub-total', '6'],
    ['200 Level', '1st', 'ACC 201', 'Title of ACC 201', '3', 'Compulsory'],
    ['200 Level', '2nd', 'ACC 202', 'Title of ACC 202', '3', 'Elective'],
    ['200 Level', '2nd', 'ACC 299', 'Title of ACC 299', '3', 'Elective'],
    ['200 Level', '2nd', 'ACC 101', 'Title of ACC 101', '3', 'Compulsory'],
    ['900 Level', '1st', 'ACC 102', 'Title of ACC 102', '3', 'Compulsory'],
  );
  const prerequisiteRows = rows(['ACC201', 'ACC101/ACC102']);

  it('reads each row’s own level and semester, and holds units that differ until the catalogue’s are accepted', () => {
    const plan = planCurriculumImport(sheet, layout, frame({ courses, prerequisiteRows }));
    expect(plan.rows.map((r) => r.outcome)).toEqual(['create', 'create', 'skipped', 'create', 'create', 'error', 'error', 'error']);
    expect(plan.rows.slice(5).map((r) => r.errors.map((e) => e.code))).toEqual([
      ['import.curriculum.course_retired'],
      ['import.curriculum.course_twice'],
      ['import.curriculum.level_unread', 'import.curriculum.course_twice'],
    ]);
    expect(plan.rows[4]?.warnings.map((w) => w.code)).toEqual(['import.curriculum.units_differ', 'import.curriculum.electives_unbounded']);
    expect(plan.held).toEqual({ units: 1, asterisk: 0, electives: 1 });
    const accepted = planCurriculumImport(sheet, { ...layout, catalogueUnits: true, electives: [{ level: 2, period: { semester: 2 }, minCourses: 1, maxCourses: null, minUnits: null, maxUnits: null }] }, frame({ courses, prerequisiteRows }));
    expect(accepted.held).toEqual({ units: 0, asterisk: 0, electives: 0 });
    const id = (code: string) => courses.get(code)?.id;
    expect(accepted.draft?.contents.rules).toEqual([
      { courseId: id('ACC 201'), kind: 'PREREQUISITE', condition: { kind: 'ALL', of: [{ kind: 'PASSED', courseId: id('ACC 101') }, { kind: 'PASSED', courseId: id('ACC 102') }] } },
    ]);
    // `/` as either, when the person says so.
    const either = planCurriculumImport(sheet, { ...layout, slash: 'ONE_OF', catalogueUnits: true }, frame({ courses, prerequisiteRows }));
    expect(either.rows[3]?.preview.entries[0]?.prerequisites).toEqual(['ACC 101', 'ACC 102']);
  });

  it('lists the codes to look up: the sheet’s, its prerequisites’, and the other sheet’s', () => {
    expect(curriculumCodes(sheet, layout, prerequisiteRows).sort()).toEqual(['ACC 101', 'ACC 102', 'ACC 201', 'ACC 202', 'ACC 299']);
  });
});

describe('stacked blocks under level-and-semester headings, electives marked with an asterisk', () => {
  const courses = catalogue(course('CPE 201'), course('CPE 203', 2), course('CPE 205', 2), course('CPE 202'));
  const layout: CurriculumLayout = { ...base, blocks: [{ code: at(1), title: at(2), units: at(3) }] };
  const sheet = rows(
    ['1', 'CPE 201', 'Title of CPE 201', '3'],
    ['2', 'CPE 203*', 'Title of CPE 203', '2'],
    ['3', 'CPE 205*', 'Title of CPE 205', '2'],
    ['', '', 'Total', '7'],
    ['200 LEVEL — SECOND SEMESTER'],
    ['S/N', 'Course Code', 'Course Title', 'Units'],
    ['1', 'CPE 202', 'Title of CPE 202', '3'],
    ['', '', '* Elective'],
  );
  const f = frame({ courses, levels: LEVELS, above: rows(['200 LEVEL — FIRST SEMESTER']) });

  it('holds the commit until the asterisk’s meaning is given, then groups the electives', () => {
    const plan = planCurriculumImport(sheet, layout, f);
    expect(plan.rows.map((r) => r.outcome)).toEqual(['create', 'create', 'create', 'skipped', 'skipped', 'skipped', 'create', 'skipped']);
    expect(plan.held).toEqual({ units: 0, asterisk: 2, electives: 0 });
    expect(plan.rows[6]?.preview.entries[0]).toMatchObject({ level: 2, period: { semester: 2 }, kind: 'COMPULSORY' });
    const answered = planCurriculumImport(sheet, { ...layout, asterisk: 'ELECTIVE', electives: [{ level: 2, period: { semester: 1 }, minCourses: 1, maxCourses: 1, minUnits: null, maxUnits: null }] }, f);
    expect(answered.held).toEqual({ units: 0, asterisk: 0, electives: 0 });
    expect(answered.draft?.contents.entries.map((e) => [e.kind, e.group])).toEqual([
      ['COMPULSORY', null],
      ['ELECTIVE', 'L2-S1'],
      ['ELECTIVE', 'L2-S1'],
      ['COMPULSORY', null],
    ]);
  });

  it('a new level heading starts its semesters again: a course under it without a semester heading has none', () => {
    const plan = planCurriculumImport(rows(['1', 'CPE 201', 'Title of CPE 201', '3'], ['300 LEVEL'], ['2', 'CPE 202', 'Title of CPE 202', '3']), layout, f);
    expect(plan.rows.map((r) => r.errors.map((e) => e.code))).toEqual([[], [], ['import.curriculum.no_semester']]);
  });

  it('a course with no heading above it has no level or semester', () => {
    const plan = planCurriculumImport(sheet.slice(0, 1), layout, frame({ courses, levels: LEVELS }));
    expect(plan.rows[0]?.errors.map((e) => e.code)).toEqual(['import.curriculum.no_level', 'import.curriculum.no_semester']);
  });
});

describe('what the contents’ own rules refuse', () => {
  it('marks a prerequisite cycle on each course in it', () => {
    const courses = catalogue(course('MTH 201'), course('MTH 202'));
    const plan = planCurriculumImport(
      rows(['MTH 201', 'C', 'MTH 202'], ['MTH 202', 'C', 'MTH 201']),
      { ...base, blocks: [{ code: at(0), status: at(1), prerequisites: at(2) }] },
      frame({ courses, above: rows(['200 LEVEL FIRST SEMESTER']) }),
    );
    expect(plan.rows.map((r) => [r.outcome, r.errors.map((e) => e.code)])).toEqual([
      ['error', ['import.curriculum.prerequisite_cycle']],
      ['error', ['import.curriculum.prerequisite_cycle']],
    ]);
    expect(plan.draft).toBeNull();
  });

  it('leaves out a prerequisite outside the catalogue, with a warning, and a mistyped code is an error', () => {
    const courses = catalogue(course('MTH 201'));
    const plan = planCurriculumImport(
      rows(['MTH 201', '3', 'XYZ 999'], ['MTH 2O1', '3', '']),
      { ...base, blocks: [{ code: at(0), units: at(1), prerequisites: at(2) }] },
      frame({ courses, above: rows(['200 LEVEL FIRST SEMESTER']) }),
    );
    expect(plan.rows[0]?.warnings.map((w) => w.code)).toEqual(['import.curriculum.prerequisite_unknown']);
    expect(plan.rows[1]?.errors.map((e) => e.code)).toEqual(['import.curriculum.code_invalid']);
    expect(plan.draft?.contents.rules).toEqual([]);
  });
});
