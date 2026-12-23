// Spec 0049 (P2-S6 PR B), acceptance 8 to 12, through the API, the worker's runner and the real database: the dry run
// changes nothing and says what each operation would do; confirming needs step-up, replays by its key, and one run is open
// at a time; a run stopped part-way resumes at the operation not done and never repeats one; preparing copies a year on and
// overwrites nothing; the structure report names the programmes without a curriculum; activation waits for its own stepped-up
// confirmation of a fresh plan. Every route answers for another institution (404) and for someone without the permission.
import { randomBytes, randomUUID } from 'node:crypto';
import { forTenant } from '@univarse/db';
import { lagosToday } from '@univarse/domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { APP_CONFIG } from '../../config/config.js';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { PLATFORM_DB, ShardRegistry } from '../../shared/db/db.module.js';
import { app, appShard, call, db, enableProduct, institution, key, ok, person, poolId, refused, startCatalogueTests, stopCatalogueTests, type Inst } from '../../testing/catalogue-harness.js';
import { CheckStructure, RolloverOperations } from './rollover-operations.js';
import { RolloverRunner } from './rollover-runner.js';

type Body = Record<string, unknown>;
type Person = Awaited<ReturnType<typeof person>>;
type Run = { id: string; status: string; version: number; planDigest: string; plan: Body & { prepare: Body & { session: Body; periods: { items: Body[] }; windows: { items: (Body & { overrides: Body[] })[] } }; structure: Body; activation: Body }; operations: { key: string; status: string; result: Body | null; failure: string | null; doneAt: string | null }[]; activation: { digest: string; plan: Body; structure: Body } | null; failure: string | null; failedOperation: string | null; target: { id: string; name: string; status: string } | null };

const api = (i: Inst, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, cookie: string, body?: Body, headers: Record<string, string> = {}) =>
  call(i.host, method, `/api/v1/calendar${path}`, { cookie, headers, ...(body !== undefined ? { body } : {}) });
const tag = (v: number) => ({ 'if-match': `"v${String(v)}"` });
const run = async (i: Inst, cookie: string, id: string) => ok(await api(i, 'GET', `/rollover/${id}`, cookie)).body as Run;
const dryRun = async (i: Inst, cookie: string, targetName: string) => ok(await api(i, 'POST', '/rollover', cookie, { targetName }, key()), 201).body as Run;
const confirm = (i: Inst, cookie: string, r: { id: string; planDigest: string }, headers = key()) => api(i, 'POST', `/rollover/${r.id}/confirm`, cookie, { planDigest: r.planDigest }, headers);
const tref = (i: Inst) => ({ id: i.id, shardId: poolId });
const asApp = (i: Inst) => forTenant(appShard, i.id);
const year = () => {
  const [y = 2026, m = 1] = lagosToday(new Date()).split('-').map(Number);
  return m >= 9 ? y : y - 1;
};
const name = (first: number) => `${String(first)}/${String(first + 1)}`;
let runner: RolloverRunner;

/** Every calendar table of the institution, as the tables' owner reads it. */
async function calendarRows(i: Inst) {
  const d = db(i);
  const by = { orderBy: { id: 'asc' as const } };
  return {
    periodTypes: await d.calendarPeriodType.findMany(by),
    windowTypes: await d.calendarWindowType.findMany(by),
    sessions: await d.academicSession.findMany(by),
    periods: await d.academicPeriod.findMany(by),
    windows: await d.calendarWindow.findMany(by),
    overrides: await d.calendarWindowOverride.findMany(by),
    changes: await d.calendarWindowChange.findMany(by),
  };
}

async function newProgramme(i: Inst, label: string): Promise<string> {
  const id = ok(
    await call(i.host, 'POST', '/api/v1/programmes', {
      cookie: i.admin,
      headers: key(),
      body: { name: `${label} ${randomBytes(2).toString('hex')}`, code: `R${randomBytes(2).toString('hex').toUpperCase()}`, qualificationId: i.qualifications.get('bsc'), studyMode: 'FULL_TIME', ownerId: i.units.csc, normalSemesters: 8 },
    }),
    201,
  ).body.id as string;
  await db(i).programme.update({ where: { id }, data: { status: 'ACTIVE' } });
  return id;
}

