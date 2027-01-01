/**
 * Spec 0051 Q21 to Q24, acceptance 2 and 3: the import monitor against the real platform database, through the
 * platform API's HTTP stack as the console's role. The rows are written as the worker's copy leaves them, for scratch
 * institutions: one served, one suspended, one on a shard in maintenance, and one with 1,000 imports. All are removed.
 */
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PlatformOps, type PlatformImport, type PlatformImports } from '@univarse/contracts';
import { createPlatformClient, type PlatformClient } from '@univarse/db';
import { IMPORT_FAILED_FOR_MS, IMPORT_STUCK_MS } from '@univarse/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { platformTestConfig } from '../../testing/platform-env.js';
import { hashPassword } from '../../modules/identity/password.js';
import { PlatformSessions } from '../identity/sessions.js';
import { createPlatformApp } from '../platform-app.js';
import { CONSOLE_DB } from '../platform-config.js';

const rootEnv = new URL('../../../../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

type Role = 'OWNER' | 'SUPER_ADMIN' | 'SUPPORT' | 'FINANCE' | 'READ_ONLY';
type Item = Extract<(typeof PlatformOps.inbox.response)['_output']['items'][number], { type: 'import_attention' }>;
const HOST = 'console.univarse.localhost';
const TAG = `impm-${randomBytes(4).toString('hex')}`;
const MINUTE = 60_000;
const DAY = 86_400_000;

let app: NestFastifyApplication;
let consoleDb: PlatformClient;
let migrator: PlatformClient;
const staff: string[] = [];
const cookies = new Map<Role, string>();
const t = { served: '', suspended: '', maintenance: '', many: '' };
let downShard = '';
/** Each import made for the served, suspended and maintenance institutions, by what it's for. */
const made = new Map<string, string>();

async function as(role: Role): Promise<string> {
  const known = cookies.get(role);
  if (known) return known;
  const { id } = await consoleDb.platformUser.create({ data: { email: `impm-${role.toLowerCase()}-${randomBytes(4).toString('hex')}@staff.test`, displayName: `Imports ${role}`, role, passwordHash: await hashPassword('Correct-Horse-Battery-9') }, select: { id: true } });
  staff.push(id);
  const now = new Date();
  const { token } = await consoleDb.$transaction((tx) => app.get(PlatformSessions).create(tx, id, { ip: '127.0.0.1', userAgent: 'test' }, { mfaAt: now, restricted: false, stepUpAt: now }));
  const cookie = `__Host-uv_console_sid=${token}`;
  cookies.set(role, cookie);
  return cookie;
}
async function call(path: string, role: Role | null = 'SUPPORT', method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET') {
  const res = await app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method,
      url: `/api/platform/v1${path}`,
      remoteAddress: `127.0.${String(randomInt(0, 255))}.${String(randomInt(1, 255))}`,
      headers: { host: HOST, ...(method === 'GET' ? {} : { 'sec-fetch-site': 'same-origin' }), ...(role ? { cookie: await as(role) } : {}) },
    });
  return { status: res.statusCode, text: res.body, body: JSON.parse(res.body || '{}') as Record<string, unknown> };
}
async function page(path: string): Promise<PlatformImports> {
  const r = await call(path);
  expect(r.status, r.text).toBe(200);
  return PlatformOps.imports.response.parse(r.body);
}
/** Every page of a list. */
async function all(path: string): Promise<PlatformImport[]> {
  const out: PlatformImport[] = [];
  let cursor: string | null = null;
  do {
    const p = await page(`${path}${path.includes('?') ? '&' : '?'}limit=100${cursor ? `&cursor=${cursor}` : ''}`);
    out.push(...p.data);
    cursor = p.page.nextCursor;
  } while (cursor);
  return out;
}
const inbox = async (role: Role = 'SUPPORT') =>
  PlatformOps.inbox.response.parse((await call('/inbox', role)).body).items.filter((i): i is Item => i.type === 'import_attention');
