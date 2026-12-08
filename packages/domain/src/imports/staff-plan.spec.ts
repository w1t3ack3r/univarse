import { describe, expect, it } from 'vitest';
import {
  importEmail,
  importPhone,
  planStaffImport,
  splitFullName,
  staffPlanFor,
  suggestRank,
  type NameSplit,
  type StaffLayout,
  type StaffPlanOptions,
  type StaffSnapshot,
} from './staff-plan.js';

const ACTIVE = 'ACTIVE' as const;
const cat = { id: 'cat-acad', key: 'academic', name: 'Academic', status: ACTIVE };
const catAdmin = { id: 'cat-admin', key: 'administrative', name: 'Administrative', status: ACTIVE };
const cadre = {
  id: 'cad-lect',
  key: 'lecturer',
  name: 'Lecturer',
  status: ACTIVE,
  categoryId: cat.id,
};
const cadreAdmin = {
  id: 'cad-adm',
  key: 'administrative_officer',
  name: 'Administrative Officer',
  status: ACTIVE,
  categoryId: catAdmin.id,
};
const rank = (id: string, name: string, otherTitles: string[] = [], cadreId = cadre.id) => ({
  id,
  key: name.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
  name,
  status: ACTIVE,
  cadreId,
  otherTitles,
});
const RANKS = [
  rank('r-ga', 'Graduate Assistant'),
  rank('r-al', 'Assistant Lecturer'),
  rank('r-l2', 'Lecturer II'),
  rank('r-l1', 'Lecturer I'),
  rank('r-sl', 'Senior Lecturer'),
  rank('r-ap', 'Associate Professor', ['Reader']),
  rank('r-p', 'Professor'),
  rank('r-ar', 'Assistant Registrar', [], cadreAdmin.id),
];
const office = (
  id: string,
  key: string,
  name: string,
  scope: 'INSTITUTION' | 'UNIT',
  singleHolder: boolean,
  unitTypeIds: string[],
) => ({ id, key, name, status: ACTIVE, scope, onProgramme: false, singleHolder, unitTypeIds });
const OFFICES = [
  office('o-vc', 'institution_head', 'Vice-Chancellor', 'INSTITUTION', true, []),
  office('o-dean', 'dean', 'Dean', 'UNIT', true, ['t-fac']),
  office('o-hod', 'department_head', 'Head of Department', 'UNIT', true, ['t-dept']),
  office('o-exo', 'examination_officer', 'Examination Officer', 'UNIT', false, ['t-dept']),
  office('o-dir', 'director', 'Director', 'UNIT', true, ['t-dir']),
];
const unit = (
  id: string,
  parentId: string | null,
  name: string,
  code: string | null,
  typeId: string | null,
) => ({ id, parentId, name, code, typeId, state: ACTIVE });
const UNITS = [
  unit('u-root', null, 'Pilot University', null, 't-inst'),
  unit('u-sci', 'u-root', 'Faculty of Science', 'SCI', 't-fac'),
  unit('u-csc', 'u-sci', 'Department of Computer Science', 'CSC', 't-dept'),
  unit('u-cyb', 'u-sci', 'Department of Cybersecurity', 'CYB', 't-dept'),
  unit('u-law1', 'u-sci', 'Commercial and Industrial Law', null, 't-dept'),
  unit('u-gst', 'u-root', 'Directorate of General Studies', 'GST', 't-dir'),
];

