/**
 * Spec 0044 PR B (acceptance 13 to 15): the staff importer against the real database, through the tenant API and the
 * worker's runner (driven step by step). The worker writes in batches of 3 rows here, so a handful of people spans
 * several batches. Institutions here are their own (slug `sim-…`), removed at the end.
 */
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { keyProviderFrom, provisionTenantKey } from '@univarse/crypto';
import {
  createPlatformClient,
  createTenantShardClient,
  forTenant,
  projectStaff,
  projectUnitTypes,
  seedTenantBase,
  withTenantTx,
  type PlatformClient,
  type TenantShardClient,
} from '@univarse/db';
import { lagosToday, staffProjection, TEMPLATES } from '@univarse/domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../bootstrap.js';
import { loadConfig } from '../../config/config.js';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { enrolTestTotp, resetReplayGuard, totpCode } from '../../testing/mfa-helpers.js';
import { testTree } from '../../testing/org-units.js';
import { pruneTestTenants } from '../../testing/tenant-cleanup.js';
import { WorkerModule } from '../../worker.module.js';
import { FileStorage } from '../files/file-storage.js';
import { XLSX_MIME } from '../files/file-types.js';
import { hashPassword } from '../identity/password.js';
import { ImportRunner } from '../imports/import-runner.js';
import { STAGE_ROWS } from '../imports/imports.service.js';
import { readXlsx } from '../imports/read/xlsx.js';
import { writeXlsx } from '../imports/xlsx-write.js';
import { StaffImporter } from './staff.importer.js';
import { StaffService } from './staff.service.js';

