/**
 * Spec 0050 PR C, acceptance 13: the setup checklist, for an empty institution, a half-set one and a complete one, with
 * Academics off and on. On institutions made for the run.
 */
import { randomBytes } from 'node:crypto';
import { calendarDay, createPlatformClient, type PlatformClient } from '@univarse/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { app, call, daysAgo, daysAhead, db, enableProduct, institution, key, ok, person, refused, staff, startCatalogueTests, stopCatalogueTests, today, unit, type Inst } from '../../testing/catalogue-harness.js';
import { ProductService } from '../products/product.service.js';
import { CalendarSetup } from '../calendar/setup-check.js';

type Line = { item: string; state: string; have: number | null; need: number | null };
let a: Inst;
let b: Inst;
let platform: PlatformClient;

const setup = async (i = a, cookie = i.admin) => ok(await call(i.host, 'GET', '/api/v1/setup', { cookie })).body as { data: Line[]; complete: boolean };
const short = async (i = a) => Object.fromEntries((await setup(i)).data.map((l) => [l.item, `${l.state} ${String(l.have)}/${String(l.need)}`]));
const left = async (i = a) => (await setup(i)).data.filter((l) => l.state !== 'DONE').map((l) => l.item);
const office = async (i: Inst) => (await db(i).office.findFirstOrThrow({ where: { key: 'department_head' }, select: { id: true } })).id;
/** In office from a day to a day, written as the tables' owner: the appointments' own rules are spec 0044's. */
const head = async (i: Inst, unitId: string, over: object = {}) =>
  db(i).appointment.create({ data: { tenantId: i.id, officeId: await office(i), staffId: (await staff(i, unitId)).id, unitId, startsOn: calendarDay(daysAgo(10)), reason: 'Appointed', ...over }, select: { id: true } });

beforeAll(async () => {
  await startCatalogueTests('cur-setup-');
  platform = createPlatformClient(process.env.PLATFORM_MIGRATOR_URL!);
  [a, b] = [await institution('university'), await institution('university')];
}, 120_000);
afterAll(async () => {
  await platform.$disconnect();
  await stopCatalogueTests();
}, 60_000);

