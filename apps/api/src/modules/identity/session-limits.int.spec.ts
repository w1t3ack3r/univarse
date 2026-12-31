/**
 * Spec 0050 Q5 (acceptance 2): an institution's session limits, for new sessions and for running ones at their next use.
 * On an institution of its own (as the route sweep's), so nobody else's sessions change. Prereqs: Valkey and Vault.
 */
import { SESSION_BASELINE, type SessionLimits } from '@univarse/contracts';
import { forTenant } from '@univarse/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, PASSWORD, type Harness, type InjectResult } from '../../testing/int-harness.js';
import { enrolTestTotp, resetReplayGuard, totpCode } from '../../testing/mfa-helpers.js';
import { makeSweepInstitution, removeSweepInstitutions, type SweepInstitution } from '../../testing/sweep-institution.js';
import { cacheKey, SettingsCache } from '../settings/settings-cache.js';
import { sha256 } from './tokens.js';

const KEY = 'security.sessionLimits';
const URL = `/api/v1/settings/${KEY}`;
const MIN = 60_000;
const HOUR = 60 * MIN;
/** Clock differences between the app, which sets the expiries, and this test, which reads them. */
const SLACK = 30_000;

let h: Harness;
let i: SweepInstitution;
let admin: string;

const cookieOf = (res: InjectResult, name: string) =>
  [res.headers['set-cookie']].flat().map((c) => String(c).split(';')[0]!).find((c) => c.startsWith(`${name}=`))!;
const maxAge = (res: InjectResult) => Number(/__Host-uv_sid=[^,]*?Max-Age=(\d+)/.exec([res.headers['set-cookie']].flat().join(','))?.[1]);
const db = () => forTenant(h.shard, i.id);
const rowOf = (cookie: string) =>
  db().session.findUniqueOrThrow({ where: { tenantId_tokenHash: { tenantId: i.id, tokenHash: sha256(cookie.split('=')[1]!) } } });
const me = (cookie: string) => h.call('GET', i.host, '/api/v1/auth/me', { cookie });

/** Signed in with a second step where the role needs one. */
async function signIn(role: string): Promise<{ cookie: string; maxAgeSec: number; id: string }> {
  const u = await h.makeUser('demo', { role });
  if (role !== 'INSTITUTION_ADMIN') {
    const res = await h.login(i.host, u.username);
    expect(res.statusCode).toBe(200);
    return { cookie: cookieOf(res, '__Host-uv_sid'), maxAgeSec: maxAge(res), id: u.id };
  }
  const secret = await enrolTestTotp(h.shard, i.id, u.id);
  const challenge = cookieOf(await h.login(i.host, u.username), '__Host-uv_mfa');
  const res = await h.call('POST', i.host, '/api/v1/auth/mfa/verify', { cookie: challenge, body: { code: totpCode(secret) } });
  expect(res.statusCode).toBe(200);
  await resetReplayGuard(h.shard, i.id, u.id);
  const up = await h.call('POST', i.host, '/api/v1/auth/step-up', { cookie: cookieOf(res, '__Host-uv_sid'), body: { password: PASSWORD, code: totpCode(secret) } });
  expect(up.statusCode).toBe(200);
  return { cookie: cookieOf(up, '__Host-uv_sid'), maxAgeSec: maxAge(up), id: u.id };
}

async function put(value: unknown, cookie = admin): Promise<InjectResult> {
  const now = await h.call('GET', i.host, URL, { cookie });
  return h.call('PUT', i.host, URL, { cookie, body: { value }, headers: { 'if-match': String(now.headers.etag) } });
}
async function limits(change: { [K in keyof SessionLimits]?: Partial<SessionLimits[K]> }): Promise<void> {
  const value = {
    student: { ...SESSION_BASELINE.student, ...change.student },
    staff: { ...SESSION_BASELINE.staff, ...change.staff },
    privileged: { ...SESSION_BASELINE.privileged, ...change.privileged },
  };
  const res = await put(value);
  expect([res.statusCode, res.json().value]).toEqual([200, value]);
}