function snapshot(over: Partial<StaffSnapshot> = {}): StaffSnapshot {
  return {
    units: UNITS,
    codes: new Map(UNITS.filter((u) => u.code).map((u) => [u.code ?? '', u.id])),
    categories: [cat, catAdmin],
    cadres: [cadre, cadreAdmin],
    ranks: RANKS,
    grades: [],
    employmentTypes: [
      {
        id: 'et-perm',
        key: 'permanent_pensionable',
        name: 'Permanent/Pensionable',
        status: ACTIVE,
      },
      { id: 'et-pt', key: 'part_time', name: 'Part-time', status: ACTIVE },
      { id: 'et-sab', key: 'sabbatical', name: 'Sabbatical', status: ACTIVE },
    ],
    statuses: [
      { id: 's-active', key: 'active', name: 'Active', status: ACTIVE, statusClass: 'IN_SERVICE' },
      {
        id: 's-sab',
        key: 'on_sabbatical',
        name: 'On Sabbatical',
        status: ACTIVE,
        statusClass: 'AWAY',
      },
      { id: 's-ret', key: 'retired', name: 'Retired', status: ACTIVE, statusClass: 'SEPARATED' },
    ],
    offices: OFFICES,
    numbers: new Map(),
    emails: new Map(),
    appointments: [],
    defaultStatusId: 's-active',
    ...over,
  };
}

const opts = (over: Partial<StaffPlanOptions> = {}): StaffPlanOptions => ({
  mayManage: () => true,
  mayAppoint: () => true,
  startsOn: '2026-12-01',
  today: '2026-12-01',
  confirmed: () => null,
  ...over,
});

// Columns: 0 staff no., 1 name, 2 rank, 3 department, 4 email, 5 phone, 6 status, 7 office
// A field set to undefined is left unmapped.
const layout = (over: { [K in keyof StaffLayout]?: StaffLayout[K] | undefined } = {}): StaffLayout =>
  ({
    kind: 'staff',
    staffNumber: { column: 0 },
    fullName: { column: 1 },
    rank: { column: 2 },
    unit: { column: 3 },
    email: { column: 4 },
    phone: { column: 5 },
    employmentType: { column: 6 },
    office: { column: 7 },
    ...over,
  }) as StaffLayout;
const row = (n: number, ...cells: string[]) => ({ n, cells });

describe('[Q23] names', () => {
  it('splits by the comma, or by the run of capitals, for certain', () => {
    expect(splitFullName('Adeyemi, John Olu')).toEqual({
      split: { title: null, surname: 'Adeyemi', firstName: 'John', otherNames: 'Olu' },
      from: 'comma',
    });
    expect(splitFullName('ADEYEMI, Dr John')).toEqual({
      split: { title: 'Dr', surname: 'ADEYEMI', firstName: 'John', otherNames: null },
      from: 'comma',
    });
    expect(splitFullName('John ADEYEMI Olu')).toEqual({
      split: { title: null, surname: 'ADEYEMI', firstName: 'John', otherNames: 'Olu' },
      from: 'capitals',
    });
    expect(splitFullName('Prof. Mary ADE BELLO')).toEqual({
      split: { title: 'Prof.', surname: 'ADE BELLO', firstName: 'Mary', otherNames: null },
      from: 'capitals',
    });
    expect(splitFullName('Dr. Mrs Ngozi OKAFOR')).toEqual({
      split: { title: 'Dr Mrs', surname: 'OKAFOR', firstName: 'Ngozi', otherNames: null },
      from: 'capitals',
    });
  });

  it('proposes the last word as the surname for anything else, for the person to confirm', () => {
    expect(splitFullName('John Olu Adeyemi')).toEqual({
      split: { title: null, surname: 'Adeyemi', firstName: 'John', otherNames: 'Olu' },
      from: 'proposed',
    });
    // All capitals: no part stands out.
    expect(splitFullName('JOHN OLU ADEYEMI')?.from).toBe('proposed');
    // Two runs of capitals aren't one surname.
    expect(splitFullName('JOHN Olu ADEYEMI')?.from).toBe('proposed');
    expect(splitFullName('Staff 0001')).toEqual({
      split: { title: null, surname: '0001', firstName: 'Staff', otherNames: null },
      from: 'proposed',
    });
  });

  it('is no name with one word, or nothing on one side of the comma', () => {
    expect(splitFullName('Adeyemi')).toBeNull();
    expect(splitFullName('Dr Adeyemi')).toBeNull();
    expect(splitFullName(', John')).toBeNull();
    expect(splitFullName('Adeyemi,')).toBeNull();
  });
});

