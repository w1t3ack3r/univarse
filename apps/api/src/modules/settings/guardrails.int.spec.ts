/**
 * Spec 0050 Q20 (acceptance 5): what an IT Admin cannot do, one block for each "cannot" of docs/01 §5.4. They hold every
 * permission their role has, with a second step and a fresh step-up, so only the guardrail itself is in the way. Each is
 * tried through the API and, where the database holds part of it, as the API's own database roles: what an attacker with
 * the API's process or its connection would have.
 * On an institution of its own (as the route sweep's), with a second one as the other institution. Every database attempt
 * is rolled back, whatever the database says. Prereqs: Valkey and Vault.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { EVERY_ROLE_PERMISSIONS, SESSION_BASELINE, SYSTEM_ROLE_PERMISSIONS } from '@univarse/contracts';
import { createPlatformClient, forTenant, withTenantTx, type PlatformClient } from '@univarse/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPlatformApp } from '../../platform/platform-app.js';
import { hashPassword } from '../identity/password.js';
import { createHarness, PASSWORD, type Harness, type InjectResult } from '../../testing/int-harness.js';
import { enrolTestTotp, resetReplayGuard, totpCode } from '../../testing/mfa-helpers.js';
import { platformTestConfig } from '../../testing/platform-env.js';
import { makeSweepInstitution, removeSweepInstitutions, type SweepInstitution } from '../../testing/sweep-institution.js';
import { EXCLUDED_TABLES, EXPORTED_TABLES } from '../exports/export-catalogue.js';
import { base32Encode } from '../identity/totp.js';
import { sha256 } from '../identity/tokens.js';

const doc = JSON.parse(readFileSync(new URL('../../../../../packages/api-client/openapi.json', import.meta.url), 'utf8')) as { paths: Record<string, Record<string, unknown>> };

let h: Harness;
let i: SweepInstitution;
let other: SweepInstitution;
let console_: NestFastifyApplication;
let migrator: PlatformClient;
/** The other institution's person, and someone in the admin's own. */
let stranger: Person;
let colleague: Person & { secret: Buffer };
let admin: { id: string; username: string; cookie: string; secret: Buffer };

interface Person {
  id: string;
  username: string;
  email: string;
  staffId: string;
}
/** A member of staff with an account that can sign in. Goes with its institution. */
async function staff(at: SweepInstitution): Promise<Person> {
  const db = forTenant(h.shard, at.id);
  const username = `GR-${randomUUID().slice(0, 8).toUpperCase()}`;
  const email = `${username.toLowerCase()}@test.local`;
  const u = await db.userAccount.create({ data: { tenantId: at.id, username, email, displayName: 'Guardrail Person', status: 'ACTIVE', passwordHash: await hashPassword(PASSWORD) }, select: { id: true } });
  const statusId = (await db.employmentStatus.findFirstOrThrow({ where: { key: 'active' }, select: { id: true } })).id;
  const p = await db.staffProfile.create({ data: { tenantId: at.id, userId: u.id, staffNumber: username, surname: 'Person', firstName: 'Guardrail', statusId }, select: { id: true } });
  return { id: u.id, username, email, staffId: p.id };
}

const cookieOf = (res: InjectResult, name: string) => [res.headers['set-cookie']].flat().map((c) => String(c).split(';')[0]!).find((c) => c.startsWith(`${name}=`))!;
const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown, headers: Record<string, string> = {}) =>
  h.call(method, i.host, url, { cookie: admin.cookie, headers, ...(body === undefined ? {} : { body }) });

async function makeAdmin(): Promise<typeof admin> {
  const u = await h.makeUser('demo', { role: 'INSTITUTION_ADMIN' });
  const secret = await enrolTestTotp(h.shard, i.id, u.id);
  const challenge = cookieOf(await h.login(i.host, u.username), '__Host-uv_mfa');
  const verified = cookieOf(await h.call('POST', i.host, '/api/v1/auth/mfa/verify', { cookie: challenge, body: { code: totpCode(secret) } }), '__Host-uv_sid');
  await resetReplayGuard(h.shard, i.id, u.id);
  const up = await h.call('POST', i.host, '/api/v1/auth/step-up', { cookie: verified, body: { password: PASSWORD, code: totpCode(secret) } });
  expect(up.statusCode).toBe(200);
  return { ...u, secret, cookie: cookieOf(up, '__Host-uv_sid') };
}
class Undo extends Error {}
/** What the database says to `sql`, run as the institution API's own role inside its tenant. Always rolled back. */
const attempt = async (...sql: string[]): Promise<string> => {
  let rows = 0;
  return withTenantTx(h.shard, i.id, async (tx) => {
    for (const one of sql) rows = await tx.$executeRawUnsafe(one);
    throw new Undo();
  }).catch((e: unknown) => (e instanceof Undo ? `it went through (${String(rows)} rows)` : String(e)));
};
/** The same on the platform database, as the role the institution side has there. */
const attemptPlatform = async (sql: string): Promise<string> => {
  let rows = 0;
  return h.platform
    .$transaction(async (tx) => {
      rows = await tx.$executeRawUnsafe(sql);
      throw new Undo();
    })
    .catch((e: unknown) => (e instanceof Undo ? `it went through (${String(rows)} rows)` : String(e)));
};

