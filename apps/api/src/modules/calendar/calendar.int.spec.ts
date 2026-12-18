// Spec 0049 (P2-S6 PR A), acceptance 1 to 7, through the API and the real database: sessions and their lifecycle, periods,
// windows and their state from the server's clock, step-up and a reason once a window has opened, overrides and which window
// applies, the types, "current" from the active session, and the database's own guards against the app's role. Every route
// also answers for another institution (404) and for someone without the permission.
import { randomBytes } from 'node:crypto';
import { forTenant } from '@univarse/db';
import { addDays, lagosToday } from '@univarse/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appShard, call, db, enableProduct, institution, key, ok, person, refused, startCatalogueTests, stopCatalogueTests, type Inst } from '../../testing/catalogue-harness.js';

type Body = Record<string, unknown>;
type Person = Awaited<ReturnType<typeof person>>;
const asApp = (i: Inst) => forTenant(appShard, i.id);
const today = () => lagosToday(new Date());
const day = (n: number) => addDays(today(), n);
/** The session today falls in, September to August, so its windows can be open now. */
function sessionNow(): { name: string; startDay: string; endDay: string } {
  const [y = 2026, m = 1] = today().split('-').map(Number);
  const first = m >= 9 ? y : y - 1;
  return { name: `${String(first)}/${String(first + 1)}`, startDay: `${String(first)}-09-01`, endDay: `${String(first + 1)}-08-31` };
}
const api = (i: Inst, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, cookie: string, body?: Body, headers: Record<string, string> = {}) =>
  call(i.host, method, `/api/v1/calendar${path}`, { cookie, headers, ...(body !== undefined ? { body } : {}) });
const tag = (v: number) => ({ 'if-match': `"v${String(v)}"` });
const sessionVersion = async (i: Inst, id: string) => (await db(i).academicSession.findUniqueOrThrow({ where: { id }, select: { version: true } })).version;
const windowVersion = async (i: Inst, id: string) => (await db(i).calendarWindow.findUniqueOrThrow({ where: { id }, select: { version: true } })).version;
const periodVersion = async (i: Inst, id: string) => (await db(i).academicPeriod.findUniqueOrThrow({ where: { id }, select: { version: true } })).version;
const makeSession = async (i: Inst, cookie: string, s: { name: string; startDay: string; endDay: string }) => ok(await api(i, 'POST', '/sessions', cookie, s, key()), 201).body as { id: string; version: number; status: string };
const schedule = async (i: Inst, cookie: string, id: string) => ok(await api(i, 'POST', `/sessions/${id}/schedule`, cookie, undefined, tag(await sessionVersion(i, id))));
const activate = async (i: Inst, cookie: string, id: string) => api(i, 'POST', `/sessions/${id}/activate`, cookie, undefined, tag(await sessionVersion(i, id)));
const addPeriod = (i: Inst, cookie: string, sessionId: string, body: Body) => api(i, 'POST', `/sessions/${sessionId}/periods`, cookie, body);
const addWindow = (i: Inst, cookie: string, sessionId: string, body: Body) => api(i, 'POST', `/sessions/${sessionId}/windows`, cookie, body, key());
const programme = async (i: Inst, ownerId: string | undefined) =>
  ok(
    await call(i.host, 'POST', '/api/v1/programmes', {
      cookie: i.admin,
      headers: key(),
      body: { name: `Programme ${randomBytes(3).toString('hex')}`, qualificationId: i.qualifications.get('bsc'), studyMode: 'FULL_TIME', ownerId, normalSemesters: 8 },
    }),
    201,
  ).body.id as string;

let uni: Inst;
let other: Inst;
let registrar: Person;
let unstepped: Person;
let lecturer: Person;
let otherRegistrar: Person;

beforeAll(async () => {
  await startCatalogueTests('cur-');
  [uni, other] = [await institution('university'), await institution('university')];
  [registrar, unstepped, lecturer, otherRegistrar] = [await person(uni, 'REGISTRAR'), await person(uni, 'REGISTRAR', undefined, false), await person(uni, 'LECTURER', uni.units.csc), await person(other, 'REGISTRAR')];
}, 300_000);
afterAll(async () => {
  await stopCatalogueTests();
}, 120_000);

