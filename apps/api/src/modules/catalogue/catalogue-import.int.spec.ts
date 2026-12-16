/**
 * Spec 0047 (P2-S4) PR C, acceptance 15 and the rules of Q28: the programme and course importers against the real database,
 * through the tenant API and the worker's runner, driven step by step, in batches of 3 rows. Every response is checked
 * against the OpenAPI document. Institutions here are their own (slug `cat-imp-…`), removed at the end as the migrator.
 */
import { withTenantTx } from '@univarse/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { app, appShard, call, db, institution, ok, person, refused, startCatalogueTests, stopCatalogueTests, today, type Inst } from '../../testing/catalogue-harness.js';
import { commit, csv, job, mapped, read, runner, started, startImportTests, step, stopImportTests, uploaded, workbook, worker, type Who } from '../../testing/import-harness.js';
import { readXlsx } from '../imports/read/xlsx.js';
import { CoursesImporter } from './courses.importer.js';
import { CoursesService } from './courses.service.js';

const DAY = 86_400_000;

let uni: Inst;
let registrar: Who;

beforeAll(async () => {
  await startCatalogueTests('cat-imp-');
  await startImportTests();
  uni = await institution('university');
  registrar = await person(uni, 'REGISTRAR');
}, 180_000);

afterAll(async () => {
  await stopImportTests();
  await stopCatalogueTests();
}, 120_000);

interface Row {
  n: number;
  outcome: string;
  errors: { code: string; detail?: string }[];
  warnings: { code: string; detail?: string }[];
  programme: Record<string, unknown> | null;
  course: Record<string, unknown> | null;
  unit: unknown;
  staff: unknown;
}
/** Someone who may manage programmes and courses in one part of the structure. */
async function manager(i: Inst, unitId: string | undefined): Promise<Who> {
  if (!i.roles.has('CATALOGUE')) {
    const data = { tenantId: i.id, key: 'CATALOGUE', name: 'Catalogue', permissions: ['catalogue.programme.manage', 'catalogue.course.manage'], grantableAt: ['ORG_UNIT' as const] };
    i.roles.set('CATALOGUE', (await db(i).role.create({ data, select: { id: true } })).id);
  }
  return person(i, 'CATALOGUE', unitId);
}
const rowsOf = async (i: Inst, who: Who, id: string) => ok(await read(i, who, `${id}/rows?limit=100`)).body.data as Row[];
const outcomes = (rows: readonly Row[]) => rows.map((r) => [r.n, r.outcome, ...r.errors.map((e) => e.code)]);

// ─── Programmes

const P_HEAD = ['Prog ID', 'Programme', 'Award', 'Department', 'Faculty', 'Duration', 'Entry mode', 'Status'];
const P_LAYOUT = {
  kind: 'programmes',
  code: { column: 0 },
  name: { column: 1 },
  qualification: { column: 2 },
  unit: { column: 3 },
  unitOtherwise: { column: 4 },
  duration: { column: 5 },
  entryMode: { column: 6 },
  status: { column: 7, values: [{ from: 'Awaiting approval', to: 'Planned' }] },
};
const P_ROWS = [
  ['BSC-CSC', 'B.Sc. (Computer Science)', 'B.Sc.', 'CSC', 'SCI', '4', 'UTME, Direct Entry', 'Active'],
  ['BSC-PHY', 'Physics', 'B.Sc.', 'PHY', 'SCI', '4 years', 'UTME', 'Awaiting approval'],
  ['LLB', 'Law', 'LL.B.', '', 'ART', '5', 'UTME', 'Active'],
  ['BA-ENG', 'English', 'B.A.', 'ENG', 'ART', '8 semesters', 'UTME', 'Closed'],
];
/** An import of these programmes, checked. */
async function programmes(i: Inst, who: Who, rows: string[][], layout: object = P_LAYOUT): Promise<string> {
  const id = await started(i, who, 'catalogue.programmes', await uploaded(i, who.id, csv(P_HEAD, ...rows)));
  await mapped(i, who, id, layout);
  return id;
}

