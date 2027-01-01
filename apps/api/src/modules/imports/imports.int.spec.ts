/**
 * Spec 0043 (P2-S2): the import framework against the real database and storage, through the tenant API and the
 * worker's runner (driven step by step here). Institutions here are their own (slug `imp-…`), removed at the end.
 */
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { keyProviderFrom, provisionTenantKey } from '@univarse/crypto';
import { createPlatformClient, createTenantShardClient, forTenant, projectUnitTypes, seedTenantBase, withTenantTx, type PlatformClient, type TenantShardClient } from '@univarse/db';
import { lagosToday, TEMPLATES } from '@univarse/domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../bootstrap.js';
import { loadConfig } from '../../config/config.js';
import { enrolTestTotp, resetReplayGuard, totpCode } from '../../testing/mfa-helpers.js';
import { testTree } from '../../testing/org-units.js';
import { pruneTestTenants } from '../../testing/tenant-cleanup.js';
import { WorkerModule } from '../../worker.module.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { FileStorage } from '../files/file-storage.js';
import { cacheKey, SettingsCache } from '../settings/settings-cache.js';
import { XLSX_MIME } from '../files/file-types.js';
import { hashPassword } from '../identity/password.js';
import { ImportMirror } from './import-mirror.js';
import { ImporterRegistry } from './importer.js';
import { ImportRunner } from './import-runner.js';
import { IMPORTS_PER_HOUR, STAGE_ROWS } from './imports.service.js';
import { readXlsx } from './read/xlsx.js';
import { writeXlsx } from './xlsx-write.js';

const rootEnv = new URL('../../../../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const PREFIX = 'imp-';
const PASSWORD = 'Correct-Horse-Battery-9';

let app: NestFastifyApplication;
let worker: INestApplicationContext;
let runner: ImportRunner;
let storage: FileStorage;
let migrator: PlatformClient;
let shard: TenantShardClient;
let poolId: string;

const today = () => lagosToday(new Date());
const ip = () => `127.${String(randomInt(1, 255))}.${String(randomInt(0, 255))}.${String(randomInt(1, 255))}`;

interface Res {
  status: number;
  headers: Record<string, string | string[] | number | undefined>;
  body: Record<string, unknown> & { code?: string; data?: unknown[] };
  text: string;
  setCookie: string[];
}
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

async function call(host: string, method: Method, url: string, opts: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Res> {
  const res = await app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method,
      url,
      remoteAddress: ip(),
      headers: {
        host,
        ...(method === 'GET' ? {} : { 'sec-fetch-site': 'same-origin' }),
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...opts.headers,
      },
      ...(opts.body !== undefined ? { payload: JSON.stringify(opts.body) } : {}),
    });
  const set = res.headers['set-cookie'];
  let body: Res['body'];
  try {
    body = res.body ? (JSON.parse(res.body) as Res['body']) : {};
  } catch {
    body = {};
  }
  return { status: res.statusCode, headers: res.headers, body, text: res.body, setCookie: Array.isArray(set) ? set : set ? [set] : [] };
}
const cookie = (r: Res, name: string) => (r.setCookie.find((c) => c.startsWith(`${name}=`) && c.length > name.length + 10) ?? '').split(';')[0] ?? '';

interface Person {
  id: string;
  username: string;
  secret: Buffer | null;
}
interface Inst {
  id: string;
  host: string;
  root: string;
  types: Map<string, string>;
  roles: Map<string, string>;
}

async function institution(): Promise<Inst> {
  const slug = `${PREFIX}${randomBytes(4).toString('hex')}`;
  const host = `${slug}.univarse.localhost`;
  const t = await migrator.tenant.create({ data: { slug, legalName: `Import Test University ${slug}`, shortName: 'ITU', type: 'UNIVERSITY', ownership: 'PRIVATE', status: 'ACTIVE', shardId: poolId }, select: { id: true } });
  await migrator.tenantDomain.create({ data: { tenantId: t.id, hostname: host, kind: 'SUBDOMAIN', verifiedAt: new Date() } });
  await provisionTenantKey(migrator, keyProviderFrom(loadConfig({ ...process.env, NODE_ENV: 'test' })), t.id);
  const roles = await withTenantTx(shard, t.id, async (tx) => {
    const ids = await seedTenantBase(tx, t.id, 'Import Test Root');
    await projectUnitTypes(tx, t.id, TEMPLATES.university.profile.unitTypes);
    const scoped = await tx.role.create({ data: { tenantId: t.id, key: 'UNIT_MANAGER', name: 'Unit manager', permissions: ['org.unit.view', 'org.unit.manage'], grantableAt: ['INSTITUTION', 'ORG_UNIT'] }, select: { id: true } });
    ids.set('UNIT_MANAGER', scoped.id);
    return ids;
  });
  const db = forTenant(shard, t.id);
  const root = (await db.orgUnit.findFirstOrThrow({ where: { parentId: null }, select: { id: true } })).id;
  const types = new Map((await db.unitType.findMany({ select: { id: true, key: true } })).map((x) => [x.key, x.id]));
  return { id: t.id, host, root, types, roles };
}

async function person(i: Inst, role: string, opts: { unit?: string } = {}): Promise<Person> {
  const db = forTenant(shard, i.id);
  const username = `IT-${randomBytes(3).toString('hex').toUpperCase()}`;
  const u = await db.userAccount.create({ data: { tenantId: i.id, username, displayName: `Person ${username}`, status: 'ACTIVE', email: `${username.toLowerCase()}@test.local`, passwordHash: await hashPassword(PASSWORD) }, select: { id: true } });
  const roleId = i.roles.get(role);
  if (!roleId) throw new Error(`no role ${role}`);
  // Spec 0044 Q14: a unit-only role (Dean, HOD, Lecturer) is granted on a department of its own unless a unit is given,
  // never the root: a root grant covers the whole tree.
  const { grantableAt } = await db.role.findUniqueOrThrow({ where: { id: roleId }, select: { grantableAt: true } });
  const ownDepartment = async () => {
    const code = `D${randomBytes(3).toString('hex').toUpperCase()}`;
    return (await testTree(shard, i.id, [{ ref: 'D', type: 'department', name: `Department ${code}`, code }])).D ?? '';
  };
  const unit = opts.unit ?? (grantableAt.includes('INSTITUTION') ? undefined : await ownDepartment());
  await db.roleAssignment.create({ data: { tenantId: i.id, userId: u.id, roleId, ...(unit ? { scopeType: 'ORG_UNIT', scopeId: unit } : { scopeType: 'INSTITUTION' }) } });
  return { id: u.id, username, secret: await enrolTestTotp(shard, i.id, u.id) };
}

