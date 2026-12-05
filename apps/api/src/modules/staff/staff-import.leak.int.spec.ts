/**
 * Spec 0044 acceptance 17: values never reach logs or traces. A marker name, email and phone go through the staff
 * importer (read, map, check, the preview, its value list), the routes' errors and the worker (a failed batch retried,
 * then the commit), with the API's and the worker's logs captured at debug and every span kept. None of the markers
 * appears in a log line, a span's name, its attributes or its events. Tracing starts FIRST; everything else is
 * imported afterwards (spec 0012 OB9).
 */
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { Writable } from 'node:stream';
import type { INestApplicationContext } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startTestTracing, type TestTracing } from '../../testing/tracing.js';

const rootEnv = new URL('../../../../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const PREFIX = 'sim-leak-';
const PASSWORD = 'Correct-Horse-Battery-9';

let t: TestTracing;
let app: NestFastifyApplication;
let worker: INestApplicationContext;
const raw: string[] = [];
const lines: Record<string, unknown>[] = [];

// Loaded after tracing starts.
let db: typeof import('@univarse/db');
let domain: typeof import('@univarse/domain');
let keys: typeof import('@univarse/crypto');
let config: typeof import('../../config/config.js');
let mfa: typeof import('../../testing/mfa-helpers.js');
let orgUnits: typeof import('../../testing/org-units.js');
let cleanup: typeof import('../../testing/tenant-cleanup.js');
let password: typeof import('../identity/password.js');
let migrator: import('@univarse/db').PlatformClient;
let shard: import('@univarse/db').TenantShardClient;
let poolId: string;
let runner: import('../imports/import-runner.js').ImportRunner;
let storage: import('../files/file-storage.js').FileStorage;
let staffService: import('./staff.service.js').StaffService;

beforeAll(async () => {
  t = await startTestTracing();
  db = await import('@univarse/db');
  domain = await import('@univarse/domain');
  keys = await import('@univarse/crypto');
  config = await import('../../config/config.js');
  mfa = await import('../../testing/mfa-helpers.js');
  orgUnits = await import('../../testing/org-units.js');
  cleanup = await import('../../testing/tenant-cleanup.js');
  password = await import('../identity/password.js');
  const { createApp } = await import('../../bootstrap.js');
  const { NestFactory } = await import('@nestjs/core');
  const { WorkerModule } = await import('../../worker.module.js');
  const { createLogger, NestPinoLogger } = await import('../../shared/observability/logger.js');
  const { ImportRunner } = await import('../imports/import-runner.js');
  const { FileStorage } = await import('../files/file-storage.js');
  const { StaffService } = await import('./staff.service.js');

  const destination = new Writable({
    write(chunk: Buffer, _e, done) {
      for (const l of chunk.toString().split('\n').filter(Boolean)) {
        raw.push(l);
        lines.push(JSON.parse(l) as Record<string, unknown>);
      }
      done();
    },
  });
  migrator = db.createPlatformClient(process.env.PLATFORM_MIGRATOR_URL!);
  shard = db.createTenantShardClient(process.env.TENANT_POOL_01_MIGRATOR_URL!);
  poolId = (await migrator.shard.findUniqueOrThrow({ where: { name: 'pool-01' }, select: { id: true } })).id;
  app = await createApp(config.loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'debug' }), { logDestination: destination });
  const workerConfig = config.loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'debug', IMPORT_INTERVAL_MS: '0', IMPORT_BATCH_ROWS: '1', EXPORT_INTERVAL_MS: '0', OFFBOARDING_INTERVAL_MS: '0', NOTICE_RELAY_INTERVAL_MS: '0', NOTICE_COUNT_INTERVAL_MS: '0' }, 'worker');
  // As worker.ts starts it: the context's logger is the worker's Pino, here written to the same capture.
  const log = createLogger({ service: 'worker', env: 'test', version: 'test', level: 'debug', destination });
  worker = await NestFactory.createApplicationContext(WorkerModule.forRoot(workerConfig, { mailer: { send: () => Promise.resolve() }, subscribe: false }), { logger: new NestPinoLogger(log) });
  runner = worker.get(ImportRunner);
  storage = worker.get(FileStorage);
  staffService = worker.get(StaffService);
}, 60_000);