/** A published curriculum for the programme and cohort, moved through its states by the tables' owner. */
async function published(i: Inst, programmeId: string, cohort: string, by: string): Promise<void> {
  const d = db(i);
  const v = await d.curriculumVersion.create({ data: { tenantId: i.id, programmeId, label: `R${randomBytes(2).toString('hex')}`, cohort, createdById: by }, select: { id: true } });
  await d.curriculumVersion.update({ where: { id: v.id }, data: { status: 'IN_REVIEW', submittedAt: new Date() } });
  await d.curriculumVersion.update({ where: { id: v.id }, data: { status: 'APPROVED' } });
  await d.curriculumVersion.update({ where: { id: v.id }, data: { status: 'PUBLISHED', publishedAt: new Date() } });
}

/**
 * The session today falls in (September to August), active, with two semesters and a SIWES period, a registration window
 * on the first semester with two overrides (a unit's and a programme's), and a score entry window for the session.
 */
async function activeSource(i: Inst, cookie: string, programmeId: string) {
  const first = year();
  const s = ok(await api(i, 'POST', '/sessions', cookie, { name: name(first), startDay: `${String(first)}-09-01`, endDay: `${String(first + 1)}-08-31` }, key()), 201).body.id as string;
  const period = async (body: Body) => ok(await api(i, 'POST', `/sessions/${s}/periods`, cookie, body), 201).body.id as string;
  const first1 = await period({ typeKey: 'semester', number: 1, name: 'First Semester', startDay: `${String(first)}-09-01`, endDay: `${String(first + 1)}-01-31` });
  await period({ typeKey: 'semester', number: 2, name: 'Second Semester', startDay: `${String(first + 1)}-02-01`, endDay: `${String(first + 1)}-07-31` });
  await period({ typeKey: 'siwes', name: 'SIWES', startDay: `${String(first + 1)}-06-01`, endDay: `${String(first + 1)}-08-31` });
  const reg = ok(await api(i, 'POST', `/sessions/${s}/windows`, cookie, { typeKey: 'course_registration', periodId: first1, opensOn: `${String(first)}-09-01`, closesOn: `${String(first)}-10-15` }, key()), 201).body.id as string;
  ok(await api(i, 'POST', `/sessions/${s}/windows`, cookie, { typeKey: 'score_entry', opensOn: `${String(first + 1)}-07-01`, closesOn: `${String(first + 1)}-08-15` }, key()), 201);
  ok(await api(i, 'POST', `/windows/${reg}/overrides`, cookie, { unitId: i.units.sci, opensOn: `${String(first)}-09-01`, closesOn: `${String(first)}-10-20`, reason: 'Faculty request' }, tag(0)));
  ok(await api(i, 'POST', `/windows/${reg}/overrides`, cookie, { programmeId, opensOn: `${String(first)}-09-01`, closesOn: `${String(first)}-10-25`, reason: 'Programme request' }, tag(1)));
  ok(await api(i, 'POST', `/sessions/${s}/schedule`, cookie, undefined, tag(0)));
  ok(await api(i, 'POST', `/sessions/${s}/activate`, cookie, undefined, tag(1)));
  return { id: s, name: name(first), first };
}

let uni: Inst;
let other: Inst;
let registrar: Person;
let unstepped: Person;
let lecturer: Person;
let otherRegistrar: Person;
let source: Awaited<ReturnType<typeof activeSource>>;
let covered: string;
let uncovered: string;
let next: string;