async function signIn(i: Inst, p: Person, stepUp = false): Promise<string> {
  const login = await call(i.host, 'POST', '/api/v1/auth/login', { body: { username: p.username, password: PASSWORD } });
  expect(login.status).toBe(200);
  let sid = cookie(login, '__Host-uv_sid');
  if (p.secret) {
    await resetReplayGuard(shard, i.id, p.id);
    const v = await call(i.host, 'POST', '/api/v1/auth/mfa/verify', { cookie: cookie(login, '__Host-uv_mfa'), body: { code: totpCode(p.secret) } });
    expect(v.status).toBe(200);
    sid = cookie(v, '__Host-uv_sid');
    if (stepUp) {
      await resetReplayGuard(shard, i.id, p.id);
      const up = await call(i.host, 'POST', '/api/v1/auth/step-up', { cookie: sid, body: { password: PASSWORD, code: totpCode(p.secret) } });
      expect(up.status).toBe(200);
      sid = cookie(up, '__Host-uv_sid');
    }
  }
  return sid;
}

/** An import's file as the upload and scan would leave it: clean, in the clean bucket, the person's own. */
async function importFile(i: Inst, p: Person, content: string | Buffer, name = 'units.csv'): Promise<string> {
  const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  const type = name.endsWith('.xlsx') ? XLSX_MIME : 'text/csv';
  const id = randomUUID();
  const key = `tenants/${i.id}/c/${id}/${randomUUID()}`;
  await storage.put(storage.clean, key, bytes, type);
  await forTenant(shard, i.id).fileObject.create({
    data: { id, tenantId: i.id, bucketKey: key, cleanKey: key, originalName: name, mime: type, sizeBytes: BigInt(bytes.length), state: 'CLEAN', sha256: createHash('sha256').update(bytes).digest(), detectedType: type, ownerType: 'import', uploadedById: p.id },
  });
  return id;
}

const tref = (i: Inst) => ({ id: i.id, shardId: poolId });
const job = (i: Inst, id: string) => forTenant(shard, i.id).importJob.findUniqueOrThrow({ where: { id } });
const step = async (i: Inst, id: string) => runner.step(tref(i), id, (await job(i, id)).state);
const etag = async (i: Inst, sid: string, id: string) => String((await call(i.host, 'GET', `/api/v1/imports/${id}`, { cookie: sid })).headers.etag);

/** Starts an import of `text` and reads it; returns its id, in MAPPING. */
async function started(i: Inst, p: Person, sid: string, text: string): Promise<string> {
  const fileId = await importFile(i, p, text);
  const res = await call(i.host, 'POST', '/api/v1/imports', { cookie: sid, body: { importer: 'org.units', fileId } });
  expect(res.status, res.text).toBe(202);
  const id = String(res.body.id);
  await step(i, id);
  expect((await job(i, id)).state).toBe('MAPPING');
  return id;
}

/** Maps it and checks every row; returns the import, in PREVIEW_READY. */
async function checked(i: Inst, sid: string, id: string, layout: Record<string, unknown>, headerRow = 1, saveAs?: string) {
  const m = await call(i.host, 'PUT', `/api/v1/imports/${id}/mapping`, { cookie: sid, body: { sheet: 0, headerRow, layout, ...(saveAs ? { saveAs } : {}) }, headers: { 'if-match': await etag(i, sid, id) } });
  expect(m.status, m.text).toBe(202);
  await step(i, id);
  return job(i, id);
}

async function commit(i: Inst, sid: string, id: string, skip = false, key = randomUUID()) {
  return call(i.host, 'POST', `/api/v1/imports/${id}/commit`, { cookie: sid, body: { takesEffect: today(), skipRowsInError: skip }, headers: { 'if-match': await etag(i, sid, id), 'idempotency-key': key } });
}

// A levels sheet, shaped like the pilot's: a title, the header on row 3, a faculty with "Name (CODE)" repeated down its
// departments, one department without a code, a directorate under the institution (a dash for the faculty), a note.
const LEVELS_CSV = [
  'PILOT UNIVERSITY: FACULTIES AND DEPARTMENTS',
  '',
  'S/N,Faculty,Department,Dept. Code',
  '1,Faculty of Science (SCI),Computer Science,CSC',
  '2,Faculty of Science (SCI),Physics,PHY',
  '3,Faculty of Law (LAW),Public Law,',
  '4,—,Directorate of General Studies,GST',
  '*NOTE: computing moves to its own faculty in 2026/27,,,',
].join('\r\n');
const levels = (i: Inst) => ({
  kind: 'levels',
  levels: [
    { name: { column: 1 }, codeInName: true, typeId: i.types.get('faculty') },
    { name: { column: 2 }, code: { column: 3 }, typeId: i.types.get('department') },
  ],
  fillDown: true,
});