const rootEnv = new URL('../../../../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const PREFIX = 'sim-';
const PASSWORD = 'Correct-Horse-Battery-9';

let app: NestFastifyApplication;
let worker: INestApplicationContext;
let runner: ImportRunner;
let storage: FileStorage;
let importer: StaffImporter;
let staffService: StaffService;
let migrator: PlatformClient;
let shard: TenantShardClient;
let poolId: string;

const today = () => lagosToday(new Date());
const ip = () =>
  `127.${String(randomInt(1, 255))}.${String(randomInt(0, 255))}.${String(randomInt(1, 255))}`;

interface Res {
  status: number;
  headers: Record<string, string | string[] | number | undefined>;
  body: Record<string, unknown> & { code?: string; data?: unknown[] };
  text: string;
  setCookie: string[];
}

async function call(
  host: string,
  method: 'GET' | 'POST' | 'PUT',
  url: string,
  opts: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Res> {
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
  return {
    status: res.statusCode,
    headers: res.headers,
    body,
    text: res.body,
    setCookie: Array.isArray(set) ? set : set ? [set] : [],
  };
}
const cookie = (r: Res, name: string) =>
  (r.setCookie.find((c) => c.startsWith(`${name}=`) && c.length > name.length + 10) ?? '').split(
    ';',
  )[0] ?? '';

interface Person {
  id: string;
  username: string;
  secret: Buffer | null;
}
interface Inst {
  id: string;
  host: string;
  roles: Map<string, string>;
  units: Record<string, string>;
}

const db = (i: { id: string }) => forTenant(shard, i.id);

/** An institution with its staff groups projected, a faculty with two departments, and a directorate. */
async function institution(): Promise<Inst> {
  const slug = `${PREFIX}${randomBytes(4).toString('hex')}`;
  const host = `${slug}.univarse.localhost`;
  const t = await migrator.tenant.create({
    data: {
      slug,
      legalName: `Staff Import Test ${slug}`,
      shortName: 'SIT',
      type: 'UNIVERSITY',
      ownership: 'PRIVATE',
      status: 'ACTIVE',
      shardId: poolId,
    },
    select: { id: true },
  });
  await migrator.tenantDomain.create({
    data: { tenantId: t.id, hostname: host, kind: 'SUBDOMAIN', verifiedAt: new Date() },
  });
  await provisionTenantKey(
    migrator,
    keyProviderFrom(loadConfig({ ...process.env, NODE_ENV: 'test' })),
    t.id,
  );
  const profile = TEMPLATES.university.profile;
  const roles = await withTenantTx(shard, t.id, async (tx) => {
    const ids = await seedTenantBase(tx, t.id, `Staff Import Test ${slug}`);
    await projectUnitTypes(tx, t.id, profile.unitTypes);
    await projectStaff(tx, t.id, staffProjection(profile));
    return ids;
  });
  const units = await testTree(shard, t.id, [
    { ref: 'SCI', type: 'faculty', name: 'Faculty of Science', code: 'SCI' },
    {
      ref: 'CSC',
      type: 'department',
      name: 'Department of Computer Science',
      code: 'CSC',
      parent: 'SCI',
    },
    {
      ref: 'CYB',
      type: 'department',
      name: 'Department of Cybersecurity',
      code: 'CYB',
      parent: 'SCI',
    },
    { ref: 'GST', type: 'directorate', name: 'Directorate of General Studies', code: 'GST' },
  ]);
  return { id: t.id, host, roles, units };
}

async function person(
  i: Inst,
  role: string,
  opts: { unit?: string | undefined } = {},
): Promise<Person> {
  const username = `SI-${randomBytes(3).toString('hex').toUpperCase()}`;
  const u = await db(i).userAccount.create({
    data: {
      tenantId: i.id,
      username,
      displayName: `Person ${username}`,
      status: 'ACTIVE',
      email: `${username.toLowerCase()}@test.local`,
      passwordHash: await hashPassword(PASSWORD),
    },
    select: { id: true },
  });
  const roleId = i.roles.get(role);
  if (!roleId) throw new Error(`no role ${role}`);
  await db(i).roleAssignment.create({
    data: {
      tenantId: i.id,
      userId: u.id,
      roleId,
      ...(opts.unit ? { scopeType: 'ORG_UNIT', scopeId: opts.unit } : { scopeType: 'INSTITUTION' }),
    },
  });
  return { id: u.id, username, secret: await enrolTestTotp(shard, i.id, u.id) };
}

async function signIn(i: Inst, p: Person, stepUp = true): Promise<string> {
  const login = await call(i.host, 'POST', '/api/v1/auth/login', {
    body: { username: p.username, password: PASSWORD },
  });
  expect(login.status).toBe(200);
  await resetReplayGuard(shard, i.id, p.id);
  const v = await call(i.host, 'POST', '/api/v1/auth/mfa/verify', {
    cookie: cookie(login, '__Host-uv_mfa'),
    body: { code: totpCode(p.secret!) },
  });
  expect(v.status).toBe(200);
  let sid = cookie(v, '__Host-uv_sid');
  if (stepUp) {
    await resetReplayGuard(shard, i.id, p.id);
    const up = await call(i.host, 'POST', '/api/v1/auth/step-up', {
      cookie: sid,
      body: { password: PASSWORD, code: totpCode(p.secret!) },
    });
    expect(up.status).toBe(200);
    sid = cookie(up, '__Host-uv_sid');
  }
  return sid;
}

async function importFile(
  i: Inst,
  p: Person,
  content: string | Buffer,
  name = 'staff.csv',
): Promise<string> {
  const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  const type = name.endsWith('.xlsx') ? XLSX_MIME : 'text/csv';
  const id = randomUUID();
  const key = `tenants/${i.id}/c/${id}/${randomUUID()}`;
  await storage.put(storage.clean, key, bytes, type);
  await db(i).fileObject.create({
    data: {
      id,
      tenantId: i.id,
      bucketKey: key,
      cleanKey: key,
      originalName: name,
      mime: type,
      sizeBytes: BigInt(bytes.length),
      state: 'CLEAN',
      sha256: createHash('sha256').update(bytes).digest(),
      detectedType: type,
      ownerType: 'import',
      uploadedById: p.id,
    },
  });
  return id;
}

const tref = (i: Inst) => ({ id: i.id, shardId: poolId });
const job = (i: Inst, id: string) => db(i).importJob.findUniqueOrThrow({ where: { id } });
const step = async (i: Inst, id: string) => runner.step(tref(i), id, (await job(i, id)).state);
const etag = async (i: Inst, sid: string, id: string) =>
  String((await call(i.host, 'GET', `/api/v1/imports/${id}`, { cookie: sid })).headers.etag);

// Columns: 0 Staff No., 1 Name, 2 Rank, 3 Department, 4 Email, 5 Phone, 6 Status, 7 Admin Role
const HEAD = 'Staff No.,Name,Rank,Department,Email,Phone,Status,Admin Role';
const LAYOUT = {
  kind: 'staff',
  staffNumber: { column: 0 },
  fullName: { column: 1 },
  rank: { column: 2 },
  unit: { column: 3 },
  email: { column: 4 },
  phone: { column: 5 },
  employmentType: { column: 6 },
  office: { column: 7 },
};
const csv = (...rows: string[]) => [HEAD, ...rows].join('\r\n');
/** A person the file names, the surname before a comma (a certain split), in CSC unless told. */
const line = (no: string, unit = 'CSC', office = '') =>
  `${no},"Okafor, Ada",Lecturer I,${unit},,,Part-time,${office}`;

/** Starts an import of `text`, reads it, maps it and checks it: in PREVIEW_READY. */
async function previewed(
  i: Inst,
  p: Person,
  sid: string,
  text: string,
  layout: Record<string, unknown> = LAYOUT,
) {
  const fileId = await importFile(i, p, text);
  const res = await call(i.host, 'POST', '/api/v1/imports', {
    cookie: sid,
    body: { importer: 'staff.profiles', fileId },
  });
  expect(res.status, res.text).toBe(202);
  const id = String(res.body.id);
  await step(i, id);
  expect((await job(i, id)).state).toBe('MAPPING');
  const m = await call(i.host, 'PUT', `/api/v1/imports/${id}/mapping`, {
    cookie: sid,
    body: { sheet: 0, headerRow: 1, layout },
    headers: { 'if-match': await etag(i, sid, id) },
  });
  expect(m.status, m.text).toBe(202);
  await step(i, id);
  expect((await job(i, id)).state).toBe('PREVIEW_READY');
  return id;
}

async function commit(i: Inst, sid: string, id: string, skip = false) {
  return call(i.host, 'POST', `/api/v1/imports/${id}/commit`, {
    cookie: sid,
    body: { takesEffect: today(), skipRowsInError: skip },
    headers: { 'if-match': await etag(i, sid, id), 'idempotency-key': randomUUID() },
  });
}

const staffNumbers = async (i: Inst) =>
  (
    await db(i).staffProfile.findMany({
      select: { staffNumber: true },
      orderBy: { staffNumber: 'asc' },
    })
  ).map((s) => s.staffNumber);
const rowsOf = async (i: Inst, id: string) =>
  db(i).importRow.findMany({
    where: { importId: id, n: { gt: 1 } },
    orderBy: { n: 'asc' },
    select: { n: true, outcome: true, batch: true, doneAt: true, notes: true, preview: true },
  });

beforeAll(async () => {
  migrator = createPlatformClient(process.env.PLATFORM_MIGRATOR_URL!);
  shard = createTenantShardClient(process.env.TENANT_POOL_01_MIGRATOR_URL!);
  poolId = (
    await migrator.shard.findUniqueOrThrow({ where: { name: 'pool-01' }, select: { id: true } })
  ).id;
  app = await createApp(loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent' }));
  worker = await NestFactory.createApplicationContext(
    WorkerModule.forRoot(
      loadConfig(
        {
          ...process.env,
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          IMPORT_INTERVAL_MS: '0',
          IMPORT_BATCH_ROWS: '3',
          // A turn is one batch; `step` called directly still runs to the end.
          IMPORT_TURN_MS: '1',
          EXPORT_INTERVAL_MS: '0',
          OFFBOARDING_INTERVAL_MS: '0',
          NOTICE_RELAY_INTERVAL_MS: '0',
          NOTICE_COUNT_INTERVAL_MS: '0',
        },
        'worker',
      ),
      { mailer: { send: () => Promise.resolve() }, subscribe: false },
    ),
    { logger: false },
  );
  runner = worker.get(ImportRunner);
  storage = worker.get(FileStorage);
  importer = worker.get(StaffImporter);
  staffService = worker.get(StaffService);
}, 60_000);

afterAll(async () => {
  for (const t of await migrator.tenant.findMany({
    where: { slug: { startsWith: PREFIX } },
    select: { id: true },
  })) {
    for (const key of await storage.listKeys(storage.clean, `tenants/${t.id}/`, 100))
      await storage.remove(storage.clean, key);
    await migrator.platformTenantImport.deleteMany({ where: { tenantId: t.id } });
  }
  await Promise.all([shard.$disconnect(), migrator.$disconnect()]);
  await pruneTestTenants(
    {
      platformMigratorUrl: process.env.PLATFORM_MIGRATOR_URL,
      tenantMigratorUrl: process.env.TENANT_POOL_01_MIGRATOR_URL,
    },
    PREFIX,
  );
  await worker.close();
  await app.close();
});

describe('[13] value maps and names hold the commit', () => {
  it('suggests only a rank’s abbreviation, never an employment term; holds the commit until every value is mapped and every guessed split confirmed', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    const id = await previewed(
      i,
      reg,
      sid,
      csv(
        'PU/AC/0001,Ada Obi,SL,CSC,ADA@EXAMPLE.TEST,08000000001,Full-time,',
        'AC0010,Bola EZE,Professor,Comp. Sci.,,+234 800 000 0010,Part-time,HOD',
        ',Vacant,Lecturer II,CSC,,,Advertised Sept 2025,',
      ),
    );
    expect(
      (await call(i.host, 'GET', `/api/v1/imports/${id}`, { cookie: sid })).body,
    ).toMatchObject({
      held: { values: 4, names: 0 },
      counts: { rows: 3, toCreate: 0, skipped: 1, errors: 2 },
    });
    const values = await call(i.host, 'GET', `/api/v1/imports/${id}/values`, { cookie: sid });
    expect(values.status).toBe(200);
    const v = (
      values.body.data as {
        field: string;
        value: string;
        status: string;
        suggestion: string | null;
      }[]
    ).map((x) => [x.field, x.value, x.status, x.suggestion]);
    expect(v).toEqual([
      ['employmentType', 'Full-time', 'unknown', null],
      ['employmentType', 'Part-time', 'exact', null],
      ['office', 'HOD', 'unknown', null],
      ['rank', 'Professor', 'exact', null],
      ['rank', 'SL', 'suggested', 'Senior Lecturer'],
      ['unit', 'Comp. Sci.', 'unknown', null],
      ['unit', 'CSC', 'exact', null],
    ]);
    // Q23: a value not mapped holds the commit, rows in error skipped or not.
    const held = await commit(i, sid, id, true);
    expect([held.status, held.body.code]).toEqual([422, 'import.values_unmapped']);

    // Mapped (the employment term by the person, the rank as suggested): the guessed name split now holds it.
    const mapped = {
      ...LAYOUT,
      rank: { column: 2, values: [{ from: 'SL', to: 'Senior Lecturer' }] },
      unit: { column: 3, values: [{ from: 'Comp. Sci.', to: 'CSC' }] },
      employmentType: { column: 6, values: [{ from: 'Full-time', to: 'Permanent/Pensionable' }] },
      office: { column: 7, values: [{ from: 'HOD', to: 'Head of Department' }] },
    };
    const m = await call(i.host, 'PUT', `/api/v1/imports/${id}/mapping`, {
      cookie: sid,
      body: { sheet: 0, headerRow: 1, layout: mapped },
      headers: { 'if-match': await etag(i, sid, id) },
    });
    expect(m.status).toBe(202);
    await step(i, id);
    expect(
      (await call(i.host, 'GET', `/api/v1/imports/${id}`, { cookie: sid })).body,
    ).toMatchObject({ held: { values: 0, names: 1 }, counts: { toCreate: 2, errors: 0 } });
    const rows = await call(i.host, 'GET', `/api/v1/imports/${id}/rows?outcome=CREATE`, {
      cookie: sid,
    });
    expect(
      (
        rows.body.data as {
          n: number;
          staff: unknown;
          unit: unknown;
          warnings: { code: string }[];
        }[]
      ).map((r) => [r.n, r.unit, r.staff, r.warnings.map((w) => w.code)]),
    ).toEqual([
      [
        2,
        null,
        expect.objectContaining({
          staffNumber: 'PU/AC/0001',
          surname: 'Obi',
          firstName: 'Ada',
          nameFrom: 'proposed',
          confirmed: false,
          rank: 'Senior Lecturer',
          employmentType: 'Permanent/Pensionable',
        }),
        ['import.staff.name_to_confirm'],
      ],
      [
        3,
        null,
        expect.objectContaining({
          staffNumber: 'AC0010',
          surname: 'EZE',
          nameFrom: 'capitals',
          offices: [
            {
              office: 'Head of Department',
              unit: { id: i.units.CSC, name: 'Department of Computer Science' },
            },
          ],
        }),
        [],
      ],
    ]);
    const names = await commit(i, sid, id);
    expect([names.status, names.body.code]).toEqual([422, 'import.names_unconfirmed']);

    // Confirmed as proposed: nothing holds it; it commits, creating accounts that nobody is emailed about (Q26).
    const c = await call(i.host, 'POST', `/api/v1/imports/${id}/names`, {
      cookie: sid,
      body: { rows: [2] },
      headers: { 'if-match': await etag(i, sid, id) },
    });
    expect(c.status, c.text).toBe(200);
    expect(c.body).toMatchObject({ held: null });
    const after = await call(i.host, 'GET', `/api/v1/imports/${id}/rows?outcome=CREATE`, {
      cookie: sid,
    });
    expect(
      (after.body.data as { staff: { confirmed: boolean }; warnings: unknown[] }[])[0],
    ).toMatchObject({ staff: { confirmed: true }, warnings: [] });
    const ok = await commit(i, sid, id);
    expect(ok.status, ok.text).toBe(202);
    await step(i, id);
    expect(await job(i, id)).toMatchObject({
      state: 'DONE',
      createdCount: 3,
      batches: 1,
      batchesDone: 1,
    });
    const made = await db(i).staffProfile.findMany({
      orderBy: { staffNumber: 'asc' },
      select: {
        staffNumber: true,
        surname: true,
        user: { select: { status: true, email: true, phone: true, username: true } },
      },
    });
    expect(made).toEqual([
      {
        staffNumber: 'AC0010',
        surname: 'EZE',
        user: {
          status: 'PENDING_ACTIVATION',
          email: null,
          phone: '+2348000000010',
          username: 'AC0010',
        },
      },
      {
        staffNumber: 'PU/AC/0001',
        surname: 'Obi',
        user: {
          status: 'PENDING_ACTIVATION',
          email: 'ada@example.test',
          phone: '+2348000000001',
          username: 'PU/AC/0001',
        },
      },
    ]);
    const hod = await db(i).appointment.findMany({
      select: { unitId: true, reason: true, office: { select: { key: true } } },
    });
    expect(hod).toEqual([
      {
        unitId: i.units.CSC,
        reason: 'Recorded from the staff import',
        office: { key: 'department_head' },
      },
    ]);
    // Nothing is emailed: no invitation, no appointment notice to an account never activated.
    expect(await db(i).outboxEvent.count({ where: { type: { contains: 'mail' } } })).toBe(0);
    const audit = await db(i).auditEvent.findFirstOrThrow({
      where: { action: 'import.committed', entityId: id },
    });
    expect(audit.after).toMatchObject({ created: 3, staff: 2, accounts: 2, appointments: 1 });

    // A second import of the same file adds nothing: everyone is already there.
    const again = await previewed(
      i,
      reg,
      sid,
      csv(
        'PU/AC/0001,Ada Obi,SL,CSC,ADA@EXAMPLE.TEST,08000000001,Full-time,',
        'AC0010,Bola EZE,Professor,Comp. Sci.,,+234 800 000 0010,Part-time,HOD',
        ',Vacant,Lecturer II,CSC,,,Advertised Sept 2025,',
      ),
      mapped,
    );
    expect(await job(i, again)).toMatchObject({ toCreate: 0, existing: 2, skipped: 1, errors: 0 });
    expect([(await commit(i, sid, again)).body.code]).toEqual(['import.nothing_to_commit']);
  });
});

describe('[14] the batched commit', () => {
  it('lands a joint appointment across a batch boundary in one batch; a worker killed mid-commit resumes at the first batch not done and writes none twice', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    // P3 is listed twice (CYB, then CSC at the end, as the pilot's joint appointment is).
    const id = await previewed(
      i,
      reg,
      sid,
      csv(
        line('P1'),
        line('P2'),
        line('P3', 'CYB'),
        line('P4'),
        line('P5'),
        line('P6'),
        line('P7'),
        line('P3', 'CSC'),
      ),
    );
    expect(await job(i, id)).toMatchObject({ toCreate: 8, errors: 0 });
    expect((await commit(i, sid, id)).status).toBe(202);

    // The worker dies writing the second batch: its fourth person fails mid-write.
    let calls = 0;
    const real = staffService.createWithin.bind(staffService);
    const kill = vi.spyOn(staffService, 'createWithin').mockImplementation(async (...args) => {
      calls++;
      if (calls === 4) throw new Error('worker killed');
      return real(...args);
    });
    await step(i, id);
    kill.mockRestore();
    // Batches of 3 rows, whole people: [P1, P2], [P3 ×2, P4], [P5, P6, P7].
    const planned = await rowsOf(i, id);
    expect(planned.map((r) => [r.n, r.batch])).toEqual([
      [2, 1],
      [3, 1],
      [4, 2],
      [5, 2],
      [6, 3],
      [7, 3],
      [8, 3],
      [9, 2],
    ]);
    expect(await job(i, id)).toMatchObject({ state: 'COMMITTING', batches: 3, batchesDone: 1 });
    expect(await staffNumbers(i)).toEqual(['P1', 'P2']);
    expect(planned.filter((r) => r.doneAt !== null).map((r) => r.n)).toEqual([2, 3]);

    // The next pass resumes at batch 2.
    await step(i, id);
    expect(await job(i, id)).toMatchObject({
      state: 'DONE',
      batches: 3,
      batchesDone: 3,
      createdCount: 7,
      toCreate: 8,
    });
    expect(await staffNumbers(i)).toEqual(['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7']);
    const p3 = await db(i).staffProfile.findFirstOrThrow({
      where: { staffNumber: 'P3' },
      select: { units: { select: { unitId: true, isPrimary: true } } },
    });
    expect(p3.units.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))).toEqual([
      { unitId: i.units.CYB, isPrimary: true },
      { unitId: i.units.CSC, isPrimary: false },
    ]);
    const audits = await db(i).auditEvent.findMany({
      where: { entityId: id, action: { in: ['import.batch.committed', 'import.committed'] } },
      orderBy: { occurredAt: 'asc' },
      select: { action: true, after: true },
    });
    expect(audits.map((a) => [a.action, (a.after as { batch?: number }).batch ?? null])).toEqual([
      ['import.batch.committed', 1],
      ['import.batch.committed', 2],
      ['import.batch.committed', 3],
      ['import.committed', null],
    ]);
    // A written row's done mark can't be undone.
    await expect(
      db(i).importRow.updateMany({ where: { importId: id, n: 2 }, data: { doneAt: null } }),
    ).rejects.toThrow(/stays written/);
  });

  it('a person taken by someone else meanwhile stops the import at that batch, the batches before it written; skipped, the rest is written', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const admin = await person(i, 'INSTITUTION_ADMIN');
    const sid = await signIn(i, reg);
    const adminSid = await signIn(i, admin);
    const id = await previewed(
      i,
      reg,
      sid,
      csv(line('Q1'), line('Q2'), line('Q3'), line('Q4'), line('Q5'), line('Q6')),
    );
    expect((await commit(i, sid, id)).status).toBe(202);
    // As the second batch is about to be checked, someone adds Q5 through the Staff page.
    let checks = 0;
    const real = importer.check.bind(importer);
    const spy = vi.spyOn(importer, 'check').mockImplementation(async (ctx, rows, layout) => {
      checks++;
      if (checks === 3) {
        const r = await call(i.host, 'POST', '/api/v1/staff', {
          cookie: adminSid,
          body: {
            staffNumber: 'Q5',
            surname: 'ELSEWHERE',
            firstName: 'Someone',
            primaryUnitId: i.units.CYB,
          },
          headers: { 'idempotency-key': randomUUID() },
        });
        expect(r.status, r.text).toBe(201);
      }
      return real(ctx, rows, layout);
    });
    await step(i, id);
    spy.mockRestore();
    expect(await job(i, id)).toMatchObject({
      state: 'PREVIEW_READY',
      commitProblem: 'import.data_changed',
      batchesDone: 1,
      batches: null,
      createdCount: 3,
    });
    expect(await staffNumbers(i)).toEqual(['Q1', 'Q2', 'Q3', 'Q5']);
    const rows = await rowsOf(i, id);
    expect(rows.map((r) => [r.n, r.outcome, r.doneAt !== null])).toEqual([
      [2, 'CREATE', true],
      [3, 'CREATE', true],
      [4, 'CREATE', true],
      [5, 'CREATE', false],
      [6, 'ERROR', false],
      [7, 'CREATE', false],
    ]);
    expect((rows[4]?.notes as { errors: { code: string }[] }).errors.map((e) => e.code)).toContain(
      'import.row.changed_meanwhile',
    );

    // Committed again, skipping that row: the rest is written, nothing twice; Q5 stays the other person's.
    const again = await commit(i, sid, id, true);
    expect(again.status, again.text).toBe(202);
    await step(i, id);
    expect(await job(i, id)).toMatchObject({
      state: 'DONE',
      createdCount: 5,
      existing: 1,
      errors: 0,
    });
    expect(await staffNumbers(i)).toEqual(['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6']);
    expect(
      (
        await db(i).staffProfile.findFirstOrThrow({
          where: { staffNumber: 'Q5' },
          select: { surname: true },
        })
      ).surname,
    ).toBe('ELSEWHERE');
  });

  /**
   * One step, with `act` run just before its nth transaction. A plan's: 1 claims it, 2 checks, 3 writes the outcomes and the
   * batches, and 4 makes the plan or goes back to the preview.
   */
  async function stepWith(i: Inst, id: string, nth: number, act: () => Promise<void>): Promise<void> {
    const shards = worker.get(ShardRegistry);
    const tx = shards.tx.bind(shards);
    let calls = 0;
    const spy = vi.spyOn(shards, 'tx').mockImplementation(async (...args: Parameters<typeof tx>) => {
      if (++calls === nth) await act();
      return tx(...args);
    });
    try {
      await step(i, id);
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBeGreaterThanOrEqual(nth);
  }
  const stopped = () => Promise.reject(new Error('the worker stopped'));

  it('a plan that stops part-way writes nobody, and is made again without its old marks', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    const id = await previewed(i, reg, sid, csv(line('R1'), line('R2'), line('R3'), line('R4')));
    expect((await commit(i, sid, id)).status).toBe(202);
    await stepWith(i, id, 4, stopped);
    expect(await job(i, id)).toMatchObject({ state: 'COMMITTING', batches: null, batchesDone: 0, commitProblem: null });
    expect((await rowsOf(i, id)).map((r) => r.batch)).toEqual([1, 1, 1, 2]);
    expect(await staffNumbers(i)).toEqual([]);
    // R2 is added by someone else meanwhile: already there, so it's in no batch of the new plan.
    const added = await call(i.host, 'POST', '/api/v1/staff', { cookie: sid, body: { staffNumber: 'R2', surname: 'ELSEWHERE', firstName: 'Someone', primaryUnitId: i.units.CYB }, headers: { 'idempotency-key': randomUUID() } });
    expect(added.status, added.text).toBe(201);
    await step(i, id);
    expect((await rowsOf(i, id)).map((r) => [r.outcome, r.batch])).toEqual([['CREATE', 1], ['EXISTS', null], ['CREATE', 1], ['CREATE', 1]]);
    expect(await job(i, id)).toMatchObject({ state: 'DONE', batches: 1, createdCount: 3, existing: 1 });
    expect(await staffNumbers(i)).toEqual(['R1', 'R2', 'R3', 'R4']);
  });

  it('a row that becomes a heading after a commit went back is in no batch of the next', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    const id = await previewed(i, reg, sid, csv(line('H1'), line('H2'), line('H3'), line('H4')));
    expect((await commit(i, sid, id)).status).toBe(202);
    // H3 is added by someone else once the plan is made: the first batch writes nobody, and the import goes back.
    await stepWith(i, id, 5, async () => {
      const added = await call(i.host, 'POST', '/api/v1/staff', { cookie: sid, body: { staffNumber: 'H3', surname: 'ELSEWHERE', firstName: 'Someone', primaryUnitId: i.units.CYB }, headers: { 'idempotency-key': randomUUID() } });
      expect(added.status, added.text).toBe(201);
    });
    expect(await job(i, id)).toMatchObject({ state: 'PREVIEW_READY', commitProblem: 'import.data_changed', batchesDone: 0 });
    expect((await rowsOf(i, id)).map((r) => r.batch)).toEqual([1, 1, null, 2]);
    const m = await call(i.host, 'PUT', `/api/v1/imports/${id}/mapping`, { cookie: sid, body: { sheet: 0, headerRow: 2, layout: LAYOUT }, headers: { 'if-match': await etag(i, sid, id) } });
    expect(m.status, m.text).toBe(202);
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'PREVIEW_READY', rows: 3, toCreate: 2, existing: 1 });
    expect((await commit(i, sid, id)).status).toBe(202);
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'DONE', createdCount: 2 });
    expect(await staffNumbers(i)).toEqual(['H2', 'H3', 'H4']);
  });

  it('rows in error since the preview are shown before anything is written, even when the worker stops while going back', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    const id = await previewed(i, reg, sid, csv(line('S1'), line('S2', 'CYB'), line('S3')));
    expect(await job(i, id)).toMatchObject({ toCreate: 3, errors: 0 });
    // The person agreed to skip rows in error, having seen none.
    expect((await commit(i, sid, id, true)).status).toBe(202);
    await db(i).orgUnit.update({ where: { id: i.units.CYB ?? '' }, data: { state: 'ARCHIVED' } });
    await stepWith(i, id, 4, stopped);
    // Its new error is written; only going back wasn't.
    expect((await rowsOf(i, id)).map((r) => r.outcome)).toEqual(['CREATE', 'ERROR', 'CREATE']);
    expect((await job(i, id)).state).toBe('COMMITTING');
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'PREVIEW_READY', commitProblem: 'import.data_changed', toCreate: 2, errors: 1, batches: null });
    expect(await staffNumbers(i)).toEqual([]);
    // Its audit gives the reason, and no count it can't know.
    const audit = await db(i).auditEvent.findFirstOrThrow({ where: { action: 'import.commit.returned', entityId: id }, select: { after: true } });
    expect(audit.after).toEqual({ importer: 'staff.profiles', problem: 'import.data_changed' });
    // Seen now, and skipped.
    expect((await commit(i, sid, id, true)).status).toBe(202);
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'DONE', createdCount: 2, errors: 1, commitProblem: null });
    expect(await staffNumbers(i)).toEqual(['S1', 'S3']);
  });

  it('a department renamed before the commit is shown to be mapped, and holds the next one', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    const id = await previewed(i, reg, sid, csv(line('V1'), line('V2', 'Department of Cybersecurity')));
    expect(await job(i, id)).toMatchObject({ toCreate: 2, held: null });
    expect((await commit(i, sid, id, true)).status).toBe(202);
    await db(i).orgUnit.update({ where: { id: i.units.CYB ?? '' }, data: { name: 'Department of Cyber Defence' } });
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'PREVIEW_READY', commitProblem: 'import.data_changed', toCreate: 1, errors: 1, held: { values: 1, names: 0 } });
    const values = (await call(i.host, 'GET', `/api/v1/imports/${id}/values`, { cookie: sid })).body.data as { field: string; value: string; status: string }[];
    expect(values.filter((v) => v.field === 'unit').map((v) => [v.value, v.status])).toEqual([['CSC', 'exact'], ['Department of Cybersecurity', 'unknown']]);
    const again = await commit(i, sid, id, true);
    expect([again.status, again.body.code]).toEqual([422, 'import.values_unmapped']);
    const audit = await db(i).auditEvent.findFirstOrThrow({ where: { action: 'import.commit.returned', entityId: id }, select: { after: true } });
    expect(audit.after).toMatchObject({ problem: 'import.data_changed', newErrors: 1 });
    expect(await staffNumbers(i)).toEqual([]);
  });

  it('cancelled while it’s planned, it writes nobody', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    for (const nth of [3, 4]) {
      const id = await previewed(i, reg, sid, csv(line(`T${String(nth)}`)));
      expect((await commit(i, sid, id)).status).toBe(202);
      await stepWith(i, id, nth, async () => {
        expect((await call(i.host, 'POST', `/api/v1/imports/${id}/cancel`, { cookie: sid })).status).toBe(200);
      });
      expect(await job(i, id)).toMatchObject({ state: 'CANCELLED', batches: null });
    }
    expect(await staffNumbers(i)).toEqual([]);
  });

  it('cancelled between two batches, it stops there; the batches written stay', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    const id = await previewed(
      i,
      reg,
      sid,
      csv(line('C1'), line('C2'), line('C3'), line('C4'), line('C5')),
    );
    expect((await commit(i, sid, id)).status).toBe(202);
    let calls = 0;
    const real = staffService.createWithin.bind(staffService);
    const kill = vi.spyOn(staffService, 'createWithin').mockImplementation(async (...args) => {
      calls++;
      if (calls === 4) throw new Error('worker killed');
      return real(...args);
    });
    await step(i, id);
    kill.mockRestore();
    const c = await call(i.host, 'POST', `/api/v1/imports/${id}/cancel`, { cookie: sid });
    expect([c.status, c.body.state]).toEqual([200, 'CANCELLED']);
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'CANCELLED', batchesDone: 1 });
    expect(await staffNumbers(i)).toEqual(['C1', 'C2', 'C3']);
    const audit = await db(i).auditEvent.findFirstOrThrow({
      where: { action: 'import.cancelled', entityId: id },
    });
    expect(audit.after).toMatchObject({ batchesWritten: 1, created: 3 });
  });
});