beforeAll(async () => {
  await startCatalogueTests('cur-roll-');
  runner = new RolloverRunner(app.get(PLATFORM_DB, { strict: false }), app.get(APP_CONFIG, { strict: false }), app.get(ShardRegistry, { strict: false }), app.get(AuditWriter, { strict: false }), app.get(RolloverOperations, { strict: false }));
  [uni, other] = [await institution('university'), await institution('university')];
  await enableProduct(uni, 'academics');
  [registrar, unstepped, lecturer, otherRegistrar] = [await person(uni, 'REGISTRAR'), await person(uni, 'REGISTRAR', undefined, false), await person(uni, 'LECTURER', uni.units.csc), await person(other, 'REGISTRAR')];
  covered = await newProgramme(uni, 'Physics');
  uncovered = await newProgramme(uni, 'Accounting');
  source = await activeSource(uni, registrar.session, covered);
  next = name(source.first + 1);
  // A curriculum published for this session's cohort applies to the next one's too (spec 0048 Q25).
  await published(uni, covered, source.name, registrar.id);
}, 300_000);
afterAll(async () => {
  await stopCatalogueTests();
}, 120_000);

describe('[0049 acceptance 8, 11] the dry run', () => {
  it('changes nothing, and says what each operation would do: the next session a year on, the report and the activation', async () => {
    const before = await calendarRows(uni);
    const r = await dryRun(uni, registrar.session, next);
    expect(await calendarRows(uni)).toEqual(before);
    expect(r).toMatchObject({ status: 'DRY_RUN', sourceName: source.name, targetName: next, target: null, failure: null });
    expect(r.operations.map((o) => [o.key, o.status])).toEqual([['prepare', 'PENDING'], ['check', 'PENDING'], ['activate', 'PENDING']]);
    const f = source.first;
    expect(r.plan.prepare.session).toEqual({ name: next, startDay: `${String(f + 1)}-09-01`, endDay: `${String(f + 2)}-08-31`, action: 'CREATE' });
    expect(r.plan.prepare.periods.items.map((p) => [p.name, p.startDay, p.endDay])).toEqual([
      ['First Semester', `${String(f + 1)}-09-01`, `${String(f + 2)}-01-31`],
      ['Second Semester', `${String(f + 2)}-02-01`, `${String(f + 2)}-07-31`],
      ['SIWES', `${String(f + 2)}-06-01`, `${String(f + 2)}-08-31`],
    ]);
    const windows = r.plan.prepare.windows.items;
    expect(windows.map((w) => [w.typeKey, w.overrides.length])).toEqual([['course_registration', 2], ['score_entry', 0]]);
    expect(windows[0]?.closesAt).toBe(new Date(`${String(f + 1)}-10-15T23:59:59+01:00`).toISOString());
    // The kept report has no override reasons (they're the Registry's, Q21).
    expect(JSON.stringify(r.plan)).not.toContain('request');
    expect(r.plan.structure).toEqual({
      semesters: 2,
      curricula: { programmes: 2, without: [{ id: uncovered, name: expect.stringMatching(/^Accounting /) as unknown, code: expect.stringMatching(/^R[0-9A-F]{4}$/) as unknown }], inReview: 0 },
      windowTypesWithoutPeriod: [],
    });
    expect(r.plan.activation).toEqual({ completes: source.name, activates: next, firstSemester: 'First Semester', problem: null });
    expect(await db(uni).auditEvent.count({ where: { action: 'calendar.rollover.planned', entityId: r.id } })).toBe(1);
    // The same key replays the same dry run.
    const headers = key();
    const a = ok(await api(uni, 'POST', '/rollover', registrar.session, { targetName: next }, headers), 201);
    const b = ok(await api(uni, 'POST', '/rollover', registrar.session, { targetName: next }, headers), 201);
    expect([b.body.id, b.headers['idempotent-replayed']]).toEqual([a.body.id, 'true']);
    expect(ok(await api(uni, 'GET', '/rollover', registrar.session)).body.data.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([r.id, a.body.id]));
  });

  it('is refused a target that isn’t the next session, or has started; and to anyone without the permission or elsewhere', async () => {
    refused(await api(uni, 'POST', '/rollover', registrar.session, { targetName: name(source.first + 2) }, key()), 422, 'calendar.rollover.target_not_next');
    refused(await api(uni, 'POST', '/rollover', registrar.session, { targetName: source.name }, key()), 409, 'calendar.rollover.target_invalid');
    refused(await api(uni, 'POST', '/rollover', lecturer.session, { targetName: next }, key()), 403, 'auth.forbidden');
    refused(await api(uni, 'GET', '/rollover', lecturer.session), 403, 'auth.forbidden');
    const r = await dryRun(uni, registrar.session, next);
    refused(await api(uni, 'GET', `/rollover/${r.id}`, lecturer.session), 403, 'auth.forbidden');
    for (const [method, path, body] of [
      ['GET', `/rollover/${r.id}`, undefined],
      ['POST', `/rollover/${r.id}/confirm`, { planDigest: r.planDigest }],
      ['POST', `/rollover/${r.id}/activate`, { planDigest: r.planDigest }],
      ['POST', `/rollover/${r.id}/cancel`, undefined],
    ] as const) {
      refused(await api(other, method, path, otherRegistrar.session, body, { ...key(), ...tag(0) }), 404, 'resource.not_found');
    }
    refused(await api(uni, 'GET', '/rollover/not-a-uuid', registrar.session), 404, 'resource.not_found');
    expect(ok(await api(other, 'GET', '/rollover', otherRegistrar.session)).body.data).toEqual([]);
  });
});