beforeAll(async () => {
  migrator = createPlatformClient(process.env.PLATFORM_MIGRATOR_URL!);
  shard = createTenantShardClient(process.env.TENANT_POOL_01_MIGRATOR_URL!);
  poolId = (await migrator.shard.findUniqueOrThrow({ where: { name: 'pool-01' }, select: { id: true } })).id;
  app = await createApp(loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent' }));
  worker = await NestFactory.createApplicationContext(
    WorkerModule.forRoot(loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent', IMPORT_INTERVAL_MS: '0', EXPORT_INTERVAL_MS: '0', OFFBOARDING_INTERVAL_MS: '0', NOTICE_RELAY_INTERVAL_MS: '0', NOTICE_COUNT_INTERVAL_MS: '0' }, 'worker'), { mailer: { send: () => Promise.resolve() }, subscribe: false }),
    { logger: false },
  );
  runner = worker.get(ImportRunner);
  storage = worker.get(FileStorage);
});

afterAll(async () => {
  for (const t of await migrator.tenant.findMany({ where: { slug: { startsWith: PREFIX } }, select: { id: true } })) {
    for (const key of await storage.listKeys(storage.clean, `tenants/${t.id}/`, 100)) await storage.remove(storage.clean, key);
    await migrator.platformTenantImport.deleteMany({ where: { tenantId: t.id } });
  }
  await Promise.all([shard.$disconnect(), migrator.$disconnect()]);
  await pruneTestTenants({ platformMigratorUrl: process.env.PLATFORM_MIGRATOR_URL, tenantMigratorUrl: process.env.TENANT_POOL_01_MIGRATOR_URL }, PREFIX);
  await worker.close();
  await app.close();
});

describe('[Q1–Q10, Q16] an import, end to end', () => {
  it('reads, maps (and saves the mapping), checks, previews, commits through the Structure’s use case, mirrors counts only, and a re-import creates nothing', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg, true);

    const id = await started(i, reg, sid, LEVELS_CSV);
    const v = await call(i.host, 'GET', `/api/v1/imports/${id}`, { cookie: sid });
    expect(v.body).toMatchObject({ state: 'MAPPING', fileName: 'units.csv', sheets: [{ index: 0, name: 'CSV', hidden: false, rows: 7 }], sameFileBefore: null });
    // Q5: the header row is suggested; no mapping is saved yet for these headers.
    const sheet = await call(i.host, 'GET', `/api/v1/imports/${id}/sheets/0`, { cookie: sid });
    expect(sheet.body).toMatchObject({ suggestedHeaderRow: 3, savedMapping: null });

    const after = await checked(i, sid, id, levels(i), 3, 'Registry structure sheet');
    expect(after).toMatchObject({ state: 'PREVIEW_READY', rows: 5, toCreate: 6, existing: 0, skipped: 1, errors: 0 });
    const rows = await call(i.host, 'GET', `/api/v1/imports/${id}/rows`, { cookie: sid });
    expect((rows.body.data as { n: number; outcome: string }[]).map((r) => [r.n, r.outcome])).toEqual([
      [4, 'CREATE'],
      [5, 'CREATE'],
      [6, 'CREATE'],
      [7, 'CREATE'],
      [8, 'SKIPPED'],
    ]);
    // The error report: no rows in error, so only its header; audited.
    const report = await call(i.host, 'GET', `/api/v1/imports/${id}/report`, { cookie: sid });
    expect([report.status, report.text.trim().split('\r\n').length]).toEqual([200, 1]);

    const c = await commit(i, sid, id);
    expect([c.status, c.body.state]).toEqual([202, 'COMMITTING']);
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'DONE', createdCount: 6 });

    // Q10: written as the Structure page writes: rules, history and the audit, marked with the import.
    const db = forTenant(shard, i.id);
    const units = await db.orgUnit.findMany({ where: { parentId: { not: null } }, select: { name: true, code: true, typeId: true, parentId: true } });
    expect(units.map((u) => u.code).sort()).toEqual(['CSC', 'GST', 'LAW', 'PHY', 'SCI', null].sort());
    expect(units.find((u) => u.code === 'GST')).toMatchObject({ typeId: i.types.get('directorate'), parentId: i.root });
    expect(await db.orgUnitChange.count({ where: { kind: 'CREATED', actorId: reg.id } })).toBe(6);
    const audits = await db.auditEvent.findMany({ where: { action: 'org.unit.created' }, select: { after: true, actorId: true } });
    expect(audits).toHaveLength(6);
    for (const a of audits) expect([a.actorId, (a.after as { importId?: string }).importId]).toEqual([reg.id, id]);

    // Q16: the platform sees the counts, never a file name or a value.
    const mirror = await migrator.platformTenantImport.findUniqueOrThrow({ where: { id } });
    expect(mirror).toMatchObject({ tenantId: i.id, importer: 'org.units', state: 'DONE', toCreate: 6, createdCount: 6 });
    expect(JSON.stringify(mirror)).not.toMatch(/units\.csv|Computer Science|GST/);

    // Q6, Q9: the same file again: the saved mapping is offered, the earlier import named, and nothing is new.
    const again = await started(i, reg, sid, LEVELS_CSV);
    const s2 = await call(i.host, 'GET', `/api/v1/imports/${again}/sheets/0`, { cookie: sid });
    expect((s2.body.savedMapping as { name: string } | null)?.name).toBe('Registry structure sheet');
    expect((await call(i.host, 'GET', `/api/v1/imports/${again}`, { cookie: sid })).body.sameFileBefore).toMatchObject({ id });
    expect(await checked(i, sid, again, levels(i), 3)).toMatchObject({ toCreate: 0, existing: 4, errors: 0 });
    expect((await commit(i, sid, again)).body.code).toBe('import.nothing_to_commit');
  });
});