describe('[F1] a large commit takes turns with the other imports', () => {
  it('another institution’s import is done while it has batches left; it resumes where it stopped and writes nobody twice', async () => {
    const [a, b] = [await institution(), await institution()];
    const [regA, regB] = [await person(a, 'REGISTRAR'), await person(b, 'REGISTRAR')];
    const [sidA, sidB] = [await signIn(a, regA), await signIn(b, regB)];
    const large = await previewed(a, regA, sidA, csv(...Array.from({ length: 8 }, (_, k) => line(`L${String(k + 1)}`))));
    const small = await previewed(b, regB, sidB, csv(line('B1'), line('B2')));
    expect((await commit(a, sidA, large)).status).toBe(202);
    expect((await commit(b, sidB, small)).status).toBe(202);

    // Whichever institution comes first, one pass is enough for the small one.
    expect((await runner.pass()).unfinished).toBeGreaterThanOrEqual(1);
    expect(await job(b, small)).toMatchObject({ state: 'DONE', createdCount: 2 });
    expect(await job(a, large)).toMatchObject({ state: 'COMMITTING', batches: 3, batchesDone: 1, attempts: 0, leaseToken: null, leaseUntil: null });
    expect(await staffNumbers(a)).toEqual(['L1', 'L2', 'L3']);
    // The console sees how far it has got.
    expect(await migrator.platformTenantImport.findFirstOrThrow({ where: { tenantId: a.id, id: large }, select: { state: true, createdCount: true, batches: true, batchesDone: true, failure: true } })).toEqual({ state: 'COMMITTING', createdCount: 3, batches: 3, batchesDone: 1, failure: null });

    expect(await runner.runDue(tref(a))).toEqual({ steps: 1, unfinished: 1 });
    expect(await runner.runDue(tref(a))).toEqual({ steps: 1, unfinished: 0 });
    expect(await runner.runDue(tref(a))).toEqual({ steps: 0, unfinished: 0 });
    expect(await job(a, large)).toMatchObject({ state: 'DONE', batchesDone: 3, createdCount: 8 });
    expect(await staffNumbers(a)).toEqual(['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8']);
    const audits = await db(a).auditEvent.findMany({ where: { entityId: large, action: { in: ['import.commit.planned', 'import.batch.committed', 'import.committed'] } }, orderBy: { occurredAt: 'asc' }, select: { action: true, after: true } });
    expect(audits.filter((x) => x.action === 'import.batch.committed').map((x) => (x.after as { batch: number }).batch)).toEqual([1, 2, 3]);
    expect(audits.filter((x) => x.action === 'import.committed')).toHaveLength(1);
  });

  it('cancelled between two turns, it stops there', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    const id = await previewed(i, reg, sid, csv(line('W1'), line('W2'), line('W3'), line('W4')));
    expect((await commit(i, sid, id)).status).toBe(202);
    expect(await runner.runDue(tref(i))).toEqual({ steps: 1, unfinished: 1 });
    expect((await call(i.host, 'POST', `/api/v1/imports/${id}/cancel`, { cookie: sid })).status).toBe(200);
    expect(await runner.runDue(tref(i))).toEqual({ steps: 0, unfinished: 0 });
    expect(await job(i, id)).toMatchObject({ state: 'CANCELLED', batchesDone: 1 });
    expect(await staffNumbers(i)).toEqual(['W1', 'W2', 'W3']);
  });
});

