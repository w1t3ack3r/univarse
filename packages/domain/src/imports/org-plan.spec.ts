// Spec 0043 Q7–Q9, Q13: the org-units importer's plan. The sheet below is shaped like the owner's synthetic pilot
// structure sheet (built here; the pilot set stays local): a faculty column with "Name (CODE)", a department column
// and a code column, a department with no code, non-faculty units with a dash for the faculty, and a note row.
import { describe, expect, it } from 'vitest';
import type { SourceRow } from './cells.js';
import { planOrgImport, typeFromName, type OrgLayout, type OrgPlan, type OrgSnapshot, type PlanType, type PlanUnit } from './org-plan.js';
import { ORG_LIMITS } from '../org/tree.js';

const T = (key: string, name: string, mayContain: string[], over: Partial<PlanType> = {}): PlanType => ({ id: `t-${key}`, key, name, kind: 'ACADEMIC', status: 'ACTIVE', mayContain: mayContain.map((k) => `t-${k}`), ...over });
const TYPES: PlanType[] = [
  T('faculty', 'Faculty', ['department', 'centre']),
  T('department', 'Department', ['unit']),
  T('directorate', 'Directorate', ['unit'], { kind: 'ADMINISTRATIVE' }),
  T('centre', 'Centre', ['unit'], { kind: 'RESEARCH' }),
  T('unit', 'Unit', [], { kind: 'ADMINISTRATIVE' }),
  T('school', 'School', ['department'], { status: 'ARCHIVED' }),
];

const ROOT: PlanUnit = { id: 'root', parentId: null, path: '/root/', name: 'Pilot University', code: 'ROOT', typeId: null, state: 'ACTIVE' };
const SCI: PlanUnit = { id: 'sci', parentId: 'root', path: '/root/sci/', name: 'Faculty of Science', code: 'SCI', typeId: 't-faculty', state: 'ACTIVE' };
const CSC: PlanUnit = { id: 'csc', parentId: 'sci', path: '/root/sci/csc/', name: 'Computer Science', code: 'CSC', typeId: 't-department', state: 'ACTIVE' };

const snapshot = (units: PlanUnit[] = [ROOT, SCI, CSC]): OrgSnapshot => ({
  units,
  codes: new Map(units.filter((u) => u.code).map((u) => [u.code ?? '', u.id])),
  types: TYPES,
});
const everywhere = { inScope: () => true };
const row = (n: number, ...cells: string[]): SourceRow => ({ n, cells });

const LEVELS: OrgLayout = {
  kind: 'levels',
  levels: [
    { name: { column: 1 }, codeInName: true, typeId: 't-faculty' },
    { name: { column: 2 }, code: { column: 3 }, typeId: 't-department' },
  ],
  fillDown: true,
};
const PILOT_ROWS = [
  row(6, '1', 'Faculty of Science (SCI)', 'Dept. of Comp. Science', 'CSC'),
  row(7, '2', 'Faculty of Science (SCI)', 'Cybersecurity', 'CYB', 'Formerly a unit within Computer Science'),
  row(16, '10', 'Faculty of Engineering (ENG)', 'Computer Engineering', 'CPE'),
  row(28, '20', 'Faculty of Law (LAW)', 'Commercial and Industrial Law', '', 'Code to be assigned by Senate'),
  row(30, 'NON-FACULTY ACADEMIC UNITS', '', '', '', ''),
  row(31, '21', '—', 'Directorate of General Studies', 'GST'),
  row(32, '22', '—', 'Centre for Entrepreneurship Studies', 'ENT'),
  row(34, '*NOTE: Senate has approved a new Faculty of Computing from 2026/27.', '', '', '', ''),
];

/** What committing a plan would leave: each created unit gets an id, under its parent. */
function applied(before: OrgSnapshot, plan: OrgPlan): OrgSnapshot {
  const units = [...before.units];
  const ids = new Map<string, string>();
  for (const c of plan.creates) {
    const parentId = 'unitId' in c.parent ? c.parent.unitId : (ids.get(c.parent.ref) ?? '');
    const parent = units.find((u) => u.id === parentId);
    const id = `new-${c.ref}`;
    ids.set(c.ref, id);
    units.push({ id, parentId, path: `${parent?.path ?? '/'}${id}/`, name: c.name, code: c.code, typeId: c.typeId, state: 'ACTIVE' });
  }
  return snapshot(units);
}