afterAll(async () => {
  for (const x of await migrator.tenant.findMany({ where: { slug: { startsWith: PREFIX } }, select: { id: true } })) {
    for (const key of await storage.listKeys(storage.clean, `tenants/${x.id}/`, 100)) await storage.remove(storage.clean, key);
    await migrator.platformTenantImport.deleteMany({ where: { tenantId: x.id } });
  }
  await Promise.all([shard.$disconnect(), migrator.$disconnect()]);
  await cleanup.pruneTestTenants({ platformMigratorUrl: process.env.PLATFORM_MIGRATOR_URL, tenantMigratorUrl: process.env.TENANT_POOL_01_MIGRATOR_URL }, PREFIX);
  await worker.close();
  await app.close();
}, 120_000);

const ip = () => `127.${String(randomInt(1, 255))}.${String(randomInt(0, 255))}.${String(randomInt(1, 255))}`;
async function call(host: string, method: 'GET' | 'POST' | 'PUT', url: string, opts: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const res = await app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method,
      url,
      remoteAddress: ip(),
      headers: { host, ...(method === 'GET' ? {} : { 'sec-fetch-site': 'same-origin' }), ...(opts.cookie ? { cookie: opts.cookie } : {}), ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...opts.headers },
      ...(opts.body !== undefined ? { payload: JSON.stringify(opts.body) } : {}),
    });
  const set = res.headers['set-cookie'];
  return { status: res.statusCode, headers: res.headers, text: res.body, json: () => JSON.parse(res.body) as Record<string, unknown>, cookies: Array.isArray(set) ? set : set ? [set] : [] };
}
const cookieOf = (cookies: string[], name: string) => (cookies.find((c) => c.startsWith(`${name}=`) && c.length > name.length + 10) ?? '').split(';')[0] ?? '';

/** Letters only, so a marker passes a name's checks: 16 random letters. */
const letters = () => Array.from({ length: 16 }, () => String.fromCharCode(97 + randomInt(26))).join('');

