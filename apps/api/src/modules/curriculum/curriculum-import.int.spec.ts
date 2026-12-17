/**
 * Spec 0048 (P2-S5) PR C, acceptance 11 and 12 and the rules of Q24: the curriculum importer through spec 0043's engine and
 * the real database. A sheet becomes one draft; what the person must answer holds the commit; a second import makes nothing
 * new; a commit run again makes no second draft; the programme must be one the person prepares; and while Academics is off,
 * the importer doesn't exist. The four layouts in all their detail are the domain's tests (curriculum-plan.spec.ts).
 */
import { randomBytes, randomInt } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPlatformClient } from '@univarse/db';
import { app, call, db, enableProduct, institution, key, ok, person, refused, startCatalogueTests, stopCatalogueTests, type Inst } from '../../testing/catalogue-harness.js';
import { commit, job, mapped, read, started, startImportTests, step, stopImportTests, uploaded, workbook, worker, type Who } from '../../testing/import-harness.js';
import { ProductService } from '../products/product.service.js';
import { readXlsx } from '../imports/read/xlsx.js';

const IMPORTER = 'curriculum.versions';
const letters = (k: number) => Array.from({ length: k }, () => String.fromCharCode(65 + randomInt(26))).join('');

let uni: Inst;
let other: Inst;
let off: Inst;
let preparer: Who;
let elsewhere: Who;
let lecturer: Who;
let prog: string;
let otherProg: string;
/** This run's codes: `${P} 101` and so on, all in the catalogue. */
const P = letters(4);
const code = (n: number) => `${P} ${String(n)}`;

const course = async (i: Inst, n: number, units = 3) =>
  ok(await call(i.host, 'POST', '/api/v1/courses', { cookie: i.admin, headers: key(), body: { code: code(n), title: `Course ${String(n)}`, creditUnits: units, ownerId: i.units.csc } }), 201).body
    .id as string;
const programme = async (i: Inst) =>
  ok(
    await call(i.host, 'POST', '/api/v1/programmes', {
      cookie: i.admin,
      headers: key(),
      body: { name: `Programme ${randomBytes(3).toString('hex')}`, qualificationId: i.qualifications.get('bsc'), studyMode: 'FULL_TIME', ownerId: i.units.csc, normalSemesters: 8 },
    }),
    201,
  ).body.id as string;
async function coordinator(i: Inst, programmeId: string): Promise<Who> {
  const p = await person(i, null);
  await db(i).roleAssignment.create({ data: { tenantId: i.id, userId: p.id, roleId: i.roles.get('PROGRAMME_COORDINATOR') ?? '', scopeType: 'PROGRAMME', scopeId: programmeId } });
  return p;
}

/** Two semesters side by side under level headings: the pilot's commonest layout, with a total, a note and repeated headings. */
const HEAD = ['Code', 'Course Title', 'Units', 'Status', 'Pre-req', '', 'Code', 'Course Title', 'Units', 'Status', 'Pre-req'];
const sideBySide = (): string[][] => [
  ['100 LEVEL'],
  ['FIRST SEMESTER', '', '', '', '', '', 'SECOND SEMESTER'],
  HEAD,
  [code(101), 'Course 101', '3', 'C', '-', '', code(102), 'Course 102', '3', 'C', code(101)],
  ['', 'Total', '3', '', '', '', '', 'Total', '3'],
  ['', '', '', '', '', '', '', 'Students take one elective each semester'],
  ['200 LEVEL'],
  ['FIRST SEMESTER', '', '', '', '', '', 'SECOND SEMESTER'],
  HEAD,
  [code(201), 'Course 201', '3', 'C', `${code(101)} & ${code(102)}`, '', code(202), 'Course 202', '3', 'E', '-'],
  [code(203), 'Course 203', '3', 'E', '-'],
];
const BLOCKS = [
  { code: { column: 0 }, title: { column: 1 }, units: { column: 2 }, status: { column: 3 }, prerequisites: { column: 4 } },
  { code: { column: 6 }, title: { column: 7 }, units: { column: 8 }, status: { column: 9 }, prerequisites: { column: 10 } },
];
const BOUNDS = [
  { level: 2, period: { semester: 1 }, minCourses: 1, maxCourses: 1, minUnits: null, maxUnits: null },
  { level: 2, period: { semester: 2 }, minCourses: 1, maxCourses: 1, minUnits: null, maxUnits: null },
];
const layout = (over: object = {}) => ({ kind: 'curriculum', programmeId: prog, cohort: '2025/2026', blocks: BLOCKS, ...over });