describe('the programme importer (Q28)', () => {
  it('previews each programme, then adds it with its routes, its status and its history; a second import adds nothing', async () => {
    const id = await programmes(uni, registrar, P_ROWS);
    expect(await job(uni, id)).toMatchObject({ state: 'PREVIEW_READY', rows: 4, toCreate: 4, errors: 0, held: null });
    const [csc] = await rowsOf(uni, registrar, id);
    expect(csc).toMatchObject({
      outcome: 'CREATE',
      warnings: [{ code: 'import.programme.entry_level_assumed', detail: 'Direct Entry: 200 Level' }],
      unit: null,
      staff: null,
      course: null,
      programme: { name: 'Computer Science', qualification: 'B.Sc.', owner: { id: uni.units.csc }, normalSemesters: 8, maxSemesters: 12, status: 'ACTIVE' },
    });
    ok(await commit(uni, registrar, id), 202);
    await step(uni, id);
    expect(await job(uni, id)).toMatchObject({ state: 'DONE', createdCount: 4, batches: 2, tally: { programmes: 4, active: 2 } });

    const added = await db(uni).programme.findMany({
      orderBy: { code: 'asc' },
      select: { id: true, code: true, name: true, status: true, ownerId: true, normalSemesters: true, routes: { orderBy: { entryLevel: 'asc' }, select: { entryModeId: true, entryLevel: true, durationSemesters: true } } },
    });
    const utme = (durationSemesters: number) => ({ entryModeId: uni.modes.get('utme'), entryLevel: 1, durationSemesters });
    expect(added.map(({ id: _id, ...p }) => p)).toEqual([
      { code: 'BA-ENG', name: 'English', status: 'CLOSED', ownerId: uni.units.eng, normalSemesters: 8, routes: [utme(8)] },
      { code: 'BSC-CSC', name: 'Computer Science', status: 'ACTIVE', ownerId: uni.units.csc, normalSemesters: 8, routes: [utme(8), { entryModeId: uni.modes.get('direct_entry'), entryLevel: 2, durationSemesters: 6 }] },
      { code: 'BSC-PHY', name: 'Physics', status: 'PLANNED', ownerId: uni.units.phy, normalSemesters: 8, routes: [utme(8)] },
      // The LL.B. has no department, so its faculty owns it.
      { code: 'LLB', name: 'Law', status: 'ACTIVE', ownerId: uni.units.arts, normalSemesters: 10, routes: [utme(10)] },
    ]);
    const history = await db(uni).programmeChange.findMany({ where: { programmeId: added[1]!.id }, select: { kinds: true, status: true, reason: true, actorId: true } });
    expect(history).toEqual([{ kinds: ['CREATED'], status: 'ACTIVE', reason: 'Recorded from an import', actorId: registrar.id }]);
    const audit = await db(uni).auditEvent.findFirstOrThrow({ where: { action: 'catalogue.programme.created', entityId: added[1]!.id } });
    expect(audit).toMatchObject({ actorId: registrar.id, after: { identifier: 'BSC-CSC', importId: id, status: 'ACTIVE', effectiveFrom: today() } });
    // Its code is reserved, and its page reads as any other's.
    expect(await db(uni).programmeCode.count({ where: { code: 'BSC-CSC' } })).toBe(1);
    ok(await call(uni.host, 'GET', `/api/v1/programmes/${added[1]!.id}`, { cookie: registrar.session }));

    const again = await programmes(uni, registrar, P_ROWS.map((r, k) => (k === 1 ? r.with(5, '5') : r)));
    expect(await job(uni, again)).toMatchObject({ toCreate: 0, existing: 4, errors: 0 });
    expect((await rowsOf(uni, registrar, again)).map((r) => r.warnings.map((w) => [w.code, w.detail]))).toEqual([
      [['import.programme.exists', undefined]],
      [['import.programme.exists_differs', 'Duration']],
      [['import.programme.exists', undefined]],
      [['import.programme.exists', undefined]],
    ]);
    refused(await commit(uni, registrar, again), 422, 'import.nothing_to_commit');
    expect(await db(uni).programme.count()).toBe(4);
  });

  it('holds the commit until every value is the institution’s, and then skips only the rows in error', async () => {
    const i = await institution('university');
    const who = await person(i, 'REGISTRAR');
    const rows = [
      ['BSC-CSC', 'Computer Science', 'B.SC', 'CSC', '', '4', 'DE', 'Running'],
      // Active with no code: that row's error (Q10).
      ['', 'Physics', 'B.Sc.', 'PHY', '', '4', 'UTME', 'Active'],
    ];
    const id = await programmes(i, who, rows);
    expect(ok(await read(i, who, id)).body.held).toEqual({ values: 3, names: 0, struck: 0, units: 0, asterisk: 0, electives: 0 });
    const values = ok(await read(i, who, `${id}/values`)).body.data as { field: string; value: string; status: string; suggestion: string | null }[];
    expect(values.filter((v) => !['exact', 'mapped'].includes(v.status)).map((v) => [v.field, v.value, v.status, v.suggestion])).toEqual([
      ['entryMode', 'DE', 'suggested', 'Direct Entry'],
      ['qualification', 'B.SC', 'suggested', 'Bachelor of Science'],
      ['status', 'Running', 'unknown', null],
    ]);
    refused(await commit(i, who, id, true), 422, 'import.values_unmapped');
    await mapped(i, who, id, {
      ...P_LAYOUT,
      qualification: { column: 2, values: [{ from: 'B.SC', to: 'Bachelor of Science' }] },
      entryMode: { column: 6, values: [{ from: 'DE', to: 'Direct Entry' }] },
      status: { column: 7, values: [{ from: 'Running', to: 'Active' }] },
    });
    expect(outcomes(await rowsOf(i, who, id))).toEqual([
      [2, 'CREATE'],
      [3, 'ERROR', 'catalogue.programme.not_ready'],
    ]);
    refused(await commit(i, who, id), 422, 'import.has_errors');
    ok(await commit(i, who, id, true), 202);
    await step(i, id);
    expect(await db(i).programme.findMany({ select: { code: true, status: true } })).toEqual([{ code: 'BSC-CSC', status: 'ACTIVE' }]);
  });

  it('keeps a person to their part of the structure, and an importer to those who may use it', async () => {
    const admin: Who = { id: uni.adminId, session: uni.admin };
    const dean = await manager(uni, uni.units.sci);
    const rows = [
      ['SC-1', 'Biophysics', 'B.Sc.', 'PHY', '', '4', 'UTME', 'Planned'],
      ['AR-1', 'Linguistics', 'B.A.', 'ENG', '', '4', 'UTME', 'Planned'],
    ];
    const id = await programmes(uni, dean, rows);
    expect(outcomes(await rowsOf(uni, dean, id))).toEqual([
      [2, 'CREATE'],
      [3, 'ERROR', 'import.catalogue.out_of_scope'],
    ]);
    const lecturer = await person(uni, 'LECTURER', uni.units.csc);
    refused(await read(uni, lecturer, id), 404, 'resource.not_found');
    for (const importer of ['catalogue.programmes', 'catalogue.courses']) {
      refused(await call(uni.host, 'POST', '/api/v1/imports', { cookie: lecturer.session, body: { importer, fileId: await uploaded(uni, lecturer.id, 'x') } }), 404, 'import.importer_unknown');
      refused(await call(uni.host, 'GET', `/api/v1/importers/${importer}/template`, { cookie: lecturer.session }), 404, 'resource.not_found');
    }
    // Nobody in another institution reaches it, whatever they hold there.
    const other = await institution('university');
    refused(await read(other, { id: other.adminId, session: other.admin }, id), 404, 'resource.not_found');
    expect(await withTenantTx(appShard, other.id, (tx) => tx.importRow.count({ where: { importId: id } }))).toBe(0);
    ok(await read(uni, admin, id));
  });
});

