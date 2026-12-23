// Spec 0047: what the catalogue's integration tests share: an institution of any type with its lists, two faculties and
// their departments, people with roles there, and requests checked against the OpenAPI document. One set of institutions
// per test file (its own slug prefix), removed at the end as the migrator.
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { keyProviderFrom, provisionTenantKey } from '@univarse/crypto';
import {
  createPlatformClient,
  createTenantShardClient,
  forTenant,
  projectApprovalChain,
  projectCalendar,
  projectCatalogue,
  projectStaff,
  projectUnitTypes,
  seedTenantBase,
  withTenantTx,
  type PlatformClient,
  type TenantShardClient,
} from '@univarse/db';
import { addDays, approvalChainProjection, calendarProjection, catalogueProjection, lagosToday, staffProjection, TEMPLATES, type TemplateId } from '@univarse/domain';
import { expect } from 'vitest';
import { createApp } from '../bootstrap.js';
import { loadConfig } from '../config/config.js';
import { hashPassword } from '../modules/identity/password.js';
import { attachConformance } from './conformance.js';
import { enrolTestTotp, resetReplayGuard, totpCode } from './mfa-helpers.js';
import { pruneTestTenants } from './tenant-cleanup.js';

const rootEnv = new URL('../../../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

/** The slugs of this test file's institutions, all removed at the end. */
let prefix = '';
const PASSWORD = 'Correct-Horse-Battery-9';

export let app: NestFastifyApplication;
let migrator: PlatformClient;
/** The tenant pool as the migrator (fixtures), and as the app's own role. */
export let shard: TenantShardClient;
export let appShard: TenantShardClient;
export let poolId: string;

export const today = () => lagosToday(new Date());
export const daysAgo = (n: number) => addDays(today(), -n);
export const daysAhead = (n: number) => addDays(today(), n);

export interface Res {
  status: number;
  headers: Record<string, string | string[] | number | undefined>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test convenience: responses are read field by field
  body: any;
  setCookie: string[];
}
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export async function call(host: string, method: Method, url: string, opts: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Res> {
  const res = await app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method,
      url,
      remoteAddress: `127.${String(randomInt(1, 255))}.${String(randomInt(0, 255))}.${String(randomInt(1, 255))}`,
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
  return { status: res.statusCode, headers: res.headers, body: res.body ? JSON.parse(res.body) : {}, setCookie: Array.isArray(set) ? set : set ? [set] : [] };
}
const cookie = (r: Res, name: string) => (r.setCookie.find((c) => c.startsWith(`${name}=`) && c.length > name.length + 10) ?? '').split(';')[0] ?? '';

export interface Inst {
  id: string;
  host: string;
  root: string;
  types: Map<string, string>;
  roles: Map<string, string>;
  qualifications: Map<string, string>;
  modes: Map<string, string>;
  office: string;
  /** The IT Admin's session, stepped up. */
  admin: string;
  adminId: string;
  units: Record<string, string>;
}
export const db = (i: { id: string }) => forTenant(shard, i.id);
export const ids = (rows: readonly { id: string; key: string }[]) => new Map(rows.map((r) => [r.key, r.id]));

export async function institution(template: TemplateId = 'university'): Promise<Inst> {
  const slug = `${prefix}${randomBytes(4).toString('hex')}`;
  const host = `${slug}.univarse.localhost`;
  const type = TEMPLATES[template].forType;
  const t = await migrator.tenant.create({ data: { slug, legalName: `Catalogue Test ${slug}`, shortName: 'CTI', type, ownership: 'PRIVATE', status: 'ACTIVE', shardId: poolId }, select: { id: true } });
  await migrator.tenantDomain.create({ data: { tenantId: t.id, hostname: host, kind: 'SUBDOMAIN', verifiedAt: new Date() } });
  await provisionTenantKey(migrator, keyProviderFrom(loadConfig({ ...process.env, NODE_ENV: 'test' })), t.id);
  const { profile } = TEMPLATES[template];
  const roles = await withTenantTx(shard, t.id, async (tx) => {
    const r = await seedTenantBase(tx, t.id, `Catalogue Test ${slug}`);
    await projectUnitTypes(tx, t.id, profile.unitTypes);
    await projectStaff(tx, t.id, staffProjection(profile));
    await projectCatalogue(tx, t.id, catalogueProjection(profile));
    await projectApprovalChain(tx, t.id, approvalChainProjection(profile));
    await projectCalendar(tx, t.id, calendarProjection(profile));
    return r;
  });
  const d = db(t);
  const key = { select: { id: true, key: true } } as const;
  const i: Inst = {
    id: t.id,
    host,
    root: (await d.orgUnit.findFirstOrThrow({ where: { parentId: null }, select: { id: true } })).id,
    types: ids(await d.unitType.findMany(key)),
    roles,
    qualifications: ids(await d.qualification.findMany(key)),
    modes: ids(await d.entryMode.findMany(key)),
    office: (await d.office.findUniqueOrThrow({ where: { tenantId_key: { tenantId: t.id, key: 'programme_coordinator' } }, select: { id: true } })).id,
    admin: '',
    adminId: '',
    units: {},
  };
  const admin = await person(i, 'INSTITUTION_ADMIN');
  i.adminId = admin.id;
  i.admin = admin.session;
  const group = i.types.has('faculty') ? 'faculty' : 'school';
  i.units.sci = await unit(i, i.root, group, 'Science', 'SCI');
  i.units.csc = await unit(i, i.units.sci, 'department', 'Computer Science', 'CSC');
  i.units.phy = await unit(i, i.units.sci, 'department', 'Physics', 'PHY');
  i.units.arts = await unit(i, i.root, group, 'Arts', 'ART');
  i.units.eng = await unit(i, i.units.arts, 'department', 'English', 'ENG');
  i.units.reg = await unit(i, i.root, 'directorate', 'Registry', 'REG');
  return i;
}

export const key = () => ({ 'idempotency-key': randomUUID() });
export const ok = (r: Res, status = 200): Res => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r;
};
export const refused = (r: Res, status: number, code: string) => expect([r.status, r.body.code], JSON.stringify(r.body)).toEqual([status, code]);

export async function unit(i: Inst, parentId: string, type: string, name: string, code: string): Promise<string> {
  return ok(await call(i.host, 'POST', '/api/v1/org/units', { cookie: i.admin, headers: key(), body: { parentId, typeId: i.types.get(type), name, code } }), 201).body.id as string;
}

/** Someone with a role at the institution, or on a unit, signed in and (unless told not to) stepped up. */
export async function person(i: Pick<Inst, 'id' | 'host' | 'roles'>, role: string | null, unitId?: string, stepUp = true): Promise<{ id: string; session: string }> {
  const username = `CP-${randomBytes(3).toString('hex').toUpperCase()}`;
  const u = await db(i).userAccount.create({
    data: { tenantId: i.id, username, displayName: `Person ${username}`, status: 'ACTIVE', email: `${username.toLowerCase()}@test.local`, passwordHash: await hashPassword(PASSWORD) },
    select: { id: true },
  });
  if (role) await db(i).roleAssignment.create({ data: { tenantId: i.id, userId: u.id, roleId: i.roles.get(role) ?? '', ...(unitId ? { scopeType: 'ORG_UNIT', scopeId: unitId } : { scopeType: 'INSTITUTION' }) } });
  return { id: u.id, session: await signIn(i, u.id, username, stepUp) };
}

export async function signIn(i: Pick<Inst, 'id' | 'host'>, userId: string, username: string, stepUp = true): Promise<string> {
  const secret = await enrolTestTotp(shard, i.id, userId);
  const login = ok(await call(i.host, 'POST', '/api/v1/auth/login', { body: { username, password: PASSWORD } }));
  await resetReplayGuard(shard, i.id, userId);
  const v = ok(await call(i.host, 'POST', '/api/v1/auth/mfa/verify', { cookie: cookie(login, '__Host-uv_mfa'), body: { code: totpCode(secret) } }));
  if (!stepUp) return cookie(v, '__Host-uv_sid');
  await resetReplayGuard(shard, i.id, userId);
  return cookie(ok(await call(i.host, 'POST', '/api/v1/auth/step-up', { cookie: cookie(v, '__Host-uv_sid'), body: { password: PASSWORD, code: totpCode(secret) } })), '__Host-uv_sid');
}

/** A staff member in `unitId`, whose account is activated. */
export async function staff(i: Inst, unitId: string): Promise<{ id: string; userId: string; username: string }> {
  const staffNumber = `CT/${randomBytes(4).toString('hex').toUpperCase()}`;
  const r = ok(await call(i.host, 'POST', '/api/v1/staff', { cookie: i.admin, headers: key(), body: { staffNumber, surname: 'Test', firstName: 'Ada', primaryUnitId: unitId, email: `${randomBytes(4).toString('hex')}@staff.test` } }), 201);
  const { userId } = await db(i).staffProfile.findUniqueOrThrow({ where: { id: r.body.id as string }, select: { userId: true } });
  const { username } = await db(i).userAccount.update({ where: { id: userId }, data: { passwordHash: await hashPassword(PASSWORD), status: 'ACTIVE' }, select: { username: true } });
  return { id: r.body.id as string, userId, username };
}

/** Spec 0048: a product entitled and switched on for the institution (a missing row is off, ADR-020). */
export async function enableProduct(i: Pick<Inst, 'id'>, product: string): Promise<void> {
  await migrator.tenantProduct.create({ data: { tenantId: i.id, product, entitled: true, enabled: true } });
}

/** The API and the clients, for institutions whose slugs start with `slugPrefix` (one `tenant-cleanup.ts` allows). */
export async function startCatalogueTests(slugPrefix: string): Promise<void> {
  prefix = slugPrefix;
  migrator = createPlatformClient(process.env.PLATFORM_MIGRATOR_URL!);
  shard = createTenantShardClient(process.env.TENANT_POOL_01_MIGRATOR_URL!);
  appShard = createTenantShardClient(process.env.TENANT_POOL_01_DATABASE_URL!);
  poolId = (await migrator.shard.findUniqueOrThrow({ where: { name: 'pool-01' }, select: { id: true } })).id;
  app = await createApp(loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent' }));
  attachConformance(app.getHttpAdapter().getInstance());
}

export async function stopCatalogueTests(): Promise<void> {
  await Promise.all([shard.$disconnect(), appShard.$disconnect(), migrator.$disconnect()]);
  await pruneTestTenants({ platformMigratorUrl: process.env.PLATFORM_MIGRATOR_URL, tenantMigratorUrl: process.env.TENANT_POOL_01_MIGRATOR_URL }, prefix);
  await app.close();
}
