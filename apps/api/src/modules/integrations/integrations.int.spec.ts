/**
 * Spec 0050 PR B, acceptance 7 to 10: payment connections and how an institution's messages are signed, through the API,
 * the worker that sends the email, and the database's own rules. On two institutions made for the run, so nothing lands
 * in the development data. The secrets' leak test is integrations.leak.int.spec.ts.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { SYSTEM_ROLE_PERMISSIONS } from '@univarse/contracts';
import { destroyTenantKeys, FieldCrypto, keyProviderFrom, legacyKeyringFromEnv, rotateTenantKey, TenantKeyring } from '@univarse/crypto';
import { createPlatformClient, forTenant, withTenantTx, type PlatformClient, type TenantTx } from '@univarse/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../config/config.js';
import { codeIn, createHarness, PASSWORD, type Harness, type InjectResult } from '../../testing/int-harness.js';
import { enrolTestTotp, resetReplayGuard, testFieldCrypto, totpCode } from '../../testing/mfa-helpers.js';
import { makeSweepInstitution, removeSweepInstitutions, type SweepInstitution } from '../../testing/sweep-institution.js';
import { KeyMaintenance } from '../../shared/crypto/key-maintenance.js';
import { Outbox } from '../../shared/outbox/outbox.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { VALKEY } from '../../shared/infra/rate-limiter.js';
import type { Redis } from 'ioredis';
import { integrationSecretAad } from './secret-aad.js';

let h: Harness;
let A: SweepInstitution;
let B: SweepInstitution;
let migrator: PlatformClient;
let shardId = '';
interface Person {
  id: string;
  username: string;
  email: string | null;
  cookie: string;
  secret: Buffer;
}
let admin: Person;
let second: Person;
let registrar: Person;

const cookieOf = (res: InjectResult, name: string) => [res.headers['set-cookie']].flat().map((c) => String(c).split(';')[0]!).find((c) => c.startsWith(`${name}=`) && c.length > name.length + 1)!;
async function stepUp(p: Person): Promise<string> {
  await resetReplayGuard(h.shard, A.id, p.id);
  const up = await h.call('POST', A.host, '/api/v1/auth/step-up', { cookie: p.cookie, body: { password: PASSWORD, code: totpCode(p.secret) } });
  expect(up.statusCode).toBe(200);
  return cookieOf(up, '__Host-uv_sid');
}
async function person(role: string, up = true): Promise<Person> {
  const u = await h.makeUser('demo', { role });
  const secret = await enrolTestTotp(h.shard, A.id, u.id);
  const challenge = cookieOf(await h.login(A.host, u.username), '__Host-uv_mfa');
  const p: Person = { ...u, secret, cookie: cookieOf(await h.call('POST', A.host, '/api/v1/auth/mfa/verify', { cookie: challenge, body: { code: totpCode(secret) } }), '__Host-uv_sid') };
  if (up) p.cookie = await stepUp(p);
  return p;
}

const key = (prefix: string) => `${prefix}${randomBytes(16).toString('hex')}`;
const paystack = () => ({ publicValues: { publicKey: key('pk_test_') }, secrets: { secretKey: key('sk_test_') } });
const list = async (p = admin) => (await h.call('GET', A.host, '/api/v1/integrations', { cookie: p.cookie })).json() as { data: { provider: string; version: number; connected: boolean; publicValues: object; secrets: { field: string; setAt: string; setBy: { id: string } }[] }[]; canManage: boolean };
const one = async (provider: string) => (await list()).data.find((c) => c.provider === provider)!;
const put = async (provider: string, body: unknown, version?: number, p = admin) =>
  h.call('PUT', A.host, `/api/v1/integrations/${provider}`, { cookie: p.cookie, body, headers: { 'if-match': `"v${String(version ?? (await one(provider)).version)}"` } });
const remove = async (provider: string, version?: number, p = admin) =>
  h.call('POST', A.host, `/api/v1/integrations/${provider}/remove`, { cookie: p.cookie, headers: { 'if-match': `"v${String(version ?? (await one(provider)).version)}"` } });
const identity = async (p = admin) => (await h.call('GET', A.host, '/api/v1/messaging/identity', { cookie: p.cookie })).json() as { version: number; sms: object | null; emailName: string | null; replyTo: { address: string } | null; pendingReplyTo: { address: string } | null };
const setIdentity = async (body: object, version?: number, p = admin) =>
  h.call('PUT', A.host, '/api/v1/messaging/identity', { cookie: p.cookie, body, headers: { 'if-match': `"v${String(version ?? (await identity()).version)}"` } });
const confirm = (code: string, p = admin) => h.call('POST', A.host, '/api/v1/messaging/identity/reply-to/confirm', { cookie: p.cookie, body: { code } });
const db = (t: SweepInstitution = A) => forTenant(h.shard, t.id);
const audits = (action?: string) => db().auditEvent.findMany({ where: { entityType: { in: ['integration_connection', 'messaging_identity'] }, ...(action ? { action } : {}) }, orderBy: { seq: 'asc' } });
/** Whole audit rows as text (their sequence is a bigint). */
const text = (v: unknown) => JSON.stringify(v, (_k, x: unknown) => (typeof x === 'bigint' ? String(x) : x));
/** Lets the codes be asked for again: the limit is five an hour. */
const freshLimit = async () => {
  const redis = h.app.get<Redis>(VALKEY);
  await redis.del(`rl:${A.id}:reply-to:3600`);
};