describe('[F2, F3] mapped again, and names confirmed', () => {
  const remap = async (i: Inst, sid: string, id: string, sheet: number, headerRow: number) => {
    const m = await call(i.host, 'PUT', `/api/v1/imports/${id}/mapping`, { cookie: sid, body: { sheet, headerRow, layout: LAYOUT }, headers: { 'if-match': await etag(i, sid, id) } });
    expect(m.status, m.text).toBe(202);
  };
  const names = async (i: Inst, sid: string, id: string, body: unknown) => {
    const r = await call(i.host, 'POST', `/api/v1/imports/${id}/names`, { cookie: sid, body, headers: { 'if-match': await etag(i, sid, id) } });
    expect(r.status, r.text).toBe(200);
    return r;
  };
  /** A name whose split is only proposed. */
  const guessed = (no: string) => `${no},Ada Obi,Lecturer I,CSC,,,Part-time,`;

  it('the request leaves the rows to the check, and a row now above the header holds nothing', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    const id = await previewed(i, reg, sid, csv(guessed('G1'), guessed('G2'), guessed('G3')));
    expect((await job(i, id)).held).toEqual({ values: 0, names: 3, struck: 0, units: 0, asterisk: 0, electives: 0 });
    const before = await rowsOf(i, id);

    await remap(i, sid, id, 0, 2);
    expect(await rowsOf(i, id)).toEqual(before);
    // What the last check found isn't shown meanwhile.
    expect((await call(i.host, 'GET', `/api/v1/imports/${id}/rows`, { cookie: sid })).status).toBe(409);
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'PREVIEW_READY', rows: 2, toCreate: 2, held: { values: 0, names: 2 } });

    expect((await names(i, sid, id, { rows: [2, 3] })).body).toMatchObject({ held: { values: 0, names: 1 } });
    expect((await names(i, sid, id, { all: true })).body).toMatchObject({ held: null });
    const audits = await db(i).auditEvent.findMany({ where: { entityId: id, action: 'import.names.confirmed' }, orderBy: { occurredAt: 'asc' }, select: { after: true } });
    expect(audits.map((a) => a.after)).toEqual([
      expect.objectContaining({ rows: 1, stillToConfirm: 1 }),
      expect.objectContaining({ rows: 1, stillToConfirm: 0 }),
    ]);
    expect((await commit(i, sid, id)).status).toBe(202);
    await step(i, id);
    expect(await staffNumbers(i)).toEqual(['G2', 'G3']);
  });

  it('every name of a large import is confirmed in parts; one that stops leaves the rest to confirm, and the commit held', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    const id = await previewed(i, reg, sid, csv(guessed('G1'), guessed('G2')));
    // As a check would leave them: STAGE_ROWS more rows like the first.
    const like = await db(i).importRow.findFirstOrThrow({ where: { importId: id, n: 2 } });
    await db(i).importRow.createMany({
      data: Array.from({ length: STAGE_ROWS }, (_, k) => ({ tenantId: i.id, importId: id, sheet: 0, n: k + 4, cells: like.cells as string[], outcome: like.outcome, notes: like.notes!, preview: like.preview!, proposal: like.proposal! })),
    });
    await db(i).importJob.update({ where: { id }, data: { held: { values: 0, names: STAGE_ROWS + 2 } } });

    // Its second part fails.
    const real = app.get(AuditWriter).write.bind(app.get(AuditWriter));
    let parts = 0;
    const spy = vi.spyOn(app.get(AuditWriter), 'write').mockImplementation(async (...args) => {
      if (args[2].action === 'import.names.confirmed' && ++parts === 2) throw new Error('the server stopped');
      return real(...args);
    });
    const match = { 'if-match': await etag(i, sid, id) };
    expect((await call(i.host, 'POST', `/api/v1/imports/${id}/names`, { cookie: sid, body: { all: true }, headers: match })).status).toBe(500);
    spy.mockRestore();
    expect((await job(i, id)).held).toEqual({ values: 0, names: 2, struck: 0, units: 0, asterisk: 0, electives: 0 });
    expect((await commit(i, sid, id)).body.code).toBe('import.names_unconfirmed');

    expect((await names(i, sid, id, { all: true })).body).toMatchObject({ held: null });
    const audits = await db(i).auditEvent.findMany({ where: { entityId: id, action: 'import.names.confirmed' }, orderBy: { occurredAt: 'asc' }, select: { after: true } });
    expect(audits.map((a) => a.after)).toEqual([
      expect.objectContaining({ rows: STAGE_ROWS, all: true, stillToConfirm: 2 }),
      expect.objectContaining({ rows: 2, all: true, stillToConfirm: 0 }),
    ]);
    const shown = (await rowsOf(i, id)).map((r) => [(r.preview as { confirmed: boolean }).confirmed, (r.notes as { warnings: unknown[] }).warnings.length]);
    expect(shown.filter(([confirmed, warnings]) => confirmed !== true || warnings !== 0)).toEqual([]);
  });

  it('to another sheet, only that sheet’s rows are listed, counted and written', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    const sheet = (...nos: string[]) => [HEAD.split(','), ...nos.map((no) => [no, 'Okafor, Ada', 'Lecturer I', no.startsWith('X') ? 'Nowhere' : 'CSC', '', '', 'Part-time', ''])];
    const fileId = await importFile(i, reg, await writeXlsx([{ name: 'Old', rows: sheet('X1', 'A1', 'A2') }, { name: 'New', rows: sheet('N1', 'N2') }]), 'roll.xlsx');
    const made = await call(i.host, 'POST', '/api/v1/imports', { cookie: sid, body: { importer: 'staff.profiles', fileId } });
    const id = String(made.body.id);
    await step(i, id);
    await remap(i, sid, id, 0, 1);
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'PREVIEW_READY', rows: 3, errors: 1, toCreate: 2 });
    await remap(i, sid, id, 1, 1);
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'PREVIEW_READY', rows: 2, errors: 0, toCreate: 2, held: null });
    const listed = (await call(i.host, 'GET', `/api/v1/imports/${id}/rows`, { cookie: sid })).body.data as { cells: string[] }[];
    expect(listed.map((r) => r.cells[0])).toEqual(['N1', 'N2']);
    expect((await commit(i, sid, id)).status).toBe(202);
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'DONE', rows: 2, createdCount: 2, errors: 0 });
    expect(await staffNumbers(i)).toEqual(['N1', 'N2']);
  });
});

