/**
 * Spec 0050 acceptance 6 (T43): a payment provider's keys never leave. Planted keys go in through the API (saved, refused,
 * replaced and removed), with the API's logs captured at debug and every span kept. Then none of them is in any answer, any
 * log line, any span, any email, or anywhere in the institution's rows, as typed or in base64 or hex. The export's archive is
 * searched in exports.int.spec.ts, and every other GET in guardrails.int.spec.ts.
 * Tracing starts FIRST; everything else is imported afterwards (spec 0012 OB9).
 */
import { randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startTestTracing, type TestTracing } from '../../testing/tracing.js';

type Harness = Awaited<ReturnType<(typeof import('../../testing/int-harness.js'))['createHarness']>>;
type Institution = Awaited<ReturnType<(typeof import('../../testing/sweep-institution.js'))['makeSweepInstitution']>>;
let t: TestTracing;
let h: Harness;
let i: Institution;
let app: NestFastifyApplication;
let H: typeof import('../../testing/int-harness.js');
let mfa: typeof import('../../testing/mfa-helpers.js');
let institutions: typeof import('../../testing/sweep-institution.js');
let db: typeof import('@univarse/db');
const raw: string[] = [];

beforeAll(async () => {
  t = await startTestTracing();
  H = await import('../../testing/int-harness.js');
  mfa = await import('../../testing/mfa-helpers.js');
  institutions = await import('../../testing/sweep-institution.js');
  db = await import('@univarse/db');
  const { createApp } = await import('../../bootstrap.js');
  const { loadConfig } = await import('../../config/config.js');
  i = await institutions.makeSweepInstitution();
  h = await H.createHarness({ demoId: i.id });
  const destination = new Writable({
    write(chunk: Buffer, _e, done) {
      raw.push(chunk.toString());
      done();
    },
  });
  app = await createApp(loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'debug' }), { logDestination: destination });
}, 90_000);
afterAll(async () => {
  await app.close();
  await h.close();
  await institutions.removeSweepInstitutions();
}, 60_000);