beforeAll(async () => {
  await startCatalogueTests('cur-imp-');
  await startImportTests();
  [uni, other, off] = [await institution('university'), await institution('university'), await institution('university')];
  await enableProduct(uni, 'academics');
  await enableProduct(other, 'academics');
  prog = await programme(uni);
  otherProg = await programme(uni);
  preparer = await coordinator(uni, prog);
  elsewhere = await coordinator(uni, otherProg);
  lecturer = await person(uni, 'LECTURER', uni.units.csc);
  for (const n of [101, 102, 201, 202, 203]) await course(uni, n);
  await course(uni, 301, 2);
  await course(uni, 302);
}, 300_000);
afterAll(async () => {
  await stopImportTests();
  await stopCatalogueTests();
}, 120_000);

describe('a curriculum sheet becomes one draft', () => {
  it('holds the commit until each elective group has bounds, then makes the draft: entries, groups and prerequisite rules', async () => {
    const id = await started(uni, preparer, IMPORTER, await uploaded(uni, preparer.id, await workbook([{ name: 'CSC', rows: sideBySide() }])));
    await mapped(uni, preparer, id, layout(), { headerRow: 3 });
    const view = ok(await read(uni, preparer, id)).body;
    expect([view.state, view.counts, view.held]).toEqual([
      'PREVIEW_READY',
      { rows: 8, toCreate: 3, existing: 0, skipped: 5, errors: 0 },
      {
        values: 0,
        names: 0,
        struck: 0,
        units: 0,
        asterisk: 0,
        electives: 2,
        // D2b: which they are, for the screen to ask each one's bounds.
        electiveGroups: [
          { level: 2, period: { semester: 1 }, courses: 1, units: 3 },
          { level: 2, period: { semester: 2 }, courses: 1, units: 3 },
        ],
      },
    ]);
    // Each row's courses, as they would be entered.
    const rows = ok(await read(uni, preparer, `${id}/rows`)).body.data as { n: number; outcome: string; curriculum: { entries: { code: string; level: number; period: object; kind: string }[] } }[];
    expect(rows.find((r) => r.n === 10)?.curriculum.entries.map((e) => [e.code, e.level, e.period, e.kind])).toEqual([
      [code(201), 2, { semester: 1 }, 'COMPULSORY'],
      [code(202), 2, { semester: 2 }, 'ELECTIVE'],
    ]);
    refused(await commit(uni, preparer, id), 422, 'import.electives_unbounded');
    // One bounded: only the other still waits.
    await mapped(uni, preparer, id, layout({ electives: BOUNDS.slice(0, 1) }), { headerRow: 3 });
    expect(ok(await read(uni, preparer, id)).body.held).toMatchObject({ electives: 1, electiveGroups: [{ level: 2, period: { semester: 2 }, courses: 1, units: 3 }] });

    await mapped(uni, preparer, id, layout({ electives: BOUNDS }), { headerRow: 3 });
    expect(ok(await read(uni, preparer, id)).body.held).toBeNull();
    ok(await commit(uni, preparer, id), 202);
    await step(uni, id);
    expect((await job(uni, id)).state).toBe('DONE');

    const v = await db(uni).curriculumVersion.findFirstOrThrow({
      where: { programmeId: prog, cohort: '2025/2026' },
      select: { id: true, status: true, label: true, entries: { select: { kind: true, groupKey: true } }, groups: { select: { key: true } }, rules: { select: { courseId: true } } },
    });
    expect([v.status, v.label, v.entries.length, v.groups.map((g) => g.key).sort(), v.rules.length]).toEqual(['DRAFT', '2025.1', 5, ['L2-S1', 'L2-S2'], 2]);
    const audit = await db(uni).auditEvent.findFirstOrThrow({ where: { entityId: v.id, action: 'curriculum.version.created' }, select: { after: true, actorId: true } });
    expect(audit).toMatchObject({ actorId: preparer.id, after: { importId: id, entries: 5, groups: 2, rules: 2 } });
    // The draft is the version's page's: its checks, its review, and nothing more.
    const page = ok(await call(uni.host, 'GET', `/api/v1/curricula/${v.id}`, { cookie: preparer.session })).body;
    expect([page.status, page.entries.length]).toEqual(['DRAFT', 5]);
  });

  it('a second import of the sheet makes nothing new; the draft is keyed by its import', async () => {
    const again = await started(uni, preparer, IMPORTER, await uploaded(uni, preparer.id, await workbook([{ name: 'CSC', rows: sideBySide() }])));
    await mapped(uni, preparer, again, layout({ electives: BOUNDS }), { headerRow: 3 });
    expect(ok(await read(uni, preparer, again)).body.counts).toMatchObject({ toCreate: 0, existing: 3 });
    refused(await commit(uni, preparer, again), 422, 'import.nothing_to_commit');
    expect(await db(uni).curriculumVersion.count({ where: { programmeId: prog, cohort: '2025/2026' } })).toBe(1);

    // The draft is keyed by its import: the database holds one per import.
    const done = await db(uni).importJob.findFirstOrThrow({ where: { importer: IMPORTER, state: 'DONE' }, select: { id: true } });
    expect(await db(uni).curriculumVersion.count({ where: { creationKey: done.id } })).toBe(1);
  });

  it('holds an asterisk’s meaning and units that differ, reads stacked blocks and another sheet’s prerequisites', async () => {
    const rows = [
      ['300 LEVEL — FIRST SEMESTER'],
      ['S/N', 'Course Code', 'Course Title', 'Units'],
      ['1', code(301), 'Course 301', '3'],
      ['2', `${code(302)}*`, 'Course 302', '3'],
      ['', '', 'Total', '6'],
      ['', '', '* Elective'],
    ];
    const prereqs = [['Course', 'Prerequisites'], [code(302).replace(' ', ''), `${code(201).replace(' ', '')}/${code(202).replace(' ', '')}`]];
    const id = await started(uni, preparer, IMPORTER, await uploaded(uni, preparer.id, await workbook([{ name: 'CPE', rows }, { name: 'Prereqs', rows: prereqs }])));
    const stacked = { kind: 'curriculum', programmeId: prog, cohort: '2026/2027', blocks: [{ code: { column: 1 }, title: { column: 2 }, units: { column: 3 } }], prerequisiteSheet: { sheet: 1, headerRow: 1, code: 0, prerequisites: 1 } };
    await mapped(uni, preparer, id, stacked, { headerRow: 2 });
    expect(ok(await read(uni, preparer, id)).body.held).toEqual({ values: 0, names: 0, struck: 0, units: 1, asterisk: 1, electives: 0 });
    refused(await commit(uni, preparer, id), 422, 'import.units_unanswered');

    await mapped(uni, preparer, id, { ...stacked, catalogueUnits: true, asterisk: 'ELECTIVE', electives: [{ level: 3, period: { semester: 1 }, minCourses: 1, maxCourses: null, minUnits: null, maxUnits: null }] }, { headerRow: 2 });
    expect(ok(await read(uni, preparer, id)).body.held).toBeNull();
    ok(await commit(uni, preparer, id), 202);
    await step(uni, id);
    const v = await db(uni).curriculumVersion.findFirstOrThrow({
      where: { programmeId: prog, cohort: '2026/2027' },
      select: { entries: { orderBy: { sortOrder: 'asc' }, select: { kind: true, level: true, semester: true } }, rules: { select: { condition: true } } },
    });
    expect(v.entries.map((e) => [e.kind, e.level, e.semester])).toEqual([
      ['COMPULSORY', 3, 1],
      ['ELECTIVE', 3, 1],
    ]);
    expect((v.rules[0]?.condition as { kind: string }).kind).toBe('ALL');
  });

  it('a commit that meets a change since its preview writes nothing, and goes back to the preview saying why', async () => {
    const rows = [['400 LEVEL FIRST SEMESTER'], ['Code', 'Title'], [code(101), 'Course 101'], [code(102), 'Course 102']];
    const id = await started(uni, preparer, IMPORTER, await uploaded(uni, preparer.id, await workbook([{ name: 'CSC', rows }])));
    await mapped(uni, preparer, id, { kind: 'curriculum', programmeId: prog, cohort: '2027/2028', blocks: [{ code: { column: 0 }, title: { column: 1 } }] }, { headerRow: 2 });
    ok(await commit(uni, preparer, id), 202);
    // Between the request and the worker, a course is retired.
    const retired = await db(uni).course.findFirstOrThrow({ where: { code: code(102) }, select: { id: true } });
    await db(uni).course.update({ where: { id: retired.id }, data: { status: 'RETIRED' }, select: { id: true } });
    try {
      await step(uni, id);
    } finally {
      await db(uni).course.update({ where: { id: retired.id }, data: { status: 'ACTIVE' }, select: { id: true } });
    }
    expect(ok(await read(uni, preparer, id)).body).toMatchObject({ state: 'PREVIEW_READY', failure: 'import.data_changed' });
    expect(await db(uni).curriculumVersion.count({ where: { programmeId: prog, cohort: '2027/2028' } })).toBe(0);
  });

  it('a filled-in template is still mapped: the programme and the cohort are the person’s to name', async () => {
    const res = await app.getHttpAdapter().getInstance().inject({ method: 'GET', url: `/api/v1/importers/${IMPORTER}/template`, headers: { host: uni.host, cookie: preparer.session } });
    expect(res.statusCode).toBe(200);
    const book = await readXlsx(new Uint8Array(res.rawPayload), { maxRows: 10 });
    expect(book.sheets[0]?.rows[0]?.cells).toEqual(['Level', 'Semester', 'Course code', 'Course title', 'Units', 'Status', 'Prerequisites']);
    const filled = await workbook([{ name: 'Curriculum', rows: [book.sheets[0]?.rows[0]?.cells ?? [], ['100', 'First', code(101), 'Course 101', '3', 'Compulsory', '']] }]);
    const id = await started(uni, preparer, IMPORTER, await uploaded(uni, preparer.id, filled));
    expect((await job(uni, id)).state).toBe('MAPPING');
  });
});