describe('[15] each batch re-checks the person behind it', () => {
  const twoBatches = csv(line('R1'), line('R2'), line('R3'), line('R4'), line('R5'));

  it('stops before the next batch when the committer’s grant is revoked', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    const id = await previewed(i, reg, sid, twoBatches);
    expect((await commit(i, sid, id)).status).toBe(202);
    const real = importer.commit.bind(importer);
    const spy = vi.spyOn(importer, 'commit').mockImplementationOnce(async (ctx, plan, opts) => {
      const out = await real(ctx, plan, opts);
      // While the first batch is being written, the Registrar's grant is revoked (another transaction).
      await db(i).roleAssignment.updateMany({
        where: { userId: reg.id, revokedAt: null },
        data: { revokedAt: new Date(), revokedEffectiveAt: new Date(), revokeReason: 'test' },
      });
      return out;
    });
    await step(i, id);
    spy.mockRestore();
    expect(await job(i, id)).toMatchObject({
      state: 'FAILED',
      failure: 'import.committer_not_permitted',
      batchesDone: 1,
    });
    expect(await staffNumbers(i)).toEqual(['R1', 'R2', 'R3']);
    expect(
      (
        await call(i.host, 'GET', `/api/v1/imports/${id}`, {
          cookie: await signIn(i, await person(i, 'INSTITUTION_ADMIN')),
        })
      ).body,
    ).toMatchObject({ state: 'FAILED', failure: 'import.committer_not_permitted' });
  });

  it('stops before the next batch when the committer’s account is held', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    const id = await previewed(i, reg, sid, twoBatches);
    expect((await commit(i, sid, id)).status).toBe(202);
    const real = importer.commit.bind(importer);
    const spy = vi.spyOn(importer, 'commit').mockImplementationOnce(async (ctx, plan, opts) => {
      const out = await real(ctx, plan, opts);
      await db(i).accountHold.create({
        data: { tenantId: i.id, userId: reg.id, reason: 'ADMINISTRATIVE', restoreTo: 'ACTIVE' },
      });
      await db(i).userAccount.update({ where: { id: reg.id }, data: { status: 'DISABLED' } });
      return out;
    });
    await step(i, id);
    spy.mockRestore();
    expect(await job(i, id)).toMatchObject({
      state: 'FAILED',
      failure: 'import.committer_inactive',
      batchesDone: 1,
    });
    expect(await staffNumbers(i)).toEqual(['R1', 'R2', 'R3']);
  });
});

