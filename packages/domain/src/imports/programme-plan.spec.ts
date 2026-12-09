import { describe, expect, it } from 'vitest';
import { groupRows, type CatalogueUnit } from './catalogue-plan.js';
import { dropAward, planProgrammeImport, programmePlanFor, readDuration, type KnownProgramme, type ProgrammeLayout, type ProgrammeSnapshot } from './programme-plan.js';

const ACTIVE = 'ACTIVE' as const;
const unit = (id: string, name: string, kind: CatalogueUnit['kind'] = 'ACADEMIC', state: CatalogueUnit['state'] = ACTIVE): CatalogueUnit => ({ id, name, kind, state });
const UNITS = [
  unit('u-root', 'Pilot University', null),
  unit('u-csc', 'Department of Computer Science'),
  unit('u-law', 'Faculty of Law'),
  unit('u-reg', 'Registry', 'ADMINISTRATIVE'),
  unit('u-old', 'Department of Statistics', 'ACADEMIC', 'INACTIVE'),
  unit('u-x1', 'Department of Music'),
  unit('u-x2', 'Department of Music'),
];
const q = (id: string, abbreviation: string, name: string, family: 'bachelor' | 'master' | 'hnd', levels: string[], offered = true) => ({ id, key: id, abbreviation, name, family, offered, levels });
const L = ['100 Level', '200 Level', '300 Level', '400 Level', '500 Level'];
const mode = (id: string, key: string, name: string, families: string[], status: 'ACTIVE' | 'ARCHIVED' = ACTIVE) => ({ id, key, name, families, status });
const known = (o: Partial<KnownProgramme> = {}): KnownProgramme => ({
  id: 'p-csc',
  code: 'BSC-CSC',
  name: 'Computer Science',
  qualificationId: 'bsc',
  studyMode: 'FULL_TIME',
  ownerId: 'u-csc',
  normalSemesters: 8,
  graduationUnits: 120,
  status: 'ACTIVE',
  ...o,
});
const snap = (o: Partial<ProgrammeSnapshot> = {}): ProgrammeSnapshot => ({
  units: UNITS,
  unitCodes: new Map([
    ['CSC', 'u-csc'],
    ['LAW', 'u-law'],
    ['REG', 'u-reg'],
    ['STA', 'u-old'],
  ]),
  mayManage: () => true,
  qualifications: [
    q('bsc', 'B.Sc.', 'Bachelor of Science', 'bachelor', L),
    q('llb', 'LL.B.', 'Bachelor of Laws', 'bachelor', L),
    q('beng', 'B.Eng.', 'Bachelor of Engineering', 'bachelor', L, false),
    q('msc', 'M.Sc.', 'Master of Science', 'master', ['Year 1', 'Year 2']),
  ],
  entryModes: [
    mode('m-utme', 'utme', 'UTME', ['bachelor']),
    mode('m-de', 'direct_entry', 'Direct Entry', ['bachelor']),
    mode('m-tr', 'transfer', 'Transfer', ['bachelor']),
    mode('m-pg', 'postgraduate', 'Postgraduate Admission', ['master']),
    mode('m-old', 'remedial', 'Remedial', ['bachelor'], 'ARCHIVED'),
  ],
  programmes: [],
  codes: new Map(),
  ...o,
});

const COLUMNS = [
  'name',
  'qualification',
  'code',
  'unit',
  'unitOtherwise',
  'studyMode',
  'duration',
  'minDuration',
  'maxDuration',
  'entryMode',
  'directEntryDuration',
  'graduationUnits',
  'firstSession',
  'status',
  'description',
] as const;
type Row = Partial<Record<(typeof COLUMNS)[number], string>>;
const layout = (o: Partial<ProgrammeLayout> = {}): ProgrammeLayout => ({ kind: 'programmes', ...Object.fromEntries(COLUMNS.map((c, column) => [c, { column }])), ...o }) as ProgrammeLayout;
const BASE: Row = { name: 'Computer Science', qualification: 'B.Sc.', code: 'BSC-CSC', unit: 'CSC', duration: '4 years', entryMode: 'UTME', status: 'Active' };
const plan = (rows: Row[], o: { snap?: Partial<ProgrammeSnapshot>; layout?: Partial<ProgrammeLayout> } = {}) =>
  planProgrammeImport(
    rows.map((r, i) => ({ n: i + 2, cells: COLUMNS.map((c) => r[c] ?? '') })),
    layout(o.layout),
    snap(o.snap),
  );