describe('[Q-B1, Q-B2] UniVarse’s own template', () => {
  it('is a workbook made for the institution; filled in, it’s checked without a mapping step, and a row without a type says so', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg, true);
    const fac = await call(i.host, 'POST', '/api/v1/org/units', { cookie: sid, body: { parentId: i.root, typeId: i.types.get('faculty'), name: 'Faculty of Arts', code: 'ART' }, headers: { 'idempotency-key': randomUUID() } });
    expect(fac.status, fac.text).toBe(201);

    const t = await app.getHttpAdapter().getInstance().inject({ method: 'GET', url: '/api/v1/importers/org.units/template', remoteAddress: ip(), headers: { host: i.host, cookie: sid } });
    expect([t.statusCode, t.headers['content-type']]).toEqual([200, XLSX_MIME]);
    expect(String(t.headers['content-disposition'])).toContain('univarse-org-units-template.xlsx');
    const book = await readXlsx(new Uint8Array(t.rawPayload), { maxRows: 5000 });
    expect(book.sheets.map((s) => s.name)).toEqual(['Units', 'How to fill this in', 'Unit types', 'Units already in UniVarse']);
    expect(book.sheets[0]?.rows.map((r) => r.cells)).toEqual([['Name', 'Code', 'Sits under', 'Type', 'Description']]);
    const typeNames = book.sheets[2]?.rows.slice(1).map((r) => r.cells[0]) ?? [];
    expect(typeNames).toEqual(expect.arrayContaining(['Faculty', 'Department']));
    expect(book.sheets[3]?.rows.slice(1).map((r) => r.cells)).toEqual([['ART', 'Faculty of Arts', 'Faculty']]);
    const csv = await call(i.host, 'GET', '/api/v1/importers/org.units/template?format=csv', { cookie: sid });
    expect([csv.status, csv.text.replace(/^\uFEFF/, '').trim()]).toEqual([200, '"Name","Code","Sits under","Type","Description"']);

    // Filled in: the Units sheet, as Excel would save it; the other sheets come along and are left alone.
    const filled = await writeXlsx([
      {
        name: 'Units',
        rows: [
          ['Name', 'Code', 'Sits under', 'Type', 'Description'],
          ['Faculty of Science', 'SCI', '', 'Faculty', ''],
          ['Department of Physics', 'PHY', 'SCI', 'Department', ''],
          ['Department of History', 'HIS', 'ART', 'Department', ''],
          ['Works', 'WKS', '', '', ''],
        ],
      },
      { name: 'How to fill this in', rows: [['How to fill in the Units sheet']] },
    ]);
    const fileId = await importFile(i, reg, filled, 'units.xlsx');
    const res = await call(i.host, 'POST', '/api/v1/imports', { cookie: sid, body: { importer: 'org.units', fileId } });
    expect(res.status, res.text).toBe(202);
    const id = String(res.body.id);
    await step(i, id);
    expect((await job(i, id)).state).toBe('VALIDATING');
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'PREVIEW_READY', rows: 4, toCreate: 3, existing: 0, errors: 1 });
    const v = await call(i.host, 'GET', `/api/v1/imports/${id}`, { cookie: sid });
    expect(v.body.mapping).toMatchObject({ sheet: 0, headerRow: 1, fromTemplate: true, layout: { kind: 'list' } });
    const errs = await call(i.host, 'GET', `/api/v1/imports/${id}/rows?outcome=ERROR`, { cookie: sid });
    expect((errs.body.data as { n: number; errors: { code: string }[] }[]).map((r) => [r.n, r.errors.map((e) => e.code)])).toEqual([[5, ['import.org.type_missing']]]);
    const audit = await forTenant(shard, i.id).auditEvent.findFirstOrThrow({ where: { action: 'import.read', entityId: id }, select: { after: true } });
    expect(audit.after).toMatchObject({ template: true });

    // The person may still map it themselves; the template's mark goes with the mapping it described.
    const layout = { ...(v.body.mapping as { layout: Record<string, unknown> }).layout, defaultTypeId: i.types.get('directorate') };
    const remapped = await checked(i, sid, id, layout);
    expect(remapped).toMatchObject({ state: 'PREVIEW_READY', toCreate: 4, errors: 0 });
    expect((await call(i.host, 'GET', `/api/v1/imports/${id}`, { cookie: sid })).body.mapping).not.toHaveProperty('fromTemplate');

    // A file merely like the template (its headings reordered) goes to the mapping step.
    const like = await started(i, reg, sid, 'Code,Name,Sits under,Type,Description\r\nLAW,Faculty of Law,,Faculty,');
    expect((await job(i, like)).mapping).toBeNull();
    // The guard still lets no step be skipped: only READING may go straight to VALIDATING.
    await expect(forTenant(shard, i.id).importJob.update({ where: { id: like }, data: { state: 'PREVIEW_READY' } })).rejects.toThrow(/only go forward/);
  });

  it('is the route’s 404 for someone who may not import units', async () => {
    const i = await institution();
    const lec = await person(i, 'LECTURER');
    const sid = await signIn(i, lec);
    for (const q of ['', '?format=csv']) expect((await call(i.host, 'GET', `/api/v1/importers/org.units/template${q}`, { cookie: sid })).status).toBe(404);
    const reg = await signIn(i, await person(i, 'REGISTRAR'));
    expect((await call(i.host, 'GET', '/api/v1/importers/org.units/template?format=pdf', { cookie: reg })).status).toBe(400);
  });
});