describe('scope, other institutions and other people', () => {
  it('a Lecturer can’t use the staff importer; another institution’s import, its values and its names are 404', async () => {
    const i = await institution();
    const other = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    const id = await previewed(i, reg, sid, csv(line('X1')));

    const lect = await person(i, 'LECTURER', { unit: i.units.CSC });
    const lsid = await signIn(i, lect, true);
    const importers = await call(i.host, 'GET', '/api/v1/importers', { cookie: lsid });
    expect((importers.body.data as { key: string }[]).map((x) => x.key)).not.toContain(
      'staff.profiles',
    );
    const fileId = await importFile(i, lect, csv(line('X2')));
    const refused = await call(i.host, 'POST', '/api/v1/imports', {
      cookie: lsid,
      body: { importer: 'staff.profiles', fileId },
    });
    expect([refused.status, refused.body.code]).toEqual([404, 'import.importer_unknown']);
    for (const url of [`/api/v1/imports/${id}/values`, `/api/v1/imports/${id}`])
      expect((await call(i.host, 'GET', url, { cookie: lsid })).status).toBe(404);
    const names = await call(i.host, 'POST', `/api/v1/imports/${id}/names`, {
      cookie: lsid,
      body: { all: true },
      headers: { 'if-match': '"v1"' },
    });
    expect(names.status).toBe(404);

    const oreg = await person(other, 'REGISTRAR');
    const osid = await signIn(other, oreg);
    const elsewhere = await call(other.host, 'GET', `/api/v1/imports/${id}/values`, {
      cookie: osid,
    });
    const missing = await call(other.host, 'GET', `/api/v1/imports/${randomUUID()}/values`, {
      cookie: osid,
    });
    expect([elsewhere.status, elsewhere.body.code]).toEqual([missing.status, missing.body.code]);
    expect(elsewhere.status).toBe(404);
  });

  it('staff outside the committer’s units are rows in error, and so are offices they may not appoint to', async () => {
    const i = await institution();
    // Spec 0044 Q19: an HOD may only view; a role managing staff on one department is the test's own.
    const roleId = (
      await db(i).role.create({
        data: {
          tenantId: i.id,
          key: 'DEPT_STAFF_MANAGER',
          name: 'Department staff manager',
          permissions: ['org.unit.view', 'staff.profile.view', 'staff.profile.manage'],
          grantableAt: ['ORG_UNIT'],
        },
        select: { id: true },
      })
    ).id;
    i.roles.set('DEPT_STAFF_MANAGER', roleId);
    const mgr = await person(i, 'DEPT_STAFF_MANAGER', { unit: i.units.CSC });
    const sid = await signIn(i, mgr);
    const id = await previewed(
      i,
      mgr,
      sid,
      csv(line('S1'), line('S2', 'CYB'), line('S3', 'CSC', 'Head of Department')),
    );
    const rows = await rowsOf(i, id);
    expect(
      rows.map((r) => [
        r.n,
        r.outcome,
        (r.notes as { errors: { code: string }[] }).errors.map((e) => e.code),
      ]),
    ).toEqual([
      [2, 'CREATE', []],
      [3, 'ERROR', ['import.staff.out_of_scope']],
      [4, 'ERROR', ['import.staff.office_not_permitted']],
    ]);
  });
});