describe('[0049 acceptance 9, 10, 11, 12] confirming, running, resuming and activating', () => {
  it('confirms with step-up and the digest shown; replays by key; one open run; resumes after a failure; then activates', async () => {
    const r = await dryRun(uni, registrar.session, next);
    const spare = await dryRun(uni, registrar.session, next);
    // A9: step-up; the digest it was shown; a plan that changed since.
    refused(await confirm(uni, unstepped.session, r), 428, 'auth.step_up_required');
    refused(await confirm(uni, registrar.session, { id: r.id, planDigest: '0'.repeat(64) }), 409, 'calendar.rollover.plan_changed');
    const changed = await dryRun(uni, registrar.session, next);
    const extra = ok(await api(uni, 'POST', `/sessions/${source.id}/windows`, registrar.session, { typeKey: 'clearance', opensOn: `${String(source.first + 1)}-08-01`, closesOn: `${String(source.first + 1)}-08-20` }, key()), 201).body.id as string;
    refused(await confirm(uni, registrar.session, changed), 409, 'calendar.rollover.plan_changed');
    await db(uni).calendarWindowChange.deleteMany({ where: { windowId: extra } });
    await db(uni).calendarWindow.delete({ where: { id: extra } });
    // A9: confirmed; the same key replays; a second run is refused while this one is open (by the use case and the database).
    const headers = key();
    const c = ok(await confirm(uni, registrar.session, r, headers));
    expect(c.body.status).toBe('CONFIRMED');
    const again = ok(await confirm(uni, registrar.session, r, headers));
    expect([again.body.id, again.headers['idempotent-replayed']]).toEqual([r.id, 'true']);
    refused(await confirm(uni, registrar.session, spare), 409, 'calendar.rollover.in_progress');
    refused(await api(uni, 'POST', '/rollover', registrar.session, { targetName: next }, key()), 409, 'calendar.rollover.in_progress');
    expect(ok(await confirm(uni, registrar.session, r, headers)).body.status).toBe('CONFIRMED');
    refused(await confirm(uni, registrar.session, r), 409, 'calendar.rollover.wrong_state');

    // A10: the worker runs operation 1, then operation 2 fails: PARTIAL, naming it; operation 1's work stays, once.
    const check = app.get(CheckStructure, { strict: false });
    const failing = vi.spyOn(check, 'run').mockRejectedValueOnce(new Error('a stopped worker'));
    await runner.runDue(tref(uni), new Date());
    failing.mockRestore();
    let v = await run(uni, registrar.session, r.id);
    expect([v.status, v.failure, v.failedOperation]).toEqual(['PARTIAL', 'calendar.rollover.operation_failed', 'check']);
    expect(v.operations.map((o) => [o.key, o.status])).toEqual([['prepare', 'DONE'], ['check', 'FAILED'], ['activate', 'PENDING']]);
    const prepared = v.operations[0];
    expect(prepared?.result).toMatchObject({ session: 'CREATED', sessionName: next, periods: 3, windows: 2, overrides: 2, skipped: [] });
    const target = await db(uni).academicSession.findUniqueOrThrow({ where: { tenantId_name: { tenantId: uni.id, name: next } } });
    expect(target.status).toBe('SCHEDULED');
    // A11: copied a year on, the reasons with them, and the history.
    const copied = await db(uni).calendarWindowOverride.findMany({ where: { window: { sessionId: target.id } }, orderBy: { closesAt: 'asc' }, select: { reason: true, closesAt: true } });
    expect(copied).toEqual([
      { reason: 'Faculty request', closesAt: new Date(`${String(source.first + 1)}-10-20T23:59:59+01:00`) },
      { reason: 'Programme request', closesAt: new Date(`${String(source.first + 1)}-10-25T23:59:59+01:00`) },
    ]);
    expect(await db(uni).calendarWindowChange.count({ where: { windowId: { in: (await db(uni).calendarWindow.findMany({ where: { sessionId: target.id }, select: { id: true } })).map((w) => w.id) } } })).toBe(4);
    const shape = await calendarRows(uni);

    // A run whose lease another worker holds isn't touched.
    refused(await confirm(uni, unstepped.session, v), 428, 'auth.step_up_required');
    ok(await confirm(uni, registrar.session, v));
    await db(uni).rolloverRun.update({ where: { id: r.id }, data: { status: 'RUNNING', leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) } });
    expect(await runner.runDue(tref(uni), new Date())).toBe(0);
    // A10: lapsed (a stopped worker), it's taken up again, and resumes at operation 2: nothing is created twice.
    await db(uni).rolloverRun.update({ where: { id: r.id }, data: { leaseUntil: new Date(Date.now() - 1000) } });
    expect(await runner.runDue(tref(uni), new Date())).toBe(1);
    v = await run(uni, registrar.session, r.id);
    expect(v.status).toBe('AWAITING_ACTIVATION');
    expect(v.operations.map((o) => [o.key, o.status])).toEqual([['prepare', 'DONE'], ['check', 'DONE'], ['activate', 'PENDING']]);
    expect(v.operations[0]?.doneAt).toBe(prepared?.doneAt);
    expect(await calendarRows(uni)).toEqual(shape);
    expect(v.operations[1]?.result).toMatchObject({ semesters: 2, curricula: { programmes: 2, without: [{ id: uncovered }] } });
    expect(await db(uni).auditEvent.findMany({ where: { action: 'calendar.rollover.operation_done', entityId: r.id }, orderBy: { occurredAt: 'asc' }, select: { after: true } })).toMatchObject([{ after: { operation: 'prepare' } }, { after: { operation: 'check' } }]);
    // Q18: waiting, it doesn't activate by itself.
    expect(await runner.runDue(tref(uni), new Date())).toBe(0);

    // A12: activation, after a fresh plan, with its own step-up; a changed plan, a stale version and no step-up are refused.
    expect(v.activation?.plan).toEqual({ completes: source.name, activates: next, firstSemester: 'First Semester', problem: null });
    const digest = v.activation?.digest ?? '';
    refused(await api(uni, 'POST', `/rollover/${r.id}/activate`, unstepped.session, { planDigest: digest }, tag(v.version)), 428, 'auth.step_up_required');
    refused(await api(uni, 'POST', `/rollover/${r.id}/activate`, registrar.session, { planDigest: digest }, tag(v.version - 1)), 412, 'precondition.failed');
    const renamed = await db(uni).academicPeriod.findFirstOrThrow({ where: { sessionId: target.id, number: 1 }, select: { id: true } });
    await db(uni).academicPeriod.update({ where: { id: renamed.id }, data: { name: 'Harmattan Semester' } });
    refused(await api(uni, 'POST', `/rollover/${r.id}/activate`, registrar.session, { planDigest: digest }, tag(v.version)), 409, 'calendar.rollover.plan_changed');
    v = await run(uni, registrar.session, r.id);
    expect(v.activation?.plan.firstSemester).toBe('Harmattan Semester');
    const activated = ok(await api(uni, 'POST', `/rollover/${r.id}/activate`, registrar.session, { planDigest: v.activation?.digest }, tag(v.version)));
    expect(activated.body.status).toBe('RUNNING');
    await runner.runDue(tref(uni), new Date());
    v = await run(uni, registrar.session, r.id);
    expect([v.status, v.operations[2]?.status, v.operations[2]?.result]).toEqual(['DONE', 'DONE', { completed: source.name, activated: next, semester: 'Harmattan Semester' }]);
    // In one transaction: the source completed, the target active with its first semester.
    const sessions = await db(uni).academicSession.findMany({ where: { id: { in: [source.id, target.id] } }, select: { id: true, status: true } });
    expect(new Map(sessions.map((s) => [s.id, s.status]))).toEqual(new Map([[source.id, 'COMPLETED'], [target.id, 'ACTIVE']]));
    expect((await db(uni).academicPeriod.findFirstOrThrow({ where: { status: 'ACTIVE' }, select: { id: true } })).id).toBe(renamed.id);
    expect(await db(uni).auditEvent.count({ where: { action: 'calendar.session.activated', entityId: target.id } })).toBe(1);
    // Done is final.
    refused(await api(uni, 'POST', `/rollover/${r.id}/cancel`, registrar.session, undefined, tag(v.version)), 409, 'calendar.rollover.wrong_state');
    // The dry runs left over can't be confirmed: their plan no longer holds.
    refused(await confirm(uni, registrar.session, spare), 409, 'calendar.rollover.plan_changed');
  });
});