describe('[spec 0051 Q22, acceptance 1] what the platform is told', () => {
  /** Every text and JSON value in the platform's database, searched: the marker may be nowhere, whatever the table. */
  async function heldByPlatform(marker: string): Promise<string[]> {
    const tables = await migrator.$queryRaw<{ name: string }[]>`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
    expect(tables.map((t) => t.name)).toContain('platform_tenant_import');
    const found: string[] = [];
    for (const { name } of tables) {
      const [r] = await migrator.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM public."${name}" AS t WHERE strpos(lower(t::text), $1) > 0`, marker.toLowerCase());
      if (r && r.n > 0n) found.push(name);
    }
    return found;
  }
  const mirror = (id: string) => migrator.platformTenantImport.findUniqueOrThrow({ where: { id } });

  it('a file’s name, a value and an error’s message reach nothing on the platform’s side; the fixed code does', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg, true);
    const [inName, inValue, inError] = ['nm', 'vl', 'er'].map((m) => `${m}${randomBytes(8).toString('hex')}`) as [string, string, string];

    // A value and a file's name, in an import that gets to its preview.
    const fileId = await importFile(i, reg, ['Name,Code', `Faculty of ${inValue},SCI`].join('\n'), `${inName}.csv`);
    const id = String((await call(i.host, 'POST', '/api/v1/imports', { cookie: sid, body: { importer: 'org.units', fileId } })).body.id);
    await step(i, id);
    await checked(i, sid, id, { kind: 'list', name: { column: 0 }, code: { column: 1 }, defaultTypeId: i.types.get('faculty') });
    expect(await mirror(id)).toMatchObject({ state: 'PREVIEW_READY', toCreate: 1, failure: null });

    // An error whose message quotes the value, three times: the import fails.
    const importer = worker.get(ImporterRegistry).get('org.units');
    if (!importer) throw new Error('no importer');
    const broken = vi.spyOn(importer, 'check').mockRejectedValue(new Error(`duplicate key: ${inError}`));
    try {
      await call(i.host, 'PUT', `/api/v1/imports/${id}/mapping`, { cookie: sid, body: { sheet: 0, headerRow: 1, layout: { kind: 'list', name: { column: 0 }, defaultTypeId: i.types.get('faculty') } }, headers: { 'if-match': await etag(i, sid, id) } });
      for (let n = 0; n < 3; n++) await step(i, id);
    } finally {
      broken.mockRestore();
    }
    expect(await mirror(id)).toMatchObject({ state: 'FAILED', failure: 'import.failed' });

    // And a text that reached the import's own `failure` is not passed on.
    const row = await forTenant(shard, i.id).importJob.findUniqueOrThrow({ where: { id } });
    await worker.get(ImportMirror).write(i.id, { ...row, failure: `${inName}.csv` });
    expect((await mirror(id)).failure).toBe('import.failed');

    for (const marker of [inName, inValue, inError]) expect([marker, await heldByPlatform(marker)]).toEqual([marker, []]);
    // The search itself finds what is there.
    expect(await heldByPlatform(id)).toContain('platform_tenant_import');
  });

  it('a file that can’t be read passes on its own code', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg, true);
    const fileId = await importFile(i, reg, Buffer.from('not a workbook'), 'units.xlsx');
    const id = String((await call(i.host, 'POST', '/api/v1/imports', { cookie: sid, body: { importer: 'org.units', fileId } })).body.id);
    await step(i, id);
    const { failure } = await job(i, id);
    expect(failure).toMatch(/^import\.file\./);
    expect(await mirror(id)).toMatchObject({ state: 'FAILED', failure });
  });

  it('when it last moved is the import’s own time; the clean-up after the retention doesn’t move it', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg, true);
    const id = await started(i, reg, sid, 'Name\nFaculty of Law');
    const db = forTenant(shard, i.id);
    expect((await mirror(id)).changedAt).toEqual((await job(i, id)).updatedAt);
    // Copied again with nothing changed: the copy's own time moves, the import's doesn't.
    const before = await mirror(id);
    await worker.get(ImportMirror).write(i.id, await job(i, id), new Date(before.updatedAt.getTime() + 60_000));
    const after = await mirror(id);
    expect([after.changedAt, after.updatedAt > before.updatedAt]).toEqual([before.changedAt, true]);

    const cancel = await call(i.host, 'POST', `/api/v1/imports/${id}/cancel`, { cookie: sid, headers: { 'if-match': await etag(i, sid, id) } });
    expect(cancel.status, cancel.text).toBeLessThan(300);
    const ended = (await job(i, id)).endedAt;
    await db.importJob.update({ where: { id }, data: { purgeAfter: new Date(Date.now() - 1000) } });
    await runner.pass(new Date(Date.now() + 5 * 60_000));
    const done = await job(i, id);
    expect(done.rowsPurgedAt).not.toBeNull();
    expect(done.updatedAt.getTime()).toBeGreaterThan(ended?.getTime() ?? Infinity);
    expect(await mirror(id)).toMatchObject({ state: 'CANCELLED', changedAt: ended });
  });

  it('an import picked up and tried again hasn’t moved, so one that fails every time can show as stuck', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg, true);
    const id = await started(i, reg, sid, 'Name\nFaculty of Law');
    const layout = { kind: 'list', name: { column: 0 }, defaultTypeId: i.types.get('faculty') };
    expect((await call(i.host, 'PUT', `/api/v1/imports/${id}/mapping`, { cookie: sid, body: { sheet: 0, headerRow: 1, layout }, headers: { 'if-match': await etag(i, sid, id) } })).status).toBe(202);
    await worker.get(ImportMirror).write(i.id, await job(i, id));
    const { changedAt } = await mirror(id);
    const importer = worker.get(ImporterRegistry).get('org.units');
    if (!importer) throw new Error('no importer');
    const broken = vi.spyOn(importer, 'check').mockRejectedValueOnce(new Error('down'));
    const later = new Date(changedAt.getTime() + 11 * 60_000);
    try {
      await runner.step(tref(i), id, 'VALIDATING', later);
    } finally {
      broken.mockRestore();
    }
    expect(await job(i, id)).toMatchObject({ state: 'VALIDATING', attempts: 1, updatedAt: later });
    expect(await mirror(id)).toMatchObject({ state: 'VALIDATING', changedAt });
    // It works at last: that's a move.
    const done = new Date(later.getTime() + 60_000);
    await runner.step(tref(i), id, 'VALIDATING', done);
    expect(await mirror(id)).toMatchObject({ state: 'PREVIEW_READY', changedAt: done });
  });

  it('one that ended more than a day ago while nothing was copied is copied when the worker is back', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const id = await started(i, reg, await signIn(i, reg, true), 'Name\nFaculty of Law');
    expect((await mirror(id)).state).toBe('MAPPING');
    const ended = new Date(Date.now() - 30 * 3_600_000);
    await forTenant(shard, i.id).importJob.update({ where: { id }, data: { state: 'CANCELLED', endedAt: ended, purgeAfter: new Date(Date.now() + 86_400_000), updatedAt: ended, version: { increment: 1 } } });
    await runner.pass();
    expect(await mirror(id)).toMatchObject({ state: 'CANCELLED', changedAt: ended });
  });
});