describe('[17] values never reach logs or traces', () => {
  it('a marker name, email and phone, through the importer, the routes’ errors and the worker, appear in no log line and no span', async () => {
    // An institution of its own: its staff groups projected, one department, a Registrar with MFA.
    const slug = `${PREFIX}${randomBytes(4).toString('hex')}`;
    const host = `${slug}.univarse.localhost`;
    const tenant = await migrator.tenant.create({ data: { slug, legalName: `Staff Leak Test ${slug}`, shortName: 'SLT', type: 'UNIVERSITY', ownership: 'PRIVATE', status: 'ACTIVE', shardId: poolId }, select: { id: true } });
    await migrator.tenantDomain.create({ data: { tenantId: tenant.id, hostname: host, kind: 'SUBDOMAIN', verifiedAt: new Date() } });
    await keys.provisionTenantKey(migrator, keys.keyProviderFrom(config.loadConfig({ ...process.env, NODE_ENV: 'test' })), tenant.id);
    const roles = await db.withTenantTx(shard, tenant.id, async (tx) => {
      const ids = await db.seedTenantBase(tx, tenant.id, `Staff Leak Test ${slug}`);
      await db.projectUnitTypes(tx, tenant.id, domain.TEMPLATES.university.profile.unitTypes);
      await db.projectStaff(tx, tenant.id, domain.staffProjection(domain.TEMPLATES.university.profile));
      return ids;
    });
    await orgUnits.testTree(shard, tenant.id, [{ ref: 'CSC', type: 'department', name: 'Department of Computer Science', code: 'CSC' }]);
    const tdb = db.forTenant(shard, tenant.id);
    const username = `SL-${randomBytes(3).toString('hex').toUpperCase()}`;
    const reg = await tdb.userAccount.create({ data: { tenantId: tenant.id, username, displayName: 'Registrar', status: 'ACTIVE', email: `${username.toLowerCase()}@test.local`, passwordHash: await password.hashPassword(PASSWORD) }, select: { id: true } });
    await tdb.roleAssignment.create({ data: { tenantId: tenant.id, userId: reg.id, roleId: roles.get('REGISTRAR')!, scopeType: 'INSTITUTION' } });
    const secret = await mfa.enrolTestTotp(shard, tenant.id, reg.id);
    const login = await call(host, 'POST', '/api/v1/auth/login', { body: { username, password: PASSWORD } });
    await mfa.resetReplayGuard(shard, tenant.id, reg.id);
    const verified = await call(host, 'POST', '/api/v1/auth/mfa/verify', { cookie: cookieOf(login.cookies, '__Host-uv_mfa'), body: { code: mfa.totpCode(secret) } });
    await mfa.resetReplayGuard(shard, tenant.id, reg.id);
    const up = await call(host, 'POST', '/api/v1/auth/step-up', { cookie: cookieOf(verified.cookies, '__Host-uv_sid'), body: { password: PASSWORD, code: mfa.totpCode(secret) } });
    expect(up.status).toBe(200);
    const sid = cookieOf(up.cookies, '__Host-uv_sid');

    // The markers: a person's name, email and phone (as typed, and as UniVarse keeps it), a staff number, an unknown
    // rank, and a second person's malformed email and phone.
    const surname = letters().toUpperCase();
    const first = letters();
    const email = `${letters()}@example.test`;
    const digits = String(randomInt(10_000_000, 99_999_999));
    const phone = `080${digits}`;
    const number = `PU/${letters().slice(0, 8).toUpperCase()}`;
    const rank = `Rank ${letters()}`;
    const badEmail = `${letters()}@@nowhere`;
    const badPhone = `+${letters()}`;
    const secrets = [surname, first, email, email.toUpperCase(), phone, `+23480${digits}`, number, rank, badEmail, badPhone];

    const csv = ['Staff No.,Name,Rank,Department,Email,Phone', `${number},"${surname}, ${first}",Lecturer I,CSC,${email.toUpperCase()},${phone}`, `PU/2,"OBI, Ada",${rank},CSC,${badEmail},${badPhone}`].join('\r\n');
    const bytes = Buffer.from(csv, 'utf8');
    const fileId = randomUUID();
    const key = `tenants/${tenant.id}/c/${fileId}/${randomUUID()}`;
    await storage.put(storage.clean, key, bytes, 'text/csv');
    await tdb.fileObject.create({ data: { id: fileId, tenantId: tenant.id, bucketKey: key, cleanKey: key, originalName: 'staff.csv', mime: 'text/csv', sizeBytes: BigInt(bytes.length), state: 'CLEAN', sha256: createHash('sha256').update(bytes).digest(), detectedType: 'text/csv', ownerType: 'import', uploadedById: reg.id } });
    const tref = { id: tenant.id, shardId: poolId };
    const job = async (id: string) => tdb.importJob.findUniqueOrThrow({ where: { id } });
    const step = async (id: string) => runner.step(tref, id, (await job(id)).state);
    const etag = async (id: string) => String((await call(host, 'GET', `/api/v1/imports/${id}`, { cookie: sid })).headers.etag);

    const started = await call(host, 'POST', '/api/v1/imports', { cookie: sid, body: { importer: 'staff.profiles', fileId } });
    expect(started.status).toBe(202);
    const id = String(started.json().id);
    await step(id);
    const layout = { kind: 'staff', staffNumber: { column: 0 }, fullName: { column: 1 }, rank: { column: 2 }, unit: { column: 3 }, email: { column: 4 }, phone: { column: 5 } };

    // Route errors: a body the contract refuses (a value map naming the marker, its target a number), then a mapping
    // whose value map names the marker, the preview, its values and a commit held by the unmapped rank.
    const bad = await call(host, 'PUT', `/api/v1/imports/${id}/mapping`, { cookie: sid, body: { sheet: 0, headerRow: 1, layout: { ...layout, rank: { column: 2, values: [{ from: rank, to: 7 }] } } }, headers: { 'if-match': await etag(id) } });
    expect(bad.status).toBe(400);
    const mapped = await call(host, 'PUT', `/api/v1/imports/${id}/mapping`, { cookie: sid, body: { sheet: 0, headerRow: 1, layout: { ...layout, rank: { column: 2, values: [{ from: surname, to: 'Lecturer I' }] } } }, headers: { 'if-match': await etag(id) } });
    expect(mapped.status).toBe(202);
    await step(id);
    expect(await job(id)).toMatchObject({ state: 'PREVIEW_READY', toCreate: 1, errors: 1 });
    expect((await call(host, 'GET', `/api/v1/imports/${id}/rows`, { cookie: sid })).status).toBe(200);
    expect((await call(host, 'GET', `/api/v1/imports/${id}/values`, { cookie: sid })).text).toContain(rank);
    const held = await call(host, 'POST', `/api/v1/imports/${id}/commit`, { cookie: sid, body: { takesEffect: domain.lagosToday(new Date()), skipRowsInError: true }, headers: { 'if-match': await etag(id), 'idempotency-key': randomUUID() } });
    expect([held.status, held.json().code]).toEqual([422, 'import.values_unmapped']);
    const missing = await call(host, 'POST', `/api/v1/imports/${randomUUID()}/names`, { cookie: sid, body: { rows: [2] }, headers: { 'if-match': '"v1"' } });
    expect(missing.status).toBe(404);

    // The rank mapped to "nothing here" for that row's cell: the commit goes; the worker's first try fails mid-batch,
    // with the marker in the error, and the retry writes it.
    const remapped = await call(host, 'PUT', `/api/v1/imports/${id}/mapping`, { cookie: sid, body: { sheet: 0, headerRow: 1, layout: { ...layout, rank: { column: 2, values: [{ from: rank, to: null }] } } }, headers: { 'if-match': await etag(id) } });
    expect(remapped.status).toBe(202);
    await step(id);
    const go = await call(host, 'POST', `/api/v1/imports/${id}/commit`, { cookie: sid, body: { takesEffect: domain.lagosToday(new Date()), skipRowsInError: true }, headers: { 'if-match': await etag(id), 'idempotency-key': randomUUID() } });
    expect(go.status, go.text).toBe(202);
    const fail = vi.spyOn(staffService, 'createWithin').mockRejectedValueOnce(new Error(`could not create ${surname} <${email}> ${phone}`));
    await step(id);
    fail.mockRestore();
    expect(await job(id)).toMatchObject({ state: 'COMMITTING', batchesDone: 0 });
    await step(id);
    expect(await job(id)).toMatchObject({ state: 'DONE', createdCount: 1 });
    await new Promise((r) => setTimeout(r, 100));
    await t.flush();

    const spans = t.exporter.getFinishedSpans();
    const spanText = JSON.stringify(spans.map((s) => ({ name: s.name, attributes: s.attributes, events: s.events.map((e) => ({ name: e.name, attributes: e.attributes })) })));
    const everything = `${raw.join('\n')}\n${spanText}`;
    expect(secrets.filter((s) => everything.includes(s))).toEqual([]);

    // Something useful is there: the routes' summary lines, the worker's retry, the database's spans.
    const routes = new Set(lines.filter((l) => l.event === 'http.request').map((l) => `${String(l.method)} ${String(l.route)} ${String(l.status)}`));
    for (const r of ['PUT /api/v1/imports/:id/mapping 400', 'PUT /api/v1/imports/:id/mapping 202', 'GET /api/v1/imports/:id/values 200', 'POST /api/v1/imports/:id/commit 422', 'POST /api/v1/imports/:id/names 404']) expect(routes, r).toContain(r);
    expect(lines.some((l) => l.event === 'imports.step_retry' && l.service === 'worker')).toBe(true);
    expect(new Set(spans.map((s) => s.instrumentationScope.name))).toContain('prisma');
  }, 120_000);
});