describe('[0049 acceptance 11] a target set up by hand', () => {
  it('keeps its own days and periods; only the windows that fit are copied, the others listed', async () => {
    const i = await institution('university');
    const reg = await person(i, 'REGISTRAR');
    const f = year();
    const s = ok(await api(i, 'POST', '/sessions', reg.session, { name: name(f), startDay: `${String(f)}-09-01`, endDay: `${String(f + 1)}-08-31` }, key()), 201).body.id as string;
    const sem = ok(await api(i, 'POST', `/sessions/${s}/periods`, reg.session, { typeKey: 'semester', number: 1, name: 'First Semester', startDay: `${String(f)}-09-01`, endDay: `${String(f + 1)}-01-31` }), 201).body.id as string;
    ok(await api(i, 'POST', `/sessions/${s}/windows`, reg.session, { typeKey: 'course_registration', periodId: sem, opensOn: `${String(f)}-09-01`, closesOn: `${String(f)}-09-30` }, key()), 201);
    ok(await api(i, 'POST', `/sessions/${s}/windows`, reg.session, { typeKey: 'score_entry', opensOn: `${String(f + 1)}-01-10`, closesOn: `${String(f + 1)}-01-31` }, key()), 201);
    ok(await api(i, 'POST', `/sessions/${s}/schedule`, reg.session, undefined, tag(0)));
    ok(await api(i, 'POST', `/sessions/${s}/activate`, reg.session, undefined, tag(1)));
    // The next session, a draft with days and a semester of its own.
    const t = ok(await api(i, 'POST', '/sessions', reg.session, { name: name(f + 1), startDay: `${String(f + 1)}-10-01`, endDay: `${String(f + 2)}-09-30` }, key()), 201).body.id as string;
    const own = ok(await api(i, 'POST', `/sessions/${t}/periods`, reg.session, { typeKey: 'semester', number: 1, name: 'Rain Semester', startDay: `${String(f + 1)}-10-01`, endDay: `${String(f + 2)}-02-28` }), 201).body.id as string;
    const r = await dryRun(i, reg.session, name(f + 1));
    expect([r.plan.prepare.session.action, (r.plan.prepare.periods as Body).action]).toEqual(['SCHEDULE', 'KEEP']);
    ok(await confirm(i, reg.session, r));
    await runner.runDue(tref(i), new Date());
    const v = await run(i, reg.session, r.id);
    expect(v.status).toBe('AWAITING_ACTIVATION');
    expect(v.operations[0]?.result).toMatchObject({ session: 'SCHEDULED', periods: 0, windows: 1, skipped: [{ what: 'window:course_registration:First Semester', code: 'calendar.window.outside_session' }] });
    const target = await db(i).academicSession.findUniqueOrThrow({ where: { id: t }, include: { periods: true, windows: true } });
    expect([target.status, target.startDay, target.periods.map((p) => [p.id, p.name])]).toEqual(['SCHEDULED', new Date(`${String(f + 1)}-10-01`), [[own, 'Rain Semester']]]);
    expect(target.windows.map((w) => [w.typeKey, w.opensAt])).toEqual([['score_entry', new Date(`${String(f + 2)}-01-10T00:00:00+01:00`)]]);
  });
});