beforeAll(async () => {
  await removeSweepInstitutions();
  i = await makeSweepInstitution();
  other = await makeSweepInstitution();
  h = await createHarness({ demoId: i.id });
  migrator = createPlatformClient(process.env.PLATFORM_MIGRATOR_URL!);
  console_ = await createPlatformApp(platformTestConfig({ CONSOLE_ALLOWLIST: '127.0.0.0/8' }), {});
  stranger = await staff(other);
  const c = await staff(i);
  colleague = { ...c, secret: await enrolTestTotp(h.shard, i.id, c.id) };
}, 90_000);
beforeEach(async () => {
  // A step-up lasts 5 minutes, and a case may end the admin's session: a fresh one each time.
  admin = await makeAdmin();
});
afterAll(async () => {
  await console_.close();
  await migrator.$disconnect();
  await h.close();
  await removeSweepInstitutions();
}, 60_000);

it('the IT Admin here holds every permission their role has, and can change what is theirs to change', async () => {
  const me = (await call('GET', '/api/v1/auth/me')).json() as { permissions: string[] };
  expect([...me.permissions].sort()).toEqual([...new Set([...(SYSTEM_ROLE_PERMISSIONS.INSTITUTION_ADMIN ?? []), ...EVERY_ROLE_PERMISSIONS])].sort());
  const now = await call('GET', '/api/v1/settings/imports.retentionDays');
  expect((await call('PUT', '/api/v1/settings/imports.retentionDays', { value: 14 }, { 'if-match': String(now.headers.etag) })).statusCode).toBe(200);
});

describe('read or export secrets', () => {
  it('no route answers with a password hash, an authenticator secret, or what a session or recovery code is stored as', async () => {
    const db = forTenant(h.shard, i.id);
    const code = sha256(randomUUID());
    await db.recoveryCode.create({ data: { tenantId: i.id, userId: colleague.id, codeHash: code } });
    const secrets: string[] = [];
    const bytes = (b: Uint8Array) => ['hex', 'base64', 'base64url'].map((e) => Buffer.from(b).toString(e as 'hex'));
    for (const u of await db.userAccount.findMany({ select: { passwordHash: true } })) if (u.passwordHash) secrets.push(u.passwordHash);
    for (const f of await db.mfaFactor.findMany({ select: { secretEnc: true } })) secrets.push(f.secretEnc);
    for (const s of await db.session.findMany({ select: { tokenHash: true } })) secrets.push(...bytes(s.tokenHash));
    for (const s of [colleague.secret, admin.secret]) secrets.push(base32Encode(s), ...bytes(s));
    secrets.push(...bytes(code));
    // Spec 0050 Q11: a payment provider's key, typed in through the API and stored encrypted.
    const typed = `sk_test_${randomUUID().replaceAll('-', '')}`;
    const connected = await call('PUT', '/api/v1/integrations/paystack', { publicValues: { publicKey: 'pk_test_guardrail1' }, secrets: { secretKey: typed } }, { 'if-match': '"v0"' });
    expect([connected.statusCode, connected.body.includes(typed)]).toEqual([200, false]);
    secrets.push(typed, ...(await db.integrationSecret.findMany({ select: { valueEnc: true } })).map((s) => s.valueEnc));
    expect(secrets.length).toBeGreaterThan(14);

    // Every GET there is, on the colleague and their staff record where it takes an id, so a route added later is tried too.
    const paths = Object.entries(doc.paths).filter(([, ops]) => 'get' in ops).map(([p]) => p);
    expect(paths.length).toBeGreaterThan(40);
    const answered = new Set<string>();
    for (const path of paths)
      for (const id of path.includes('{id}') ? [colleague.staffId, colleague.id] : ['']) {
        const res = await call('GET', path.replace('/settings/{key}', '/settings/security.sessionLimits').replace(/\{\w+\}/g, id));
        expect([path, secrets.filter((s) => res.body.includes(s))]).toEqual([path, []]);
        if (res.statusCode === 200) answered.add(path);
      }
    expect([...answered]).toEqual(expect.arrayContaining(['/api/v1/users', '/api/v1/staff', '/api/v1/staff/{id}', '/api/v1/settings', '/api/v1/integrations', '/api/v1/auth/me']));
  });

  it('the institution’s export leaves them out', () => {
    const users = EXPORTED_TABLES.find((t) => t.table === 'user_account')!;
    const factors = EXPORTED_TABLES.find((t) => t.table === 'mfa_factor')!;
    expect([users.columns.includes('password_hash'), factors.columns.includes('secret_enc'), factors.decrypted ?? {}]).toEqual([false, false, {}]);
    expect(Object.keys(EXCLUDED_TABLES)).toEqual(expect.arrayContaining(['session', 'mfa_challenge', 'recovery_code', 'one_time_token', 'integration_secret']));
  });
});