describe('the types (Q8)', () => {
  it('are the profile’s, projected: semester and the special periods, the window types; the Registry adds and archives', async () => {
    const t = ok(await api(uni, 'GET', '/types', lecturer.session)).body;
    expect(t.canManage).toBe(false);
    expect((t.periodTypes as { key: string; special: boolean }[]).map((x) => [x.key, x.special])).toEqual([
      ['semester', false],
      ['summer', true],
      ['siwes', true],
    ]);
    expect((t.windowTypes as { key: string }[]).map((x) => x.key)).toContain('course_registration');
    expect(ok(await api(uni, 'GET', '/types', registrar.session)).body.canManage).toBe(true);
    ok(await api(uni, 'PUT', '/period-types/research_leave', registrar.session, { name: 'Research leave', status: 'ACTIVE' }, tag(0)));
    refused(await api(uni, 'PUT', '/period-types/research_leave', registrar.session, { name: 'Again', status: 'ACTIVE' }, tag(0)), 409, 'calendar.type.exists');
    refused(await api(uni, 'PUT', '/period-types/semester', registrar.session, { name: 'Semester', status: 'ARCHIVED' }, tag(1)), 422, 'calendar.type.semester_fixed');
    refused(await api(uni, 'PUT', '/window-types/x_window', registrar.session, { name: 'X', status: 'ACTIVE', needsPeriod: 'semester' }, tag(0)), 422, 'calendar.type.needs_unknown');
    ok(await api(uni, 'PUT', '/window-types/siwes_application', registrar.session, { name: 'SIWES Application', status: 'ACTIVE', needsPeriod: 'siwes' }, tag(0)));
    refused(await api(uni, 'PUT', '/window-types/siwes_application', registrar.session, { name: 'SIWES', status: 'ACTIVE', needsPeriod: null }, tag(1)), 422, 'calendar.type.needs_fixed');
    refused(await api(uni, 'PUT', '/period-types/other', lecturer.session, { name: 'Other', status: 'ACTIVE' }, tag(0)), 403, 'auth.forbidden');
  });
});