describe('[0049 T50] a run that can’t go on, and cancelling', () => {
  it('fails if another session was made active meanwhile; a cancelled run keeps what it did; a run without an active session', async () => {
    const i = await institution('university');
    const reg = await person(i, 'REGISTRAR');
    const f = year();
    // Without an active session there's nothing to copy: the target is set up by hand first.
    refused(await api(i, 'POST', '/rollover', reg.session, { targetName: name(f) }, key()), 422, 'calendar.rollover.no_source');
    const a = ok(await api(i, 'POST', '/sessions', reg.session, { name: name(f), startDay: `${String(f)}-09-01`, endDay: `${String(f + 1)}-08-31` }, key()), 201).body.id as string;
    let r = await dryRun(i, reg.session, name(f));
    expect(r.plan.activation).toEqual({ completes: null, activates: name(f), firstSemester: null, problem: 'calendar.session.no_semester' });
    ok(await api(i, 'POST', `/sessions/${a}/periods`, reg.session, { typeKey: 'semester', number: 1, name: 'First Semester', startDay: `${String(f)}-09-01`, endDay: `${String(f + 1)}-01-31` }), 201);
    refused(await confirm(i, reg.session, r), 409, 'calendar.rollover.plan_changed');
    r = await dryRun(i, reg.session, name(f));
    ok(await confirm(i, reg.session, r));
    await runner.runDue(tref(i), new Date());
    let v = await run(i, reg.session, r.id);
    ok(await api(i, 'POST', `/rollover/${r.id}/activate`, reg.session, { planDigest: v.activation?.digest }, tag(v.version)));
    await runner.runDue(tref(i), new Date());
    v = await run(i, reg.session, r.id);
    expect([v.status, v.operations[2]?.result]).toEqual(['DONE', { completed: null, activated: name(f), semester: 'First Semester' }]);

    // Another session made active by hand while a run is confirmed: the run's plan no longer holds, and it fails for good.
    const b = ok(await api(i, 'POST', '/sessions', reg.session, { name: name(f + 1), startDay: `${String(f + 1)}-09-01`, endDay: `${String(f + 2)}-08-31` }, key()), 201).body.id as string;
    ok(await api(i, 'POST', `/sessions/${b}/periods`, reg.session, { typeKey: 'semester', number: 1, name: 'First Semester', startDay: `${String(f + 1)}-09-01`, endDay: `${String(f + 2)}-01-31` }), 201);
    ok(await api(i, 'POST', `/sessions/${b}/schedule`, reg.session, undefined, tag(0)));
    const stale = await dryRun(i, reg.session, name(f + 1));
    ok(await confirm(i, reg.session, stale));
    ok(await api(i, 'POST', `/sessions/${b}/activate`, reg.session, undefined, tag(1)));
    await runner.runDue(tref(i), new Date());
    v = await run(i, reg.session, stale.id);
    expect([v.status, v.failure, v.failedOperation, v.operations[0]?.status]).toEqual(['FAILED', 'calendar.rollover.source_changed', 'prepare', 'FAILED']);
    refused(await confirm(i, reg.session, v), 409, 'calendar.rollover.wrong_state');

    // Cancelled: a dry run, and a confirmed run (what it did stays); not twice.
    const c = ok(await api(i, 'POST', '/rollover', reg.session, { targetName: name(f + 2) }, key()), 201).body as Run;
    const cancelled = ok(await api(i, 'POST', `/rollover/${c.id}/cancel`, reg.session, undefined, tag(c.version)));
    expect(cancelled.body.status).toBe('CANCELLED');
    refused(await api(i, 'POST', `/rollover/${c.id}/cancel`, reg.session, undefined, tag(cancelled.body.version as number)), 409, 'calendar.rollover.wrong_state');
    expect(await db(i).auditEvent.count({ where: { action: 'calendar.rollover.cancelled', entityId: c.id } })).toBe(1);
  });

  it('a run whose confirmer can no longer run it stops, partial; the database guards the runs against the app’s role', async () => {
    const i = await institution('university');
    const reg = await person(i, 'REGISTRAR');
    const f = year();
    const s = ok(await api(i, 'POST', '/sessions', reg.session, { name: name(f), startDay: `${String(f)}-09-01`, endDay: `${String(f + 1)}-08-31` }, key()), 201).body.id as string;
    ok(await api(i, 'POST', `/sessions/${s}/periods`, reg.session, { typeKey: 'semester', number: 1, name: 'First Semester', startDay: `${String(f)}-09-01`, endDay: `${String(f + 1)}-01-31` }), 201);
    ok(await api(i, 'POST', `/sessions/${s}/schedule`, reg.session, undefined, tag(0)));
    ok(await api(i, 'POST', `/sessions/${s}/activate`, reg.session, undefined, tag(1)));
    const r = await dryRun(i, reg.session, name(f + 1));
    ok(await confirm(i, reg.session, r));
    // The Registrar role loses the rollover (and only that): the confirmer still reads and manages the calendar.
    const role = await db(i).role.findFirstOrThrow({ where: { key: 'REGISTRAR' }, select: { id: true, permissions: true } });
    await db(i).role.update({ where: { id: role.id }, data: { permissions: role.permissions.filter((x) => x !== 'calendar.rollover.run') } });
    await runner.runDue(tref(i), new Date());
    const v = (await db(i).rolloverRun.findUniqueOrThrow({ where: { id: r.id }, include: { operations: { orderBy: { position: 'asc' } } } }));
    expect([v.status, v.failure, v.failedOperation, v.operations.map((o) => o.status)]).toEqual(['PARTIAL', 'calendar.rollover.runner_not_permitted', 'prepare', ['FAILED', 'PENDING', 'PENDING']]);
    expect(await db(i).academicSession.count({ where: { name: name(f + 1) } })).toBe(0);

    // The app's role: a run isn't deleted, what it was planned for doesn't change, it moves only forward; an operation done stays.
    const app = asApp(i);
    await expect(app.rolloverRun.delete({ where: { id: r.id } })).rejects.toThrow();
    await expect(app.rolloverRun.update({ where: { id: r.id }, data: { status: 'DONE', endedAt: new Date(), failure: null } })).rejects.toThrow();
    await expect(app.rolloverRun.update({ where: { id: r.id }, data: { planDigest: 'f'.repeat(64) } })).rejects.toThrow();
    await expect(app.rolloverOperation.deleteMany({ where: { runId: r.id } })).rejects.toThrow();
    await db(i).rolloverOperation.update({ where: { tenantId_runId_key: { tenantId: i.id, runId: r.id, key: 'prepare' } }, data: { status: 'DONE', doneAt: new Date(), failure: null } });
    await expect(app.rolloverOperation.update({ where: { tenantId_runId_key: { tenantId: i.id, runId: r.id, key: 'prepare' } }, data: { status: 'PENDING', doneAt: null } })).rejects.toThrow();
    // One open run per institution, whoever writes it.
    const second = await db(i).rolloverRun.create({ data: { tenantId: i.id, targetName: name(f + 1), plan: {}, planDigest: '1'.repeat(64), startedById: reg.id } });
    await expect(db(i).rolloverRun.update({ where: { id: second.id }, data: { status: 'CONFIRMED', confirmedAt: new Date(), confirmedById: reg.id, runnerId: reg.id } })).rejects.toThrow();
  });
});