describe('[Q23] UniVarse’s own template', () => {
  it('lists the institution’s entries, and filled in, is checked straight away without a mapping', async () => {
    const i = await institution();
    const reg = await person(i, 'REGISTRAR');
    const sid = await signIn(i, reg);
    const t = await app
      .getHttpAdapter()
      .getInstance()
      .inject({
        method: 'GET',
        url: '/api/v1/importers/staff.profiles/template',
        remoteAddress: ip(),
        headers: { host: i.host, cookie: sid },
      });
    expect([t.statusCode, t.headers['content-type']]).toEqual([200, XLSX_MIME]);
    const book = await readXlsx(new Uint8Array(t.rawPayload), { maxRows: 100_000 });
    expect(book.sheets.map((s) => s.name)).toEqual(['Staff', 'How to fill this in', 'Lists']);
    const headings = book.sheets[0]?.rows[0]?.cells ?? [];
    expect(headings).toEqual(importer.template.headings);
    const lists = book.sheets[2]?.rows ?? [];
    expect(lists.some((r) => r.cells.includes('Senior Lecturer'))).toBe(true);
    expect(lists.some((r) => r.cells.includes('CSC'))).toBe(true);

    // Filled in: read, then checked without a mapping step.
    const filled = await writeXlsx([
      {
        name: 'Staff',
        rows: [
          [...(importer.template.headings ?? [])],
          [
            'T1',
            'Dr',
            'Okafor',
            'Ngozi',
            '',
            'ngozi@example.test',
            '08031234567',
            'CSC',
            '',
            '',
            'Senior Lecturer',
            '',
            'Permanent/Pensionable',
            'Active',
            'Head of Department',
            '',
          ],
        ],
      },
    ]);
    const fileId = await importFile(i, reg, filled, 'staff.xlsx');
    const res = await call(i.host, 'POST', '/api/v1/imports', {
      cookie: sid,
      body: { importer: 'staff.profiles', fileId },
    });
    const id = String(res.body.id);
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'VALIDATING' });
    await step(i, id);
    expect(await job(i, id)).toMatchObject({ state: 'PREVIEW_READY', toCreate: 1, errors: 0 });
    expect(
      (await call(i.host, 'GET', `/api/v1/imports/${id}`, { cookie: sid })).body,
    ).toMatchObject({ mapping: { fromTemplate: true }, held: null });
  });
});