beforeAll(async () => {
  await removeSweepInstitutions();
  i = await makeSweepInstitution();
  h = await createHarness({ demoId: i.id });
}, 60_000);
beforeEach(async () => {
  // A fresh administrator each time: their step-up lasts 5 minutes, and a test may end their session.
  admin = (await signIn('INSTITUTION_ADMIN')).cookie;
  await limits({});
});
afterAll(async () => {
  await h.close();
  await removeSweepInstitutions();
}, 60_000);

describe('[acceptance 2] what may be set', () => {
  it('a looser value is refused for every kind of person and both limits, by the schema', async () => {
    for (const who of ['student', 'staff', 'privileged'] as const)
      for (const limit of ['idleMinutes', 'totalHours'] as const) {
        const value = { ...SESSION_BASELINE, [who]: { ...SESSION_BASELINE[who], [limit]: SESSION_BASELINE[who][limit] + 1 } };
        const res = await put(value);
        expect([who, limit, res.statusCode, res.json().code]).toEqual([who, limit, 422, 'settings.invalid_value']);
        expect(res.json().errors[0].path).toBe(`${who}.${limit}`);
      }
  });

  it('A4: one that would sign everyone out is refused too, and so is one with a part missing', async () => {
    for (const bad of [{ idleMinutes: 4, totalHours: 1 }, { idleMinutes: 5, totalHours: 0 }, { idleMinutes: 5.5, totalHours: 1 }, { idleMinutes: 5 }])
      expect((await put({ ...SESSION_BASELINE, staff: bad })).statusCode).toBe(422);
    await limits({ staff: { idleMinutes: 5, totalHours: 1 } });
  });

  it('a Registrar reads it and can’t change it', async () => {
    const u = await h.makeUser('demo', { role: 'REGISTRAR' });
    const secret = await enrolTestTotp(h.shard, i.id, u.id);
    const challenge = cookieOf(await h.login(i.host, u.username), '__Host-uv_mfa');
    const cookie = cookieOf(await h.call('POST', i.host, '/api/v1/auth/mfa/verify', { cookie: challenge, body: { code: totpCode(secret) } }), '__Host-uv_sid');
    const seen = await h.call('GET', i.host, URL, { cookie });
    expect([seen.statusCode, seen.json().canManage]).toEqual([200, false]);
    const res = await put(SESSION_BASELINE, cookie);
    expect([res.statusCode, res.json().code]).toEqual([403, 'auth.forbidden']);
  });
});

describe('[acceptance 2] a new session', () => {
  it.each([
    ['STUDENT', 'student', { idleMinutes: 20, totalHours: 3 }],
    ['LECTURER', 'staff', { idleMinutes: 10, totalHours: 2 }],
    ['INSTITUTION_ADMIN', 'privileged', { idleMinutes: 7, totalHours: 1 }],
  ] as const)('%s: lasts as long as its own row says, in the database and in the cookie', async (role, row, limit) => {
    const before = await signIn(role);
    expect(before.maxAgeSec).toBe(SESSION_BASELINE[row].totalHours * 3600);
    await limits({ [row]: limit });
    const s = await signIn(role);
    const stored = await rowOf(s.cookie);
    expect(s.maxAgeSec).toBe(limit.totalHours * 3600);
    expect(Math.abs(stored.absoluteExpiresAt.getTime() - Date.now() - limit.totalHours * HOUR)).toBeLessThan(SLACK);
    expect(Math.abs(stored.idleExpiresAt.getTime() - Date.now() - limit.idleMinutes * MIN)).toBeLessThan(SLACK);
  });
});