describe('disable or edit the audit log', () => {
  const mine = () => forTenant(h.shard, i.id).auditEvent.findMany({ where: { actorId: admin.id }, orderBy: { seq: 'asc' } });

  it('what they change is recorded with their name, and no route changes or removes a record', async () => {
    const before = (await mine()).length;
    const now = await call('GET', '/api/v1/settings/imports.retentionDays');
    const value = (now.json() as { value: number }).value === 21 ? 22 : 21;
    expect((await call('PUT', '/api/v1/settings/imports.retentionDays', { value }, { 'if-match': String(now.headers.etag) })).statusCode).toBe(200);
    const after = await mine();
    expect([after.length - before, after.at(-1)?.action]).toEqual([1, 'settings.updated']);
    const writes = Object.entries(doc.paths).filter(([p, ops]) => /audit/i.test(p) && Object.keys(ops).some((m) => m !== 'get'));
    expect(writes).toEqual([]);
    for (const method of ['PUT', 'PATCH', 'DELETE', 'POST'] as const)
      for (const url of ['/api/v1/audit', '/api/v1/audit-events', `/api/v1/audit-events/${after.at(-1)!.id}`]) expect((await call(method, url, {})).statusCode).toBe(404);
    // Nor is there a setting that turns it off.
    expect(((await call('GET', '/api/v1/settings')).json() as { data: { key: string }[] }).data.map((s) => s.key).filter((k) => /audit|log/i.test(k))).toEqual([]);
  });

  it.each([
    ['edits one', `UPDATE audit_event SET action = 'x'`, /permission denied for table audit_event/],
    ['deletes one', `DELETE FROM audit_event`, /permission denied for table audit_event/],
    ['empties it', `TRUNCATE audit_event`, /permission denied for table audit_event/],
    ['drops its protection', `ALTER TABLE audit_event DISABLE ROW LEVEL SECURITY`, /must be owner of table audit_event/],
    ['grants itself the right first', [`GRANT UPDATE ON audit_event TO univarse_app`, `UPDATE audit_event SET action = 'x'`], /permission denied for table audit_event/],
    ['switches triggers off', `SET LOCAL session_replication_role = 'replica'`, /permission denied to set parameter/],
  ])('nor can the API’s own database role: %s', async (_what, sql, message) => {
    expect(await attempt(...[sql].flat())).toMatch(message);
  });
});