const codes = (p: ReturnType<typeof plan>, i = 0) => [p.rows[i]?.outcome, p.rows[i]?.errors.map((e) => e.code)];

describe('readDuration (Q28)', () => {
  it.each([
    ['4', 8],
    ['4 years', 8],
    ['4yrs.', 8],
    ['1½ years', 3],
    ['1.5', 3],
    ['4.0', 8],
    ['1 1/2 years', 3],
    ['18 months', 3],
    ['3 semesters', 3],
    ['11/2', null],
    ['10 months', null],
    ['3.5 semesters', null],
    ['0', null],
    ['four', null],
    ['1.25 years', null],
  ])('%s', (v, semesters) => {
    expect(readDuration(v)).toBe(semesters);
  });
});

describe('dropAward (Q28)', () => {
  it.each([
    ['B.Sc. (Software Engineering)', 'Software Engineering'],
    ['BSc Computer Science', 'Computer Science'],
    ['Bachelor of Science in Physics', 'Physics'],
    ['B.Sc. Physics (Electronics)', 'Physics (Electronics)'],
    ['M.Sc. Physics', 'M.Sc. Physics'],
    ['Computer Science', 'Computer Science'],
    ['B.Sc.', 'B.Sc.'],
    ['B.Sc.(Physics)', 'Physics'],
  ])('%s', (name, left) => {
    expect(dropAward(name, ['B.Sc.', 'Bachelor of Science'])).toBe(left);
  });
});

describe('groupRows', () => {
  it('puts together rows that share any identity, and the groups a row joins', () => {
    const rows = [
      { n: 1, ids: ['a'] },
      { n: 2, ids: ['b'] },
      { n: 3, ids: ['c'] },
      { n: 4, ids: ['b', 'a'] },
      { n: 5, ids: ['a'] },
    ];
    expect(groupRows(rows, (r) => r.ids).map((g) => g.map((r) => r.n))).toEqual([[1, 2, 4, 5], [3]]);
  });
});