describe('the setup checklist (acceptance 13)', () => {
  it('an empty institution: only its root unit, which doesn’t count; everything is left to do', async () => {
    await db(b).orgUnit.updateMany({ where: { parentId: { not: null } }, data: { state: 'INACTIVE' } });
    expect(await short(b)).toEqual({
      structure: 'TO_DO 0/1',
      staff: 'TO_DO 0/1',
      heads: 'TO_DO 0/0',
      programmes: 'TO_DO 0/1',
      session: 'TO_DO 0/1',
      windows: 'TO_DO 0/1',
      colour: 'TO_DO 0/1',
      logo: 'TO_DO 0/1',
      letterhead: 'TO_DO 0/1',
      reply_to: 'TO_DO 0/1',
    });
    expect((await setup(b)).complete).toBe(false);
  });

  it('heads: only appointments in office today count, acting ones too, each unit once', async () => {
    expect((await short()).heads).toBe('TO_DO 0/3');
    await head(a, a.units.csc!);
    await head(a, a.units.phy!, { startsOn: calendarDay(daysAhead(5)) });
    await head(a, a.units.phy!, { endsOn: calendarDay(daysAgo(1)) });
    await head(a, a.units.phy!, { endedAt: new Date() });
    await head(a, a.units.phy!, { cancelledAt: new Date() });
    expect((await short()).heads).toBe('TO_DO 1/3');
    await head(a, a.units.phy!, { acting: true, endsOn: calendarDay(today()) }); // its last day is today
    await head(a, a.units.csc!, { acting: true });
    expect(await short()).toMatchObject({ structure: 'DONE 6/1', heads: 'TO_DO 2/3' });
    expect((await setup()).data.find((l) => l.item === 'staff')?.state).toBe('DONE');
  });

  it('programmes, and curricula only while Academics is on', async () => {
    const add = async () => {
      const id = ok(await call(a.host, 'POST', '/api/v1/programmes', { cookie: a.admin, headers: key(), body: { name: `P ${randomBytes(3).toString('hex')}`, code: `P${randomBytes(2).toString('hex').toUpperCase()}`, qualificationId: a.qualifications.get('bsc'), studyMode: 'FULL_TIME', ownerId: a.units.csc, normalSemesters: 8 } }), 201).body.id as string;
      await db(a).programme.update({ where: { id }, data: { status: 'ACTIVE' } });
      return id;
    };
    const publish = async (programmeId: string, cohort = '2025/2026') => {
      const v = await db(a).curriculumVersion.create({ data: { tenantId: a.id, programmeId, label: `R${randomBytes(2).toString('hex')}`, cohort, createdById: a.adminId }, select: { id: true } });
      for (const data of [{ status: 'IN_REVIEW' as const, submittedAt: new Date() }, { status: 'APPROVED' as const }, { status: 'PUBLISHED' as const, publishedAt: new Date() }]) await db(a).curriculumVersion.update({ where: { id: v.id }, data });
    };
    const [one, two] = [await add(), await add()];
    expect(await short()).toMatchObject({ programmes: 'DONE 2/1' });
    expect(await short()).not.toHaveProperty('curricula');
    await enableProduct(a, 'academics');
    // The switch above was made in the database, so this instance hears of it as it would from the relay.
    vi.spyOn(app.get(ProductService), 'active').mockResolvedValue(new Set(['core', 'academics']));
    expect((await short()).curricula).toBe('TO_DO 0/2');
    await publish(one);
    await publish(one, '2024/2025'); // a second version of the same programme isn't a second programme
    expect((await short()).curricula).toBe('TO_DO 1/2');
    await publish(two);
    expect((await short()).curricula).toBe('DONE 2/2');
  });

  it('the calendar: an active session, then a window in it', async () => {
    const first = Number(today().slice(0, 4)) - (Number(today().slice(5, 7)) >= 9 ? 0 : 1);
    const session = { tenantId: a.id, startDay: calendarDay(`${String(first)}-09-01`), endDay: calendarDay(`${String(first + 1)}-08-31`), createdById: a.adminId };
    const { id } = await db(a).academicSession.create({ data: { ...session, name: `${String(first)}/${String(first + 1)}`, status: 'DRAFT' }, select: { id: true } });
    await db(a).calendarWindow.create({ data: { tenantId: a.id, sessionId: id, typeKey: 'course_registration', opensAt: new Date(`${String(first)}-10-01T00:00:00Z`), closesAt: new Date(`${String(first)}-11-01T00:00:00Z`), createdById: a.adminId } });
    expect(await short()).toMatchObject({ session: 'TO_DO 0/1', windows: 'TO_DO 0/1' }); // a draft session's window doesn't count
    await db(a).academicSession.update({ where: { id }, data: { status: 'SCHEDULED', scheduledAt: new Date() } });
    await db(a).academicSession.update({ where: { id }, data: { status: 'ACTIVE', activatedAt: new Date(), activatedById: a.adminId } });
    expect(await short()).toMatchObject({ session: 'DONE 1/1', windows: 'DONE 1/1' });
  });

  it('a check that fails says so; the rest still show, and it never counts as done', async () => {
    vi.spyOn(app.get(CalendarSetup), 'count').mockRejectedValueOnce(new Error('no calendar'));
    const { data, complete } = await setup();
    expect(data.filter((l) => l.state === 'UNKNOWN')).toEqual([
      { item: 'session', state: 'UNKNOWN', have: null, need: null },
      { item: 'windows', state: 'UNKNOWN', have: null, need: null },
    ]);
    expect([data.find((l) => l.item === 'programmes')?.state, complete]).toEqual(['DONE', false]);
  });

  it('the branding, a published letterhead and a confirmed reply address finish it; nobody ticks anything', async () => {
    expect(await left()).toEqual(['heads', 'colour', 'logo', 'letterhead', 'reply_to']);
    await head(a, a.units.eng!);
    ok(await call(a.host, 'PUT', '/api/v1/branding/colour', { cookie: a.admin, body: { primaryColor: '#0B3D91' } }));
    // A 1 × 1 PNG.
    ok(await call(a.host, 'PUT', '/api/v1/branding/logo', { cookie: a.admin, body: { base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' } }));
    const draft = ok(await call(a.host, 'PUT', '/api/v1/letterhead/draft', { cookie: a.admin, headers: { 'if-match': '"v0"' }, body: { motto: null, address: ['Ibadan'], phones: [], email: null, website: null } }));
    await db(a).messagingIdentity.create({ data: { tenantId: a.id, pendingReplyTo: 'a@b.test', pendingCodeHash: new Uint8Array(32), pendingExpiresAt: new Date(), pendingAttempts: 0, updatedById: a.adminId } });
    expect(await left()).toEqual(['letterhead', 'reply_to']); // a draft, and an address nobody has confirmed, don't count
    ok(await call(a.host, 'POST', '/api/v1/letterhead/publish', { cookie: a.admin, headers: { 'if-match': '"v1"' }, body: { fingerprint: draft.body.fingerprint as string } }));
    await db(a).messagingIdentity.updateMany({ data: { replyTo: 'a@b.test', replyToConfirmedAt: new Date() } });
    expect(await setup()).toMatchObject({ complete: true });
    // Another unit, and it's no longer complete.
    await unit(a, a.units.arts!, 'department', 'History', 'HIS');
    expect(await setup()).toMatchObject({ complete: false });
    expect(await left()).toEqual(['heads']);
    expect((await short(b)).programmes).toBe('TO_DO 0/1'); // none of it is B's
  });

  it('an institution that has retired the office has no heads to appoint', async () => {
    await db(b).office.updateMany({ where: { key: 'department_head' }, data: { status: 'ARCHIVED' } });
    expect(await short(b)).not.toHaveProperty('heads');
  });

  it('is for those who see Settings', async () => {
    const [registrar, management] = [await person(a, 'REGISTRAR', undefined, false), await person(a, 'MANAGEMENT_VIEWER')];
    expect((await setup(a, registrar.session)).data).toHaveLength(11);
    refused(await call(a.host, 'GET', '/api/v1/setup', { cookie: management.session }), 403, 'auth.forbidden');
    refused(await call(a.host, 'GET', '/api/v1/setup'), 401, 'auth.unauthenticated');
    refused(await call(b.host, 'GET', '/api/v1/setup', { cookie: registrar.session }), 401, 'auth.unauthenticated');
  });
});