describe('sessions (Q3, Q6)', () => {
  const s40 = { name: '2040/2041', startDay: '2040-09-01', endDay: '2041-08-31' };

  it('are named two years in a row, in their own years, and never overlap', async () => {
    refused(await api(uni, 'POST', '/sessions', registrar.session, { ...s40, name: '2040/2042' }, key()), 422, 'calendar.session.name_invalid');
    refused(await api(uni, 'POST', '/sessions', registrar.session, { ...s40, startDay: '2039-09-01' }, key()), 422, 'calendar.session.dates_outside_name');
    refused(await api(uni, 'POST', '/sessions', registrar.session, { ...s40, endDay: '2040-09-01' }, key()), 422, 'calendar.session.dates_invalid');
    const headers = key();
    const s = ok(await api(uni, 'POST', '/sessions', registrar.session, s40, headers), 201);
    expect(s.body).toMatchObject({ name: '2040/2041', status: 'DRAFT', periods: [], windows: [] });
    const again = ok(await api(uni, 'POST', '/sessions', registrar.session, s40, headers), 201);
    expect([again.body.id, again.headers['idempotent-replayed']]).toEqual([s.body.id, 'true']);
    refused(await api(uni, 'POST', '/sessions', unstepped.session, s40, headers), 409, 'calendar.key_reused');
    refused(await api(uni, 'POST', '/sessions', registrar.session, { name: '2041/2042', startDay: '2041-08-31', endDay: '2042-08-31' }, key()), 422, 'calendar.session.overlaps');
    refused(await api(uni, 'POST', '/sessions', registrar.session, s40, key()), 409, 'calendar.session.name_taken');
    refused(await api(uni, 'POST', '/sessions', lecturer.session, { name: '2050/2051', startDay: '2050-09-01', endDay: '2051-08-31' }, key()), 403, 'auth.forbidden');
  });

  it('a draft is the Registry’s alone; scheduled, its name is fixed and everyone sees it; only a draft is deleted', async () => {
    const d = await makeSession(uni, registrar.session, { name: '2042/2043', startDay: '2042-09-01', endDay: '2043-08-31' });
    expect(((await api(uni, 'GET', '/sessions', lecturer.session)).body.data as { id: string }[]).map((x) => x.id)).not.toContain(d.id);
    refused(await api(uni, 'GET', `/sessions/${d.id}`, lecturer.session), 404, 'resource.not_found');
    ok(await api(uni, 'PATCH', `/sessions/${d.id}`, registrar.session, { name: '2043/2044', startDay: '2043-09-01', endDay: '2044-08-31' }, tag(await sessionVersion(uni, d.id))));
    await schedule(uni, registrar.session, d.id);
    expect(ok(await api(uni, 'GET', `/sessions/${d.id}`, lecturer.session)).body).toMatchObject({ name: '2043/2044', status: 'SCHEDULED' });
    refused(await api(uni, 'PATCH', `/sessions/${d.id}`, registrar.session, { name: '2044/2045' }, tag(await sessionVersion(uni, d.id))), 409, 'calendar.session.name_fixed');
    refused(await api(uni, 'DELETE', `/sessions/${d.id}`, registrar.session, undefined, tag(await sessionVersion(uni, d.id))), 409, 'calendar.session.not_draft');
    refused(await api(uni, 'PATCH', `/sessions/${d.id}`, registrar.session, { endDay: '2044-08-30' }, tag(0)), 412, 'precondition.failed');
    const gone = await makeSession(uni, registrar.session, { name: '2046/2047', startDay: '2046-09-01', endDay: '2047-08-31' });
    expect((await api(uni, 'DELETE', `/sessions/${gone.id}`, registrar.session, undefined, tag(gone.version))).status).toBe(204);
    // A draft whose window's time has come keeps it: the session isn't deleted until the window moves.
    const now = sessionNow();
    const old = await makeSession(other, otherRegistrar.session, now);
    ok(await addWindow(other, otherRegistrar.session, old.id, { typeKey: 'clearance', opensOn: day(-1), closesOn: day(3) }), 201);
    refused(await api(other, 'DELETE', `/sessions/${old.id}`, otherRegistrar.session, undefined, tag(await sessionVersion(other, old.id))), 409, 'calendar.window.opened');
    // The database: a scheduled session's name, and a deletion of one, are refused to the app's role.
    await expect(asApp(uni).academicSession.update({ where: { id: d.id }, data: { name: '2044/2045' } })).rejects.toThrow(/name is fixed/);
    await expect(asApp(uni).academicSession.delete({ where: { id: d.id } })).rejects.toThrow(/only a draft is deleted/);
  });

  it('activation needs a semester and step-up; it completes the session active before, and one session is active', async () => {
    const a = await makeSession(uni, registrar.session, { name: '2048/2049', startDay: '2048-09-01', endDay: '2049-08-31' });
    await schedule(uni, registrar.session, a.id);
    refused(await activate(uni, registrar.session, a.id), 422, 'calendar.session.no_semester');
    ok(await addPeriod(uni, registrar.session, a.id, { typeKey: 'semester', number: 1, name: 'First Semester', startDay: '2048-09-01', endDay: '2049-01-31' }), 201);
    ok(await addPeriod(uni, registrar.session, a.id, { typeKey: 'semester', number: 2, name: 'Second Semester', startDay: '2049-02-01', endDay: '2049-07-31' }), 201);
    refused(await activate(uni, unstepped.session, a.id), 428, 'auth.step_up_required');
    const on = ok(await activate(uni, registrar.session, a.id)).body;
    expect(on.status).toBe('ACTIVE');
    expect((on.periods as { number: number; status: string }[]).map((p) => [p.number, p.status])).toEqual([
      [1, 'ACTIVE'],
      [2, 'SCHEDULED'],
    ]);
    // The next one activated completes this one, and its semester.
    const b = await makeSession(uni, registrar.session, { name: '2049/2050', startDay: '2049-09-01', endDay: '2050-08-31' });
    ok(await addPeriod(uni, registrar.session, b.id, { typeKey: 'semester', number: 1, name: 'First Semester', startDay: '2049-09-01', endDay: '2050-01-31' }), 201);
    await schedule(uni, registrar.session, b.id);
    ok(await activate(uni, registrar.session, b.id));
    expect(await db(uni).academicSession.findMany({ where: { id: { in: [a.id, b.id] } }, orderBy: { startDay: 'asc' }, select: { status: true } })).toEqual([{ status: 'COMPLETED' }, { status: 'ACTIVE' }]);
    expect(await db(uni).academicPeriod.count({ where: { sessionId: a.id, status: 'ACTIVE' } })).toBe(0);
    refused(await activate(uni, registrar.session, a.id), 409, 'calendar.session.wrong_state');
    // The database: two active sessions, or a draft made active, are refused to the app's role.
    const c = await makeSession(uni, registrar.session, { name: '2052/2053', startDay: '2052-09-01', endDay: '2053-08-31' });
    await expect(asApp(uni).academicSession.update({ where: { id: c.id }, data: { status: 'ACTIVE', scheduledAt: new Date(), activatedAt: new Date() } })).rejects.toThrow(/can't go from DRAFT to ACTIVE/);
    await schedule(uni, registrar.session, c.id);
    await expect(asApp(uni).academicSession.update({ where: { id: c.id }, data: { status: 'ACTIVE', activatedAt: new Date() } })).rejects.toThrow(/academic_session_one_active_key|Unique constraint/);
  });
});

describe('periods (Q4, Q6)', () => {
  it('fall inside their session; semesters are numbered once and don’t overlap; a special period may', async () => {
    const s = await makeSession(uni, registrar.session, { name: '2055/2056', startDay: '2055-09-01', endDay: '2056-08-31' });
    refused(await addPeriod(uni, registrar.session, s.id, { typeKey: 'semester', number: 1, name: 'First', startDay: '2055-08-31', endDay: '2056-01-31' }), 422, 'calendar.period.outside_session');
    ok(await addPeriod(uni, registrar.session, s.id, { typeKey: 'semester', number: 1, name: 'Harmattan Semester', startDay: '2055-09-01', endDay: '2056-01-31' }), 201);
    refused(await addPeriod(uni, registrar.session, s.id, { typeKey: 'semester', number: 1, name: 'Again', startDay: '2056-02-01', endDay: '2056-06-30' }), 422, 'calendar.period.number_taken');
    refused(await addPeriod(uni, registrar.session, s.id, { typeKey: 'semester', number: 2, name: 'Rain', startDay: '2056-01-31', endDay: '2056-06-30' }), 422, 'calendar.period.overlaps');
    refused(await addPeriod(uni, registrar.session, s.id, { typeKey: 'semester', name: 'No number', startDay: '2056-02-01', endDay: '2056-06-30' }), 422, 'calendar.period.number_invalid');
    refused(await addPeriod(uni, registrar.session, s.id, { typeKey: 'nonsense', name: 'X', startDay: '2056-02-01', endDay: '2056-06-30' }), 422, 'calendar.period.type_unknown');
    const siwes = ok(await addPeriod(uni, registrar.session, s.id, { typeKey: 'siwes', name: 'SIWES', startDay: '2055-10-01', endDay: '2056-03-31' }), 201).body;
    expect(siwes).toMatchObject({ special: true, number: null, status: 'SCHEDULED' });
    // The database: a period outside its session, or two overlapping semesters, are refused to the app's role.
    await expect(asApp(uni).academicPeriod.create({ data: { tenantId: uni.id, sessionId: s.id, typeKey: 'semester', number: 3, name: 'Late', startDay: new Date('2056-09-01'), endDay: new Date('2056-09-30') } })).rejects.toThrow(/inside its session/);
    await expect(asApp(uni).academicPeriod.create({ data: { tenantId: uni.id, sessionId: s.id, typeKey: 'semester', number: 3, name: 'Over', startDay: new Date('2056-01-15'), endDay: new Date('2056-02-15') } })).rejects.toThrow(/semesters don't overlap/);
    await expect(asApp(uni).academicPeriod.update({ where: { id: siwes.id as string }, data: { status: 'ACTIVE', startedAt: new Date() } })).rejects.toThrow(/active semester is in the active session|academic_period_kind_check/);
  });

  it('the next semester is started with step-up, and the one running completes', async () => {
    const i = await institution('university');
    const r = await person(i, 'REGISTRAR');
    const s = await makeSession(i, r.session, { name: '2060/2061', startDay: '2060-09-01', endDay: '2061-08-31' });
    const first = ok(await addPeriod(i, r.session, s.id, { typeKey: 'semester', number: 1, name: 'First', startDay: '2060-09-01', endDay: '2061-01-31' }), 201).body.id as string;
    const second = ok(await addPeriod(i, r.session, s.id, { typeKey: 'semester', number: 2, name: 'Second', startDay: '2061-02-01', endDay: '2061-07-31' }), 201).body.id as string;
    refused(await api(i, 'POST', `/periods/${second}/start`, r.session, undefined, tag(await periodVersion(i, second))), 409, 'calendar.period.not_next');
    await schedule(i, r.session, s.id);
    ok(await activate(i, r.session, s.id));
    refused(await api(i, 'POST', `/periods/${second}/start`, (await person(i, 'REGISTRAR', undefined, false)).session, undefined, tag(await periodVersion(i, second))), 428, 'auth.step_up_required');
    expect(ok(await api(i, 'POST', `/periods/${second}/start`, r.session, undefined, tag(await periodVersion(i, second)))).body.status).toBe('ACTIVE');
    expect((await db(i).academicPeriod.findUniqueOrThrow({ where: { id: first }, select: { status: true } })).status).toBe('COMPLETED');
    refused(await api(i, 'POST', `/periods/${first}/start`, r.session, undefined, tag(await periodVersion(i, first))), 409, 'calendar.period.not_next');
    refused(await api(i, 'DELETE', `/periods/${first}`, r.session, undefined, tag(await periodVersion(i, first))), 409, 'calendar.period.started');
  });
});

describe('windows (Q7, Q9, Q10) and which window applies (Q11, Q12)', () => {
  let w: Inst;
  let r: Person;
  let r0: Person;
  let lect: Person;
  let session: string;
  let prog: string;
  beforeAll(async () => {
    w = await institution('university');
    [r, r0, lect] = [await person(w, 'REGISTRAR'), await person(w, 'REGISTRAR', undefined, false), await person(w, 'LECTURER', w.units.csc)];
    const now = sessionNow();
    session = (await makeSession(w, r.session, now)).id;
    ok(await addPeriod(w, r.session, session, { typeKey: 'semester', number: 1, name: 'First Semester', startDay: now.startDay, endDay: `${now.endDay.slice(0, 4)}-01-31` }), 201);
    await schedule(w, r.session, session);
    ok(await activate(w, r.session, session));
    prog = await programme(w, w.units.csc);
  }, 120_000);

  it('opens and closes as asked, a closing day at 23:59:59 Lagos time, its state from the server’s clock; one per type and period', async () => {
    const open = ok(await addWindow(w, r.session, session, { typeKey: 'course_registration', opensOn: day(-2), closesOn: day(10) }), 201).body;
    expect(open).toMatchObject({ state: 'OPEN', opensAt: new Date(`${day(-2)}T00:00:00+01:00`).toISOString(), closesAt: new Date(`${day(10)}T23:59:59+01:00`).toISOString() });
    refused(await addWindow(w, r.session, session, { typeKey: 'course_registration', opensOn: day(20), closesOn: day(30) }), 409, 'calendar.window.duplicate');
    expect(ok(await addWindow(w, r.session, session, { typeKey: 'fee_payment', opensAt: new Date(Date.now() + 5 * 86_400_000).toISOString(), closesOn: day(40) }), 201).body.state).toBe('UPCOMING');
    refused(await addWindow(w, r.session, session, { typeKey: 'clearance', opensOn: day(10), closesOn: day(5) }), 422, 'calendar.window.times_invalid');
    refused(await addWindow(w, r.session, session, { typeKey: 'clearance', opensOn: '2000-01-01', closesOn: day(5) }), 422, 'calendar.window.outside_session');
    refused(await addWindow(w, r.session, session, { typeKey: 'nonsense', opensOn: day(1), closesOn: day(5) }), 422, 'calendar.window.type_unknown');
    refused(await addWindow(w, lect.session, session, { typeKey: 'clearance', opensOn: day(1), closesOn: day(5) }), 403, 'auth.forbidden');
    // A type that needs a special period gets one of its kind.
    ok(await api(w, 'PUT', '/window-types/siwes_application', r.session, { name: 'SIWES Application', status: 'ACTIVE', needsPeriod: 'siwes' }, tag(0)));
    refused(await addWindow(w, r.session, session, { typeKey: 'siwes_application', opensOn: day(1), closesOn: day(5) }), 422, 'calendar.window.needs_period');
    const siwes = ok(await addPeriod(w, r.session, session, { typeKey: 'siwes', name: 'SIWES', startDay: day(1), endDay: day(60) }), 201).body.id as string;
    expect(ok(await addWindow(w, r.session, session, { typeKey: 'siwes_application', periodId: siwes, opensOn: day(1), closesOn: day(5) }), 201).body.periodId).toBe(siwes);
  });

  it('once opened, a change needs step-up and a reason and keeps old and new; an upcoming one needs neither; an opened one isn’t deleted', async () => {
    const open = ok(await addWindow(w, r.session, session, { typeKey: 'add_drop', opensOn: day(-1), closesOn: day(7) }), 201).body;
    refused(await api(w, 'PATCH', `/windows/${open.id as string}`, r0.session, { closesOn: day(9), reason: 'Network outage' }, tag(await windowVersion(w, open.id as string))), 428, 'auth.step_up_required');
    refused(await api(w, 'PATCH', `/windows/${open.id as string}`, r.session, { closesOn: day(9) }, tag(await windowVersion(w, open.id as string))), 422, 'calendar.window.reason_needed');
    const moved = ok(await api(w, 'PATCH', `/windows/${open.id as string}`, r.session, { closesOn: day(9), reason: 'Network outage' }, tag(await windowVersion(w, open.id as string)))).body;
    expect(moved.closesAt).toBe(new Date(`${day(9)}T23:59:59+01:00`).toISOString());
    expect((moved.changes as { kind: string; reason: string | null; oldClosesAt: string | null }[]).map((c) => [c.kind, c.reason, c.oldClosesAt])).toEqual([
      ['CREATED', null, null],
      ['CHANGED', 'Network outage', new Date(`${day(7)}T23:59:59+01:00`).toISOString()],
    ]);
    refused(await api(w, 'DELETE', `/windows/${open.id as string}`, r.session, undefined, tag(await windowVersion(w, open.id as string))), 409, 'calendar.window.opened');
    const closed = ok(await api(w, 'POST', `/windows/${open.id as string}/close`, r.session, { reason: 'Ended early by Senate' }, tag(await windowVersion(w, open.id as string)))).body;
    expect(closed.state).toBe('CLOSED');
    refused(await api(w, 'POST', `/windows/${open.id as string}/close`, r.session, { reason: 'Again' }, tag(await windowVersion(w, open.id as string))), 409, 'calendar.window.not_open');
    // Upcoming: no step-up or reason; deleted, its history kept.
    const later = ok(await addWindow(w, r.session, session, { typeKey: 'examination', opensOn: day(30), closesOn: day(45) }), 201).body;
    ok(await api(w, 'PATCH', `/windows/${later.id as string}`, r0.session, { closesOn: day(46) }, tag(await windowVersion(w, later.id as string))));
    expect((await api(w, 'DELETE', `/windows/${later.id as string}`, r0.session, undefined, tag(await windowVersion(w, later.id as string)))).status).toBe(204);
    expect((await db(w).calendarWindowChange.findMany({ where: { windowId: later.id as string }, orderBy: { at: 'asc' }, select: { kind: true } })).map((c) => c.kind)).toEqual(['CREATED', 'CHANGED', 'DELETED']);
    // The database: an opened window isn't deleted, and the history isn't changed, by the app's role.
    await expect(asApp(w).calendarWindow.delete({ where: { id: open.id as string } })).rejects.toThrow(/a window that opened is kept/);
    await expect(asApp(w).calendarWindowChange.updateMany({ where: { windowId: open.id as string }, data: { reason: 'rewritten' } })).rejects.toThrow(/history is never changed|permission denied/);
    await expect(asApp(w).calendarWindowChange.deleteMany({ where: { windowId: open.id as string } })).rejects.toThrow(/history is never changed|permission denied/);
  });

  it('which window applies: the programme, then the nearest unit up the tree, then the window, saying what decided', async () => {
    const win = ok(await addWindow(w, r.session, session, { typeKey: 'hostel_application', opensOn: day(-3), closesOn: day(10) }), 201).body;
    const id = win.id as string;
    const set = async (body: Body) => ok(await api(w, 'POST', `/windows/${id}/overrides`, r.session, body, tag(await windowVersion(w, id))));
    const applies = async () => ok(await api(w, 'GET', `/windows/${id}/applies?programmeId=${prog}`, lect.session)).body;
    expect((await applies()).decidedBy).toEqual({ kind: 'WINDOW' });
    await set({ unitId: w.units.sci, closesOn: day(12), opensOn: day(-3), reason: 'Faculty request' });
    expect((await applies()).decidedBy).toMatchObject({ kind: 'UNIT', unit: { id: w.units.sci }, stepsAboveOwner: 1 });
    await set({ unitId: w.units.csc, closesOn: day(13), opensOn: day(-3), reason: 'Department request' });
    await set({ unitId: w.units.phy, closesOn: day(20), opensOn: day(-3), reason: 'Physics' });
    const byDepartment = await applies();
    expect(byDepartment.decidedBy).toMatchObject({ kind: 'UNIT', unit: { id: w.units.csc }, stepsAboveOwner: 0 });
    expect(byDepartment.closesAt).toBe(new Date(`${day(13)}T23:59:59+01:00`).toISOString());
    await set({ programmeId: prog, closesOn: day(15), opensOn: day(-3), reason: 'Programme accreditation visit' });
    const byProgramme = await applies();
    expect(byProgramme.decidedBy.kind).toBe('PROGRAMME');
    expect((byProgramme.passedOver as { why: string }[]).map((p) => p.why).sort()).toEqual(['NOT_ABOVE_PROGRAMME', 'PROGRAMME_DECIDED', 'PROGRAMME_DECIDED']);
    // A viewer sees the overrides, not their reasons or the history; the Registry sees both.
    const seen = ok(await api(w, 'GET', `/windows/${id}`, lect.session)).body;
    expect([seen.canManage, seen.changes, (seen.overrideList as { reason: unknown }[]).every((o) => o.reason === null)]).toEqual([false, null, true]);
    expect((ok(await api(w, 'GET', `/windows/${id}`, r.session)).body.overrideList as { reason: string }[]).map((o) => o.reason)).toContain('Programme accreditation visit');
    // Removing one, after the window opened: step-up and a reason.
    const programmeOverride = (await db(w).calendarWindowOverride.findFirstOrThrow({ where: { windowId: id, programmeId: prog }, select: { id: true } })).id;
    refused(await api(w, 'POST', `/overrides/${programmeOverride}/remove`, r.session, {}, tag(await windowVersion(w, id))), 422, 'calendar.window.reason_needed');
    refused(await api(w, 'POST', `/overrides/${programmeOverride}/remove`, r0.session, { reason: 'Visit moved' }, tag(await windowVersion(w, id))), 428, 'auth.step_up_required');
    ok(await api(w, 'POST', `/overrides/${programmeOverride}/remove`, r.session, { reason: 'Visit moved' }, tag(await windowVersion(w, id))));
    expect((await applies()).decidedBy).toMatchObject({ kind: 'UNIT', unit: { id: w.units.csc } });
    // The programme's windows this session, each with what decided it.
    const all = ok(await api(w, 'GET', `/applies?programmeId=${prog}`, lect.session)).body;
    expect(all.session.id).toBe(session);
    expect((all.data as { window: { id: string }; decidedBy: { kind: string } }[]).find((x) => x.window.id === id)?.decidedBy.kind).toBe('UNIT');
    refused(await api(w, 'GET', `/windows/${id}/applies?programmeId=${randomUUID()}`, lect.session), 404, 'calendar.programme_not_found');
    refused(await api(w, 'POST', `/windows/${id}/overrides`, r.session, { unitId: randomUUID(), opensOn: day(-3), closesOn: day(5), reason: 'X' }, tag(await windowVersion(w, id))), 404, 'calendar.unit_not_found');
  });

  it('another institution sees none of it, and the overview is its own', async () => {
    const win = (await db(w).calendarWindow.findFirstOrThrow({ select: { id: true } })).id;
    refused(await api(w, 'GET', `/sessions/${session}`, otherRegistrar.session), 401, 'auth.unauthenticated');
    refused(await api(other, 'GET', `/sessions/${session}`, otherRegistrar.session), 404, 'resource.not_found');
    refused(await api(other, 'GET', `/windows/${win}`, otherRegistrar.session), 404, 'resource.not_found');
    refused(await api(other, 'PATCH', `/windows/${win}`, otherRegistrar.session, { closesOn: day(30), reason: 'X' }, tag(0)), 404, 'resource.not_found');
    refused(await api(other, 'GET', `/applies?programmeId=${prog}`, otherRegistrar.session), 404, 'calendar.programme_not_found');
    expect(ok(await api(other, 'GET', '', otherRegistrar.session)).body.session).toBeNull();
    const mine = ok(await api(w, 'GET', '', lect.session)).body;
    expect(mine.session.id).toBe(session);
    expect((mine.openNow as { typeKey: string }[]).map((x) => x.typeKey)).toContain('course_registration');
  });
});

describe('"current" is the active session (Q5)', () => {
  it('a programme’s current curriculum follows the active session, and the guess only without one', async () => {
    const i = await institution('university');
    await enableProduct(i, 'academics');
    const r = await person(i, 'REGISTRAR');
    const prog = await programme(i, i.units.csc);
    const hod = await person(i, 'HOD', i.units.csc);
    const make = async (cohort: string, label: string) => {
      const id = ok(await call(i.host, 'POST', '/api/v1/curricula', { cookie: hod.session, headers: key(), body: { programmeId: prog, cohort, label } }), 201).body.id as string;
      for (const [status, extra] of [
        ['IN_REVIEW', { submittedAt: new Date() }],
        ['APPROVED', {}],
        ['PUBLISHED', { publishedAt: new Date() }],
      ] as const)
        await db(i).curriculumVersion.update({ where: { id }, data: { status, ...extra } });
      return id;
    };
    const guessed = await make(sessionNow().name, 'NOW');
    const future = await make('2070/2071', 'FUTURE');
    const current = async () => ((await call(i.host, 'GET', `/api/v1/curricula?programmeId=${prog}`, { cookie: r.session })).body.data as { id: string; current: boolean }[]).find((v) => v.current)?.id;
    expect(await current()).toBe(guessed);
    const s = await makeSession(i, r.session, { name: '2070/2071', startDay: '2070-09-01', endDay: '2071-08-31' });
    ok(await addPeriod(i, r.session, s.id, { typeKey: 'semester', number: 1, name: 'First', startDay: '2070-09-01', endDay: '2071-01-31' }), 201);
    await schedule(i, r.session, s.id);
    ok(await activate(i, r.session, s.id));
    expect(await current()).toBe(future);
  });
});

function randomUUID(): string {
  return `${randomBytes(4).toString('hex')}-${randomBytes(2).toString('hex')}-4${randomBytes(2).toString('hex').slice(1)}-a${randomBytes(2).toString('hex').slice(1)}-${randomBytes(6).toString('hex')}`;
}