describe('who may import a curriculum, and where', () => {
  it('a programme the person doesn’t prepare doesn’t fit the mapping; one who prepares nothing has no such importer', async () => {
    const id = await started(uni, elsewhere, IMPORTER, await uploaded(uni, elsewhere.id, await workbook([{ name: 'CSC', rows: sideBySide() }])));
    await mapped(uni, elsewhere, id, layout({ electives: BOUNDS }), { headerRow: 3 });
    expect(ok(await read(uni, elsewhere, id)).body).toMatchObject({ state: 'MAPPING', failure: 'import.mapping_invalid' });

    const listed = ok(await call(uni.host, 'GET', '/api/v1/importers', { cookie: lecturer.session })).body.data as { key: string }[];
    expect(listed.map((i) => i.key)).not.toContain(IMPORTER);
    refused(await call(uni.host, 'POST', '/api/v1/imports', { cookie: lecturer.session, body: { importer: IMPORTER, fileId: await uploaded(uni, lecturer.id, 'a,b') } }), 404, 'import.importer_unknown');
  });

  it('another institution’s programme isn’t there to map to, and its imports aren’t visible', async () => {
    const theirs = await coordinator(other, await programme(other));
    const id = await started(uni, preparer, IMPORTER, await uploaded(uni, preparer.id, await workbook([{ name: 'CSC', rows: sideBySide() }])));
    const foreign = (await db(other).programme.findFirstOrThrow({ select: { id: true } })).id;
    await mapped(uni, preparer, id, layout({ programmeId: foreign, electives: BOUNDS }), { headerRow: 3 });
    expect(ok(await read(uni, preparer, id)).body).toMatchObject({ state: 'MAPPING', failure: 'import.mapping_invalid' });
    refused(await call(other.host, 'GET', `/api/v1/imports/${id}`, { cookie: theirs.session }), 404, 'resource.not_found');
  });

  it('while Academics is off, the importer doesn’t exist: not listed, no template, no import (ADR-020)', async () => {
    // An HOD there holds `curriculum.version.prepare`, so only the product hides the importer.
    const hod = await person(off, 'HOD', off.units.csc);
    const listed = ok(await call(off.host, 'GET', '/api/v1/importers', { cookie: hod.session })).body.data as { key: string }[];
    expect(listed.map((i) => i.key)).not.toContain(IMPORTER);
    refused(await call(off.host, 'GET', `/api/v1/importers/${IMPORTER}/template`, { cookie: hod.session }), 404, 'resource.not_found');
    refused(await call(off.host, 'POST', '/api/v1/imports', { cookie: hod.session, body: { importer: IMPORTER, fileId: await uploaded(off, hod.id, 'a,b') } }), 404, 'import.importer_unknown');
  });

  it('an import made while Academics was on ends, saying why, when it’s turned off before the worker reads it; its page is gone meanwhile', async () => {
    const id = ok(await call(uni.host, 'POST', '/api/v1/imports', { cookie: preparer.session, body: { importer: IMPORTER, fileId: await uploaded(uni, preparer.id, await workbook([{ name: 'CSC', rows: sideBySide() }])) } }), 202)
      .body.id as string;
    await academics(false);
    try {
      refused(await read(uni, preparer, id), 404, 'resource.not_found');
      await step(uni, id);
    } finally {
      await academics(true);
    }
    const j = await job(uni, id);
    expect([j.state, j.failure]).toEqual(['FAILED', 'import.importer_unavailable']);
  });
});

/** Academics on or off for `uni`, as the console sets it, with the API's and the worker's caches told. */
async function academics(enabled: boolean): Promise<void> {
  const platform = createPlatformClient(process.env.PLATFORM_MIGRATOR_URL!);
  try {
    await platform.tenantProduct.update({ where: { tenantId_product: { tenantId: uni.id, product: 'academics' } }, data: { enabled } });
  } finally {
    await platform.$disconnect();
  }
  await app.get(ProductService).invalidate(uni.id);
  await worker.get(ProductService).invalidate(uni.id);
}