it('[6] planted keys are in no answer, log line, span, email or row', async () => {
  const answers: string[] = [];
  const call = async (method: 'GET' | 'POST' | 'PUT', url: string, cookie: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app
      .getHttpAdapter()
      .getInstance()
      .inject({ method, url, remoteAddress: H.randomIp(), headers: { host: i.host, 'sec-fetch-site': 'same-origin', ...(cookie ? { cookie } : {}), ...headers }, ...(body === undefined ? {} : { payload: body as object }) });
    answers.push(JSON.stringify([res.headers, res.body]));
    return res;
  };
  const cookieOf = (res: { headers: Record<string, unknown> }, name: string) => [res.headers['set-cookie']].flat().map((c) => String(c).split(';')[0]!).find((c) => c.startsWith(`${name}=`))!;
  const u = await h.makeUser('demo', { role: 'INSTITUTION_ADMIN' });
  const secret = await mfa.enrolTestTotp(h.shard, i.id, u.id);
  const login = await call('POST', '/api/v1/auth/login', '', { username: u.username, password: H.PASSWORD });
  const verified = await call('POST', '/api/v1/auth/mfa/verify', cookieOf(login, '__Host-uv_mfa'), { code: mfa.totpCode(secret) });
  await mfa.resetReplayGuard(h.shard, i.id, u.id);
  const up = await call('POST', '/api/v1/auth/step-up', cookieOf(verified, '__Host-uv_sid'), { password: H.PASSWORD, code: mfa.totpCode(secret) });
  const cookie = cookieOf(up, '__Host-uv_sid');
  answers.length = 0;

  const planted: string[] = [];
  const plant = (prefix: string, suffix = '') => {
    const v = `${prefix}${randomBytes(16).toString('hex')}${suffix}`;
    planted.push(v);
    return v;
  };
  const version = async (provider: string) => ((await call('GET', '/api/v1/integrations', cookie)).json<{ data: { provider: string; version: number }[] }>()).data.find((c) => c.provider === provider)!.version;
  const put = async (provider: string, publicValues: object, secrets: object, etag?: string) => (await call('PUT', `/api/v1/integrations/${provider}`, cookie, { publicValues, secrets }, { 'if-match': etag ?? `"v${String(await version(provider))}"` })).statusCode;
  const PAYSTACK = { publicKey: 'pk_test_shown1234' };

  // Saved, then replaced; every provider's every secret.
  expect(await put('paystack', PAYSTACK, { secretKey: plant('sk_test_'), webhookSecret: plant('whsec_') })).toBe(200);
  expect(await put('paystack', PAYSTACK, { secretKey: plant('sk_test_') })).toBe(200);
  expect(await put('remita', { merchantId: '2547916', serviceTypeIds: '4430731' }, { apiKey: plant('') })).toBe(200);
  expect(await put('flutterwave', { publicKey: 'FLWPUBK_TEST-shown-X' }, { secretKey: plant('FLWSECK_TEST-', '-X'), secretHash: plant('') })).toBe(200);
  expect(await put('credo', { publicKey: '0PUBshown1234', businessCode: '700607' }, { secretKey: plant('0PRI') })).toBe(200);
  // Refused: a live key, one in a public field, a line break, an old page, no If-Match, a body the contract refuses.
  expect(await put('paystack', PAYSTACK, { secretKey: plant('sk_live_') })).toBe(422);
  expect(await put('paystack', { publicKey: plant('sk_test_') }, {})).toBe(422);
  expect(await put('credo', { publicKey: '0PUBshown1234', businessCode: '700607' }, { secretKey: `${plant('0PRI')}\n` })).toBe(422);
  expect(await put('paystack', PAYSTACK, { secretKey: plant('sk_test_') }, '"v99"')).toBe(412);
  expect((await call('PUT', '/api/v1/integrations/paystack', cookie, { publicValues: PAYSTACK, secrets: { secretKey: plant('sk_test_') } })).statusCode).toBe(428);
  expect(await put('paystack', PAYSTACK, { secretKey: { nested: plant('sk_test_') } })).toBe(400);
  expect((await call('PUT', '/api/v1/integrations/paystack', cookie, { publicValues: PAYSTACK, secrets: {}, secretKey: plant('sk_test_') }, { 'if-match': '"v2"' })).statusCode).toBe(400);
  // Refused for want of a step-up.
  expect((await call('PUT', '/api/v1/integrations/paystack', cookieOf(verified, '__Host-uv_sid'), { publicValues: PAYSTACK, secrets: { secretKey: plant('sk_test_') } }, { 'if-match': '"v2"' })).statusCode).toBeGreaterThanOrEqual(400);
  const stored = (await db.forTenant(h.shard, i.id).integrationSecret.findMany({ select: { valueEnc: true } })).map((s) => s.valueEnc);
  expect(stored).toHaveLength(6);
  expect((await call('POST', '/api/v1/integrations/credo/remove', cookie, undefined, { 'if-match': `"v${String(await version('credo'))}"` })).statusCode).toBe(200);
  await h.deliver();
  await new Promise((r) => setTimeout(r, 100));
  await t.flush();

  const forms = planted.flatMap((p) => [p, Buffer.from(p).toString('base64').replace(/=+$/, '').slice(0, -2), Buffer.from(p).toString('hex')]);
  const found = (where: string, text: string, what = forms) => what.filter((f) => text.includes(f)).map((f) => `${where}: ${f.slice(0, 12)}…`);
  const spans = t.exporter.getFinishedSpans();
  const spanText = JSON.stringify(spans.map((s) => ({ name: s.name, attributes: s.attributes, status: s.status, events: s.events.map((e) => ({ name: e.name, attributes: e.attributes })) })));
  const mail = JSON.stringify(h.outbox.filter((m) => m.to === u.email));
  // Every table the institution has, whole, whatever its columns: the ciphertext is there, a key as typed isn't.
  const owner = db.createTenantShardClient(process.env.TENANT_POOL_01_MIGRATOR_URL!);
  let rows = '';
  try {
    const tables = await owner.$queryRaw<{ name: string }[]>`SELECT table_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenant_id'`;
    expect(tables.length).toBeGreaterThan(80);
    rows = await db.withTenantTx(owner, i.id, async (tx) => {
      const out: string[] = [];
      for (const { name } of tables) out.push((await tx.$queryRawUnsafe<{ v: string | null }[]>(`SELECT string_agg(x::text, E'\\n') AS v FROM "${name}" x WHERE tenant_id = $1::uuid`, i.id))[0]?.v ?? '');
      return out.join('\n');
    });
  } finally {
    await owner.$disconnect();
  }
  const logs = raw.join('');
  expect([...found('answers', answers.join('\n')), ...found('logs', logs), ...found('spans', spanText), ...found('mail', mail), ...found('rows', rows)]).toEqual([]);
  // Nor is what a key is stored as, in anything but its own row.
  expect([...found('answers', answers.join('\n'), stored), ...found('logs', logs, stored), ...found('spans', spanText, stored), ...found('mail', mail, stored)]).toEqual([]);

  // Not vacuous: each place holds what this work did leave there.
  expect(answers.join('\n')).toContain('pk_test_shown1234');
  expect(logs).toContain('/api/v1/integrations/:provider');
  expect(spanText).toContain('integration');
  expect(mail).toContain('Paystack was connected');
  expect(rows).toContain('integrations.connected');
  expect(rows).toContain(stored.find((s) => rows.includes(s)) ?? 'a stored key');
}, 120_000);