const named = (ids: readonly string[]) => [...made].filter(([, id]) => ids.includes(id)).map(([name]) => name).sort();

async function tenant(name: string, status: 'ACTIVE' | 'SUSPENDED', shardId: string): Promise<string> {
  return (await migrator.tenant.create({ data: { slug: `${TAG}-${name}`, legalName: `Monitor ${TAG} ${name}`, shortName: `M${name.toUpperCase()}`, type: 'UNIVERSITY', ownership: 'PRIVATE', status, shardId }, select: { id: true } })).id;
}
interface Made {
  name: string;
  tenantId: string;
  state: PlatformImport['state'];
  importer?: string;
  /** How long ago it last changed. */
  moved?: number;
  failure?: string;
}

beforeAll(async () => {
  app = await createPlatformApp(platformTestConfig({ CONSOLE_ALLOWLIST: '127.0.0.0/8' }));
  consoleDb = app.get(CONSOLE_DB);
  migrator = createPlatformClient(process.env.PLATFORM_MIGRATOR_URL!);
  const pool = (await migrator.shard.findUniqueOrThrow({ where: { name: 'pool-01' }, select: { id: true } })).id;
  const server = (await migrator.dbServer.findUniqueOrThrow({ where: { name: 'local' }, select: { id: true } })).id;
  const s = randomBytes(6).toString('hex');
  downShard = (await migrator.shard.create({ data: { name: `t-${s}`, kind: 'DEDICATED', secretRef: 'MONITOR_TEST_DATABASE_URL', region: 'local', serverId: server, database: `univarse_t_${s}`, capacity: 1, poolSize: 3, status: 'MAINTENANCE' }, select: { id: true } })).id;
  t.served = await tenant('served', 'ACTIVE', pool);
  t.suspended = await tenant('suspended', 'SUSPENDED', pool);
  t.maintenance = await tenant('maintenance', 'ACTIVE', downShard);
  t.many = await tenant('many', 'ACTIVE', pool);

  const now = Date.now();
  const rows: Made[] = [
    { name: 'reading', tenantId: t.served, state: 'READING' },
    { name: 'checking', tenantId: t.served, state: 'VALIDATING', moved: 8 * MINUTE },
    { name: 'adding', tenantId: t.served, state: 'COMMITTING', importer: 'staff.profiles' },
    { name: 'columns', tenantId: t.served, state: 'MAPPING', moved: 6 * DAY },
    { name: 'preview', tenantId: t.served, state: 'PREVIEW_READY', moved: 6 * DAY },
    { name: 'stuck', tenantId: t.served, state: 'VALIDATING', moved: IMPORT_STUCK_MS + 1000 },
    { name: 'stuck for 8 days', tenantId: t.served, state: 'COMMITTING', importer: 'staff.profiles', moved: 8 * DAY },
    { name: 'failed', tenantId: t.served, state: 'FAILED', moved: DAY, failure: 'import.file.encrypted' },
    { name: 'failed 8 days ago', tenantId: t.served, state: 'FAILED', moved: IMPORT_FAILED_FOR_MS + DAY, failure: 'import.failed' },
    { name: 'failed before codes were copied', tenantId: t.served, state: 'FAILED', moved: 2 * DAY },
    { name: 'done', tenantId: t.served, state: 'DONE', moved: 30 * DAY },
    { name: 'cancelled', tenantId: t.served, state: 'CANCELLED' },
    { name: 'expired', tenantId: t.served, state: 'EXPIRED' },
    { name: 'suspended, adding', tenantId: t.suspended, state: 'COMMITTING', moved: 30 * DAY },
    { name: 'suspended, preview', tenantId: t.suspended, state: 'PREVIEW_READY', moved: DAY },
    { name: 'suspended, failed', tenantId: t.suspended, state: 'FAILED', moved: DAY, failure: 'import.failed' },
    { name: 'maintenance, checking', tenantId: t.maintenance, state: 'VALIDATING', moved: DAY },
  ];
  await migrator.platformTenantImport.createMany({
    data: rows.map((r, n) => {
      const id = randomUUID();
      made.set(r.name, id);
      const changedAt = new Date(now - (r.moved ?? 0));
      return { id, tenantId: r.tenantId, importer: r.importer ?? 'org.units', state: r.state, createdAt: new Date(now - 40 * DAY - n * MINUTE), changedAt, endedAt: ['DONE', 'FAILED', 'CANCELLED', 'EXPIRED'].includes(r.state) ? changedAt : null, failure: r.failure ?? null, batches: r.state === 'COMMITTING' ? 12 : null, batchesDone: r.state === 'COMMITTING' ? 3 : 0 };
    }),
  });
  // 1,000 imports, four to each start time, so a page often ends between two that started together.
  const states = ['DONE', 'FAILED', 'MAPPING', 'CANCELLED'] as const;
  await migrator.platformTenantImport.createMany({
    data: Array.from({ length: 1000 }, (_, n) => {
      const at = new Date(now - 60 * DAY - Math.floor(n / 4) * MINUTE);
      const state = states[n % 4] ?? 'DONE';
      return { id: randomUUID(), tenantId: t.many, importer: n % 2 ? 'catalogue.courses' : 'catalogue.programmes', state, createdAt: at, changedAt: at, endedAt: state === 'MAPPING' ? null : at, failure: state === 'FAILED' ? 'import.failed' : null };
    }),
  });
});