// ─── Courses

const C_HEAD = ['Code', 'Title', 'Units', 'Dept', 'Level', 'Semester'];
const C_LAYOUT = {
  kind: 'courses',
  code: { column: 0 },
  title: { column: 1 },
  creditUnits: { column: 2 },
  unit: { column: 3 },
  level: { column: 4, values: [{ from: '100L', to: '100 Level' }] },
  semester: { column: 5 },
};
const course = (code: string, over: Partial<Record<number, string>> = {}) => [code, `Title of ${code}`, '3 units', 'CSC', '100L', 'First'].map((v, k) => over[k] ?? v);
async function courses(i: Inst, who: Who, rows: string[][], layout: object = C_LAYOUT): Promise<string> {
  const id = await started(i, who, 'catalogue.courses', await uploaded(i, who.id, csv(C_HEAD, ...rows)));
  await mapped(i, who, id, layout);
  return id;
}
const codesOf = async (i: Inst) => (await db(i).course.findMany({ orderBy: { code: 'asc' }, select: { code: true } })).map((c) => c.code);

describe('the course importer (Q28)', () => {
  let i: Inst;
  let who: Who;
  beforeAll(async () => {
    i = await institution('university');
    who = await person(i, 'REGISTRAR');
  }, 60_000);

  it('[15] a worker stopped between batches resumes, and writes no course twice', async () => {
    const id = await courses(i, who, ['RES 101', 'RES 102', 'RES 103', 'RES 104', 'RES 105', 'RES-101'].map((c) => course(c, { 1: 'One title' })));
    expect(await job(i, id)).toMatchObject({ toCreate: 6, errors: 0 });
    ok(await commit(i, who, id), 202);
    const service = worker.get(CoursesService);
    const real = service.createWithin.bind(service);
    let calls = 0;
    const kill = vi.spyOn(service, 'createWithin').mockImplementation((...args) => (++calls === 4 ? Promise.reject(new Error('worker killed')) : real(...args)));
    await step(i, id);
    kill.mockRestore();
    // Whole courses, about 3 rows to a batch: [101 ×2, 102], [103, 104, 105].
    expect(await job(i, id)).toMatchObject({ state: 'COMMITTING', batches: 2, batchesDone: 1 });
    expect(await codesOf(i)).toEqual(['RES 101', 'RES 102']);
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'DONE', batchesDone: 2, createdCount: 5, tally: { courses: 5, retired: 0 } });
    expect(await codesOf(i)).toEqual(['RES 101', 'RES 102', 'RES 103', 'RES 104', 'RES 105']);
    const made = await db(i).course.findFirstOrThrow({ where: { code: 'RES 101' }, select: { id: true, creditUnits: true, usualSemester: true, ownerId: true, level: { select: { name: true } }, changes: { select: { reason: true, kinds: true } } } });
    expect(made).toMatchObject({ creditUnits: 3, usualSemester: 1, ownerId: i.units.csc, level: { name: '100 Level' }, changes: [{ reason: 'Recorded from an import', kinds: ['CREATED'] }] });
    expect((await db(i).auditEvent.findFirstOrThrow({ where: { action: 'catalogue.course.created', entityId: made.id } })).after).toMatchObject({ identifier: 'RES 101', importId: id });
  });

  it('never changes a course already there, and says what differs', async () => {
    await db(i).course.create({ data: { tenantId: i.id, code: 'OLD 201', title: 'As it was', creditUnits: 2, ownerId: i.units.phy!, status: 'RETIRED' } });
    // A clean-up tidies the code before it's looked up.
    const id = await courses(i, who, [course('old.201'), course('OLD 202')], { ...C_LAYOUT, code: { column: 0, cleanups: ['tidy_code'] } });
    const rows = await rowsOf(i, who, id);
    expect(rows.map((r) => [r.outcome, r.warnings[0]?.code, r.warnings[0]?.detail])).toEqual([
      ['EXISTS', 'import.course.exists_differs', 'Course title, Credit units, Level, Semester, Department'],
      ['CREATE', undefined, undefined],
    ]);
    ok(await commit(i, who, id), 202);
    await step(i, id);
    expect(await db(i).course.findFirstOrThrow({ where: { code: 'OLD 201' }, select: { title: true, creditUnits: true, status: true, version: true } })).toEqual({ title: 'As it was', creditUnits: 2, status: 'RETIRED', version: 0 });
  });

  it('waits for what a struck-through row means; then another sheet of the same file is imported', async () => {
    const who = await person(i, 'REGISTRAR');
    const file = await uploaded(
      i,
      who.id,
      await workbook([
        { name: 'SCIENCE', rows: [['Science courses'], C_HEAD, course('STR 101'), [{ struck: 'STR 102' }, ...course('STR 102').slice(1)], ['FIRST SEMESTER']] },
        { name: 'ARTS', rows: [['Title', 'Code', 'Dept', 'CU'], ['Poetry', 'ART 101', 'ENG', '2']] },
      ]),
    );
    const id = await started(i, who, 'catalogue.courses', file);
    await mapped(i, who, id, C_LAYOUT, { headerRow: 2 });
    const view = ok(await read(i, who, id)).body;
    expect([view.held, view.fileId, view.counts]).toEqual([{ values: 0, names: 0, struck: 1, units: 0, asterisk: 0, electives: 0 }, file, { rows: 3, toCreate: 2, existing: 0, skipped: 1, errors: 0 }]);
    expect((await rowsOf(i, who, id)).map((r) => r.course && [r.course.struck, r.course.status])).toEqual([[false, 'ACTIVE'], [true, 'ACTIVE'], null]);
    refused(await commit(i, who, id), 422, 'import.struck_unanswered');
    // The worker refuses it too, if a file's answer is lost between the preview and the commit.
    await db(i).importJob.update({ where: { id }, data: { held: { values: 0, names: 0 } } });
    ok(await commit(i, who, id), 202);
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'PREVIEW_READY', commitProblem: 'import.struck_unanswered', held: { struck: 1 } });

    await mapped(i, who, id, { ...C_LAYOUT, struckRetired: true }, { headerRow: 2 });
    expect(await job(i, id)).toMatchObject({ held: null });
    // Busy until this one ends.
    refused(await call(i.host, 'POST', '/api/v1/imports', { cookie: who.session, body: { importer: 'catalogue.courses', fileId: file } }), 409, 'import.file_in_use');
    ok(await commit(i, who, id), 202);
    await step(i, id);
    const status = { where: { code: { startsWith: 'STR' } }, orderBy: { code: 'asc' }, select: { code: true, status: true } } as const;
    expect(await db(i).course.findMany(status)).toEqual([
      { code: 'STR 101', status: 'ACTIVE' },
      { code: 'STR 102', status: 'RETIRED' },
    ]);

    const next = await started(i, who, 'catalogue.courses', ok(await read(i, who, id)).body.fileId as string);
    await mapped(i, who, next, { kind: 'courses', title: { column: 0 }, code: { column: 1 }, unit: { column: 2 }, creditUnits: { column: 3 } }, { sheet: 1 });
    ok(await commit(i, who, next), 202);
    await step(i, next);
    expect(await codesOf(i)).toContain('ART 101');

    // The file stays until the last import of it is past its retention.
    const state = async () => (await db(i).fileObject.findUniqueOrThrow({ where: { id: file }, select: { state: true } })).state;
    const purgeAt = async (ended: string) => {
      await withTenantTx(appShard, i.id, (tx) => tx.importJob.update({ where: { id: ended }, data: { purgeAfter: new Date(Date.now() - DAY) } }));
      await runner.pass();
    };
    await purgeAt(id);
    expect([(await job(i, id)).rowsPurgedAt === null, await state()]).toEqual([false, 'CLEAN']);
    await purgeAt(next);
    expect(await state()).toBe('DELETED');
  });

  it('stops for good when the person may no longer give courses to those units', async () => {
    const hod = await manager(i, i.units.sci);
    const id = await courses(i, hod, ['AUT 101', 'AUT 102', 'AUT 103', 'AUT 104'].map((c) => course(c)));
    ok(await commit(i, hod, id), 202);
    const importer = worker.get(CoursesImporter);
    const real = importer.commit.bind(importer);
    const spy = vi.spyOn(importer, 'commit').mockImplementation(async (...args) => {
      const written = await real(...args);
      // Moved to another faculty as the first batch is written.
      await db(i).roleAssignment.updateMany({ where: { userId: hod.id }, data: { revokedAt: new Date() } });
      await db(i).roleAssignment.create({ data: { tenantId: i.id, userId: hod.id, roleId: i.roles.get('CATALOGUE')!, scopeType: 'ORG_UNIT', scopeId: i.units.arts! } });
      return written;
    });
    await step(i, id);
    spy.mockRestore();
    expect(await job(i, id)).toMatchObject({ state: 'FAILED', failure: 'import.committer_not_permitted', batchesDone: 1 });
    expect((await codesOf(i)).filter((c) => c.startsWith('AUT'))).toEqual(['AUT 101', 'AUT 102', 'AUT 103']);
  });
});