describe('contact details', () => {
  it('reads both of a roll’s phone formats into E.164, and nothing else', () => {
    expect(importPhone('+234 800 000 0001')).toBe('+2348000000001');
    expect(importPhone('08000000003')).toBe('+2348000000003');
    expect(importPhone('0803-123-4567')).toBe('+2348031234567');
    expect(importPhone('0044 20 7946 0958')).toBe('+442079460958');
    expect(importPhone('8000000003')).toBeNull();
    expect(importPhone('0800000000')).toBeNull();
    expect(importPhone('call the office')).toBeNull();
  });

  it('keeps an email in lower case, and refuses what isn’t one', () => {
    expect(importEmail('STAFF0001@EXAMPLE.TEST')).toBe('staff0001@example.test');
    expect(importEmail('staff0001@example')).toBeNull();
    expect(importEmail('two words@example.test')).toBeNull();
  });
});

describe('[Q23] rank suggestions: only what can’t be wrong', () => {
  it('suggests a rank from its abbreviations and initials', () => {
    const s = (v: string) => suggestRank(v, RANKS)?.name ?? null;
    expect(s('SL')).toBe('Senior Lecturer');
    expect(s('Snr. Lecturer')).toBe('Senior Lecturer');
    expect(s('Prof.')).toBe('Professor');
    expect(s('Assoc. Prof.')).toBe('Associate Professor');
    expect(s('Lecturer 1')).toBe('Lecturer I');
    expect(s('Lect. I')).toBe('Lecturer I');
    expect(s('Lect II')).toBe('Lecturer II');
    expect(s('Lecturer 2')).toBe('Lecturer II');
    expect(s('Asst. Lecturer')).toBe('Assistant Lecturer');
    expect(s('GA')).toBe('Graduate Assistant');
  });

  it('suggests nothing when two ranks fit, or none does', () => {
    // "AL" and "AR"-style initials collide once two ranks share them.
    const twins = [...RANKS, rank('r-al2', 'Assistant Librarian', [], cadreAdmin.id)];
    expect(suggestRank('AL', twins)).toBeNull();
    expect(suggestRank('AL', RANKS)?.name).toBe('Assistant Lecturer');
    expect(suggestRank('Lect.', RANKS)).toBeNull();
    expect(suggestRank('Lecturer', RANKS)).toBeNull();
    expect(suggestRank('Lecturer III', RANKS)).toBeNull();
    expect(suggestRank('Visiting', RANKS)).toBeNull();
    // A single letter is never an abbreviation.
    expect(suggestRank('P', RANKS)).toBeNull();
  });
});