const byRow = (p: OrgPlan, n: number) => p.rows.find((r) => r.n === n);

describe('the levels layout (Q7), on a sheet shaped like the pilot’s', () => {
  const plan = planOrgImport(PILOT_ROWS, LEVELS, snapshot(), everywhere);

  it('gives every row an outcome, skipping title and note rows with why', () => {
    expect(plan.rows.map((r) => [r.n, r.outcome])).toEqual([
      [6, 'exists'],
      [7, 'create'],
      [16, 'create'],
      [28, 'create'],
      [30, 'skipped'],
      [31, 'create'],
      [32, 'create'],
      [34, 'skipped'],
    ]);
    expect(byRow(plan, 30)?.errors).toEqual([{ code: 'import.row.no_name' }]);
    expect(plan.counts).toEqual({ rows: 8, create: 7, exists: 1, skipped: 2, errors: 0 });
  });

  it('matches by code and only warns about what differs (Q9): the existing department keeps its name', () => {
    expect(byRow(plan, 6)).toMatchObject({ existingId: 'csc', warnings: [{ code: 'import.org.exists_named', detail: 'Computer Science' }] });
    expect(plan.creates.some((c) => c.code === 'CSC' || c.code === 'SCI')).toBe(false);
  });

  it('creates a faculty from its column once, parents before children, with "Name (CODE)" split', () => {
    const names = plan.creates.map((c) => c.name);
    expect(names.indexOf('Faculty of Engineering')).toBeLessThan(names.indexOf('Computer Engineering'));
    expect(names.indexOf('Faculty of Law')).toBeLessThan(names.indexOf('Commercial and Industrial Law'));
    expect(plan.creates.find((c) => c.name === 'Faculty of Engineering')).toMatchObject({ code: 'ENG', typeId: 't-faculty', typeFrom: 'name', parent: { unitId: 'root' } });
    expect(plan.creates.find((c) => c.name === 'Cybersecurity')).toMatchObject({ code: 'CYB', parent: { unitId: 'sci' } });
    expect(plan.creates.find((c) => c.name === 'Commercial and Industrial Law')?.code).toBeNull();
    expect(byRow(plan, 16)?.creates).toHaveLength(2);
  });

  it('types a unit by its name first (Q8): a directorate and a centre under the institution, from a dash', () => {
    expect(plan.creates.find((c) => c.code === 'GST')).toMatchObject({ name: 'Directorate of General Studies', typeId: 't-directorate', typeFrom: 'name', parent: { unitId: 'root' } });
    expect(plan.creates.find((c) => c.code === 'ENT')).toMatchObject({ typeId: 't-centre', typeFrom: 'name', parent: { unitId: 'root' } });
    expect(typeFromName(TYPES, 'Dept. of Comp. Science')).toBeNull();
    // An archived type is never inferred.
    expect(typeFromName(TYPES, 'School of Engineering')).toBeNull();
  });

  it('re-importing the same file creates nothing (Q9)', () => {
    const again = planOrgImport(PILOT_ROWS, LEVELS, applied(snapshot(), plan), everywhere);
    expect(again.counts).toMatchObject({ create: 0, exists: 6, skipped: 2, errors: 0 });
    expect(again.creates).toEqual([]);
  });

  it('repeats a blank level cell from the row above, never a dash; and not at all when told not to', () => {
    const rows = [row(1, '', 'Faculty of Arts (ART)', 'History', 'HIS'), row(2, '', '', 'Music', 'MUS'), row(3, '', '—', 'Works Unit', 'WKU')];
    const p = planOrgImport(rows, LEVELS, snapshot(), everywhere);
    expect(p.creates.find((c) => c.code === 'MUS')?.parent).toEqual({ ref: p.creates.find((c) => c.code === 'ART')?.ref });
    expect(p.creates.find((c) => c.code === 'WKU')?.parent).toEqual({ unitId: 'root' });
    const noFill = planOrgImport(rows, { ...LEVELS, fillDown: false }, snapshot(), everywhere);
    expect(noFill.creates.find((c) => c.code === 'MUS')?.parent).toEqual({ unitId: 'root' });
  });
});