describe('[acceptance 2] a running session, at its next use', () => {
  const ago = (ms: number) => new Date(Date.now() - ms);

  it('unused for longer than a new idle limit: it ends, though its stored time is still to come', async () => {
    const s = await signIn('STUDENT');
    await db().session.updateMany({ where: { userId: s.id }, data: { lastSeenAt: ago(10 * MIN) } });
    expect((await rowOf(s.cookie)).idleExpiresAt.getTime()).toBeGreaterThan(Date.now() + 30 * MIN);
    await limits({ student: { idleMinutes: 5 } });
    expect((await me(s.cookie)).statusCode).toBe(401);
    expect(await rowOf(s.cookie)).toMatchObject({ revokeReason: 'session_limit', revokedAt: expect.any(Date) });
  });

  it('A5: and it stays ended when the limit is loosened again', async () => {
    const s = await signIn('STUDENT');
    await db().session.updateMany({ where: { userId: s.id }, data: { lastSeenAt: ago(10 * MIN) } });
    await limits({ student: { idleMinutes: 5 } });
    expect((await me(s.cookie)).statusCode).toBe(401);
    await limits({});
    expect((await me(s.cookie)).statusCode).toBe(401);
  });

  it('older than a new total limit: it ends, however recently it was used', async () => {
    const s = await signIn('LECTURER');
    await db().session.updateMany({ where: { userId: s.id }, data: { createdAt: ago(3 * HOUR) } });
    expect((await me(s.cookie)).statusCode).toBe(200);
    await limits({ staff: { totalHours: 2 } });
    expect((await me(s.cookie)).statusCode).toBe(401);
  });

  it('within the new limits: it goes on, and its next idle time is the new one, never past the new total', async () => {
    const s = await signIn('STUDENT');
    await limits({ student: { idleMinutes: 20, totalHours: 2 } });
    await db().session.updateMany({ where: { userId: s.id }, data: { lastSeenAt: ago(2 * MIN) } });
    expect((await me(s.cookie)).statusCode).toBe(200);
    expect(Math.abs((await rowOf(s.cookie)).idleExpiresAt.getTime() - Date.now() - 20 * MIN)).toBeLessThan(SLACK);
    await db().session.updateMany({ where: { userId: s.id }, data: { lastSeenAt: ago(2 * MIN), createdAt: ago(2 * HOUR - 6 * MIN) } });
    expect((await me(s.cookie)).statusCode).toBe(200);
    expect(Math.abs((await rowOf(s.cookie)).idleExpiresAt.getTime() - Date.now() - 6 * MIN)).toBeLessThan(SLACK);
  });

  it('A5: one begun under a stricter total isn’t lengthened by a looser one', async () => {
    await limits({ student: { totalHours: 1 } });
    const s = await signIn('STUDENT');
    await limits({});
    await db().session.updateMany({ where: { userId: s.id }, data: { absoluteExpiresAt: ago(1000) } });
    expect((await me(s.cookie)).statusCode).toBe(401);
  });

  it('only the people it’s about: a stricter limit for students ends no one else’s', async () => {
    const staff = await signIn('LECTURER');
    await db().session.updateMany({ where: { userId: staff.id }, data: { lastSeenAt: ago(10 * MIN) } });
    await limits({ student: { idleMinutes: 5, totalHours: 1 } });
    expect((await me(staff.cookie)).statusCode).toBe(200);
  });
});

describe('A6: a stored value that can’t be read as valid', () => {
  it('gives UniVarse’s own limits, so people can still sign in, and never anything looser', async () => {
    const where = { tenantId_key_scopeKey: { tenantId: i.id, key: KEY, scopeKey: 'INSTITUTION' } };
    const loose = { student: { idleMinutes: 10_000, totalHours: 900 }, staff: { idleMinutes: 10_000, totalHours: 900 }, privileged: { idleMinutes: 10_000, totalHours: 900 } };
    await db().setting.update({ where, data: { value: loose } });
    h.app.get(SettingsCache).evict(cacheKey(i.id, 'INSTITUTION', KEY));
    try {
      const s = await signIn('STUDENT');
      expect(s.maxAgeSec).toBe(SESSION_BASELINE.student.totalHours * 3600);
      expect((await me(s.cookie)).statusCode).toBe(200);
      await db().session.updateMany({ where: { userId: s.id }, data: { lastSeenAt: ago61() } });
      expect((await me(s.cookie)).statusCode).toBe(401);
    } finally {
      await db().setting.update({ where, data: { value: SESSION_BASELINE } });
    }
  });
  const ago61 = () => new Date(Date.now() - 61 * MIN);
});