describe('[Q23, Q24] the plan', () => {
  it('skips a row without a staff number, and makes one person of a joint appointment, the first unit primary', () => {
    const plan = planStaffImport(
      [
        row(5, '', 'FACULTY OF SCIENCE'),
        row(
          6,
          'PU/AC/0017',
          'Ada OBI',
          'Professor',
          'CYB',
          'staff0017@example.test',
          '+234 800 000 0017',
          'Part-time',
        ),
        row(7, '', 'Vacant', 'Lecturer II', 'CSC', '', '', 'Advertised Sept 2025'),
        row(
          8,
          'pu/ac/0017 ',
          'Ada OBI',
          'Professor',
          'Department of Computer Science',
          'STAFF0017@example.test',
          '+2348000000017',
          'Part-time',
        ),
      ],
      layout(),
      snapshot(),
      opts(),
    );
    expect(plan.rows.map((r) => [r.n, r.outcome])).toEqual([
      [5, 'skipped'],
      [6, 'create'],
      [7, 'skipped'],
      [8, 'create'],
    ]);
    expect(plan.rows[0]?.warnings).toEqual([{ code: 'import.staff.no_number' }]);
    expect(plan.creates).toHaveLength(1);
    expect(plan.creates[0]).toMatchObject({
      key: 'PU/AC/0017',
      rows: [6, 8],
      surname: 'OBI',
      firstName: 'Ada',
      email: 'staff0017@example.test',
      phone: '+2348000000017',
      primaryUnitId: 'u-cyb',
      jointUnitIds: ['u-csc'],
      rankId: 'r-p',
      cadreId: 'cad-lect',
      categoryId: 'cat-acad',
      employmentTypeId: 'et-pt',
      statusId: 's-active',
    });
    expect(plan.rows.find((r) => r.n === 6)?.preview).toMatchObject({
      primary: true,
      unit: { id: 'u-cyb' },
      nameFrom: 'capitals',
    });
    expect(plan.rows.find((r) => r.n === 8)?.preview).toMatchObject({
      primary: false,
      unit: { id: 'u-csc' },
    });
    // The vacancy's employment term isn't read (its row isn't): it doesn't hold the commit.
    expect(plan.values.find((v) => v.value === 'Advertised Sept 2025')).toBeUndefined();
    expect(plan.counts).toEqual({ rows: 4, create: 2, exists: 0, skipped: 2, errors: 0 });
  });

  it('puts every row of a group in error when the rows disagree on more than the unit and the office', () => {
    const plan = planStaffImport(
      [row(2, 'A1', 'Ada OBI', 'Professor', 'CSC'), row(3, 'A1', 'Ada OBI', 'Reader', 'CYB')],
      layout(),
      snapshot(),
      opts(),
    );
    expect(plan.rows.map((r) => [r.outcome, r.errors.map((e) => e.code)])).toEqual([
      ['error', ['import.staff.group_disagrees']],
      ['error', ['import.staff.group_disagrees']],
    ]);
    expect(plan.creates).toEqual([]);
  });

  it('holds a person’s other rows back when one of their rows can’t be imported', () => {
    const plan = planStaffImport(
      [
        row(2, 'A1', 'Ada OBI', 'Professor', 'CSC'),
        row(3, 'A1', 'Ada OBI', 'Professor', 'Nowhere'),
      ],
      layout(),
      snapshot(),
      opts(),
    );
    expect(plan.rows.map((r) => [r.outcome, r.errors.map((e) => e.code)])).toEqual([
      ['error', ['import.staff.group_in_error']],
      ['error', ['import.staff.unit_unknown']],
    ]);
  });

  it('leaves someone already there as they are, with what differs as a warning, and refuses an old number', () => {
    const numbers = new Map([
      [
        'A1',
        {
          staffId: 's1',
          current: true,
          profile: {
            title: null,
            surname: 'OBI',
            firstName: 'Ada',
            otherNames: null,
            rankId: 'r-sl',
            primaryUnitId: 'u-csc',
            email: null,
          },
        },
      ],
      [
        'A2',
        {
          staffId: 's2',
          current: true,
          profile: {
            title: null,
            surname: 'EZE',
            firstName: 'Bola',
            otherNames: null,
            rankId: 'r-p',
            primaryUnitId: 'u-csc',
            email: null,
          },
        },
      ],
      [
        'OLD9',
        {
          staffId: 's3',
          current: false,
          profile: {
            title: null,
            surname: 'X',
            firstName: 'Y',
            otherNames: null,
            rankId: null,
            primaryUnitId: 'u-csc',
            email: null,
          },
        },
      ],
    ]);
    const plan = planStaffImport(
      [
        row(2, 'A1', 'Ada OBI', 'Professor', 'CYB'),
        row(3, 'A2', 'Bola EZE', 'Professor', 'CSC'),
        row(4, 'OLD9', 'New PERSON', 'Professor', 'CSC'),
      ],
      layout(),
      snapshot({ numbers }),
      opts(),
    );
    expect(
      plan.rows.map((r) => [
        r.outcome,
        [...r.errors, ...r.warnings].map((e) => `${e.code}${e.detail ? `:${e.detail}` : ''}`),
      ]),
    ).toEqual([
      ['exists', ['import.staff.exists_differs:Rank, Unit']],
      ['exists', ['import.staff.exists']],
      ['error', ['import.staff.number_used']],
    ]);
    expect(plan.creates).toEqual([]);
  });

  it('places each office of a cell at the row’s unit or the nearest unit above it of a type it may be held in', () => {
    const plan = planStaffImport(
      [
        row(2, 'A1', 'Ada OBI', 'Professor', 'CSC', '', '', '', 'Dean / Head of Department'),
        row(3, 'A2', 'Bola EZE', 'Professor', 'GST', '', '', '', 'Dean'),
      ],
      layout(),
      snapshot(),
      opts(),
    );
    expect(plan.creates[0]?.appointments).toEqual([
      { officeId: 'o-dean', unitId: 'u-sci', startsOn: null, row: 2 },
      { officeId: 'o-hod', unitId: 'u-csc', startsOn: null, row: 2 },
    ]);
    expect(plan.rows[0]?.preview?.offices).toEqual([
      { office: 'Dean', unit: { id: 'u-sci', name: 'Faculty of Science' } },
      {
        office: 'Head of Department',
        unit: { id: 'u-csc', name: 'Department of Computer Science' },
      },
    ]);
    // A directorate has no faculty above it.
    expect(plan.rows[1]?.errors).toEqual([
      { code: 'import.staff.office_unplaced', detail: 'Dean' },
    ]);
  });

  it('refuses a second holder of a single-holder office, from the file or from UniVarse, and leaves a many-holder office alone', () => {
    const held = [
      {
        id: 'ap1',
        officeId: 'o-hod',
        unitId: 'u-cyb',
        startsOn: '2025-01-01',
        endsOn: null,
        acting: false,
        coversAppointmentId: null,
        cancelled: false,
      },
    ];
    const plan = planStaffImport(
      [
        row(2, 'A1', 'Ada OBI', 'Professor', 'CSC', '', '', '', 'Head of Department'),
        row(3, 'A2', 'Bola EZE', 'Professor', 'CSC', '', '', '', 'Head of Department'),
        row(4, 'A3', 'Chi UBA', 'Professor', 'CYB', '', '', '', 'Head of Department'),
        row(5, 'A4', 'Dayo ALI', 'Professor', 'CSC', '', '', '', 'Examination Officer'),
        row(6, 'A5', 'Efe OSA', 'Professor', 'CSC', '', '', '', 'Examination Officer'),
      ],
      layout(),
      snapshot({ appointments: held }),
      opts(),
    );
    expect(plan.rows.map((r) => [r.n, r.outcome, r.errors.map((e) => e.code)])).toEqual([
      [2, 'create', []],
      [3, 'error', ['staff.appointment.office_held']],
      [4, 'error', ['staff.appointment.office_held']],
      [5, 'create', []],
      [6, 'create', []],
    ]);
  });

  it('a value not the institution’s entry is the row’s error and holds the commit; mapped (or to nothing), it is read', () => {
    const rows = [
      row(2, 'A1', 'Ada OBI', 'SL', 'Comp. Sci.', '', '', 'Full-time'),
      row(3, 'A2', 'Bola EZE', 'Reader', 'CSC', '', '', 'Sabbatical'),
    ];
    const raw = planStaffImport(rows, layout(), snapshot(), opts());
    expect(raw.rows[0]?.errors.map((e) => `${e.code}:${e.detail ?? ''}`)).toEqual([
      'import.staff.unit_unknown:',
      'import.staff.value_unmapped:Rank',
      'import.staff.value_unmapped:Employment type',
    ]);
    // Reader is Associate Professor's other title: exact. SL is suggested; Full-time never is (Q23).
    expect(raw.values).toEqual([
      {
        field: 'employmentType',
        value: 'Full-time',
        rows: 1,
        status: 'unknown',
        to: null,
        suggestion: null,
      },
      {
        field: 'employmentType',
        value: 'Sabbatical',
        rows: 1,
        status: 'exact',
        to: 'Sabbatical',
        suggestion: null,
      },
      {
        field: 'rank',
        value: 'Reader',
        rows: 1,
        status: 'exact',
        to: 'Associate Professor',
        suggestion: null,
      },
      {
        field: 'rank',
        value: 'SL',
        rows: 1,
        status: 'suggested',
        to: null,
        suggestion: 'Senior Lecturer',
      },
      {
        field: 'unit',
        value: 'Comp. Sci.',
        rows: 1,
        status: 'unknown',
        to: null,
        suggestion: null,
      },
      {
        field: 'unit',
        value: 'CSC',
        rows: 1,
        status: 'exact',
        to: 'Department of Computer Science',
        suggestion: null,
      },
    ]);
    expect(raw.held).toEqual({ values: 3, names: 0 });

    const mapped = planStaffImport(
      rows,
      layout({
        rank: { column: 2, values: [{ from: 'sl', to: 'Senior Lecturer' }] },
        unit: { column: 3, values: [{ from: 'Comp.  Sci.', to: 'CSC' }] },
        employmentType: { column: 6, values: [{ from: 'Full-time', to: null }] },
      }),
      snapshot(),
      opts(),
    );
    expect(mapped.rows.map((r) => r.outcome)).toEqual(['create', 'create']);
    expect(mapped.held).toEqual({ values: 0, names: 0 });
    expect(mapped.creates[0]).toMatchObject({
      rankId: 'r-sl',
      primaryUnitId: 'u-csc',
      employmentTypeId: null,
    });
    expect(
      mapped.values.filter((v) => v.status === 'mapped').map((v) => [v.field, v.value, v.to]),
    ).toEqual([
      ['employmentType', 'Full-time', null],
      ['rank', 'SL', 'Senior Lecturer'],
      ['unit', 'Comp. Sci.', 'Department of Computer Science'],
    ]);
  });

  it('a value mapped to something that isn’t an entry is still unmapped', () => {
    const plan = planStaffImport(
      [row(2, 'A1', 'Ada OBI', 'SL', 'CSC')],
      layout({ rank: { column: 2, values: [{ from: 'SL', to: 'Senior Lectuer' }] } }),
      snapshot(),
      opts(),
    );
    expect(plan.rows[0]?.outcome).toBe('error');
    expect(plan.values.find((v) => v.field === 'rank')).toMatchObject({
      status: 'unknown',
      suggestion: null,
    });
    expect(plan.held.values).toBe(1);
  });

  it('holds the commit until a proposed name split is confirmed, as proposed', () => {
    const rows = [
      row(2, 'A1', 'Ada Obi', 'Professor', 'CSC'),
      row(3, 'A2', 'Bola EZE', 'Professor', 'CSC'),
    ];
    const none = planStaffImport(rows, layout(), snapshot(), opts());
    expect(none.rows[0]).toMatchObject({
      outcome: 'create',
      proposal: { surname: 'Obi', firstName: 'Ada' },
      warnings: [{ code: 'import.staff.name_to_confirm' }],
    });
    expect(none.rows[1]?.proposal).toBeNull();
    expect(none.held.names).toBe(1);
    const asProposed: NameSplit = {
      title: null,
      surname: 'Obi',
      firstName: 'Ada',
      otherNames: null,
    };
    expect(
      planStaffImport(
        rows,
        layout(),
        snapshot(),
        opts({ confirmed: (n) => (n === 2 ? asProposed : null) }),
      ).held.names,
    ).toBe(0);
    // A confirmation of another split (an earlier mapping's) doesn't count.
    expect(
      planStaffImport(
        rows,
        layout(),
        snapshot(),
        opts({ confirmed: () => ({ ...asProposed, surname: 'Ada' }) }),
      ).held.names,
    ).toBe(1);
    // Separate name columns need no confirmation.
    const cols = planStaffImport(
      [row(2, 'A1', 'Ada', 'Professor', 'CSC', 'Obi')],
      layout({ fullName: undefined, firstName: { column: 1 }, surname: { column: 4 } }),
      snapshot(),
      opts(),
    );
    expect(cols.rows[0]?.preview).toMatchObject({
      surname: 'Obi',
      firstName: 'Ada',
      nameFrom: 'columns',
      confirmed: true,
    });
    expect(cols.held.names).toBe(0);
  });

  it('refuses an email two people share, or one an account already holds, and a phone it can’t read', () => {
    const plan = planStaffImport(
      [
        row(2, 'A1', 'Ada OBI', 'Professor', 'CSC', 'same@example.test'),
        row(3, 'A2', 'Bola EZE', 'Professor', 'CSC', 'SAME@example.test'),
        row(4, 'A3', 'Chi UBA', 'Professor', 'CSC', 'taken@example.test'),
        row(5, 'A4', 'Dayo ALI', 'Professor', 'CSC', 'dayo@example.test', '12345'),
      ],
      layout(),
      snapshot({ emails: new Map([['taken@example.test', 'u9']]) }),
      opts(),
    );
    expect(plan.rows.map((r) => r.errors.map((e) => e.code))).toEqual([
      ['import.staff.email_twice'],
      ['import.staff.email_twice'],
      ['import.staff.email_taken'],
      ['import.staff.phone_invalid'],
    ]);
  });

  it('decides scope by unit: staff outside it, and appointments the person may not make, are errors', () => {
    const plan = planStaffImport(
      [
        row(2, 'A1', 'Ada OBI', 'Professor', 'CYB'),
        row(3, 'A2', 'Bola EZE', 'Professor', 'CSC', '', '', '', 'Head of Department'),
      ],
      layout(),
      snapshot(),
      opts({ mayManage: (id) => id === 'u-csc', mayAppoint: () => false }),
    );
    expect(plan.rows.map((r) => r.errors.map((e) => e.code))).toEqual([
      ['import.staff.out_of_scope'],
      ['import.staff.office_not_permitted'],
    ]);
  });

  it('takes the cadre and category from the rank, and refuses a cadre the rank isn’t in', () => {
    const plan = planStaffImport(
      [
        row(2, 'A1', 'Ada OBI', 'Professor', 'CSC', '', '', 'Administrative Officer'),
        row(3, 'A2', 'Bola EZE', 'Assistant Registrar', 'CSC'),
      ],
      layout({ employmentType: undefined, cadre: { column: 6 } }),
      snapshot(),
      opts(),
    );
    expect(plan.rows[0]?.errors).toEqual([{ code: 'import.staff.rank_cadre' }]);
    expect(plan.creates[0]).toMatchObject({
      rankId: 'r-ar',
      cadreId: 'cad-adm',
      categoryId: 'cat-admin',
    });
  });

  it('starts an appointment on the row’s own date, refusing one it can’t read', () => {
    const plan = planStaffImport(
      [
        row(2, 'A1', 'Ada OBI', 'Professor', 'CSC', '', '', '', 'Head of Department', '2026-08-01'),
        row(
          3,
          'A2',
          'Bola EZE',
          'Professor',
          'CYB',
          '',
          '',
          '',
          'Head of Department',
          '01/08/2026',
        ),
      ],
      layout({ appointedFrom: { column: 8 } }),
      snapshot(),
      opts(),
    );
    expect(plan.creates[0]?.appointments).toEqual([
      { officeId: 'o-hod', unitId: 'u-csc', startsOn: '2026-08-01', row: 2 },
    ]);
    expect(plan.rows[1]?.errors).toEqual([{ code: 'import.staff.date_invalid' }]);
  });

  it('narrows a plan to the people of a batch, every row of each', () => {
    const plan = planStaffImport(
      [
        row(2, 'A1', 'Ada OBI', 'Professor', 'CSC'),
        row(3, 'A2', 'Bola EZE', 'Professor', 'CSC'),
        row(4, 'A1', 'Ada OBI', 'Professor', 'CYB'),
      ],
      layout(),
      snapshot(),
      opts(),
    );
    const part = staffPlanFor(plan, new Set(['A1']));
    expect(part.creates.map((c) => c.key)).toEqual(['A1']);
    expect(part.rows.map((r) => r.n)).toEqual([2, 4]);
  });
});