afterAll(async () => {
  const ids = Object.values(t).filter(Boolean);
  await consoleDb.platformSession.updateMany({ where: { userId: { in: staff }, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: 'test_retired' } });
  await consoleDb.platformUser.updateMany({ where: { id: { in: staff } }, data: { role: 'READ_ONLY', isActive: false } });
  await migrator.platformTenantImport.deleteMany({ where: { tenantId: { in: ids } } });
  await migrator.tenant.deleteMany({ where: { id: { in: ids } } });
  if (downShard) await migrator.shard.delete({ where: { id: downShard } });
  await migrator.$disconnect();
  await app.close();
});

describe('who may read the imports, and that reading is all there is (Q21, Q24)', () => {
  it('every signed-in role, with platform.tenant.read; nobody without a session; an unknown institution is 404', async () => {
    for (const role of ['OWNER', 'SUPER_ADMIN', 'SUPPORT', 'FINANCE', 'READ_ONLY'] as const)
      for (const path of ['/imports', `/tenants/${t.served}/imports`]) expect([role, path, (await call(path, role)).status]).toEqual([role, path, 200]);
    for (const path of ['/imports', `/tenants/${t.served}/imports`]) expect([path, (await call(path, null)).status]).toEqual([path, 401]);
    expect((await call(`/tenants/${randomUUID()}/imports`)).status).toBe(404);
  });

  it('no route changes an import', async () => {
    const id = made.get('stuck') ?? '';
    for (const [method, path] of [['POST', '/imports'], ['DELETE', `/imports/${id}`], ['POST', `/imports/${id}/cancel`], ['POST', `/imports/${id}/retry`], ['GET', `/imports/${id}`], ['POST', `/tenants/${t.served}/imports`]] as const)
      expect([method, path, (await call(path, 'OWNER', method)).status]).toEqual([method, path, 404]);
  });

  it('the console’s role can’t write the copy, and the copy refuses anything but a code', async () => {
    await expect(consoleDb.platformTenantImport.update({ where: { id: made.get('stuck') ?? '' }, data: { state: 'DONE' } })).rejects.toThrow(/permission denied/);
    const failed = { where: { id: made.get('failed') ?? '' } };
    for (const failure of ['staff-list.xlsx', 'duplicate key value', 'import.File Name'])
      await expect(migrator.platformTenantImport.update({ ...failed, data: { failure } })).rejects.toThrow(/platform_tenant_import_failure_check/);
    await expect(migrator.platformTenantImport.update({ where: { id: made.get('done') ?? '' }, data: { failure: 'import.failed' } })).rejects.toThrow(/platform_tenant_import_failure_check/);
  });
});