describe('the list layout (Q7)', () => {
  const LIST: OrgLayout = { kind: 'list', name: { column: 0 }, code: { column: 1 }, parent: { column: 2 }, type: { column: 3 }, defaultTypeId: 't-department' };

  it('places a parent named after its child, by code or by name, and re-imports to nothing', () => {
    const rows = [
      row(2, 'Mechanical Engineering', 'MEE', 'Faculty of Engineering', ''),
      row(3, 'Civil Engineering', '', 'ENG', 'Department'),
      row(4, 'Faculty of Engineering', 'ENG', '', 'Faculty'),
      row(5, 'Data Science', '', 'Faculty of Science', ''),
    ];
    const p = planOrgImport(rows, LIST, snapshot(), everywhere);
    expect(p.counts).toMatchObject({ create: 4, errors: 0 });
    const eng = p.creates.find((c) => c.code === 'ENG');
    expect(p.creates.map((c) => c.code)).toEqual(['ENG', 'MEE', null, null]);
    expect(p.creates.find((c) => c.name === 'Civil Engineering')?.parent).toEqual({ ref: eng?.ref });
    expect(p.creates.find((c) => c.name === 'Data Science')?.parent).toEqual({ unitId: 'sci' });
    const again = planOrgImport(rows, LIST, applied(snapshot(), p), everywhere);
    expect(again.counts).toMatchObject({ create: 0, exists: 4, errors: 0 });
  });

  it('says why a parent can’t be found, is ambiguous, or loops', () => {
    const rows = [
      row(2, 'Orphan', 'ORP', 'Faculty of Nothing', ''),
      row(3, 'Twin A', 'TWA', '', 'Faculty'),
      row(4, 'Twin', 'TW1', 'Twin A', ''),
      row(5, 'Loop A', 'LPA', 'LPB', 'Faculty'),
      row(6, 'Loop B', 'LPB', 'LPA', 'Faculty'),
    ];
    const p = planOrgImport(rows, LIST, snapshot(), everywhere);
    expect(byRow(p, 2)?.errors).toEqual([{ code: 'import.org.parent_unknown', detail: 'Faculty of Nothing' }]);
    expect(byRow(p, 4)?.outcome).toBe('create');
    expect(byRow(p, 5)?.outcome).toBe('error');
    expect(byRow(p, 6)?.outcome).toBe('error');
    expect([...(byRow(p, 5)?.errors ?? []), ...(byRow(p, 6)?.errors ?? [])].map((e) => e.code)).toContain('import.org.parent_cycle');
    const amb = planOrgImport([row(2, 'Lab', 'LAB', 'Science', '')], LIST, snapshot([ROOT, SCI, CSC, { ...CSC, id: 'csc2', code: 'CS2', name: 'Science' }, { ...SCI, id: 'sci2', code: 'SC2', name: 'Science' }]), everywhere);
    expect(byRow(amb, 2)?.errors[0]?.code).toBe('import.org.parent_ambiguous');
  });
});