beforeAll(async () => {
  await removeSweepInstitutions();
  A = await makeSweepInstitution();
  B = await makeSweepInstitution();
  h = await createHarness({ demoId: A.id });
  migrator = createPlatformClient(process.env.PLATFORM_MIGRATOR_URL!);
  shardId = (await migrator.tenant.findUniqueOrThrow({ where: { id: A.id }, select: { shardId: true } })).shardId;
  admin = await person('INSTITUTION_ADMIN');
  second = await person('INSTITUTION_ADMIN', false);
  registrar = await person('REGISTRAR');
}, 90_000);
afterAll(async () => {
  await migrator.$disconnect();
  await h.close();
  await removeSweepInstitutions();
}, 60_000);

describe('two first writes at once', () => {
  /** `request` starts while `insert`'s row is written but not committed, so it has seen no row and waits on that one. */
  const against = async (insert: (tx: TenantTx) => Promise<unknown>, request: () => Promise<InjectResult>) => {
    const { answer } = await withTenantTx(h.shard, A.id, async (tx) => {
      await insert(tx);
      const answer = request();
      for (let i = 0; i < 160; i++) {
        const [w] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND locktype = 'transactionid' AND transactionid = pg_current_xact_id()::xid`;
        if (w?.n) return { answer };
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error('the request never met the row being written');
    });
    return answer;
  };

  it('the second is told to look again', async () => {
    const mine = { tenantId: A.id, updatedById: randomUUID(), version: 1 };
    const connection = await against(
      (tx) => tx.integrationConnection.create({ data: { ...mine, provider: 'flutterwave', publicValues: {}, removedAt: new Date() } }),
      () => put('flutterwave', { publicValues: { publicKey: `${key('FLWPUBK_TEST-')}-X` }, secrets: { secretKey: `${key('FLWSECK_TEST-')}-X`, secretHash: 'a-hash' } }, 0),
    );
    expect([connection.statusCode, connection.json().code]).toEqual([412, 'precondition.failed']);
    const signing = await against((tx) => tx.messagingIdentity.create({ data: mine }), () => setIdentity({ emailName: 'LEGAL' }, 0));
    expect([signing.statusCode, signing.json().code]).toEqual([412, 'precondition.failed']);
  });
});

describe('who may', () => {
  it('the seeded roles: the IT Admin holds both permissions, the Registrar branding only, nobody else either', async () => {
    const holds = (p: string) => Object.entries(SYSTEM_ROLE_PERMISSIONS).filter(([, ps]) => (ps as readonly string[]).includes(p)).map(([r]) => r).sort();
    expect([holds('settings.integration.manage'), holds('settings.branding.manage')]).toEqual([['INSTITUTION_ADMIN'], ['INSTITUTION_ADMIN', 'REGISTRAR']]);
    const roles = await db().role.findMany({ where: { isSystem: true }, select: { key: true, permissions: true } });
    for (const p of ['settings.integration.manage', 'settings.branding.manage']) expect(roles.filter((r) => r.permissions.includes(p)).map((r) => r.key).sort()).toEqual(holds(p));
  });

  it('[9] every write needs a fresh step-up, and nothing is saved without it', async () => {
    const held = async () => [await db().integrationConnection.findMany(), await db().messagingIdentity.findMany()];
    const before = await held();
    for (const res of [await put('credo', { publicValues: {}, secrets: {} }, 0, second), await remove('credo', 0, second), await setIdentity({ emailName: 'LEGAL' }, 0, second), await confirm('123456', second)])
      expect([res.statusCode, res.json().code]).toEqual([428, 'auth.step_up_required']);
    expect(await held()).toEqual(before);
  });

  it('the Registrar sees the connections but can’t change one, and can change how messages are signed', async () => {
    expect((await list(registrar)).canManage).toBe(false);
    expect((await put('paystack', paystack(), 0, registrar)).statusCode).toBe(403);
    expect((await remove('paystack', 0, registrar)).statusCode).toBe(403);
    expect((await setIdentity({ emailName: 'SHORT' }, undefined, registrar)).statusCode).toBe(200);
  });

  it('a lecturer and a student can’t even see them, nor can someone signed out', async () => {
    for (const role of ['LECTURER', 'STUDENT']) {
      const u = await h.makeUser('demo', { role });
      const cookie = cookieOf(await h.login(A.host, u.username), '__Host-uv_sid');
      for (const url of ['/api/v1/integrations', '/api/v1/messaging/identity']) expect([role, url, (await h.call('GET', A.host, url, { cookie })).statusCode]).toEqual([role, url, 403]);
    }
    for (const url of ['/api/v1/integrations', '/api/v1/messaging/identity']) expect((await h.call('GET', A.host, url)).statusCode).toBe(401);
  });
});

describe('[7] a connection', () => {
  it('is connected, changed with its secret left out, and removed with its secrets erased; its version never repeats', async () => {
    const first = paystack();
    const made = await put('paystack', first, 0);
    expect(made.statusCode, made.body).toBe(200);
    expect(made.headers.etag).toBe('"v1"');
    expect(made.json()).toMatchObject({ provider: 'paystack', connected: true, mode: 'TEST', publicValues: first.publicValues, version: 1, updatedBy: { id: admin.id } });
    expect(made.json().secrets).toEqual([{ field: 'secretKey', setAt: expect.any(String) as string, setBy: { id: admin.id, displayName: expect.any(String) as string } }]);

    const row = await db().integrationSecret.findFirstOrThrow({ where: { field: 'secretKey' } });
    const aad = integrationSecretAad(A.id, row.connectionId, 'secretKey');
    expect((await testFieldCrypto().decrypt(A.id, row.valueEnc, aad)).toString()).toBe(first.secrets.secretKey);

    // Left out: the stored one stays, byte for byte.
    const next = paystack().publicValues;
    expect((await put('paystack', { publicValues: next, secrets: {} })).json()).toMatchObject({ version: 2, publicValues: next });
    expect((await db().integrationSecret.findUniqueOrThrow({ where: { id: row.id } })).valueEnc).toBe(row.valueEnc);
    // Replaced: the old one is gone at once.
    const replaced = paystack().secrets;
    expect((await put('paystack', { publicValues: next, secrets: replaced })).statusCode).toBe(200);
    const now = await db().integrationSecret.findMany({ where: { connectionId: row.connectionId } });
    expect(now).toHaveLength(1);
    expect((await testFieldCrypto().decrypt(A.id, now[0]!.valueEnc, aad)).toString()).toBe(replaced.secretKey);

    const gone = await remove('paystack');
    expect(gone.json()).toMatchObject({ connected: false, publicValues: {}, secrets: [], version: 4 });
    expect(await db().integrationSecret.count()).toBe(0);
    expect((await db().integrationConnection.findFirstOrThrow({ where: { provider: 'paystack' } })).publicValues).toEqual({});
    // Removed already: nothing to remove, and a page from before can't put the old one back.
    expect((await remove('paystack')).statusCode).toBe(404);
    expect((await put('paystack', first, 3)).statusCode).toBe(412);
    // Connecting again asks for the secret again, and starts from the kept version.
    expect((await put('paystack', { publicValues: next, secrets: {} })).json().errors).toMatchObject([{ path: 'secrets.secretKey', code: 'required' }]);
    expect((await put('paystack', paystack())).json()).toMatchObject({ connected: true, version: 5 });
  });

  it('a live key, a missing one and another provider’s fields are refused in words, and nothing is written', async () => {
    const before = [await db().integrationConnection.findMany(), await audits()];
    const live = key('sk_live_');
    const res = await put('flutterwave', { publicValues: { publicKey: key('FLWPUBK-') }, secrets: { secretKey: live } });
    expect([res.statusCode, res.json().code]).toEqual([422, 'integration.invalid_value']);
    expect(res.json().errors.map((e: { path: string; code: string }) => `${e.path} ${e.code}`)).toEqual(['publicValues.publicKey live_key', 'secrets.secretKey live_key', 'secrets.secretHash required']);
    expect(res.body).not.toContain(live);
    expect((await put('credo', paystack())).statusCode).toBe(422);
    expect((await put('credo', { ...paystack(), mode: 'LIVE' })).statusCode).toBe(400);
    expect([await db().integrationConnection.findMany(), await audits()]).toEqual(before);
  });

  it('needs If-Match, and only knows its four providers', async () => {
    expect((await h.call('PUT', A.host, '/api/v1/integrations/credo', { cookie: admin.cookie, body: paystack() })).statusCode).toBe(428);
    for (const p of ['interswitch', 'PAYSTACK', '__proto__', 'constructor']) expect([p, (await put(p, paystack(), 0)).statusCode, (await remove(p, 0)).statusCode]).toEqual([p, 404, 404]);
  });

  it('two people connecting, or changing, at once: one is told to look again', async () => {
    const body = { publicValues: { merchantId: '2547916', serviceTypeIds: '4430731' }, secrets: { apiKey: 'first-key-1' } };
    const race = await Promise.all([put('remita', body, 0), put('remita', { ...body, secrets: { apiKey: 'second-key-2' } }, 0)]);
    expect(race.map((r) => r.statusCode).sort()).toEqual([200, 412]);
    const again = await Promise.all([put('remita', body, 1), remove('remita', 1)]);
    expect(again.map((r) => r.statusCode).sort()).toEqual([200, 412]);
    const row = await db().integrationConnection.findFirstOrThrow({ where: { provider: 'remita' }, include: { secrets: true } });
    expect([row.version, row.secrets.length]).toEqual([2, row.removedAt ? 0 : 1]);
  });

  it('[9] each change is audited by field, never by value, and emailed to every administrator; saving the same thing is neither', async () => {
    await h.deliver();
    const mails = () => [admin, second, registrar].map((p) => h.mailsTo(p.email!).filter((m) => /Credo/.test(m.subject)));
    const secret = key('0PRI1234');
    const body = { publicValues: { publicKey: key('0PUB1234'), businessCode: '700607002190001' }, secrets: { secretKey: secret } };
    expect((await put('credo', body)).statusCode).toBe(200);
    expect((await put('credo', { publicValues: { ...body.publicValues, businessCode: '700607002190002' }, secrets: {} })).statusCode).toBe(200);
    const same = await put('credo', { publicValues: { ...body.publicValues, businessCode: '700607002190002' }, secrets: {} });
    expect([same.statusCode, same.json().version]).toEqual([200, 2]);
    expect((await remove('credo')).statusCode).toBe(200);
    await h.deliver();

    const mine = (await audits()).filter((a) => (a.after as { provider?: string }).provider === 'credo');
    expect(mine.map((a) => [a.action, a.actorId, (a.after as { fields: string[] }).fields])).toEqual([
      ['integrations.connected', admin.id, ['publicKey', 'businessCode', 'secretKey']],
      ['integrations.changed', admin.id, ['businessCode']],
      ['integrations.removed', admin.id, []],
    ]);
    const [toAdmin, toSecond, toRegistrar] = mails();
    expect([toAdmin!.map((m) => m.subject), toSecond!.length, toRegistrar!.length]).toEqual([['SWEEP: Credo was connected', 'SWEEP: Credo was changed', 'SWEEP: Credo was removed'], 3, 0]);
    expect(toAdmin![1]!.text).toContain('What changed: business code.');
    const said = text([mine, toAdmin, toSecond]);
    for (const v of [secret, body.publicValues.publicKey, '700607002190002']) expect(said).not.toContain(v);
  });
});

describe('[8] encrypted under the institution’s own key', () => {
  it('a rotation and its sweep re-encrypt a secret, which still reads the same; copied to another field or institution it doesn’t', async () => {
    const body = paystack();
    expect((await put('paystack', body)).statusCode).toBe(200);
    const row = () => db().integrationSecret.findFirstOrThrow({ where: { field: 'secretKey', connection: { provider: 'paystack' } } });
    const before = await row();
    const aad = integrationSecretAad(A.id, before.connectionId, 'secretKey');
    const config = loadConfig({ ...process.env, NODE_ENV: 'test' });
    const provider = keyProviderFrom(config);
    await rotateTenantKey(migrator, provider, A.id, null);
    const fresh = new FieldCrypto(new TenantKeyring(migrator, provider), legacyKeyringFromEnv(config.DATA_ENCRYPTION_KEY_ID, config.DATA_ENCRYPTION_KEY));
    await h.workerCtx.get(KeyMaintenance).sweepTenant({ id: A.id, shardId });
    const after = await row();
    expect([before.valueEnc.split(':')[1], after.valueEnc.split(':')[1]]).toEqual(['1', '2']);
    expect((await fresh.decrypt(A.id, after.valueEnc, aad)).toString()).toBe(body.secrets.secretKey);
    // Who set it and when is untouched by a rotation.
    expect([after.setById, after.setAt]).toEqual([before.setById, before.setAt]);
    await expect(fresh.decrypt(A.id, after.valueEnc, integrationSecretAad(A.id, after.connectionId, 'webhookSecret'))).rejects.toThrow();
    await expect(fresh.decrypt(B.id, after.valueEnc, aad)).rejects.toThrow();
  });

  it('once the institution’s keys are destroyed, nothing reads it again', async () => {
    const C = await makeSweepInstitution();
    const config = loadConfig({ ...process.env, NODE_ENV: 'test' });
    const crypto = () => new FieldCrypto(new TenantKeyring(migrator, keyProviderFrom(config)), legacyKeyringFromEnv(config.DATA_ENCRYPTION_KEY_ID, config.DATA_ENCRYPTION_KEY));
    const aad = integrationSecretAad(C.id, randomUUID(), 'secretKey');
    const value = await crypto().encrypt(C.id, Buffer.from('x'), aad);
    expect((await crypto().decrypt(C.id, value, aad)).toString()).toBe('x');
    await destroyTenantKeys(migrator, C.id, null, 'test', { op: randomUUID() });
    await expect(crypto().decrypt(C.id, value, aad)).rejects.toThrow();
  });
});

describe('[10] how the institution’s messages are signed', () => {
  /** An ordinary email of A's, as the worker sends it now. */
  const sent = async (opts: { noticeId?: string } = {}, tenant = A) => {
    const to = `${randomUUID()}@test.local`;
    await h.app.get(ShardRegistry).tx(shardId, tenant.id, (tx) => h.app.get(Outbox).enqueueEmail(tx, tenant.id, { to, subject: 's', text: 't' }, 'core', opts));
    await h.deliver();
    const [mail] = h.mailsTo(to);
    return { fromName: mail?.fromName, replyTo: mail?.replyTo };
  };
  const names = async () => migrator.tenant.findUniqueOrThrow({ where: { id: A.id }, select: { shortName: true, legalName: true } });

  it('the chosen name is on the next email, and never on UniVarse’s own notices or another institution’s', async () => {
    const { shortName, legalName } = await names();
    expect((await setIdentity({ emailName: 'SHORT' })).statusCode).toBe(200);
    expect(await sent()).toEqual({ fromName: shortName, replyTo: undefined });
    expect((await setIdentity({ emailName: 'LEGAL' })).json()).toMatchObject({ emailName: 'LEGAL', names: { SHORT: shortName, LEGAL: legalName } });
    expect(await sent()).toEqual({ fromName: legalName, replyTo: undefined });
    expect(await sent({ noticeId: randomUUID() })).toEqual({ fromName: undefined, replyTo: undefined });
    // Nor when the two go out together.
    const [ours, theirs] = [`${randomUUID()}@test.local`, `${randomUUID()}@test.local`];
    await h.app.get(ShardRegistry).tx(shardId, A.id, async (tx) => {
      await h.app.get(Outbox).enqueueEmail(tx, A.id, { to: ours, subject: 's', text: 't' });
      await h.app.get(Outbox).enqueueEmail(tx, A.id, { to: theirs, subject: 's', text: 't' }, 'core', { noticeId: randomUUID() });
    });
    await h.deliver();
    expect([h.mailsTo(ours)[0]?.fromName, h.mailsTo(theirs).map((m) => m.fromName)]).toEqual([legalName, [undefined]]);
    // B hasn't chosen: its email says UniVarse (B13).
    expect(await sent({}, B)).toEqual({ fromName: undefined, replyTo: undefined });
  });

  it('a reply address is used only once its code is entered; the old one works until then, and every administrator hears', async () => {
    await freshLimit();
    const first = `registry-${randomBytes(4).toString('hex')}@test.local`;
    expect((await setIdentity({ replyTo: ` ${first.toUpperCase()} ` })).json()).toMatchObject({ replyTo: null, pendingReplyTo: { address: first } });
    expect((await sent()).replyTo).toBeUndefined();
    const code = codeIn(h.mailsTo(first).at(-1));
    expect((await confirm(code === '000000' ? '111111' : '000000')).json().code).toBe('messaging.code_invalid');
    const done = await confirm(code);
    expect(done.json()).toMatchObject({ replyTo: { address: first }, pendingReplyTo: null });
    expect((await sent()).replyTo).toBe(first);
    for (const p of [admin, second]) expect(h.mailsTo(p.email!).filter((m) => /where email replies go/.test(m.subject) && m.text.includes(first))).toHaveLength(1);
    // [B15] Whoever changed it may be a thief: a reply to a warning never goes to the new address, whatever it warns of.
    expect((await put('paystack', paystack())).statusCode).toBe(200);
    await h.deliver();
    for (const p of [admin, second]) {
      const warnings = h.mailsTo(p.email!).filter((m) => /where email replies go/.test(m.subject) || /Paystack was/.test(m.subject));
      expect(warnings.map((m) => m.subject)).toEqual(expect.arrayContaining([expect.stringMatching(/replies go/), expect.stringMatching(/Paystack/)]));
      expect(warnings.filter((m) => m.replyTo !== undefined)).toEqual([]);
    }
    // Used once.
    expect((await confirm(code)).statusCode).toBe(400);

    const next = `new-${first}`;
    await setIdentity({ replyTo: next });
    expect((await sent()).replyTo).toBe(first);
    // Saving another part doesn't send another code or drop the one waiting (B9).
    await h.deliver();
    const mails = h.mailsTo(next).length;
    expect((await setIdentity({ senderId: 'SWEEPU' })).json()).toMatchObject({ pendingReplyTo: { address: next }, sms: { senderId: 'SWEEPU', status: 'REQUESTED' } });
    await h.deliver();
    expect(h.mailsTo(next)).toHaveLength(mails);
    // Back to the one in use: the waiting one is dropped, and its code with it.
    const waiting = codeIn(h.mailsTo(next).at(-1));
    expect((await setIdentity({ replyTo: first })).json()).toMatchObject({ replyTo: { address: first }, pendingReplyTo: null });
    expect((await confirm(waiting)).statusCode).toBe(400);
    expect((await setIdentity({ replyTo: null })).json()).toMatchObject({ replyTo: null });
    expect((await sent()).replyTo).toBeUndefined();
  });

  it('a code is good for five tries, fifteen minutes and its own address', async () => {
    await freshLimit();
    const to = `tries-${randomBytes(4).toString('hex')}@test.local`;
    const ask = async (address: string) => {
      expect((await setIdentity({ replyTo: address })).statusCode).toBe(200);
      await h.deliver();
      return codeIn(h.mailsTo(address).at(-1));
    };
    const wrong = (code: string) => (code === '000000' ? '111111' : '000000');
    const code = await ask(to);
    // At once, so a race can't win extra tries.
    expect((await Promise.all(Array.from({ length: 5 }, () => confirm(wrong(code))))).map((r) => r.statusCode)).toEqual([400, 400, 400, 400, 400]);
    expect((await confirm(code)).statusCode).toBe(400);
    const again = await ask(to);
    await db().messagingIdentity.updateMany({ data: { pendingExpiresAt: new Date(Date.now() - 1000) } });
    expect((await confirm(again)).statusCode).toBe(400);
    expect((await identity()).pendingReplyTo).toBeNull();
    const [old, other] = [await ask(to), await ask(`other-${to}`)];
    if (old !== other) expect((await confirm(old)).statusCode).toBe(400);
    // The fifth code of the hour is this one; the sixth is refused, and nothing else in that request is saved.
    const last = await ask(to);
    // The code proves one address: with another in its place, it opens nothing.
    await db().messagingIdentity.updateMany({ data: { pendingReplyTo: `swapped-${to}` } });
    expect((await confirm(last)).statusCode).toBe(400);
    const version = (await identity()).version;
    const sixth = await setIdentity({ replyTo: `sixth-${to}`, senderId: 'OTHER' });
    expect([sixth.statusCode, sixth.json().code, Number(sixth.headers['retry-after']) > 0]).toEqual([429, 'messaging.too_many_codes', true]);
    expect((await identity()).version).toBe(version);
  });

  it('a line break in any field is refused, and so are generic sender IDs; the audit names no address', async () => {
    for (const body of [{ replyTo: 'a@test.local\r\nBcc: b@test.local' }, { replyTo: 'a@test.local\n' }, { senderId: 'DMU\n' }, { senderId: 'INFO' }, { senderId: '12345' }, { emailName: 'Our Bank' }, { emailName: 'LEGAL', from: 'x@y.test' }])
      expect([body, (await setIdentity(body)).statusCode]).toEqual([body, 400]);
    const mine = (await audits()).filter((a) => a.action.startsWith('messaging.'));
    expect([...new Set(mine.map((a) => a.action))].sort()).toEqual(['messaging.email_name_changed', 'messaging.reply_to_cancelled', 'messaging.reply_to_confirmed', 'messaging.reply_to_removed', 'messaging.reply_to_requested', 'messaging.sender_id_requested']);
    expect(text(mine)).not.toContain('@test.local');
  });

  it('two changes at once: one is told to look again; a change that doesn’t say what it saw is refused', async () => {
    const version = (await identity()).version;
    const race = await Promise.all([setIdentity({ senderId: 'ONE' }, version), setIdentity({ senderId: 'TWO' }, version)]);
    expect(race.map((r) => r.statusCode).sort()).toEqual([200, 412]);
    expect((await h.call('PUT', A.host, '/api/v1/messaging/identity', { cookie: admin.cookie, body: { emailName: 'SHORT' } })).statusCode).toBe(428);
  });
});

describe('what the database holds by itself', () => {
  // Rows of A's own for the rules to refuse a change to: a rule with nothing to refuse would look broken, or kept.
  beforeAll(async () => {
    expect((await put('paystack', paystack())).statusCode).toBe(200);
    expect((await setIdentity({ emailName: 'LEGAL' })).statusCode).toBe(200);
  });

  class Undo extends Error {}
  /** `sql` as the API's own role inside A. Always rolled back. */
  const attempt = (sql: string) =>
    withTenantTx(h.shard, A.id, async (tx) => {
      const rows = await tx.$executeRawUnsafe(sql);
      throw new Undo(`${String(rows)} rows`);
    }).catch((e: unknown) => String(e));

  it.each([
    ['[Q10] a live connection', `INSERT INTO integration_connection (tenant_id, provider, mode, public_values, updated_by_id, updated_at) VALUES (current_setting('app.tenant_id')::uuid, 'other', 'LIVE', '{}', uuidv7(), now())`, /integration_connection_test_only_check/],
    ['[Q11] a secret that isn’t encrypted', `UPDATE integration_secret SET value_enc = 'sk_test_plain'`, /integration_secret_encrypted_check/],
    ['a secret moved to another field', `UPDATE integration_secret SET field = 'webhookSecret'`, /permission denied/],
    ['a connection deleted', `DELETE FROM integration_connection`, /permission denied/],
    ['public values left on a removed connection', `UPDATE integration_connection SET removed_at = now() WHERE provider = 'paystack'`, /integration_connection_removed_check/],
    ['[Q16] an unconfirmed reply address in use', `UPDATE messaging_identity SET reply_to = 'a@test.local', reply_to_confirmed_at = NULL`, /messaging_identity_reply_to_check/],
    ['a line break in one', `UPDATE messaging_identity SET reply_to = E'a@test.local\\nBcc: b@test.local', reply_to_confirmed_at = now()`, /messaging_identity_reply_to_check/],
    ['a sender ID of digits only', `UPDATE messaging_identity SET sender_id = '12345', sender_status = 'REQUESTED', sender_requested_at = now()`, /messaging_identity_sender_check/],
  ])('refuses %s', async (_what, sql, message) => {
    expect(await attempt(sql)).toMatch(message);
  });

  it('[RLS] none of the three tables shows or changes another institution’s rows', async () => {
    const connection = await db(B).integrationConnection.create({ data: { tenantId: B.id, provider: 'paystack', publicValues: { publicKey: 'pk_test_bbbbbbbb' }, updatedById: randomUUID() }, select: { id: true } });
    const valueEnc = await testFieldCrypto().encrypt(B.id, Buffer.from('b'), integrationSecretAad(B.id, connection.id, 'secretKey'));
    await db(B).integrationSecret.create({ data: { tenantId: B.id, connectionId: connection.id, field: 'secretKey', valueEnc, setById: randomUUID(), setAt: new Date() } });
    await db(B).messagingIdentity.create({ data: { tenantId: B.id, emailName: 'LEGAL', updatedById: randomUUID() } });
    for (const table of ['integration_connection', 'integration_secret', 'messaging_identity']) {
      const seen = await withTenantTx(h.shard, A.id, (tx) => tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1::uuid`, B.id));
      expect([table, seen[0]?.n]).toEqual([table, 0]);
    }
    expect(await attempt(`DELETE FROM integration_secret WHERE tenant_id = '${B.id}'`)).toContain('0 rows');
    expect(await attempt(`UPDATE messaging_identity SET email_name = 'SHORT' WHERE tenant_id = '${B.id}'`)).toContain('0 rows');
    expect(await attempt(`INSERT INTO integration_secret (tenant_id, connection_id, field, value_enc, set_by_id, set_at) SELECT '${B.id}', '${connection.id}', 'webhookSecret', '${valueEnc}', uuidv7(), now()`)).toMatch(/row-level security/);
    // And A's own secret can't hang on B's connection.
    expect(await attempt(`INSERT INTO integration_secret (tenant_id, connection_id, field, value_enc, set_by_id, set_at) VALUES ('${A.id}', '${connection.id}', 'webhookSecret', '${valueEnc}', uuidv7(), now())`)).toMatch(/integration_secret_tenant_id_connection_id_fkey/);
    expect(JSON.stringify(await list())).not.toContain('pk_test_bbbbbbbb');
  });
});