describe('each import’s group (Q23, acceptance 2)', () => {
  const EXPECTED = {
    attention: ['failed', 'failed 8 days ago', 'failed before codes were copied', 'stuck', 'stuck for 8 days', 'suspended, failed'],
    working: ['adding', 'checking', 'maintenance, checking', 'reading', 'suspended, adding'],
    waiting: ['columns', 'preview', 'suspended, preview'],
    finished: ['cancelled', 'done', 'expired'],
  } as const;
  const mine = `q=${TAG}`;

  it('the filter and the group on each row agree, and every import is in exactly one', async () => {
    const everything = (await all(`/imports?${mine}`)).filter((i) => i.institution.id !== t.many);
    expect(everything).toHaveLength(made.size);
    for (const group of ['attention', 'working', 'waiting', 'finished'] as const) {
      const listed = (await all(`/imports?${mine}&group=${group}`)).filter((i) => i.institution.id !== t.many);
      expect([group, named(listed.map((i) => i.id))]).toEqual([group, [...EXPECTED[group]].sort()]);
      expect(listed.every((i) => i.group === group)).toBe(true);
      expect(everything.filter((i) => i.group === group).map((i) => i.id)).toEqual(listed.map((i) => i.id));
    }
  });

  it('an import the worker may not touch is paused; one that ended or failed isn’t', async () => {
    const paused = (await all(`/imports?${mine}`)).filter((i) => i.paused);
    expect(named(paused.map((i) => i.id))).toEqual(['maintenance, checking', 'suspended, adding', 'suspended, preview']);
  });

  it('shows the batches, the counts and the code', async () => {
    const rows = await all(`/tenants/${t.served}/imports`);
    const of = (name: string) => rows.find((i) => i.id === made.get(name));
    expect(of('adding')).toMatchObject({ batches: 12, batchesDone: 3, importer: 'staff.profiles', institution: { id: t.served, slug: `${TAG}-served`, name: 'MSERVED' } });
    expect(of('failed')?.failure).toBe('import.file.encrypted');
    expect(of('failed before codes were copied')?.failure).toBeNull();
  });
});

describe('the inbox (Q23, acceptance 3)', () => {
  it('holds the failures of the last 7 days and every stuck import, as the page and the institution’s section show them', async () => {
    const ids = new Set(made.values());
    const items = (await inbox()).filter((i) => ids.has(i.importId));
    expect(named(items.map((i) => i.importId))).toEqual(['failed', 'failed before codes were copied', 'stuck', 'stuck for 8 days', 'suspended, failed']);
    expect(items.filter((i) => i.reason === 'stuck').map((i) => i.importId).sort()).toEqual([made.get('stuck'), made.get('stuck for 8 days')].sort());
    const onPage = new Map((await all(`/imports?q=${TAG}&group=attention`)).map((i) => [i.id, i]));
    for (const i of items) {
      const section = (await all(`/tenants/${i.tenant.id}/imports?group=attention`)).find((x) => x.id === i.importId);
      expect(section).toEqual(onPage.get(i.importId));
      expect(section).toMatchObject({ group: 'attention', failure: i.failure, changedAt: i.since, importer: i.importer, institution: i.tenant });
    }
  });

  it('a stuck import leaves once it moves, and the 1,000 old ones were never there', async () => {
    const id = made.get('stuck') ?? '';
    const has = async () => (await inbox()).some((i) => i.importId === id);
    expect(await has()).toBe(true);
    const { changedAt } = await migrator.platformTenantImport.findUniqueOrThrow({ where: { id } });
    await migrator.platformTenantImport.update({ where: { id }, data: { changedAt: new Date() } });
    try {
      expect(await has()).toBe(false);
    } finally {
      await migrator.platformTenantImport.update({ where: { id }, data: { changedAt } });
    }
    expect((await inbox()).some((i) => i.tenant.id === t.many)).toBe(false);
  });
});