describe('weaken UniVarse’s security baseline', () => {
  it('no looser session limits, for anyone', async () => {
    const now = await call('GET', '/api/v1/settings/security.sessionLimits');
    for (const who of ['student', 'staff', 'privileged'] as const) {
      const value = { ...SESSION_BASELINE, [who]: { idleMinutes: SESSION_BASELINE[who].idleMinutes + 1, totalHours: SESSION_BASELINE[who].totalHours } };
      const res = await call('PUT', '/api/v1/settings/security.sessionLimits', { value }, { 'if-match': String(now.headers.etag) });
      expect([who, res.statusCode, res.json().code]).toEqual([who, 422, 'settings.invalid_value']);
    }
    expect((await call('GET', '/api/v1/settings/security.sessionLimits')).headers.etag).toBe(now.headers.etag);
  });

  it('no setting drops the second step, and a privileged person without one can do nothing but set it up', async () => {
    const keys = ((await call('GET', '/api/v1/settings')).json() as { data: { key: string }[] }).data.map((s) => s.key);
    expect(keys.filter((k) => /mfa|totp|factor/i.test(k))).toEqual([]);
    for (const key of ['security.mfaRequired', 'security.mfa']) expect((await call('PUT', `/api/v1/settings/${key}`, { value: false }, { 'if-match': '"v0"' })).statusCode).toBe(404);
    // A new administrator, before their second step.
    const u = await h.makeUser('demo', { role: 'INSTITUTION_ADMIN' });
    const before = cookieOf(await h.login(i.host, u.username), '__Host-uv_sid');
    // And this one, after turning their own off.
    await resetReplayGuard(h.shard, i.id, admin.id);
    const off = await call('POST', '/api/v1/auth/mfa/totp/disable', { password: PASSWORD, code: totpCode(admin.secret) });
    expect(off.statusCode).toBeLessThan(300);
    for (const cookie of [before, cookieOf(off, '__Host-uv_sid')])
      for (const url of ['/api/v1/settings', '/api/v1/users', '/api/v1/admin/products']) {
        const res = await h.call('GET', i.host, url, { cookie });
        expect([url, res.statusCode, res.json().code]).toEqual([url, 403, 'auth.mfa_enrolment_required']);
      }
  });
});

describe('raise their own plan or storage', () => {
  const plan = async () => ({
    products: await migrator.tenantProduct.findMany({ where: { tenantId: i.id }, orderBy: { product: 'asc' }, select: { product: true, entitled: true } }),
    limit: (await migrator.tenant.findUniqueOrThrow({ where: { id: i.id }, select: { storageLimitBytes: true } })).storageLimitBytes,
  });

  it('a product outside the plan can’t be switched on, and the storage limit has no route or setting', async () => {
    await migrator.tenantProduct.upsert({ where: { tenantId_product: { tenantId: i.id, product: 'reporting' } }, create: { tenantId: i.id, product: 'reporting', entitled: false, enabled: false }, update: { entitled: false, enabled: false } });
    const before = await plan();
    const on = await call('PUT', '/api/v1/admin/products/reporting', { enabled: true });
    expect([on.statusCode, on.json().code]).toEqual([409, 'product.not_entitled']);
    expect((await call('PUT', '/api/v1/admin/products/reporting', { enabled: true, entitled: true })).statusCode).toBe(400);
    expect((await call('PUT', '/api/v1/settings/files.storageQuotaBytes', { value: 1024 ** 4 }, { 'if-match': '"v0"' })).statusCode).toBe(404);
    for (const method of ['PUT', 'POST', 'PATCH', 'DELETE'] as const) expect((await call(method, '/api/v1/storage', { limitGb: 50, limitBytes: 1024 ** 4 })).statusCode).toBe(404);
    expect(await plan()).toEqual(before);
  });

  it.each([
    ['raises the storage limit', () => `UPDATE tenant SET storage_limit_bytes = 1099511627776 WHERE id = '${i.id}'`],
    ['grants a product', () => `UPDATE tenant_product SET entitled = true WHERE tenant_id = '${i.id}'`],
    ['removes a product’s row, to add it again as granted', () => `DELETE FROM tenant_product WHERE tenant_id = '${i.id}'`],
  ])('nor can the API’s own database role: %s', async (_what, sql) => {
    const before = await plan();
    expect(await attemptPlatform(sql())).toMatch(/permission denied for table (tenant|tenant_product)/);
    expect(await plan()).toEqual(before);
  });
});