// ─── The templates

describe('the templates (Q28)', () => {
  const download = async (i: Inst, who: Who, importer: string): Promise<Buffer> => {
    const res = await app.getHttpAdapter().getInstance().inject({ method: 'GET', url: `/api/v1/importers/${importer}/template`, headers: { host: i.host, cookie: who.session } });
    expect(res.statusCode).toBe(200);
    return res.rawPayload;
  };
  const sheetsOf = async (file: Buffer) => (await readXlsx(new Uint8Array(file), { maxRows: 10_000 })).sheets;
  const listed = (sheets: Awaited<ReturnType<typeof sheetsOf>>, heading: string) => {
    const lists = sheets.find((s) => s.name === 'Lists')!;
    const column = lists.rows[0]!.cells.indexOf(heading);
    return lists.rows.slice(1).flatMap((r) => r.cells[column] || []);
  };

  it.each([
    ['catalogue.programmes', 'Programmes', { Programme: 'Statistics', Qualification: 'B.Sc.', Code: 'BSC-STA', Department: 'PHY', Duration: '4 years', 'Entry modes': 'UTME, Transfer', Status: 'Active' }],
    ['catalogue.courses', 'Courses', { 'Course code': 'TPL 101', 'Course title': 'Filled in', 'Credit units': '2', Department: 'REG', Level: '100 Level', Semester: 'Second', Tags: 'Laboratory, Practical', Status: 'Retired' }],
  ])('%s: the institution’s own lists, and filled in it needs no mapping', async (importer, sheet, filled: Record<string, string>) => {
    const sheets = await sheetsOf(await download(uni, registrar, importer));
    expect(sheets.map((s) => s.name)).toEqual([sheet, 'How to fill this in', 'Lists']);
    // A programme's owner is academic; a course may belong to any unit (Q7, Q15).
    expect(listed(sheets, 'Department').includes('REG')).toBe(importer === 'catalogue.courses');
    const headings = sheets[0]!.rows[0]!.cells;
    expect(Object.keys(filled).filter((h) => !headings.includes(h))).toEqual([]);
    const id = await started(uni, registrar, importer, await uploaded(uni, registrar.id, await workbook([{ name: sheet, rows: [headings, headings.map((h) => filled[h] ?? '')] }])));
    expect((await job(uni, id)).state).toBe('VALIDATING');
    await step(uni, id);
    expect(outcomes(await rowsOf(uni, registrar, id))).toEqual([[2, 'CREATE']]);
    ok(await commit(uni, registrar, id), 202);
    await step(uni, id);
    expect(await job(uni, id)).toMatchObject({ state: 'DONE', createdCount: 1 });
  });

  it('offers a person only the units they may give a course to', async () => {
    const dean = await manager(uni, uni.units.sci);
    expect(listed(await sheetsOf(await download(uni, dean, 'catalogue.courses')), 'Department').sort()).toEqual(['CSC', 'PHY', 'SCI']);
  });
});