describe('[Q10, Q11, Q12] commits', () => {
  it('needs the rows in error skipped (with their dependants), goes back to the preview when the data changed, and one runs at a time', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg, true);
    const list = { kind: 'list', name: { column: 0 }, code: { column: 1 }, parent: { column: 2 }, type: { column: 3 }, defaultTypeId: i.types.get('department') };
    // A directorate may not hold a department: row 3 is in error, and row 4 (under it) with it.
    const csv = ['Name,Code,Parent,Type', 'Works,WKS,,Directorate', 'Physics,PHY,WKS,Department', 'Physics Lab,PHL,PHY,Unit', 'Faculty of Arts,ART,,Faculty'].join('\n');
    const id = await started(i, reg, sid, csv);
    expect(await checked(i, sid, id, list)).toMatchObject({ toCreate: 2, errors: 2 });
    expect((await commit(i, sid, id)).body.code).toBe('import.has_errors');
    // Without step-up, refused before anything else.
    const plain = await signIn(i, reg);
    const noStep = await call(i.host, 'POST', `/api/v1/imports/${id}/commit`, { cookie: plain, body: { takesEffect: today(), skipRowsInError: true }, headers: { 'if-match': await etag(i, sid, id), 'idempotency-key': randomUUID() } });
    expect(noStep.status).toBe(428);

    // Q11: one commit per importer at a time.
    const other = await started(i, reg, sid, ['Name,Code,Parent,Type', 'Faculty of Medicine,MED,,Faculty'].join('\n'));
    await checked(i, sid, other, list);
    const key = randomUUID();
    expect((await commit(i, sid, id, true, key)).status).toBe(202);
    expect((await commit(i, sid, other)).body.code).toBe('import.commit_busy');
    // The same key again answers with the same commit.
    const replay = await call(i.host, 'POST', `/api/v1/imports/${id}/commit`, { cookie: sid, body: { takesEffect: today(), skipRowsInError: true }, headers: { 'if-match': await etag(i, sid, id), 'idempotency-key': key } });
    expect([replay.status, replay.headers['idempotent-replayed']]).toEqual([202, 'true']);
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'DONE', createdCount: 2 });
    const codes = (await forTenant(shard, i.id).orgUnit.findMany({ where: { parentId: { not: null } }, select: { code: true } })).map((u) => u.code).sort();
    expect(codes).toEqual(['ART', 'WKS']);

    // Q12: a code taken between the preview and the commit: nothing is written, and the preview says why.
    await checked(i, sid, other, list);
    await forTenant(shard, i.id).importJob.update({ where: { id: other }, data: { updatedAt: new Date() } });
    const unit = await call(i.host, 'POST', '/api/v1/org/units', { cookie: sid, body: { parentId: i.root, typeId: i.types.get('faculty'), name: 'Medicine (made by hand)', code: 'MED' }, headers: { 'idempotency-key': randomUUID() } });
    expect(unit.status).toBe(201);
    expect((await commit(i, sid, other)).status).toBe(202);
    await step(i, other);
    const back = await job(i, other);
    // The hand-made unit now holds MED: the row matches it ("already there"), so there's nothing left to write.
    expect(back).toMatchObject({ state: 'PREVIEW_READY', commitProblem: 'import.nothing_to_commit', toCreate: 0, existing: 1 });
    expect(await forTenant(shard, i.id).orgUnit.count({ where: { code: 'MED' } })).toBe(1);
  });
});

describe('[Q13] who may see and do what', () => {
  it('rows outside a person’s part are errors; another registrar sees it; a lecturer and another institution get 404', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const regSid = await signIn(i, reg, true);
    const fac = await call(i.host, 'POST', '/api/v1/org/units', { cookie: regSid, body: { parentId: i.root, typeId: i.types.get('faculty'), name: 'Faculty of Science', code: 'SCI' }, headers: { 'idempotency-key': randomUUID() } });
    const manager = await person(i, 'UNIT_MANAGER', { unit: String(fac.body.id) });
    const mSid = await signIn(i, manager, true);
    const list = { kind: 'list', name: { column: 0 }, code: { column: 1 }, parent: { column: 2 }, defaultTypeId: i.types.get('department') };
    const id = await started(i, manager, mSid, ['Name,Code,Parent', 'Physics,PHY,SCI', 'Faculty of Arts,ART,'].join('\n'));
    await checked(i, mSid, id, { ...list, type: undefined });
    const rows = (await call(i.host, 'GET', `/api/v1/imports/${id}/rows`, { cookie: mSid })).body.data as { n: number; outcome: string; errors: { code: string }[] }[];
    expect(rows.map((r) => [r.n, r.outcome, r.errors.map((e) => e.code)])).toEqual([
      [2, 'CREATE', []],
      [3, 'ERROR', ['import.org.out_of_scope']],
    ]);

    // The registrar holds the permission across the institution: they see it. A lecturer doesn't: 404, and no importers.
    expect((await call(i.host, 'GET', `/api/v1/imports/${id}`, { cookie: regSid })).status).toBe(200);
    const lecturer = await person(i, 'LECTURER');
    const lSid = await signIn(i, lecturer);
    expect((await call(i.host, 'GET', `/api/v1/imports/${id}`, { cookie: lSid })).status).toBe(404);
    expect((await call(i.host, 'GET', '/api/v1/importers', { cookie: lSid })).body.data).toEqual([]);
    expect((await call(i.host, 'POST', '/api/v1/imports', { cookie: lSid, body: { importer: 'org.units', fileId: randomUUID() } })).body.code).toBe('import.importer_unknown');

    // Another institution's registrar: the same 404 as an import that doesn't exist.
    const b = await institution();
    const bReg = await person(b, 'REGISTRAR');
    const bSid = await signIn(b, bReg);
    const elsewhere = await call(b.host, 'GET', `/api/v1/imports/${id}`, { cookie: bSid });
    const missing = await call(b.host, 'GET', `/api/v1/imports/${randomUUID()}`, { cookie: bSid });
    expect([elsewhere.status, elsewhere.body.code]).toEqual([missing.status, missing.body.code]);
    expect(elsewhere.status).toBe(404);
  });
});

describe('[06 §7, spec 0047 C10] imports have a limit of their own', () => {
  it('30 starts an hour for each person, counted before the file is looked at; another person has their own', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    const start = (cookie: string) => call(i.host, 'POST', '/api/v1/imports', { cookie, body: { importer: 'org.units', fileId: randomUUID() } });
    for (let n = 0; n < IMPORTS_PER_HOUR; n++) expect((await start(sid)).body.code).toBe('import.file_not_found');
    const refused = await start(sid);
    expect([refused.status, refused.body.code]).toEqual([429, 'request.rate_limited']);
    expect(IMPORTS_PER_HOUR).toBe(30);

    const other = await person(i, 'REGISTRAR');
    expect((await start(await signIn(i, other))).body.code).toBe('import.file_not_found');
  });
});