describe('reach another institution, or UniVarse’s staff', () => {
  it('their session works nowhere else, and another institution’s people aren’t found from theirs', async () => {
    for (const url of ['/api/v1/auth/me', '/api/v1/users', '/api/v1/settings']) expect((await h.call('GET', other.host, url, { cookie: admin.cookie })).statusCode).toBe(401);
    expect((await call('GET', `/api/v1/staff/${colleague.staffId}`)).statusCode).toBe(200);
    expect((await call('GET', `/api/v1/staff/${stranger.staffId}`)).statusCode).toBe(404);
    expect((await call('GET', '/api/v1/users')).body).not.toContain(stranger.username);
    const correct = (id: string) => call('POST', `/api/v1/users/${id}/email`, { email: `moved-${randomUUID().slice(0, 8)}@test.local`, oldAddressWrong: false });
    expect((await correct(stranger.id)).statusCode).toBe(404);
    expect((await correct(colleague.id)).statusCode).toBe(202);
    expect(await forTenant(h.shard, other.id).userAccount.findUniqueOrThrow({ where: { id: stranger.id }, select: { email: true } })).toEqual({ email: stranger.email });
  });

  it('its colour, logo and letterhead are out of reach, through the API and the database', async () => {
    const brand = () => migrator.tenantBranding.findUnique({ where: { tenantId: other.id }, select: { primaryColor: true, logoSha256: true, updatedAt: true } });
    const before = await brand();
    for (const [method, url, body] of [
      ['PUT', '/api/v1/branding/colour', { primaryColor: '#0B3D91' }],
      ['DELETE', '/api/v1/branding/logo', undefined],
      ['GET', '/api/v1/letterhead', undefined],
    ] as const)
      expect([url, (await h.call(method, other.host, url, { cookie: admin.cookie, ...(body ? { body } : {}) })).statusCode]).toEqual([url, 401]);
    expect((await call('PUT', '/api/v1/branding/colour', { primaryColor: '#0B3D91' })).statusCode).toBe(200); // their own
    expect(await brand()).toEqual(before);
    expect(await attempt(`INSERT INTO letterhead_version (tenant_id, address, phones, updated_by_id, updated_at) VALUES ('${other.id}', '{x}', '{}', '${admin.id}', now())`)).toMatch(/row-level security/);
    // Nor can a published letterhead of their own be rewritten or removed.
    const set = `INSERT INTO letterhead_version (tenant_id, status, number, address, phones, registered_name, template, updated_by_id, published_by_id, published_at, updated_at) VALUES ('${i.id}', 'PUBLISHED', 1, '{x}', '{}', 'x', 1, '${admin.id}', '${admin.id}', now(), now())`;
    expect(await attempt(set)).toBe('it went through (1 rows)');
    expect(await attempt(set, `UPDATE letterhead_version SET motto = 'y'`)).toMatch(/never changes/);
    expect(await attempt(set, `DELETE FROM letterhead_version`)).toMatch(/permission denied/);
  });

  it('nor through the database as this institution: its rows are neither read, changed nor added', async () => {
    const seen = await withTenantTx(h.shard, i.id, async (tx) => ({
      all: await tx.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM user_account WHERE tenant_id = '${other.id}'`),
      one: await tx.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM user_account WHERE id = '${stranger.id}'`),
      own: (await tx.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM user_account WHERE id = '${colleague.id}'`)).length,
      changed: await tx.$executeRawUnsafe(`UPDATE user_account SET display_name = 'Taken' WHERE id = '${stranger.id}'`),
      removed: await tx.$executeRawUnsafe(`DELETE FROM setting WHERE tenant_id = '${other.id}'`),
    }));
    expect(seen).toEqual({ all: [], one: [], own: 1, changed: 0, removed: 0 });
    expect(await attempt(`INSERT INTO setting (id, tenant_id, key, value, version, scope_key, updated_at) VALUES (gen_random_uuid(), '${other.id}', 'x.y', '1', 1, 'INSTITUTION', now())`)).toMatch(/row-level security/);
  });

  it('UniVarse’s console isn’t on their address, doesn’t know their session, and its accounts are closed to the API’s database role', async () => {
    const consolePaths = ['/api/platform/v1/tenants', `/api/platform/v1/tenants/${i.id}`, `/api/platform/v1/tenants/${i.id}/storage`, '/api/platform/v1/staff', '/api/platform/v1/me'];
    for (const url of consolePaths) expect([url, (await call('GET', url)).statusCode]).toEqual([url, 404]);
    const inject = (cookie: string) =>
      console_.getHttpAdapter().getInstance().inject({ method: 'GET', url: '/api/platform/v1/tenants', remoteAddress: '127.0.0.1', headers: { host: 'console.univarse.localhost', cookie } });
    for (const cookie of [admin.cookie, admin.cookie.replace('__Host-uv_sid', '__Host-uv_console_sid')]) {
      const res = await inject(cookie);
      expect(res.statusCode, res.body).toBe(401);
    }
    for (const table of ['platform_user', 'platform_session', 'platform_mfa_factor']) {
      expect(await attemptPlatform(`SELECT 1 FROM ${table}`)).toMatch(new RegExp(`permission denied for table ${table}`));
      expect(await attemptPlatform(`DELETE FROM ${table}`)).toMatch(new RegExp(`permission denied for table ${table}`));
    }
  });
});