describe('planProgrammeImport (Q28)', () => {
  it('plans a programme with its routes, and the durations the page would suggest', () => {
    const p = plan([{ ...BASE, entryMode: 'UTME / DE', graduationUnits: '120', firstSession: '2010/2011', description: 'One' }], {
      layout: { entryMode: { column: 9, values: [{ from: 'DE', to: 'Direct Entry' }] } },
    });
    expect(p.creates).toEqual([
      {
        key: '2',
        rows: [2],
        code: 'BSC-CSC',
        name: 'Computer Science',
        qualificationId: 'bsc',
        studyMode: 'FULL_TIME',
        ownerId: 'u-csc',
        durations: { normal: 8, minimum: 8, maximum: 12 },
        routes: [
          { entryModeId: 'm-utme', entryLevel: 1, durationSemesters: 8 },
          { entryModeId: 'm-de', entryLevel: 2, durationSemesters: 6 },
        ],
        graduationUnits: 120,
        firstSession: '2010/2011',
        status: 'ACTIVE',
        description: 'One',
      },
    ]);
    expect(p.rows[0]?.warnings).toEqual([{ code: 'import.programme.entry_level_assumed', detail: 'Direct Entry: 200 Level' }]);
    expect(p.held).toEqual({ values: 0 });
  });

  it('works out where Direct Entry enters from its own duration, and then assumes nothing', () => {
    const p = plan([{ ...BASE, duration: '5', entryMode: 'Direct Entry, UTME', directEntryDuration: '3 years' }]);
    expect(p.creates[0]?.routes[0]).toEqual({ entryModeId: 'm-de', entryLevel: 3, durationSemesters: 6 });
    expect(p.rows[0]?.warnings).toEqual([]);
    expect(codes(plan([{ ...BASE, entryMode: 'Direct Entry', directEntryDuration: '6 years' }]))).toEqual(['error', ['catalogue.programme.route_duration_invalid']]);
  });

  it('suggests a value only when it is certain, and holds the commit until it is accepted', () => {
    const p = plan([
      { ...BASE, qualification: 'B.SC', entryMode: 'DE', status: 'Awaiting approval' },
      { ...BASE, name: 'Physics', code: 'BSC-PHY', qualification: 'Degree' },
    ]);
    expect(p.values.filter((v) => v.status !== 'exact').map((v) => [v.field, v.value, v.status, v.suggestion])).toEqual([
      ['entryMode', 'DE', 'suggested', 'Direct Entry'],
      ['qualification', 'B.SC', 'suggested', 'Bachelor of Science'],
      ['qualification', 'Degree', 'unknown', null],
      ['status', 'Awaiting approval', 'unknown', null],
    ]);
    expect(p.held.values).toBe(4);
    expect(p.creates).toEqual([]);
  });

  it('drops the award in front of the name only when it is the row’s own', () => {
    expect(plan([{ ...BASE, name: 'B.Sc. (Software Engineering)' }]).creates[0]?.name).toBe('Software Engineering');
    const other = plan([{ ...BASE, name: 'M.Sc. Physics' }]);
    expect(other.creates[0]?.name).toBe('M.Sc. Physics');
    expect(other.rows[0]?.warnings).toEqual([{ code: 'import.programme.award_differs', detail: 'M.Sc.' }]);
  });

  it('takes the owner from the second column only when the first is empty', () => {
    const law = { ...BASE, name: 'Law', qualification: 'LL.B.', code: 'LLB', duration: '5', unitOtherwise: 'Faculty of Law' };
    expect(plan([{ ...law, unit: '' }]).creates[0]?.ownerId).toBe('u-law');
    expect(plan([{ ...law, unit: 'CSC' }]).creates[0]?.ownerId).toBe('u-csc');
    expect(codes(plan([{ ...law, unit: 'Nowhere' }]))).toEqual(['error', ['import.catalogue.unit_unknown']]);
    // Mapped to nothing, the first column is empty too.
    expect(plan([{ ...law, unit: 'None yet' }], { layout: { unit: { column: 3, values: [{ from: 'none yet', to: null }] } } }).creates[0]?.ownerId).toBe('u-law');
  });

  it.each([
    [{ unit: '' }, 'import.catalogue.unit_missing'],
    [{ unit: 'Department of Music' }, 'import.catalogue.unit_ambiguous'],
    [{ unit: 'REG' }, 'catalogue.programme.owner_kind'],
    [{ unit: 'STA' }, 'catalogue.programme.owner_inactive'],
    [{ code: 'B' }, 'catalogue.programme.code_invalid'],
    [{ duration: '' }, 'import.programme.no_duration'],
    [{ duration: 'four' }, 'import.programme.duration_unread'],
    [{ duration: '6' }, 'catalogue.programme.too_few_levels'],
    [{ minDuration: '5' }, 'catalogue.programme.duration_order'],
    [{ qualification: '' }, 'import.programme.no_qualification'],
    [{ entryMode: 'Postgraduate Admission' }, 'catalogue.programme.entry_mode_family'],
    [{ entryMode: 'Remedial' }, 'import.catalogue.entry_archived'],
    [{ graduationUnits: '1,000' }, 'import.programme.units_invalid'],
    [{ graduationUnits: '0' }, 'import.programme.units_invalid'],
    [{ firstSession: '2010' }, 'catalogue.session_invalid'],
    [{ name: 'x'.repeat(161) }, 'import.programme.name_long'],
    [{ description: 'x'.repeat(2001) }, 'import.catalogue.description_long'],
    // Q10: an active one needs a code, an entry route and a qualification on offer.
    [{ code: '' }, 'catalogue.programme.not_ready'],
    [{ entryMode: '' }, 'catalogue.programme.not_ready'],
    [{ qualification: 'B.Eng.' }, 'catalogue.programme.not_ready'],
  ] as const)('refuses %o', (change, code) => {
    expect(codes(plan([{ ...BASE, ...change }]))).toEqual(['error', [code]]);
  });

  it('takes the same gaps in a programme that is not active, and starts one with no status as planned', () => {
    const p = plan([
      { ...BASE, code: '', entryMode: '', status: '' },
      { ...BASE, name: 'Physics', code: '', entryMode: '', status: 'Closed' },
    ]);
    expect(p.creates.map((c) => [c.status, c.code, c.routes.length])).toEqual([
      ['PLANNED', null, 0],
      ['CLOSED', null, 0],
    ]);
  });

  it('reads a study mode, or the one chosen for the sheet', () => {
    const p = plan(
      [
        { ...BASE, studyMode: 'Part-time' },
        { ...BASE, name: 'Physics', code: 'PHY-S' },
      ],
      { layout: { defaultStudyMode: 'SANDWICH' } },
    );
    expect(p.creates.map((c) => c.studyMode)).toEqual(['PART_TIME', 'SANDWICH']);
  });

  it('refuses a unit outside the person’s part of the structure', () => {
    expect(codes(plan([BASE], { snap: { mayManage: () => false } }))).toEqual(['error', ['import.catalogue.out_of_scope']]);
  });

  it('never changes one already there: by its code, or by its award, name and study mode', () => {
    const there = {
      snap: {
        programmes: [known()],
        codes: new Map([
          ['BSC-CSC', 'p-csc'],
          ['OLD-1', 'p-csc'],
        ]),
      },
    };
    const same = plan([{ ...BASE, graduationUnits: '120' }], there);
    expect([same.creates, same.rows[0]?.outcome, same.rows[0]?.warnings]).toEqual([[], 'exists', [{ code: 'import.programme.exists' }]]);
    expect(plan([{ ...BASE, code: '' }], there).rows[0]?.outcome).toBe('exists');
    const differs = plan([{ ...BASE, name: 'Computing', duration: '5', status: 'Closed', unit: 'LAW' }], there);
    expect(differs.rows[0]?.warnings).toEqual([{ code: 'import.programme.exists_differs', detail: 'Programme, Department, Duration, Status' }]);
    // Another study mode is another programme (Q5).
    expect(plan([{ ...BASE, code: 'CSC-PT', studyMode: 'Part-time' }], there).creates).toHaveLength(1);
    // A former code belongs to its programme for ever (Q6).
    expect(codes(plan([{ ...BASE, name: 'Physics', code: 'OLD-1' }], there))).toEqual(['error', ['import.programme.code_used']]);
  });

  it('matches a closed programme, so a second import adds nothing', () => {
    expect(plan([{ ...BASE, code: '', status: 'Closed' }], { snap: { programmes: [known({ code: null, status: 'CLOSED' })] } }).counts).toMatchObject({ create: 0, exists: 1 });
  });

  it('reads a programme listed twice once if the rows agree, and refuses both if they don’t', () => {
    const agree = plan([BASE, { ...BASE, name: 'COMPUTER  SCIENCE' }]);
    expect([agree.creates.length, agree.creates[0]?.rows, agree.rows[1]?.warnings]).toEqual([1, [2, 3], [{ code: 'import.catalogue.listed_twice' }]]);
    const differ = plan([BASE, { ...BASE, duration: '5' }]);
    expect([codes(differ), codes(differ, 1)]).toEqual([
      ['error', ['import.catalogue.listed_differs']],
      ['error', ['import.catalogue.listed_differs']],
    ]);
    // One code for two programmes, and one programme under two codes.
    expect(plan([BASE, { ...BASE, name: 'Physics' }]).counts.errors).toBe(2);
    expect(plan([BASE, { ...BASE, code: 'BSC-X' }]).counts.errors).toBe(2);
  });

  it('skips headings and rows without a name', () => {
    const p = plan([{ name: 'FACULTY OF SCIENCE' }, { unit: 'CSC' }, BASE]);
    expect(p.rows.map((r) => r.outcome)).toEqual(['skipped', 'skipped', 'create']);
    expect(p.counts).toEqual({ rows: 3, create: 1, exists: 0, skipped: 2, errors: 0 });
  });

  it('stops at the institution’s limit', () => {
    const programmes = Array.from({ length: 1999 }, (_, i) => known({ id: String(i), code: null, name: `P${String(i)}` }));
    const p = plan([BASE, { ...BASE, name: 'Physics', code: 'BSC-PHY' }], { snap: { programmes } });
    expect([codes(p)[0], codes(p, 1)]).toEqual(['create', ['error', ['catalogue.programme.limit_reached']]]);
  });

  it('narrows to a batch, with every row of each programme', () => {
    const b = programmePlanFor(plan([BASE, BASE, { ...BASE, name: 'Physics', code: 'BSC-PHY' }]), new Set(['2']));
    expect([b.creates.map((c) => c.code), b.rows.map((r) => r.n)]).toEqual([['BSC-CSC'], [2, 3]]);
  });
});