describe('[Q2, Q4, Q5] a read or a check in several transactions', () => {
  /** An import waiting to be read. */
  async function waiting() {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    const res = await call(i.host, 'POST', '/api/v1/imports', { cookie: sid, body: { importer: 'org.units', fileId: await importFile(i, reg, LEVELS_CSV) } });
    expect(res.status, res.text).toBe(202);
    const id = String(res.body.id);
    const rows = async () => (await forTenant(shard, i.id).importRow.findMany({ where: { importId: id }, orderBy: [{ sheet: 'asc' }, { n: 'asc' }], select: { sheet: true, n: true, cells: true } }));
    return { i, sid, id, rows };
  }
  /**
   * Runs `act` just before the step's nth transaction. A read: 1 claims it, 2 finds the file, 3 clears, 4 stages, 5 ends
   * the step. A check: 1 claims it, 2 checks, 3 writes the outcomes, 4 ends the step.
   */
  async function stepWith(i: Inst, id: string, nth: number, act: () => Promise<void>, now = new Date()): Promise<void> {
    const { state } = await job(i, id);
    const shards = worker.get(ShardRegistry);
    const tx = shards.tx.bind(shards);
    let calls = 0;
    const spy = vi.spyOn(shards, 'tx').mockImplementation(async (...args: Parameters<typeof tx>) => {
      if (++calls === nth) await act();
      return tx(...args);
    });
    try {
      await runner.step(tref(i), id, state, now);
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBeGreaterThanOrEqual(nth);
  }

  it('one that stops part-way is done again, and leaves nothing of the first try', async () => {
    const { i, id, rows } = await waiting();
    await stepWith(i, id, 5, () => Promise.reject(new Error('the worker stopped')));
    expect(await job(i, id)).toMatchObject({ state: 'READING', attempts: 1, leaseToken: null });
    const first = await rows();
    expect(first).toHaveLength(7);
    // More than one transaction's worth left behind, and nothing the file has.
    await forTenant(shard, i.id).importRow.createMany({ data: Array.from({ length: STAGE_ROWS + 1 }, (_, k) => ({ tenantId: i.id, importId: id, sheet: 9, n: k + 1, cells: ['left'] })) });
    await step(i, id);
    expect((await job(i, id)).state).toBe('MAPPING');
    expect(await rows()).toEqual(first);
  });

  it('a cancel stops it before its next transaction, and each one renews the lease', async () => {
    for (const [nth, staged] of [[3, 0], [4, 0], [5, 7]] as const) {
      const { i, sid, id, rows } = await waiting();
      const began = new Date(Date.now() - 4 * 60_000);
      await stepWith(
        i,
        id,
        nth,
        async () => {
          if (nth > 3) expect((await job(i, id)).leaseUntil?.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
          const res = await call(i.host, 'POST', `/api/v1/imports/${id}/cancel`, { cookie: sid });
          expect(res.status, res.text).toBe(200);
        },
        began,
      );
      expect((await job(i, id)).state).toBe('CANCELLED');
      expect(await rows()).toHaveLength(staged);
    }
  });

  it('a check that stops part-way shows nothing and is done again; a cancel stops it before it writes', async () => {
    const outcomes = async (i: Inst, id: string) =>
      (await forTenant(shard, i.id).importRow.findMany({ where: { importId: id, outcome: { not: null } }, orderBy: { n: 'asc' }, select: { n: true, outcome: true } })).map((r) => [r.n, r.outcome]);
    const mapped = async () => {
      const w = await waiting();
      await step(w.i, w.id);
      const m = await call(w.i.host, 'PUT', `/api/v1/imports/${w.id}/mapping`, { cookie: w.sid, body: { sheet: 0, headerRow: 3, layout: levels(w.i) }, headers: { 'if-match': await etag(w.i, w.sid, w.id) } });
      expect(m.status, m.text).toBe(202);
      return w;
    };
    const a = await mapped();
    await stepWith(a.i, a.id, 4, () => Promise.reject(new Error('the worker stopped')));
    expect(await job(a.i, a.id)).toMatchObject({ state: 'VALIDATING', rows: null, leaseToken: null });
    expect((await call(a.i.host, 'GET', `/api/v1/imports/${a.id}/rows`, { cookie: a.sid })).status).toBe(409);
    // A row it had judged otherwise is judged again.
    await forTenant(shard, a.i.id).importRow.updateMany({ where: { importId: a.id, n: 4 }, data: { outcome: 'ERROR' } });
    await step(a.i, a.id);
    expect(await job(a.i, a.id)).toMatchObject({ state: 'PREVIEW_READY', rows: 5, toCreate: 6, skipped: 1, errors: 0 });
    expect(await outcomes(a.i, a.id)).toEqual([[4, 'CREATE'], [5, 'CREATE'], [6, 'CREATE'], [7, 'CREATE'], [8, 'SKIPPED']]);

    const b = await mapped();
    await stepWith(b.i, b.id, 3, async () => {
      expect((await call(b.i.host, 'POST', `/api/v1/imports/${b.id}/cancel`, { cookie: b.sid })).status).toBe(200);
    });
    expect((await job(b.i, b.id)).state).toBe('CANCELLED');
    expect(await outcomes(b.i, b.id)).toEqual([]);
  });

  it('each step has three tries of its own, however often the import was checked before', async () => {
    const { i, sid, id } = await waiting();
    const stopped = () => Promise.reject(new Error('the worker stopped'));
    const map = async () => {
      const m = await call(i.host, 'PUT', `/api/v1/imports/${id}/mapping`, { cookie: sid, body: { sheet: 0, headerRow: 3, layout: levels(i) }, headers: { 'if-match': await etag(i, sid, id) } });
      expect(m.status, m.text).toBe(202);
    };
    await stepWith(i, id, 2, stopped);
    await stepWith(i, id, 2, stopped);
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'MAPPING', attempts: 0 });
    for (let k = 0; k < 2; k++) {
      await map();
      await stepWith(i, id, 2, stopped);
      await stepWith(i, id, 2, stopped);
      expect((await job(i, id)).state).toBe('VALIDATING');
      await step(i, id);
      expect((await job(i, id)).state).toBe('PREVIEW_READY');
    }
    await map();
    for (let k = 0; k < 3; k++) await stepWith(i, id, 2, stopped);
    expect(await job(i, id)).toMatchObject({ state: 'FAILED', failure: 'import.failed' });
  });
});