describe('the tree’s rules, as row errors (Q8, Q13)', () => {
  const LIST: OrgLayout = { kind: 'list', name: { column: 0 }, code: { column: 1 }, parent: { column: 2 }, type: { column: 3 }, defaultTypeId: 't-department' };

  it('refuses a placement the types forbid, and the rows that depend on it', () => {
    const rows = [row(2, 'Works', 'WKS', '', 'Directorate'), row(3, 'Physics', 'PHY', 'WKS', 'Department'), row(4, 'Physics Lab', 'PHL', 'PHY', 'Unit')];
    const p = planOrgImport(rows, LIST, snapshot(), everywhere);
    expect(byRow(p, 2)?.outcome).toBe('create');
    expect(byRow(p, 3)?.errors).toEqual([{ code: 'org.unit.type_not_allowed', detail: 'Directorate' }]);
    expect(byRow(p, 4)?.errors).toEqual([{ code: 'import.org.parent_in_error', detail: 'Physics' }]);
    // Q10: rows in error and their dependants are left out of what would be written.
    expect(p.creates.map((c) => c.code)).toEqual(['WKS']);
  });

  it('names an unknown or archived type, an invalid code, and a code used twice for different units', () => {
    const rows = [
      row(2, 'Hospital', 'HSP', '', 'Teaching Hospital'),
      row(3, 'Old School', 'OLS', '', 'School'),
      row(4, 'Bad Code', '9X', '', 'Faculty'),
      row(5, 'Arts', 'ART', '', 'Faculty'),
      row(6, 'Fine Arts', 'ART', '', 'Faculty'),
    ];
    const p = planOrgImport(rows, LIST, snapshot(), everywhere);
    expect(byRow(p, 2)?.errors).toEqual([{ code: 'import.org.type_unknown', detail: 'Teaching Hospital' }]);
    expect(byRow(p, 3)?.errors).toEqual([{ code: 'org.unit.type_archived' }]);
    expect(byRow(p, 4)?.errors).toEqual([{ code: 'org.unit.code_invalid' }]);
    expect(byRow(p, 6)?.errors).toEqual([{ code: 'import.org.code_twice', detail: 'Arts' }]);
  });

  it('without a default type (the template, Q-B2), a row with no type and a name that gives none says so', () => {
    const { defaultTypeId: _d, ...noDefault } = LIST as Extract<OrgLayout, { kind: 'list' }>;
    const rows = [row(2, 'Works', 'WKS', '', ''), row(3, 'Directorate of Works', 'DWK', '', ''), row(4, 'Physics', 'PHY', 'WKS', 'Department')];
    const p = planOrgImport(rows, noDefault, snapshot(), everywhere);
    expect(byRow(p, 2)?.errors).toEqual([{ code: 'import.org.type_missing' }]);
    expect(byRow(p, 2)?.unit?.typeFrom).toBe('default');
    expect(byRow(p, 3)?.outcome).toBe('create');
    expect(byRow(p, 3)?.unit?.typeFrom).toBe('name');
    expect(byRow(p, 4)?.errors).toEqual([{ code: 'import.org.parent_in_error', detail: 'Works' }]);
  });

  it('refuses units outside the person’s part of the structure (Q13)', () => {
    const inSci = { inScope: (id: string) => id === 'sci' || id === 'csc' };
    const rows = [row(2, 'Physics', 'PHY', 'SCI', 'Department'), row(3, 'Faculty of Arts', 'ART', '', 'Faculty'), row(4, 'History', 'HIS', 'ART', 'Department')];
    const p = planOrgImport(rows, LIST, snapshot(), inSci);
    expect(byRow(p, 2)?.outcome).toBe('create');
    expect(byRow(p, 3)?.errors).toEqual([{ code: 'import.org.out_of_scope' }]);
    expect(byRow(p, 4)?.errors).toEqual([{ code: 'import.org.parent_in_error', detail: 'Faculty of Arts' }]);
  });

  it('keeps the institution within its unit limit, counting what the import adds', () => {
    const many = Array.from({ length: ORG_LIMITS.maxUnits - 4 }, (_, i): PlanUnit => ({ id: `x${String(i)}`, parentId: 'root', path: `/root/x${String(i)}/`, name: `Unit ${String(i)}`, code: null, typeId: 't-unit', state: 'ACTIVE' }));
    const rows = [row(2, 'A', 'AAA', '', 'Faculty'), row(3, 'B', 'BBB', '', 'Faculty'), row(4, 'C', 'CCC', '', 'Faculty')];
    const p = planOrgImport(rows, LIST, snapshot([ROOT, SCI, CSC, ...many]), everywhere);
    expect(p.rows.map((r) => r.outcome)).toEqual(['create', 'error', 'error']);
    expect(byRow(p, 3)?.errors).toEqual([{ code: 'org.unit.too_many' }]);
  });

  it('warns, never changes, when an existing unit sits elsewhere, is typed otherwise, or is archived (Q9)', () => {
    const archived: PlanUnit = { id: 'old', parentId: 'root', path: '/root/old/', name: 'Old Centre', code: 'OLD', typeId: 't-centre', state: 'ARCHIVED' };
    const rows = [row(2, 'Computer Science', 'CSC', '', 'Department'), row(3, 'Old Centre', 'OLD', '', 'Faculty')];
    const p = planOrgImport(rows, LIST, snapshot([ROOT, SCI, CSC, archived]), everywhere);
    expect(byRow(p, 2)).toMatchObject({ outcome: 'exists', warnings: [{ code: 'import.org.exists_elsewhere', detail: 'Faculty of Science' }] });
    expect(byRow(p, 3)?.warnings.map((w) => w.code)).toEqual(['import.org.exists_typed', 'import.org.exists_archived']);
    expect(p.creates).toEqual([]);
  });
});