describe('filters and pages, with 1,000 imports (Q21, acceptance 3)', () => {
  it('walks every import once, newest first, whether the page ends between two that started together or not', async () => {
    // Four start together, and neither size is a multiple of four: pages end between two of them.
    for (const limit of [7, 90]) {
      const ids: string[] = [];
      const starts: string[] = [];
      let cursor: string | null = null;
      // The small page for a part of the way: 1,000 by sevens says nothing more.
      do {
        const p: PlatformImports = await page(`/tenants/${t.many}/imports?limit=${String(limit)}${cursor ? `&cursor=${cursor}` : ''}`);
        ids.push(...p.data.map((i) => i.id));
        starts.push(...p.data.map((i) => i.startedAt));
        cursor = p.page.nextCursor;
        expect(p.page.hasMore).toBe(cursor !== null);
      } while (cursor && (limit === 90 || ids.length < 70));
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.length).toBe(limit === 90 ? 1000 : 70);
      expect(starts).toEqual([...starts].sort().reverse());
    }
  });

  it('an import that moves between two pages is neither repeated nor does it hide another', async () => {
    const first = await page(`/tenants/${t.many}/imports?limit=10`);
    const last = first.data.at(-1);
    await migrator.platformTenantImport.update({ where: { id: last?.id ?? '' }, data: { changedAt: new Date() } });
    const second = await page(`/tenants/${t.many}/imports?limit=10&cursor=${first.page.nextCursor ?? ''}`);
    const whole = await page(`/tenants/${t.many}/imports?limit=20`);
    expect([...first.data, ...second.data].map((i) => i.id)).toEqual(whole.data.map((i) => i.id));
  });

  it('by institution (its name or subdomain, any case), by kind and by state, alone and together', async () => {
    expect(await all(`/imports?q=${TAG.toUpperCase()}-MANY&state=FAILED`)).toHaveLength(250);
    expect(await all(`/imports?q=Monitor%20${TAG}%20many&importer=catalogue.courses`)).toHaveLength(500);
    const both = await all(`/tenants/${t.many}/imports?importer=catalogue.programmes&state=MAPPING&group=waiting`);
    expect(both).toHaveLength(250);
    expect(both.every((i) => i.importer === 'catalogue.programmes' && i.state === 'MAPPING')).toBe(true);
    expect(await all(`/tenants/${t.many}/imports?state=DONE&group=waiting`)).toEqual([]);
  });

  it('a search’s wildcards are letters, and what isn’t a filter is refused', async () => {
    expect(await all(`/imports?q=${TAG.slice(0, 6)}%25many`)).toEqual([]);
    for (const bad of ['state=STUCK', 'group=all', 'importer=..%2F', 'q=x', 'tenantId=1', 'limit=0', 'limit=201'])
      expect([bad, (await call(`/imports?${bad}`)).status]).toEqual([bad, 400]);
    expect((await call(`/tenants/${t.many}/imports?q=${TAG}`)).status).toBe(400);
  });

  it('a page’s mark from another institution, or a made-up one, is refused', async () => {
    const { nextCursor } = (await page(`/tenants/${t.many}/imports?limit=5`)).page;
    expect(nextCursor).not.toBeNull();
    for (const [path, cursor] of [[`/tenants/${t.served}/imports`, nextCursor], ['/imports', 'bm90LW9uZQ']] as const) {
      const r = await call(`${path}?cursor=${cursor ?? ''}`);
      expect([r.status, r.body.code]).toEqual([400, 'request.invalid_cursor']);
    }
  });
});