describe('[Q14, Q15] what’s kept, and where values never go', () => {
  it('the report neutralises formulas; a refused file logs no value; unfinished imports expire; finished ones lose their rows and file, and keep their record', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg, true);
    const marker = `MARKER${randomBytes(4).toString('hex')}`;
    const list = { kind: 'list', name: { column: 0 }, code: { column: 1 }, type: { column: 2 }, defaultTypeId: i.types.get('department') };
    // A row in error whose cells start like formulas.
    const id = await started(i, reg, sid, ['Name,Code,Type', `"=HYPERLINK(""http://x.test"",""${marker}"")",HYP,Teaching Hospital`, '@SUM(1),SUM,Faculty'].join('\n'));
    await checked(i, sid, id, list);
    const report = await call(i.host, 'GET', `/api/v1/imports/${id}/report`, { cookie: sid });
    // trim() also takes the byte-order mark the report starts with.
    const lines = report.text.trim().split('\r\n');
    expect(lines[0]).toBe('"Row","Why it can’t be imported","Name","Code","Type"');
    expect(lines[1]).toMatch(/^"2","Not one of the institution’s unit types\. \(Teaching Hospital\)","'=HYPERLINK/);

    // A file that isn't UTF-8 is refused with a code; the worker's logs and the import carry no value from it.
    const spy = vi.spyOn(Logger.prototype, 'warn');
    const bad = randomUUID();
    const bytes = Buffer.concat([Buffer.from(`Name\n${marker}`, 'utf8'), Buffer.from([0xff, 0xfe])]);
    const key = `tenants/${i.id}/c/${bad}/${randomUUID()}`;
    await storage.put(storage.clean, key, bytes, 'text/csv');
    await forTenant(shard, i.id).fileObject.create({
      data: { id: bad, tenantId: i.id, bucketKey: key, cleanKey: key, originalName: 'bad.csv', mime: 'text/csv', sizeBytes: BigInt(bytes.length), state: 'CLEAN', sha256: createHash('sha256').update(bytes).digest(), detectedType: 'text/csv', ownerType: 'import', uploadedById: reg.id },
    });
    const res = await call(i.host, 'POST', '/api/v1/imports', { cookie: sid, body: { importer: 'org.units', fileId: bad } });
    await step(i, String(res.body.id));
    const failed = await job(i, String(res.body.id));
    expect([failed.state, failed.failure]).toEqual(['FAILED', 'import.file.not_utf8']);
    expect(JSON.stringify(spy.mock.calls)).not.toContain(marker);
    spy.mockRestore();
    const view = await call(i.host, 'GET', `/api/v1/imports/${String(res.body.id)}`, { cookie: sid });
    expect(view.text).not.toContain(marker);

    // Q14: an unfinished import past its 7 days expires; a finished one past retention loses its rows and its file.
    const db = forTenant(shard, i.id);
    await db.importJob.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await runner.pass(new Date());
    expect((await job(i, id)).state).toBe('EXPIRED');
    await runner.pass(new Date(Date.now() + 1000));
    const purged = await job(i, id);
    expect(purged.rowsPurgedAt).not.toBeNull();
    expect(await db.importRow.count({ where: { importId: id } })).toBe(0);
    expect((await db.fileObject.findUniqueOrThrow({ where: { id: purged.fileId } })).state).toBe('DELETED');
    expect((await call(i.host, 'GET', `/api/v1/imports/${id}`, { cookie: sid })).body).toMatchObject({ id, state: 'EXPIRED' });
  });

  it('[spec 0050 Q6] a finished import’s rows and file go at the institution’s own time, never after the 30 days', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    const db = forTenant(shard, i.id);
    const days = (n: number) => new Date(Date.now() + n * 86_400_000);
    /** As the setting's route would leave it, and heard by the worker. */
    const keepFor = async (value: number) => {
      const where = { tenantId_key_scopeKey: { tenantId: i.id, key: 'imports.retentionDays', scopeKey: 'INSTITUTION' } };
      await db.setting.upsert({ where, create: { tenantId: i.id, key: 'imports.retentionDays', value, version: 1 }, update: { value } });
      worker.get(SettingsCache).evict(cacheKey(i.id, 'INSTITUTION', 'imports.retentionDays'));
    };
    const cancelled = async () => {
      const id = await started(i, reg, sid, 'Name,Code,Type\nKept,KPT,Faculty');
      expect((await call(i.host, 'POST', `/api/v1/imports/${id}/cancel`, { cookie: sid })).status).toBe(200);
      const j = await job(i, id);
      expect(Math.round((j.purgeAfter!.getTime() - j.endedAt!.getTime()) / 86_400_000)).toBe(30);
      return id;
    };
    // This institution's clean-up alone, at a later date: a whole pass then would end other institutions' imports too.
    const cleanUp = (at: number) => (runner as unknown as { purge(t: { id: string; shardId: string }, now: Date): Promise<number> }).purge(tref(i), days(at));
    const purged = async (id: string) => (await job(i, id)).rowsPurgedAt !== null;

    const first = await cancelled();
    expect([await cleanUp(10), await purged(first)]).toEqual([0, false]);
    // A shorter time covers what's already held.
    await keepFor(7);
    expect([await cleanUp(6.9), await purged(first)]).toEqual([0, false]);
    expect([await cleanUp(7.1), await purged(first)]).toEqual([1, true]);
    expect((await db.fileObject.findUniqueOrThrow({ where: { id: (await job(i, first)).fileId } })).state).toBe('DELETED');
    // One that can't be read as valid (90 days) stops no clean-up, and keeps nothing past the import's own date.
    await keepFor(90);
    const second = await cancelled();
    expect([await cleanUp(29.9), await purged(second)]).toEqual([0, false]);
    expect([await cleanUp(30.1), await purged(second)]).toEqual([1, true]);
    // The import's own date still counts when it's the earlier of the two.
    await keepFor(30);
    const third = await cancelled();
    await db.importJob.update({ where: { id: third }, data: { purgeAfter: days(10) } });
    expect([await cleanUp(9.9), await purged(third)]).toEqual([0, false]);
    expect([await cleanUp(10.1), await purged(third)]).toEqual([1, true]);
  });
});
