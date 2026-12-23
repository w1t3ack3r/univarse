/**
 * Spec 0044 (P2-S3) PR A: staff, appointments and grants against the real database, through the tenant API. The
 * projection; staff and their accounts; the history as at a day; the status table and the account holds; appointments
 * and their grants at the day's edges in Africa/Lagos, acting covers and vacancies; the grant history; the roles'
 * scopes (the use case, the trigger and the policy); emails and invitations; who sees what; the emails of Q28.
 * Institutions here are their own (slug `stf-…`), removed at the end as the migrator.
 */
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { keyProviderFrom, provisionTenantKey, FieldCrypto } from '@univarse/crypto';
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
import { addDays, lagosDayStart, lagosToday, staffProjection, TEMPLATES, valueAsAt, type StaffField, type TemplateId } from '@univarse/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../bootstrap.js';
import { loadConfig } from '../../config/config.js';
import { outboxAad } from '../../shared/outbox/outbox.js';
import { enrolTestTotp, resetReplayGuard, totpCode } from '../../testing/mfa-helpers.js';
import { pruneTestTenants } from '../../testing/tenant-cleanup.js';
import { hashPassword } from '../identity/password.js';
import { holds, orgUnit } from '../identity/policy.js';
import { loadGrants } from '../identity/session.service.js';

const rootEnv = new URL('../../../../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const PREFIX = 'stf-';
const PASSWORD = 'Correct-Horse-Battery-9';

let app: NestFastifyApplication;
let migrator: PlatformClient;
/** The tenant pool as the migrator (fixtures, and the table's owner), and as the app's own role. */
let shard: TenantShardClient;
let appShard: TenantShardClient;
let poolId: string;
let crypto: FieldCrypto;

const today = () => lagosToday(new Date());
const daysAgo = (n: number) => addDays(today(), -n);
const daysAhead = (n: number) => addDays(today(), n);
const ip = () => `127.${String(randomInt(1, 255))}.${String(randomInt(0, 255))}.${String(randomInt(1, 255))}`;

interface Res {
  status: number;
  headers: Record<string, string | string[] | number | undefined>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test convenience: responses are read field by field
  body: any;
  setCookie: string[];
}
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';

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
  return { status: res.statusCode, headers: res.headers, body: res.body ? JSON.parse(res.body) : {}, setCookie: Array.isArray(set) ? set : set ? [set] : [] };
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
  template: TemplateId;
  root: string;
  types: Map<string, string>;
  roles: Map<string, string>;
  statuses: Map<string, string>;
  offices: Map<string, string>;
  ranks: Map<string, string>;
  units: { sci: string; csc: string; phy: string; reg: string; acad: string };
  admin: Person;
}

const TYPE_FOR: Record<TemplateId, 'UNIVERSITY' | 'POLYTECHNIC' | 'COLLEGE_OF_EDUCATION'> = {
  university: 'UNIVERSITY',
  polytechnic: 'POLYTECHNIC',
  'college-of-education': 'COLLEGE_OF_EDUCATION',
};

const db = (i: { id: string }) => forTenant(shard, i.id);

/** An institution of the template, its staff groups projected (or not), with a faculty, two departments and a directorate. */
async function institution(template: TemplateId = 'university', opts: { project?: boolean } = {}): Promise<Inst> {
  const slug = `${PREFIX}${randomBytes(4).toString('hex')}`;
  const host = `${slug}.univarse.localhost`;
  const t = await migrator.tenant.create({
    data: { slug, legalName: `Staff Test ${slug}`, shortName: 'STI', type: TYPE_FOR[template], ownership: 'PRIVATE', status: 'ACTIVE', shardId: poolId },
    select: { id: true },
  });
  await migrator.tenantDomain.create({ data: { tenantId: t.id, hostname: host, kind: 'SUBDOMAIN', verifiedAt: new Date() } });
  await provisionTenantKey(migrator, keyProviderFrom(loadConfig({ ...process.env, NODE_ENV: 'test' })), t.id);
  const profile = TEMPLATES[template].profile;
  const roles = await withTenantTx(shard, t.id, async (tx) => {
    const ids = await seedTenantBase(tx, t.id, `Staff Test ${slug}`);
    await projectUnitTypes(tx, t.id, profile.unitTypes);
    if (opts.project !== false) await projectStaff(tx, t.id, staffProjection(profile));
    return ids;
  });
  const d = db({ id: t.id });
  const root = (await d.orgUnit.findFirstOrThrow({ where: { parentId: null }, select: { id: true } })).id;
  const types = new Map((await d.unitType.findMany({ select: { id: true, key: true } })).map((x) => [x.key, x.id]));
  const statuses = new Map((await d.employmentStatus.findMany({ select: { id: true, key: true } })).map((x) => [x.key, x.id]));
  const offices = new Map((await d.office.findMany({ select: { id: true, key: true } })).map((x) => [x.key, x.id]));
  const ranks = new Map((await d.staffRank.findMany({ select: { id: true, key: true } })).map((x) => [x.key, x.id]));
  const inst: Inst = { id: t.id, host, template, root, types, roles, statuses, offices, ranks, units: { sci: '', csc: '', phy: '', reg: '', acad: '' }, admin: { id: '', username: '', secret: null } };
  inst.admin = await person(inst, 'INSTITUTION_ADMIN');
  const sid = await signIn(inst, inst.admin);
  const unit = async (parentId: string, type: string, name: string, code: string) => {
    const r = await call(host, 'POST', '/api/v1/org/units', { cookie: sid, body: { parentId, typeId: types.get(type), name, code }, headers: { 'idempotency-key': randomUUID() } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id as string;
  };
  if (types.has('faculty')) {
    inst.units.sci = await unit(root, 'faculty', 'Faculty of Science', 'SCI');
    inst.units.csc = await unit(inst.units.sci, 'department', 'Computer Science', 'CSC');
    inst.units.phy = await unit(inst.units.sci, 'department', 'Physics', 'PHY');
    inst.units.reg = await unit(root, 'directorate', 'Registry', 'REG');
    inst.units.acad = await unit(root, 'directorate', 'Academic Planning', 'APU');
  }
  return inst;
}

/** A person holding `role` at the institution, or on a unit, with a password (and a TOTP factor unless `mfa: false`). */
async function person(i: Pick<Inst, 'id' | 'roles'>, role: string | null, opts: { mfa?: boolean; unit?: string } = {}): Promise<Person> {
  const d = db(i);
  const username = `SP-${randomBytes(3).toString('hex').toUpperCase()}`;
  const u = await d.userAccount.create({
    data: { tenantId: i.id, username, displayName: `Person ${username}`, status: 'ACTIVE', email: `${username.toLowerCase()}@test.local`, passwordHash: await hashPassword(PASSWORD) },
    select: { id: true },
  });
  if (role !== null) {
    const roleId = i.roles.get(role);
    if (!roleId) throw new Error(`no role ${role}`);
    await d.roleAssignment.create({ data: { tenantId: i.id, userId: u.id, roleId, ...(opts.unit ? { scopeType: 'ORG_UNIT', scopeId: opts.unit } : { scopeType: 'INSTITUTION' }) } });
  }
  return { id: u.id, username, secret: opts.mfa === false ? null : await enrolTestTotp(shard, i.id, u.id) };
}

async function signIn(i: Pick<Inst, 'id' | 'host'>, p: Person, stepUp = true): Promise<string> {
  const login = await call(i.host, 'POST', '/api/v1/auth/login', { body: { username: p.username, password: PASSWORD } });
  expect(login.status, JSON.stringify(login.body)).toBe(200);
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

interface Staff {
  id: string;
  userId: string;
  staffNumber: string;
  etag: string;
}
let numbers = 0;
const staffNumber = () => `SN/${randomBytes(2).toString('hex').toUpperCase()}/${String(++numbers)}`;

/** A staff member made through the API. */
async function newStaff(
  i: Inst,
  sid: string,
  opts: { unit?: string; status?: string; email?: string | null; effectiveOn?: string; rank?: string; number?: string; key?: string } = {},
): Promise<Staff & { res: Res }> {
  const number = opts.number ?? staffNumber();
  const res = await call(i.host, 'POST', '/api/v1/staff', {
    cookie: sid,
    headers: { 'idempotency-key': opts.key ?? randomUUID() },
    body: {
      staffNumber: number,
      title: 'Dr',
      surname: `Surname${String(numbers)}`,
      firstName: 'Ada',
      primaryUnitId: opts.unit ?? i.units.csc,
      ...(opts.email !== undefined ? { email: opts.email } : { email: `${number.replace(/\//g, '.').toLowerCase()}@staff.test` }),
      ...(opts.status ? { statusId: i.statuses.get(opts.status) } : {}),
      ...(opts.effectiveOn ? { effectiveOn: opts.effectiveOn } : {}),
      ...(opts.rank ? { rankId: i.ranks.get(opts.rank) } : {}),
    },
  });
  const userId = res.status === 201 ? (await db(i).staffProfile.findUniqueOrThrow({ where: { id: res.body.id as string }, select: { userId: true } })).userId : '';
  return { id: res.body.id as string, userId, staffNumber: number, etag: String(res.headers.etag ?? ''), res };
}

/** Gives a staff member's account a password: activated, as if they'd activated it. */
async function activate(i: Inst, userId: string): Promise<void> {
  await db(i).userAccount.update({ where: { id: userId }, data: { passwordHash: await hashPassword(PASSWORD), status: 'ACTIVE' } });
}

/** A staff profile for an existing account (the admin's own, for the self-refusals). */
async function profileFor(i: Inst, userId: string, unitId: string): Promise<string> {
  const d = db(i);
  const user = await d.userAccount.findUniqueOrThrow({ where: { id: userId }, select: { username: true } });
  const p = await d.staffProfile.create({ data: { tenantId: i.id, userId, staffNumber: user.username, surname: 'Admin', firstName: 'Self', statusId: i.statuses.get('active') ?? '', primaryUnitId: unitId } });
  await d.staffNumber.create({ data: { tenantId: i.id, number: user.username, staffId: p.id } });
  await d.staffUnit.create({ data: { tenantId: i.id, staffId: p.id, unitId, isPrimary: true, startsOn: new Date(`${daysAgo(100)}T00:00:00Z`) } });
  return p.id;
}

async function patch(i: Inst, sid: string, s: Staff, body: Record<string, unknown>): Promise<Res> {
  const r = await call(i.host, 'PATCH', `/api/v1/staff/${s.id}`, { cookie: sid, body, headers: { 'if-match': s.etag } });
  if (r.status === 200) s.etag = String(r.headers.etag);
  return r;
}
const setStatus = (i: Inst, sid: string, s: Staff, status: string, effectiveOn = today(), extra: Record<string, unknown> = {}) =>
  patch(i, sid, s, { statusId: i.statuses.get(status), effectiveOn, reason: `To ${status}`, ...extra });

async function appoint(
  i: Inst,
  sid: string,
  body: { office: string; staffId: string; unitId?: string | null; startsOn: string; endsOn?: string | null; acting?: boolean; coversAppointmentId?: string | null },
): Promise<Res> {
  const { office, ...rest } = body;
  return call(i.host, 'POST', '/api/v1/appointments', { cookie: sid, headers: { 'idempotency-key': randomUUID() }, body: { officeId: i.offices.get(office), reason: 'Appointed by council', ...rest } });
}

/** The role keys and scopes counted for a user at `at` (the policy's own grant query). */
async function grantsAt(i: Inst, userId: string, at: Date): Promise<string[]> {
  const units = new Map(Object.entries(i.units).map(([k, v]) => [v, k]));
  const { grants } = await withTenantTx(shard, i.id, (tx) => loadGrants(tx, userId, at));
  return [...new Set(grants.map((g) => `${g.roleKey}@${g.scopeId === null ? 'I' : (units.get(g.scopeId) ?? g.scopeId)}`))].sort();
}

/** Every email written to the institution's outbox to `to` (decrypted, as the worker would). */
async function mailsTo(i: Inst, to: string): Promise<{ subject: string; text: string }[]> {
  const rows = await db(i).outboxEvent.findMany({ where: { type: 'email.send' }, orderBy: { occurredAt: 'asc' }, select: { id: true, payloadEnc: true } });
  const out: { subject: string; text: string; to: string }[] = [];
  for (const r of rows) {
    if (r.payloadEnc === null) continue;
    out.push(JSON.parse((await crypto.decrypt(i.id, r.payloadEnc, outboxAad(i.id, r.id))).toString('utf8')) as { subject: string; text: string; to: string });
  }
  return out.filter((m) => m.to === to).map(({ subject, text }) => ({ subject, text }));
}
const emailOf = async (i: Inst, userId: string) => (await db(i).userAccount.findUniqueOrThrow({ where: { id: userId }, select: { email: true } })).email ?? '';

beforeAll(async () => {
  migrator = createPlatformClient(process.env.PLATFORM_MIGRATOR_URL!);
  shard = createTenantShardClient(process.env.TENANT_POOL_01_MIGRATOR_URL!);
  appShard = createTenantShardClient(process.env.TENANT_POOL_01_DATABASE_URL!);
  poolId = (await migrator.shard.findUniqueOrThrow({ where: { name: 'pool-01' }, select: { id: true } })).id;
  app = await createApp(loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent' }));
  crypto = app.get(FieldCrypto);
});

afterAll(async () => {
  await Promise.all([shard.$disconnect(), appShard.$disconnect(), migrator.$disconnect()]);
  await pruneTestTenants({ platformMigratorUrl: process.env.PLATFORM_MIGRATOR_URL, tenantMigratorUrl: process.env.TENANT_POOL_01_MIGRATOR_URL }, PREFIX);
  await app.close();
});

// ─── 1. Projection

describe('[1] projection (Q2, Q11, Q15)', () => {
  it('writes the five groups once, skips a group the institution has part of, and keeps its edits', async () => {
    const i = await institution('university', { project: false });
    const p = staffProjection(TEMPLATES.university.profile);
    const groups = await withTenantTx(shard, i.id, async (tx) => {
      await tx.staffCategory.create({ data: { tenantId: i.id, key: 'our_own', name: 'Our own', sortOrder: 0 } });
      return projectStaff(tx, i.id, p);
    });
    expect(groups.sort()).toEqual(['employment_statuses', 'employment_types', 'governance_bodies', 'offices']);
    expect(await db(i).staffCategory.findMany({ select: { key: true } })).toEqual([{ key: 'our_own' }]);
    expect(await db(i).staffCadre.count()).toBe(0);
    expect(await db(i).office.count()).toBe(p.offices.length);
    expect(await db(i).governanceBody.count()).toBe(p.governanceBodies.length);
    // An edit, then a second run: nothing added, the edit kept.
    await db(i).office.update({ where: { tenantId_key: { tenantId: i.id, key: 'registrar' } }, data: { name: 'The Registrar' } });
    expect(await withTenantTx(shard, i.id, (tx) => projectStaff(tx, i.id, p))).toEqual([]);
    expect((await db(i).office.findUniqueOrThrow({ where: { tenantId_key: { tenantId: i.id, key: 'registrar' } } })).name).toBe('The Registrar');
    expect(await db(i).office.count()).toBe(p.offices.length);
    // Spec 0047 Q26: of the profile's programme offices, the coordinator's alone; the level offices wait for Phase 4.
    const programmeKeys = TEMPLATES.university.profile.offices.filter((o) => o.scope === 'programme').map((o) => o.key);
    expect(programmeKeys.length).toBeGreaterThan(1);
    expect(await db(i).office.findMany({ where: { OR: [{ key: { in: programmeKeys } }, { onProgramme: true }] }, select: { key: true, onProgramme: true } })).toEqual([{ key: 'programme_coordinator', onProgramme: true }]);
  });

  it('maps office defaults by key: a college’s institution head is a management viewer, a university’s college provost a dean', async () => {
    const coe = await institution('college-of-education');
    const head = await db(coe).office.findUniqueOrThrow({ where: { tenantId_key: { tenantId: coe.id, key: 'institution_head' } }, select: { name: true, singleHolder: true, role: { select: { key: true } } } });
    expect(head).toMatchObject({ singleHolder: true, role: { key: 'MANAGEMENT_VIEWER' } });
    const uni = await institution('university');
    const roleOf = async (key: string) => (await db(uni).office.findUniqueOrThrow({ where: { tenantId_key: { tenantId: uni.id, key } }, select: { role: { select: { key: true } }, unitTypes: { select: { unitType: { select: { key: true } } } } } }));
    expect(await roleOf('college_provost')).toMatchObject({ role: { key: 'DEAN' }, unitTypes: [{ unitType: { key: 'college' } }] });
    expect((await roleOf('dean')).role?.key).toBe('DEAN');
    expect((await roleOf('department_head')).role?.key).toBe('HOD');
    for (const k of ['deputy_dean', 'deputy_department_head']) expect((await roleOf(k)).role, k).toBeNull(); // D1
    // Renaming an office's title changes nothing about its role.
    const sid = await signIn(uni, uni.admin);
    const office = (await call(uni.host, 'GET', '/api/v1/offices', { cookie: sid })).body.data.find((o: { key: string }) => o.key === 'college_provost');
    const renamed = await call(uni.host, 'PUT', '/api/v1/offices/college_provost', {
      cookie: sid,
      headers: { 'if-match': `"v${String(office.version)}"` },
      body: { name: 'Provost of the College', scope: 'UNIT', singleHolder: true, unitTypes: ['college'], roleKey: 'DEAN', status: 'ACTIVE' },
    });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body).toMatchObject({ name: 'Provost of the College', role: { key: 'DEAN' }, holdersAffected: 0 });
  });
});

// ─── 2. Staff and accounts

describe('[2] staff and accounts (Q4, Q8)', () => {
  it('creates a PENDING_ACTIVATION account named by the staff number, with no password and no email sent; replays the same', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const key = randomUUID();
    const s = await newStaff(i, sid, { number: ' sn/new/1 ', key, email: 'new.one@staff.test' });
    expect(s.res.status, JSON.stringify(s.res.body)).toBe(201);
    expect(s.res.body).toMatchObject({ staffNumber: 'SN/NEW/1', serviceState: 'IN_SERVICE', email: 'new.one@staff.test', account: { state: 'PENDING_ACTIVATION', activated: false, invitedAt: null } });
    const user = await db(i).userAccount.findUniqueOrThrow({ where: { id: s.userId }, select: { username: true, status: true, passwordHash: true } });
    expect(user).toEqual({ username: 'SN/NEW/1', status: 'PENDING_ACTIVATION', passwordHash: null });
    expect(await mailsTo(i, 'new.one@staff.test')).toEqual([]);
    const replay = await newStaff(i, sid, { number: 'SN/NEW/1', key });
    expect([replay.res.status, replay.id, replay.res.headers['idempotent-replayed']]).toEqual([201, s.id, 'true']);

    // A duplicate number (in any case) or email is refused.
    expect((await newStaff(i, sid, { number: 'sn/new/1' })).res.body.code).toBe('staff.number_taken');
    const dup = await newStaff(i, sid, { email: 'new.one@staff.test' });
    expect([dup.res.status, dup.res.body.code]).toEqual([409, 'staff.email_taken']);
    expect((await newStaff(i, sid, { number: '-bad' })).res.body.code).toBe('staff.number_invalid');
    expect((await newStaff(i, sid, { unit: i.root })).res.body.code).toBe('staff.unit_root');
    expect((await newStaff(i, sid, { effectiveOn: daysAhead(1) })).res.body.code).toBe('staff.effective_date_future');
  });

  it('corrects a staff number with step-up and a reason: the old one never reused, codes voided, sessions ended', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const s = await newStaff(i, sid);
    await activate(i, s.userId);
    const token = await db(i).oneTimeToken.create({ data: { tenantId: i.id, userId: s.userId, purpose: 'PASSWORD_RESET', tokenHash: new Uint8Array(randomBytes(32)), channel: 'email', expiresAt: new Date(Date.now() + 3_600_000) } });
    const session = await db(i).session.create({ data: { tenantId: i.id, userId: s.userId, tokenHash: new Uint8Array(randomBytes(32)), idleExpiresAt: new Date(Date.now() + 3_600_000), absoluteExpiresAt: new Date(Date.now() + 3_600_000) } });

    expect((await patch(i, sid, s, { staffNumber: 'SN/FIXED/1' })).body.code).toBe('staff.reason_required');
    const plain = await signIn(i, i.admin, false);
    expect((await call(i.host, 'PATCH', `/api/v1/staff/${s.id}`, { cookie: plain, body: { staffNumber: 'SN/FIXED/1', reason: 'Typo' }, headers: { 'if-match': s.etag } })).status).toBe(428);
    const fixed = await patch(i, sid, s, { staffNumber: 'sn/fixed/1', reason: 'Typo in the number' });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    expect(fixed.body.staffNumber).toBe('SN/FIXED/1');
    expect((await db(i).userAccount.findUniqueOrThrow({ where: { id: s.userId } })).username).toBe('SN/FIXED/1');
    expect((await db(i).oneTimeToken.findUniqueOrThrow({ where: { id: token.id } })).usedAt).not.toBeNull();
    expect((await db(i).session.findUniqueOrThrow({ where: { id: session.id } })).revokeReason).toBe('staff_number_changed');
    expect((await mailsTo(i, await emailOf(i, s.userId))).map((m) => m.subject)).toEqual([expect.stringContaining('your username has changed')]);
    // The old number is never used again, by anyone.
    expect((await newStaff(i, sid, { number: s.staffNumber })).res.body.code).toBe('staff.number_taken');
    expect(await db(i).staffNumber.count({ where: { staffId: s.id } })).toBe(2);
  });
});

// ─── 3. History

describe('[3] history (Q6, Q7)', () => {
  it('reads the owner’s example as at each day: a back-dated change before a later one changes only its own days', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const s = await newStaff(i, sid, { rank: 'assistant_lecturer', effectiveOn: daysAgo(30) });
    // "5 December": promoted to Lecturer I. Then, recorded later, "1 December": Lecturer II.
    expect((await patch(i, sid, s, { rankId: i.ranks.get('lecturer_i'), effectiveOn: daysAgo(4), reason: 'Promotion' })).status).toBe(200);
    const back = await patch(i, sid, s, { rankId: i.ranks.get('lecturer_ii'), effectiveOn: daysAgo(8), reason: 'Promotion recorded late' });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.rank).toEqual({ id: i.ranks.get('lecturer_i'), name: expect.any(String) });
    const h = (await call(i.host, 'GET', `/api/v1/staff/${s.id}/history`, { cookie: sid })).body as { changes: { field: StaffField; after: string | null; before: string | null; effectiveOn: string; recordedAt: string; actorId: string; reason: string | null }[] };
    const rows = h.changes.map((c, n) => ({ field: c.field, after: c.after, effectiveOn: c.effectiveOn, seq: h.changes.length - n }));
    const rankAt = (day: string) => valueAsAt(rows, 'rank', day);
    expect(rankAt(daysAgo(10))).toBe(i.ranks.get('assistant_lecturer'));
    expect(rankAt(daysAgo(6))).toBe(i.ranks.get('lecturer_ii'));
    expect(rankAt(daysAgo(2))).toBe(i.ranks.get('lecturer_i'));
    expect(rankAt(today())).toBe(i.ranks.get('lecturer_i'));
    const late = h.changes.find((c) => c.effectiveOn === daysAgo(8));
    expect(late).toMatchObject({ field: 'rank', before: i.ranks.get('assistant_lecturer'), after: i.ranks.get('lecturer_ii'), actorId: i.admin.id, reason: 'Promotion recorded late' });
  });

  it('changes the primary unit on one date, keeps a joint row, and never lets a unit row change but by its end', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const s = await newStaff(i, sid, { effectiveOn: daysAgo(20) });
    const moved = await call(i.host, 'POST', `/api/v1/staff/${s.id}/units`, { cookie: sid, body: { unitId: i.units.phy, primary: true, keepOldAsJoint: true, startsOn: daysAgo(3), reason: 'Transferred' } });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.units.map((u: { unit: { id: string }; primary: boolean; startsOn: string }) => [u.unit.id, u.primary, u.startsOn])).toEqual([
      [i.units.phy, true, daysAgo(3)],
      [i.units.csc, false, daysAgo(3)],
    ]);
    const h = (await call(i.host, 'GET', `/api/v1/staff/${s.id}/history`, { cookie: sid })).body.units as { unit: { id: string }; primary: boolean; startsOn: string; endsOn: string | null; endReason: string | null; endedRecordedAt: string | null; reason: string | null }[];
    const old = h.find((u) => u.unit.id === i.units.csc && u.primary);
    expect(old).toMatchObject({ startsOn: daysAgo(20), endsOn: daysAgo(3), endReason: 'Transferred', endedRecordedAt: expect.any(String) });
    expect(h.find((u) => u.unit.id === i.units.phy)).toMatchObject({ primary: true, startsOn: daysAgo(3), reason: 'Transferred', endsOn: null });

    // As the app: a row's start can't change, an end is written once, and nothing is deleted.
    const row = await db(i).staffUnit.findFirstOrThrow({ where: { staffId: s.id, unitId: i.units.phy } });
    await expect(withTenantTx(appShard, i.id, (tx) => tx.staffUnit.update({ where: { id: row.id }, data: { startsOn: new Date(`${daysAgo(9)}T00:00:00Z`) } }))).rejects.toThrow(/permission denied/);
    await expect(withTenantTx(appShard, i.id, (tx) => tx.staffUnit.delete({ where: { id: row.id } }))).rejects.toThrow(/permission denied/);
    const ended = await db(i).staffUnit.findFirstOrThrow({ where: { staffId: s.id, unitId: i.units.csc, isPrimary: true } });
    await expect(withTenantTx(appShard, i.id, (tx) => tx.staffUnit.update({ where: { id: ended.id }, data: { endReason: 'Rewritten' } }))).rejects.toThrow(/staff_unit/);
  });
});

// ─── 4. The transition table

describe('[4] the status table and the account holds (Q5)', () => {
  it('runs each row: away and back, suspended and lifted, separated and re-employed', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const s = await newStaff(i, sid);
    await activate(i, s.userId);
    const status = async () => (await db(i).userAccount.findUniqueOrThrow({ where: { id: s.userId }, select: { status: true } })).status;
    const openHolds = async () => (await db(i).accountHold.findMany({ where: { userId: s.userId, liftedAt: null }, select: { reason: true } })).map((h) => h.reason).sort();

    // IN_SERVICE → AWAY → IN_SERVICE: no hold, no step-up.
    const plain = await signIn(i, i.admin, false);
    const away = await call(i.host, 'PATCH', `/api/v1/staff/${s.id}`, { cookie: plain, headers: { 'if-match': s.etag }, body: { statusId: i.statuses.get('on_leave'), reason: 'Leave' } });
    expect(away.status, JSON.stringify(away.body)).toBe(200);
    s.etag = String(away.headers.etag);
    expect([away.body.serviceState, await status(), await openHolds()]).toEqual(['AWAY', 'ACTIVE', []]);
    expect((await setStatus(i, sid, s, 'active')).body.serviceState).toBe('IN_SERVICE');

    // A suspension needs step-up, holds and disables the account, and ends its sessions.
    const live = await db(i).session.create({ data: { tenantId: i.id, userId: s.userId, tokenHash: new Uint8Array(randomBytes(32)), idleExpiresAt: new Date(Date.now() + 3_600_000), absoluteExpiresAt: new Date(Date.now() + 3_600_000) } });
    expect((await call(i.host, 'PATCH', `/api/v1/staff/${s.id}`, { cookie: plain, headers: { 'if-match': s.etag }, body: { statusId: i.statuses.get('on_suspension'), reason: 'Inquiry' } })).status).toBe(428);
    const susp = await setStatus(i, sid, s, 'on_suspension');
    expect([susp.body.serviceState, await status(), await openHolds()]).toEqual(['AWAY', 'DISABLED', ['EMPLOYMENT_SUSPENDED']]);
    expect((await db(i).session.findUniqueOrThrow({ where: { id: live.id } })).revokedAt).not.toBeNull();
    // SUSPENDED → IN_SERVICE lifts it, as status_changed.
    await setStatus(i, sid, s, 'active');
    expect([await status(), await openHolds()]).toEqual(['ACTIVE', []]);
    expect((await db(i).accountHold.findFirstOrThrow({ where: { userId: s.userId, reason: 'EMPLOYMENT_SUSPENDED' } })).liftReason).toBe('status_changed');

    // Separated, then re-employed: the account comes back, nothing else.
    await setStatus(i, sid, s, 'resigned');
    expect([await status(), await openHolds()]).toEqual(['DISABLED', ['EMPLOYMENT_SEPARATED']]);
    expect((await setStatus(i, sid, s, 'on_leave')).body.code).toBe('staff.status.reemploy_in_service');
    expect((await setStatus(i, sid, s, 'on_suspension')).body.code).toBe('staff.status.reemploy_in_service');
    const back = await setStatus(i, sid, s, 'active');
    expect(back.body.serviceState).toBe('IN_SERVICE');
    expect([await status(), await openHolds()]).toEqual(['ACTIVE', []]);
    expect((await db(i).accountHold.findFirstOrThrow({ where: { userId: s.userId, reason: 'EMPLOYMENT_SEPARATED' } })).liftReason).toBe('re_employed');
  });

  it('keeps an administrative hold, and brings a LOCKED account back LOCKED with its lock untouched', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    // An administrative hold outlives a lifted suspension.
    const a = await newStaff(i, sid);
    await activate(i, a.userId);
    await withTenantTx(shard, i.id, async (tx) => {
      await tx.accountHold.create({ data: { tenantId: i.id, userId: a.userId, reason: 'ADMINISTRATIVE', restoreTo: 'ACTIVE' } });
      await tx.userAccount.update({ where: { id: a.userId }, data: { status: 'DISABLED' } });
    });
    await setStatus(i, sid, a, 'on_suspension');
    await setStatus(i, sid, a, 'active');
    expect((await db(i).userAccount.findUniqueOrThrow({ where: { id: a.userId } })).status).toBe('DISABLED');

    // LOCKED when suspended: LOCKED again when lifted, lockedUntil and the failed count as they were.
    const b = await newStaff(i, sid);
    await activate(i, b.userId);
    const lockedUntil = new Date(Date.now() + 7 * 86_400_000);
    await db(i).userAccount.update({ where: { id: b.userId }, data: { status: 'LOCKED', lockedUntil, failedLoginCount: 7 } });
    await setStatus(i, sid, b, 'on_suspension');
    expect((await db(i).accountHold.findFirstOrThrow({ where: { userId: b.userId } })).restoreTo).toBe('LOCKED');
    await setStatus(i, sid, b, 'active');
    expect(await db(i).userAccount.findUniqueOrThrow({ where: { id: b.userId }, select: { status: true, lockedUntil: true, failedLoginCount: true } })).toEqual({ status: 'LOCKED', lockedUntil, failedLoginCount: 7 });
  });

  it('SUSPENDED → SEPARATED supersedes the suspension, leaves an administrative hold, and stays DISABLED when that lifts', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const s = await newStaff(i, sid);
    await activate(i, s.userId);
    await setStatus(i, sid, s, 'on_suspension');
    await withTenantTx(shard, i.id, (tx) => tx.accountHold.create({ data: { tenantId: i.id, userId: s.userId, reason: 'ADMINISTRATIVE', restoreTo: 'ACTIVE' } }));
    await setStatus(i, sid, s, 'terminated');
    const holdsNow = await db(i).accountHold.findMany({ where: { userId: s.userId }, select: { reason: true, liftedAt: true, liftReason: true, restoreTo: true } });
    expect(holdsNow.find((h) => h.reason === 'EMPLOYMENT_SUSPENDED')).toMatchObject({ liftReason: 'superseded_by_separation' });
    expect(holdsNow.find((h) => h.reason === 'EMPLOYMENT_SEPARATED')).toMatchObject({ liftedAt: null, restoreTo: 'ACTIVE' });
    expect(holdsNow.find((h) => h.reason === 'ADMINISTRATIVE')).toMatchObject({ liftedAt: null });
    // The administrative hold lifted (as the app lifts one): the separation still holds the account.
    await withTenantTx(appShard, i.id, async (tx) => {
      const { liftHold } = await import('./staff-support.js');
      await liftHold(tx, s.userId, 'ADMINISTRATIVE', 'administrative', i.admin.id, new Date());
    });
    expect((await db(i).userAccount.findUniqueOrThrow({ where: { id: s.userId } })).status).toBe('DISABLED');
  });

  it('a separation ends appointments, grants and memberships on its date; re-employment restores none', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const s = await newStaff(i, sid, { effectiveOn: daysAgo(40) });
    const hod = await appoint(i, sid, { office: 'department_head', staffId: s.id, unitId: i.units.csc, startsOn: daysAgo(30) });
    expect(hod.status, JSON.stringify(hod.body)).toBe(201);
    const future = await appoint(i, sid, { office: 'examination_officer', staffId: s.id, unitId: i.units.csc, startsOn: daysAhead(10) });
    expect(future.status).toBe(201);
    const grant = await call(i.host, 'POST', `/api/v1/staff/${s.id}/roles`, { cookie: sid, body: { roleId: i.roles.get('LECTURER'), scope: 'ORG_UNIT', unitId: i.units.csc, reason: 'Teaches' } });
    expect(grant.status, JSON.stringify(grant.body)).toBe(201);
    const senate = await db(i).governanceBody.findUniqueOrThrow({ where: { tenantId_key: { tenantId: i.id, key: 'senate' } } });
    const member = await call(i.host, 'POST', `/api/v1/governance-bodies/${senate.id}/members`, { cookie: sid, headers: { 'idempotency-key': randomUUID() }, body: { staffId: s.id, position: 'MEMBER', startsOn: daysAgo(30) } });
    expect(member.status, JSON.stringify(member.body)).toBe(201);
    expect(await grantsAt(i, s.userId, new Date())).toEqual(['HOD@csc', 'LECTURER@csc']);

    await setStatus(i, sid, s, 'retired', daysAgo(2));
    const appts = await db(i).appointment.findMany({ where: { staffId: s.id }, select: { id: true, endsOn: true, cancelledAt: true } });
    expect(appts.find((a) => a.id === hod.body.id)?.endsOn?.toISOString().slice(0, 10)).toBe(daysAgo(3));
    expect(appts.find((a) => a.id === future.body.id)?.cancelledAt).not.toBeNull();
    expect((await db(i).governanceMembership.findFirstOrThrow({ where: { staffId: s.id } })).endsOn?.toISOString().slice(0, 10)).toBe(daysAgo(3));
    const revoked = await db(i).roleAssignment.findMany({ where: { userId: s.userId }, select: { revokedAt: true, revokedEffectiveAt: true, revokeReason: true, appointmentId: true } });
    expect(revoked.every((g) => g.revokedAt !== null)).toBe(true);
    expect(revoked.find((g) => g.appointmentId === null)).toMatchObject({ revokedEffectiveAt: lagosDayStart(daysAgo(2)), revokeReason: 'separated' });
    expect(await grantsAt(i, s.userId, new Date())).toEqual([]);

    await setStatus(i, sid, s, 'active');
    expect(await grantsAt(i, s.userId, new Date())).toEqual([]);
    expect(await db(i).appointment.count({ where: { staffId: s.id, cancelledAt: null, OR: [{ endsOn: null }, { endsOn: { gte: new Date(`${today()}T00:00:00Z`) } }] } })).toBe(0);
  });

  it('a status’s class never changes once used, and Deceased changes only as a correction', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const s = await newStaff(i, sid);
    await setStatus(i, sid, s, 'deceased');
    expect((await setStatus(i, sid, s, 'active')).body.code).toBe('staff.status.final');
    expect((await setStatus(i, sid, s, 'active', today(), { correction: true })).status).toBe(200);
    const st = (await call(i.host, 'GET', '/api/v1/staff/catalogues', { cookie: sid })).body.employmentStatuses.find((x: { key: string }) => x.key === 'on_leave');
    const save = (statusClass: string) =>
      call(i.host, 'PUT', '/api/v1/staff/catalogues/employment-statuses/on_leave', { cookie: sid, headers: { 'if-match': `"v${String(st.version)}"` }, body: { name: 'On leave', status: 'ACTIVE', statusClass } });
    const t = await newStaff(i, sid);
    await setStatus(i, sid, t, 'on_leave');
    expect((await save('SEPARATED')).body.code).toBe('staff.catalogue.class_used');
    // The database holds it too.
    await expect(withTenantTx(appShard, i.id, (tx) => tx.employmentStatus.update({ where: { id: i.statuses.get('on_leave') ?? '' }, data: { statusClass: 'SEPARATED' } }))).rejects.toThrow(/employment_status/);
  });
});

// ─── 5. Appointments and grants

describe('[5] appointments and their grants (Q11, Q12, Q13)', () => {
  it('grants exactly the appointment’s days, at the Lagos day edges; a future one grants nothing until its day; "now" ends one at once', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const s = await newStaff(i, sid);
    const a = await appoint(i, sid, { office: 'department_head', staffId: s.id, unitId: i.units.csc, startsOn: daysAhead(2), endsOn: daysAhead(4) });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    const from = lagosDayStart(daysAhead(2));
    const to = lagosDayStart(daysAhead(5));
    expect(await grantsAt(i, s.userId, new Date())).toEqual([]);
    expect(await grantsAt(i, s.userId, new Date(from.getTime() - 1))).toEqual([]);
    expect(await grantsAt(i, s.userId, from)).toEqual(['HOD@csc']);
    expect(await grantsAt(i, s.userId, new Date(to.getTime() - 1))).toEqual(['HOD@csc']);
    expect(await grantsAt(i, s.userId, to)).toEqual([]);
    expect(from.toISOString()).toBe(`${daysAhead(1)}T23:00:00.000Z`);

    // A second substantive holder is refused; an office in the wrong kind of unit is refused.
    const other = await newStaff(i, sid);
    expect((await appoint(i, sid, { office: 'department_head', staffId: other.id, unitId: i.units.csc, startsOn: daysAhead(3) })).body.code).toBe('staff.appointment.office_held');
    expect((await appoint(i, sid, { office: 'department_head', staffId: other.id, unitId: i.units.sci, startsOn: today() })).body.code).toBe('staff.appointment.unit_type');

    // Running today, then ended "now": its grant stops at that moment.
    const b = await appoint(i, sid, { office: 'department_head', staffId: other.id, unitId: i.units.phy, startsOn: daysAgo(5) });
    expect(await grantsAt(i, other.userId, new Date())).toEqual(['HOD@phy']);
    const before = Date.now();
    const ended = await call(i.host, 'POST', `/api/v1/appointments/${b.body.id as string}/end`, { cookie: sid, body: { now: true, reason: 'Removed' } });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    expect(await grantsAt(i, other.userId, new Date())).toEqual([]);
    const row = await db(i).roleAssignment.findFirstOrThrow({ where: { appointmentId: b.body.id as string } });
    expect(row.revokedEffectiveAt?.getTime()).toBeGreaterThanOrEqual(before);
    expect(row.revokedEffectiveAt?.getTime()).toBeLessThanOrEqual(Date.now());
    expect(row.validFrom).toEqual(lagosDayStart(daysAgo(5)));
  });

  it('a cover needs the holder away or suspended; while it runs only the acting holder’s grant counts; the holder’s return ends it the day before', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const holder = await newStaff(i, sid, { effectiveOn: daysAgo(60) });
    const acting = await newStaff(i, sid, { effectiveOn: daysAgo(60) });
    const sub = await appoint(i, sid, { office: 'department_head', staffId: holder.id, unitId: i.units.csc, startsOn: daysAgo(40) });
    expect((await appoint(i, sid, { office: 'department_head', staffId: acting.id, unitId: i.units.csc, startsOn: daysAgo(5), acting: true, coversAppointmentId: sub.body.id })).body.code).toBe('staff.appointment.cover_not_away');

    await setStatus(i, sid, holder, 'on_leave', daysAgo(5));
    const cover = await appoint(i, sid, { office: 'department_head', staffId: acting.id, unitId: i.units.csc, startsOn: daysAgo(5), acting: true, coversAppointmentId: sub.body.id });
    expect(cover.status, JSON.stringify(cover.body)).toBe(201);
    expect(await grantsAt(i, holder.userId, new Date())).toEqual([]);
    expect(await grantsAt(i, acting.userId, new Date())).toEqual(['HOD@csc']);

    // Back in service today: the cover ends yesterday; the substantive grant counts again from today's start.
    await activate(i, holder.userId);
    await setStatus(i, sid, holder, 'active', today());
    expect((await mailsTo(i, await emailOf(i, holder.userId))).map((m) => m.subject)).toEqual([expect.stringContaining('exercise your office')]);
    const c = await db(i).appointment.findUniqueOrThrow({ where: { id: cover.body.id as string } });
    expect(c.endsOn?.toISOString().slice(0, 10)).toBe(daysAgo(1));
    const change = await db(i).appointmentChange.findFirstOrThrow({ where: { appointmentId: c.id, kind: 'ENDED' } });
    expect(change).toMatchObject({ reason: 'covered_holder_returned', actorId: i.admin.id, recordedAt: expect.any(Date) });
    expect(change.endsOn?.toISOString().slice(0, 10)).toBe(daysAgo(1));
    expect(await grantsAt(i, acting.userId, new Date())).toEqual([]);
    expect(await grantsAt(i, holder.userId, new Date())).toEqual(['HOD@csc']);
    expect((await db(i).roleAssignment.findFirstOrThrow({ where: { appointmentId: sub.body.id as string, revokedAt: null } })).validFrom).toEqual(lagosDayStart(today()));
  });

  it('a suspension lifted into AWAY keeps the cover; a later return ends it; the covered appointment’s end ends it too', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const holder = await newStaff(i, sid, { effectiveOn: daysAgo(60) });
    const acting = await newStaff(i, sid, { effectiveOn: daysAgo(60) });
    const sub = await appoint(i, sid, { office: 'department_head', staffId: holder.id, unitId: i.units.csc, startsOn: daysAgo(40) });
    await setStatus(i, sid, holder, 'on_suspension', daysAgo(6));
    const cover = await appoint(i, sid, { office: 'department_head', staffId: acting.id, unitId: i.units.csc, startsOn: daysAgo(6), acting: true, coversAppointmentId: sub.body.id });
    expect(cover.status, JSON.stringify(cover.body)).toBe(201);
    await setStatus(i, sid, holder, 'on_leave', daysAgo(2));
    expect((await db(i).appointment.findUniqueOrThrow({ where: { id: cover.body.id as string } })).endsOn).toBeNull();
    expect(await grantsAt(i, acting.userId, new Date())).toEqual(['HOD@csc']);
    expect(await grantsAt(i, holder.userId, new Date())).toEqual([]);
    await setStatus(i, sid, holder, 'active', today());
    expect((await db(i).appointment.findUniqueOrThrow({ where: { id: cover.body.id as string } })).endsOn?.toISOString().slice(0, 10)).toBe(daysAgo(1));

    // Another holder away, covered, and their appointment ends: the cover ends with it.
    const h2 = await newStaff(i, sid, { effectiveOn: daysAgo(60) });
    const a2 = await newStaff(i, sid, { effectiveOn: daysAgo(60) });
    const sub2 = await appoint(i, sid, { office: 'department_head', staffId: h2.id, unitId: i.units.phy, startsOn: daysAgo(40) });
    await setStatus(i, sid, h2, 'on_sabbatical', daysAgo(3));
    const cover2 = await appoint(i, sid, { office: 'department_head', staffId: a2.id, unitId: i.units.phy, startsOn: daysAgo(3), acting: true, coversAppointmentId: sub2.body.id });
    const end = await call(i.host, 'POST', `/api/v1/appointments/${sub2.body.id as string}/end`, { cookie: sid, body: { lastDay: daysAhead(5), reason: 'Term ends' } });
    expect(end.status, JSON.stringify(end.body)).toBe(200);
    const c2 = await db(i).appointment.findUniqueOrThrow({ where: { id: cover2.body.id as string } });
    expect(c2.endsOn?.toISOString().slice(0, 10)).toBe(daysAhead(5));
    expect((await db(i).appointmentChange.findFirstOrThrow({ where: { appointmentId: c2.id, kind: 'ENDED' } })).reason).toBe('covered_appointment_ended');
  });

  it('a substantive appointment filling a vacancy ends the acting one the day before, with nothing granted twice on any day', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const acting = await newStaff(i, sid);
    const head = await newStaff(i, sid);
    const vac = await appoint(i, sid, { office: 'department_head', staffId: acting.id, unitId: i.units.csc, startsOn: daysAgo(10), acting: true });
    expect(vac.status, JSON.stringify(vac.body)).toBe(201);
    const fill = await appoint(i, sid, { office: 'department_head', staffId: head.id, unitId: i.units.csc, startsOn: daysAhead(3) });
    expect(fill.status, JSON.stringify(fill.body)).toBe(201);
    expect((await db(i).appointment.findUniqueOrThrow({ where: { id: vac.body.id as string } })).endsOn?.toISOString().slice(0, 10)).toBe(daysAhead(2));
    const edge = lagosDayStart(daysAhead(3));
    expect(await grantsAt(i, acting.userId, new Date(edge.getTime() - 1))).toEqual(['HOD@csc']);
    expect(await grantsAt(i, head.userId, new Date(edge.getTime() - 1))).toEqual([]);
    expect(await grantsAt(i, acting.userId, edge)).toEqual([]);
    expect(await grantsAt(i, head.userId, edge)).toEqual(['HOD@csc']);

    // Filled today: the acting holder's grant stops at today's start.
    const a2 = await newStaff(i, sid);
    const h2 = await newStaff(i, sid);
    const vac2 = await appoint(i, sid, { office: 'department_head', staffId: a2.id, unitId: i.units.phy, startsOn: daysAgo(10), acting: true });
    await appoint(i, sid, { office: 'department_head', staffId: h2.id, unitId: i.units.phy, startsOn: today() });
    expect((await db(i).appointment.findUniqueOrThrow({ where: { id: vac2.body.id as string } })).endsOn?.toISOString().slice(0, 10)).toBe(daysAgo(1));
    expect(await grantsAt(i, a2.userId, new Date())).toEqual([]);
    expect(await grantsAt(i, h2.userId, new Date())).toEqual(['HOD@phy']);
    expect((await db(i).roleAssignment.findFirstOrThrow({ where: { appointmentId: vac2.body.id as string } })).revokedEffectiveAt).toEqual(lagosDayStart(today()));
  });

  it('refuses self-appointment and a self-grant', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const self = await profileFor(i, i.admin.id, i.units.reg);
    expect((await appoint(i, sid, { office: 'registrar', staffId: self, startsOn: today() })).body.code).toBe('staff.appointment.self');
    expect((await call(i.host, 'POST', `/api/v1/staff/${self}/roles`, { cookie: sid, body: { roleId: i.roles.get('LIBRARIAN'), scope: 'INSTITUTION', reason: 'Me' } })).body.code).toBe('staff.grant.self');
  });
});

describe('[5] two changes at the same moment', () => {
  /** Each round starts the second call a little later, so the rounds meet at different points of the first. */
  const rounds = [0, 0, 3, 6, 12, 20, 30, 45];
  const later = async <T>(ms: number, f: () => Promise<T>): Promise<T> => {
    await new Promise((r) => setTimeout(r, ms));
    return f();
  };
  /** A department of each round's own: an office ended "now" is still held for the rest of that day. */
  const department = async (i: Inst, sid: string) => {
    const r = await call(i.host, 'POST', '/api/v1/org/units', { cookie: sid, headers: { 'idempotency-key': randomUUID() }, body: { parentId: i.units.sci, typeId: i.types.get('department'), name: `Dept ${randomBytes(3).toString('hex')}` } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id as string;
  };
  const held = (i: Inst, staffId: string) =>
    db(i).appointment.count({ where: { staffId, cancelledAt: null, endedAt: null, OR: [{ endsOn: null }, { endsOn: { gte: new Date(`${today()}T00:00:00Z`) } }] } });

  it('two people to one single-holder office in one unit, or at the institution: one gets it', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const out: string[] = [];
    const institutionOffices = ['registrar', 'bursar'];
    for (const [n, ms] of rounds.entries()) {
      const [a, b] = [await newStaff(i, sid, { effectiveOn: daysAgo(5) }), await newStaff(i, sid, { effectiveOn: daysAgo(5) })];
      const whole = institutionOffices[n];
      const to = whole ? { office: whole } : { office: 'department_head', unitId: await department(i, sid) };
      const r = await Promise.all([appoint(i, sid, { ...to, staffId: a.id, startsOn: today() }), later(ms, () => appoint(i, sid, { ...to, staffId: b.id, startsOn: today() }))]);
      out.push(r.map((x) => (x.status === 201 ? 'made' : String(x.body.code))).sort().join(' '));
    }
    expect(out).toEqual(rounds.map(() => 'made staff.appointment.office_held'));
  }, 120_000);

  it('a term extended over the days someone else is being appointed for: one of them is refused', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const out: string[] = [];
    for (const ms of rounds) {
      const [a, b] = [await newStaff(i, sid, { effectiveOn: daysAgo(5) }), await newStaff(i, sid, { effectiveOn: daysAgo(5) })];
      const unitId = await department(i, sid);
      const first = await appoint(i, sid, { office: 'department_head', unitId, staffId: a.id, startsOn: today(), endsOn: daysAhead(10) });
      expect(first.status, JSON.stringify(first.body)).toBe(201);
      const r = await Promise.all([
        call(i.host, 'POST', `/api/v1/appointments/${String(first.body.id)}/extend`, { cookie: sid, body: { endsOn: daysAhead(30), reason: 'Extended' } }),
        later(ms, () => appoint(i, sid, { office: 'department_head', unitId, staffId: b.id, startsOn: daysAhead(20) })),
      ]);
      out.push(r.map((x) => (x.status < 300 ? 'done' : String(x.body.code))).sort().join(' '));
    }
    expect(out).toEqual(rounds.map(() => 'done staff.appointment.office_held'));
  }, 120_000);

  it('someone separated while being given an office, a role or a seat keeps none of them', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const senate = await db(i).governanceBody.findUniqueOrThrow({ where: { tenantId_key: { tenantId: i.id, key: 'senate' } } });
    const kept: string[] = [];
    for (const [n, ms] of [...rounds, ...rounds].entries()) {
      const s = await newStaff(i, sid, { effectiveOn: daysAgo(5) });
      const give = [
        () => appoint(i, sid, { office: 'examination_officer', unitId: i.units.csc, staffId: s.id, startsOn: today() }),
        () => call(i.host, 'POST', `/api/v1/staff/${s.id}/roles`, { cookie: sid, body: { roleId: i.roles.get('LECTURER'), scope: 'ORG_UNIT', unitId: i.units.csc, reason: 'Teaches' } }),
        () => call(i.host, 'POST', `/api/v1/governance-bodies/${senate.id}/members`, { cookie: sid, headers: { 'idempotency-key': randomUUID() }, body: { staffId: s.id, position: 'MEMBER', startsOn: today() } }),
      ];
      const both = [() => setStatus(i, sid, s, 'retired'), () => Promise.all(give.map((g) => g()))] as const;
      const [x, y] = n < rounds.length ? both : ([both[1], both[0]] as const);
      await Promise.all([x(), later(ms, y as () => Promise<unknown>)]);
      expect((await db(i).staffProfile.findUniqueOrThrow({ where: { id: s.id }, select: { statusId: true } })).statusId).toBe(i.statuses.get('retired'));
      if ((await held(i, s.id)) > 0) kept.push(`round ${String(n)}: office`);
      if ((await db(i).roleAssignment.count({ where: { userId: s.userId, revokedAt: null } })) > 0) kept.push(`round ${String(n)}: role`);
      if ((await db(i).governanceMembership.count({ where: { staffId: s.id, endedAt: null } })) > 0) kept.push(`round ${String(n)}: seat`);
    }
    expect(kept).toEqual([]);
  }, 180_000);

  it('a lapsed term extended while its holder is separated leaves them no office', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const kept: string[] = [];
    for (const [n, ms] of [...rounds, ...rounds].entries()) {
      const s = await newStaff(i, sid, { effectiveOn: daysAgo(9) });
      const a = await appoint(i, sid, { office: 'examination_officer', unitId: i.units.csc, staffId: s.id, startsOn: today(), endsOn: daysAhead(5) });
      expect(a.status, JSON.stringify(a.body)).toBe(201);
      // A separation ends what runs on its day or later, so it passes over a term that ran out before it.
      await db(i).appointment.update({ where: { id: a.body.id as string }, data: { startsOn: new Date(`${daysAgo(8)}T00:00:00Z`), endsOn: new Date(`${daysAgo(2)}T00:00:00Z`) } });
      const both = [() => setStatus(i, sid, s, 'retired'), () => call(i.host, 'POST', `/api/v1/appointments/${String(a.body.id)}/extend`, { cookie: sid, body: { endsOn: daysAhead(30), reason: 'Extended' } })] as const;
      const [x, y] = n < rounds.length ? both : ([both[1], both[0]] as const);
      await Promise.all([x(), later(ms, y)]);
      expect((await db(i).staffProfile.findUniqueOrThrow({ where: { id: s.id }, select: { statusId: true } })).statusId).toBe(i.statuses.get('retired'));
      if ((await held(i, s.id)) > 0) kept.push(`round ${String(n)}`);
    }
    expect(kept).toEqual([]);
  }, 180_000);
});

// ─── 6. Grant history

describe('[6] grant history (Q13)', () => {
  it('an office’s role change leaves a past appointment’s grants, ends a current one’s at the moment, and gives a future one the new role', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const [past, now, future] = [await newStaff(i, sid), await newStaff(i, sid), await newStaff(i, sid)];
    const save = async (roleKey: string | null, version: number) =>
      call(i.host, 'PUT', '/api/v1/offices/director', {
        cookie: sid,
        headers: { 'if-match': `"v${String(version)}"` },
        body: { name: 'Director', scope: 'UNIT', singleHolder: true, unitTypes: ['directorate', 'administrative_department', 'institute', 'centre'], roleKey, status: 'ACTIVE', reason: 'Directors clear students' },
      });
    const v0 = (await db(i).office.findUniqueOrThrow({ where: { tenantId_key: { tenantId: i.id, key: 'director' } } })).version;
    expect((await save('CLEARANCE_OFFICER', v0)).status).toBe(200);
    const pa = await appoint(i, sid, { office: 'director', staffId: past.id, unitId: i.units.reg, startsOn: daysAgo(30), endsOn: daysAgo(10) });
    const na = await appoint(i, sid, { office: 'director', staffId: now.id, unitId: i.units.acad, startsOn: daysAgo(5) });
    const fa = await appoint(i, sid, { office: 'director', staffId: future.id, unitId: i.units.reg, startsOn: daysAhead(5) });
    expect([pa.status, na.status, fa.status]).toEqual([201, 201, 201]);
    const pastRows = await db(i).roleAssignment.findMany({ where: { appointmentId: pa.body.id as string } });

    await activate(i, now.userId);
    await activate(i, past.userId);
    const before = Date.now();
    const changed = await save('STUDENT_AFFAIRS_OFFICER', v0 + 1);
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.holdersAffected).toBe(2);
    expect(await db(i).roleAssignment.findMany({ where: { appointmentId: pa.body.id as string } })).toEqual(pastRows);
    const nowRows = await db(i).roleAssignment.findMany({ where: { appointmentId: na.body.id as string }, include: { role: { select: { key: true } } }, orderBy: { validFrom: 'asc' } });
    expect(nowRows.map((r) => [r.role.key, r.revokedAt === null])).toEqual([
      ['CLEARANCE_OFFICER', false],
      ['STUDENT_AFFAIRS_OFFICER', true],
    ]);
    expect(nowRows[0]?.revokedEffectiveAt?.getTime()).toBeGreaterThanOrEqual(before);
    expect(nowRows[1]?.validFrom.getTime()).toBe(nowRows[0]?.revokedEffectiveAt?.getTime());
    const futureRows = await db(i).roleAssignment.findMany({ where: { appointmentId: fa.body.id as string, revokedAt: null }, include: { role: { select: { key: true } } } });
    expect(futureRows.map((r) => [r.role.key, r.validFrom])).toEqual([['STUDENT_AFFAIRS_OFFICER', lagosDayStart(daysAhead(5))]]);

    // Q28: each activated holder of a current or future appointment is told; the past holder isn't.
    expect((await mailsTo(i, await emailOf(i, now.userId))).some((m) => /has changed/.test(m.subject))).toBe(true);
    expect((await mailsTo(i, await emailOf(i, past.userId))).some((m) => /has changed/.test(m.subject))).toBe(false);
    expect((await mailsTo(i, await emailOf(i, future.userId))).length).toBe(0);
  });

  it('a back-dated separation revokes grants from its day, recorded now; the grant counted until then; the actions between are listed', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const s = await newStaff(i, sid, { effectiveOn: daysAgo(60) });
    await appoint(i, sid, { office: 'department_head', staffId: s.id, unitId: i.units.csc, startsOn: daysAgo(30) });
    await activate(i, s.userId);
    // They act between the separation's day and its recording: a sign-in, audited. An HOD's role is privileged (spec 0048:
    // a curriculum's decisions), so they sign in with their factor.
    const theirs = await signIn(i, { id: s.userId, username: s.staffNumber, secret: await enrolTestTotp(shard, i.id, s.userId) }, false);
    expect((await call(i.host, 'GET', `/api/v1/staff/${s.id}`, { cookie: theirs })).status).toBe(200);
    const before = Date.now();
    await setStatus(i, sid, s, 'resigned', daysAgo(9));
    const g = await db(i).roleAssignment.findFirstOrThrow({ where: { userId: s.userId } });
    expect(g.revokedEffectiveAt).toEqual(lagosDayStart(daysAgo(9)));
    expect(g.revokedAt?.getTime()).toBeGreaterThanOrEqual(before);
    const h = (await call(i.host, 'GET', `/api/v1/staff/${s.id}/history`, { cookie: sid })).body;
    expect(h.integritySignals).toHaveLength(1);
    expect(h.integritySignals[0]).toMatchObject({ effectiveOn: daysAgo(9) });
    expect(h.integritySignals[0].actions.map((a: { action: string }) => a.action)).toContain('auth.login.succeeded');
    // Nothing they did is undone, and they can't act now.
    expect((await call(i.host, 'GET', `/api/v1/staff/${s.id}`, { cookie: theirs })).status).toBe(401);
  });

  it('the trigger refuses changing a grant, a second revocation, and a delete by the app', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const s = await newStaff(i, sid);
    const g = await call(i.host, 'POST', `/api/v1/staff/${s.id}/roles`, { cookie: sid, body: { roleId: i.roles.get('LECTURER'), scope: 'ORG_UNIT', unitId: i.units.csc, reason: 'Teaches' } });
    const id = g.body.id as string;
    // As the app: only the revocation columns are writable, and nothing is deleted.
    await expect(withTenantTx(appShard, i.id, (tx) => tx.roleAssignment.update({ where: { id }, data: { roleId: i.roles.get('LIBRARIAN') ?? '' } }))).rejects.toThrow(/permission denied/);
    await expect(withTenantTx(appShard, i.id, (tx) => tx.roleAssignment.delete({ where: { id } }))).rejects.toThrow(/permission denied/);
    // As the owner, around the grants: the trigger.
    for (const data of [{ roleId: i.roles.get('LIBRARIAN') ?? '' }, { scopeId: i.units.phy }, { validTo: new Date() }, { appointmentId: randomUUID() }]) {
      await expect(withTenantTx(shard, i.id, (tx) => tx.roleAssignment.update({ where: { id }, data }))).rejects.toThrow(/only its revocation/);
    }
    const r = await call(i.host, 'POST', `/api/v1/staff/${s.id}/roles/${id}/revoke`, { cookie: sid, body: { reason: 'No longer teaches' } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await expect(withTenantTx(appShard, i.id, (tx) => tx.roleAssignment.update({ where: { id }, data: { revokeReason: 'Again' } }))).rejects.toThrow(/never changes/);
    expect((await call(i.host, 'POST', `/api/v1/staff/${s.id}/roles/${id}/revoke`, { cookie: sid, body: { reason: 'Again' } })).body.code).toBe('staff.grant.revoked');
  });
});

// ─── 7. Role scopes

describe('[7] role scopes (Q14, Q15, Q16)', () => {
  it('holds each role to its scopes: through the use case, the trigger, and the policy', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const s = await newStaff(i, sid);
    const grant = (role: string, scope: 'INSTITUTION' | 'ORG_UNIT', unitId?: string) =>
      call(i.host, 'POST', `/api/v1/staff/${s.id}/roles`, { cookie: sid, body: { roleId: i.roles.get(role), scope, ...(unitId ? { unitId } : {}), reason: 'Test' } });
    expect((await grant('LIBRARIAN', 'ORG_UNIT', i.units.csc)).body.code).toBe('staff.grant.scope');
    expect((await grant('LECTURER', 'INSTITUTION')).body.code).toBe('staff.grant.scope');
    expect((await grant('DEAN', 'ORG_UNIT', i.units.sci)).body.code).toBe('staff.grant.office_only');
    expect((await grant('HOD', 'ORG_UNIT', i.units.csc)).body.code).toBe('staff.grant.office_only');
    expect((await grant('LECTURER', 'ORG_UNIT', i.units.phy)).body.code).toBe('staff.grant.not_their_unit');
    expect((await grant('LECTURER', 'ORG_UNIT', i.root)).body.code).toBe('staff.grant.root');
    expect((await grant('STUDENT', 'INSTITUTION')).body.code).toBe('staff.grant.not_staff_role');
    const ok = await grant('LECTURER', 'ORG_UNIT', i.units.csc);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    // An administrative unit, for a teaching role: refused, though they belong to it.
    const admin = await newStaff(i, sid, { unit: i.units.reg });
    expect((await call(i.host, 'POST', `/api/v1/staff/${admin.id}/roles`, { cookie: sid, body: { roleId: i.roles.get('LECTURER'), scope: 'ORG_UNIT', unitId: i.units.reg, reason: 'Test' } })).body.code).toBe('staff.grant.unit_kind');

    // Around the use case: the trigger refuses a scope the role doesn't allow, as the app writes it.
    await expect(withTenantTx(appShard, i.id, (tx) => tx.roleAssignment.create({ data: { tenantId: i.id, userId: s.userId, roleId: i.roles.get('LECTURER') ?? '', scopeType: 'INSTITUTION' } }))).rejects.toThrow(/isn't granted at scope/);
    await expect(withTenantTx(appShard, i.id, (tx) => tx.roleAssignment.create({ data: { tenantId: i.id, userId: s.userId, roleId: i.roles.get('HOD') ?? '', scopeType: 'INSTITUTION' } }))).rejects.toThrow(/isn't granted at scope/);

    // A hand-made row, written around the trigger by the table's owner: counts for nothing in the policy.
    const sneaky = await person(i, null, { mfa: false });
    await withTenantTx(shard, i.id, async (tx) => {
      await tx.$executeRawUnsafe('ALTER TABLE role_assignment DISABLE TRIGGER role_assignment_guard');
      await tx.roleAssignment.create({ data: { tenantId: i.id, userId: sneaky.id, roleId: i.roles.get('LECTURER') ?? '', scopeType: 'INSTITUTION' } });
      await tx.$executeRawUnsafe('ALTER TABLE role_assignment ENABLE TRIGGER role_assignment_guard');
    });
    expect(await grantsAt(i, sneaky.id, new Date())).toEqual([]);

    // Leaving the department revokes the grant on it.
    await call(i.host, 'POST', `/api/v1/staff/${s.id}/units`, { cookie: sid, body: { unitId: i.units.phy, primary: true, reason: 'Moved' } });
    const lecturer = await db(i).roleAssignment.findUniqueOrThrow({ where: { id: ok.body.id as string } });
    expect(lecturer.revokeReason).toBe('unit_left');
  });

  it('adding PROGRAMME to a role’s list is a data change only', async () => {
    const i = await institution();
    const u = await person(i, null, { mfa: false });
    const programme = randomUUID();
    const insert = () => withTenantTx(appShard, i.id, (tx) => tx.roleAssignment.create({ data: { tenantId: i.id, userId: u.id, roleId: i.roles.get('LEVEL_ADVISER') ?? '', scopeType: 'PROGRAMME', scopeId: programme } }));
    await expect(insert()).rejects.toThrow(/isn't granted at scope/);
    await db(i).role.update({ where: { id: i.roles.get('LEVEL_ADVISER') }, data: { grantableAt: ['ORG_UNIT', 'PROGRAMME'] } });
    await insert();
    const { grants } = await withTenantTx(shard, i.id, (tx) => loadGrants(tx, u.id, new Date()));
    expect(grants.some((g) => g.scopeType === 'PROGRAMME' && g.scopeId === programme)).toBe(true);
  });

  it('no office grants a role that grants roles, and only a grantor sets an office’s role', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const v = (await db(i).office.findUniqueOrThrow({ where: { tenantId_key: { tenantId: i.id, key: 'registrar' } } })).version;
    const body = (roleKey: string) => ({ name: 'Registrar', scope: 'INSTITUTION', singleHolder: true, unitTypes: [], roleKey, status: 'ACTIVE', reason: 'Test' });
    expect((await call(i.host, 'PUT', '/api/v1/offices/registrar', { cookie: sid, headers: { 'if-match': `"v${String(v)}"` }, body: body('INSTITUTION_ADMIN') })).body.code).toBe('staff.office.role_grants_grants');
    const registrar = await person(i, 'REGISTRAR');
    const rsid = await signIn(i, registrar);
    const r = await call(i.host, 'PUT', '/api/v1/offices/registrar', { cookie: rsid, headers: { 'if-match': `"v${String(v)}"` }, body: body('BURSAR') });
    expect([r.status, r.body.code]).toEqual([403, 'staff.office.role_needs_grant']);
  });
});

// ─── 8. Email and invitations

describe('[8] email and invitations (Q9, Q10)', () => {
  it('an invite needs step-up, and goes once per account per 24 hours', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const s = await newStaff(i, sid);
    const plain = await signIn(i, i.admin, false);
    const refused = await call(i.host, 'POST', `/api/v1/staff/${s.id}/invite`, { cookie: plain });
    expect([refused.status, refused.body.code]).toEqual([428, 'auth.step_up_required']);
    const sent = await call(i.host, 'POST', `/api/v1/staff/${s.id}/invite`, { cookie: sid });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body).toMatchObject({ sent: 1, bearingAuthority: 0 });
    const again = await call(i.host, 'POST', '/api/v1/staff/invite', { cookie: sid, body: { unitId: i.units.csc } });
    expect(again.body).toMatchObject({ sent: 0, skipped: { recent: 1 } });
    const mails = await mailsTo(i, await emailOf(i, s.userId));
    expect(mails).toHaveLength(1);
    expect(mails[0]?.text).toContain(s.staffNumber);
  });

  it('holds an email change on an unactivated account bearing authority for a second person; every change voids codes', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const second = await person(i, 'INSTITUTION_ADMIN');
    const sid2 = await signIn(i, second);
    // No authority: applied at once, codes voided.
    const plain = await newStaff(i, sid);
    const code = await db(i).oneTimeToken.create({ data: { tenantId: i.id, userId: plain.userId, purpose: 'ACTIVATION', tokenHash: new Uint8Array(randomBytes(32)), channel: 'email', expiresAt: new Date(Date.now() + 3_600_000) } });
    const direct = await call(i.host, 'POST', `/api/v1/staff/${plain.id}/email`, { cookie: sid, body: { email: 'moved.on@staff.test' } });
    expect(direct.body).toEqual({ applied: true, heldChangeId: null });
    expect((await db(i).oneTimeToken.findUniqueOrThrow({ where: { id: code.id } })).usedAt).not.toBeNull();

    // Bearing authority (an appointment): held until another approves.
    const head = await newStaff(i, sid);
    await appoint(i, sid, { office: 'department_head', staffId: head.id, unitId: i.units.csc, startsOn: today() });
    const held = await call(i.host, 'POST', `/api/v1/staff/${head.id}/email`, { cookie: sid, body: { email: 'new.head@staff.test', reason: 'Asked' } });
    expect(held.body).toMatchObject({ applied: false, heldChangeId: expect.any(String) });
    expect(await emailOf(i, head.userId)).not.toBe('new.head@staff.test');
    const own = await call(i.host, 'POST', `/api/v1/staff/email-changes/${held.body.heldChangeId as string}/approve`, { cookie: sid });
    expect(own.body.code).toBe('staff.email_change_own');
    const list = await call(i.host, 'GET', '/api/v1/staff/email-changes', { cookie: sid2 });
    expect(list.body.data).toEqual([expect.objectContaining({ id: held.body.heldChangeId, newEmail: 'new.head@staff.test', mine: false })]);
    const ok = await call(i.host, 'POST', `/api/v1/staff/email-changes/${held.body.heldChangeId as string}/approve`, { cookie: sid2 });
    expect(ok.body).toEqual({ applied: true, heldChangeId: null });
    expect(await emailOf(i, head.userId)).toBe('new.head@staff.test');

    // An office that grants no role still bears authority (Q10): held too.
    const officer = await newStaff(i, sid);
    await appoint(i, sid, { office: 'examination_officer', staffId: officer.id, unitId: i.units.csc, startsOn: today() });
    expect(await db(i).roleAssignment.count({ where: { userId: officer.userId } })).toBe(0);
    expect((await call(i.host, 'POST', `/api/v1/staff/${officer.id}/email`, { cookie: sid, body: { email: 'exams@staff.test' } })).body).toMatchObject({ applied: false });
  });
});

// ─── 9. Visibility

describe('[9] visibility (Q20, Q21, Q22)', () => {
  it('an HOD sees their department’s staff and a joint appointee, no one else, and no contacts or exact status', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const cs = await newStaff(i, sid, { unit: i.units.csc });
    const ph = await newStaff(i, sid, { unit: i.units.phy });
    const joint = await newStaff(i, sid, { unit: i.units.phy });
    await call(i.host, 'POST', `/api/v1/staff/${joint.id}/units`, { cookie: sid, body: { unitId: i.units.csc, reason: 'Joint appointment' } });
    const hodPerson = await person(i, 'HOD', { unit: i.units.csc });
    const hod = await signIn(i, hodPerson, false);
    const list = await call(i.host, 'GET', '/api/v1/staff', { cookie: hod });
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const ids = (list.body.data as { id: string }[]).map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining([cs.id, joint.id]));
    expect(ids).not.toContain(ph.id);
    for (const row of list.body.data as Record<string, unknown>[]) for (const k of ['email', 'phone', 'status', 'account']) expect(row, k).not.toHaveProperty(k);
    const view = await call(i.host, 'GET', `/api/v1/staff/${joint.id}`, { cookie: hod });
    expect(view.status).toBe(200);
    expect(view.body).not.toHaveProperty('email');
    expect(view.body.can).toEqual({ manage: false, appoint: false, grant: false });
    expect((await call(i.host, 'GET', `/api/v1/staff/${ph.id}`, { cookie: hod })).status).toBe(404);
    // The Physics HOD sees the joint appointee from their side too.
    const phHod = await signIn(i, await person(i, 'HOD', { unit: i.units.phy }), false);
    expect((await call(i.host, 'GET', `/api/v1/staff/${joint.id}`, { cookie: phHod })).status).toBe(200);
    expect((await call(i.host, 'GET', `/api/v1/staff/${cs.id}`, { cookie: phHod })).status).toBe(404);
    // Without staff.profile.view, no people at all.
    const lecturer = await signIn(i, await person(i, 'LECTURER', { unit: i.units.csc, mfa: false }), false);
    expect((await call(i.host, 'GET', `/api/v1/staff?unitId=${i.units.csc}`, { cookie: lecturer })).status).toBe(403);
  });

  it('the seed’s lecturer is granted on Computer Science, and reaches no sibling department', async () => {
    const demo = (await migrator.tenant.findUniqueOrThrow({ where: { slug: 'demo-uni' }, select: { id: true } })).id;
    const d = forTenant(shard, demo);
    const staff = await d.staffProfile.findFirst({ where: { staffNumber: 'STAFF001' }, select: { userId: true, units: { select: { unit: { select: { code: true } } } } } });
    expect(staff, 'run pnpm db:seed').not.toBeNull();
    const csc = await d.orgUnit.findFirstOrThrow({ where: { code: 'CSC' }, select: { id: true, path: true, parentId: true } });
    const sibling = await d.orgUnit.findFirst({ where: { parentId: csc.parentId, id: { not: csc.id } }, select: { id: true, path: true } });
    const rows = await d.roleAssignment.findMany({ where: { userId: staff?.userId ?? '', revokedAt: null }, include: { role: { select: { key: true } } } });
    expect(rows.map((r) => [r.role.key, r.scopeType, r.scopeId])).toEqual([['LECTURER', 'ORG_UNIT', csc.id]]);
    const { grants } = await withTenantTx(shard, demo, (tx) => loadGrants(tx, staff?.userId ?? '', new Date()));
    const actor = { grants, mfaAt: null, stepUpAt: null };
    expect(holds(actor, 'org.unit.view', orgUnit(csc))).toBe(true);
    if (sibling) expect(holds(actor, 'org.unit.view', orgUnit(sibling))).toBe(false);
  });
});

// ─── 10. Isolation and permissions

describe('[10] isolation and the ORG_UNIT scope of each permission', () => {
  it('another institution’s staff, appointments and bodies are 404 by id; a list never holds them', async () => {
    const a = await institution();
    const b = await institution();
    const sa = await signIn(a, a.admin);
    const sb = await signIn(b, b.admin);
    const s = await newStaff(a, sa);
    const ap = await appoint(a, sa, { office: 'department_head', staffId: s.id, unitId: a.units.csc, startsOn: today() });
    const body = await db(a).governanceBody.findFirstOrThrow({ select: { id: true } });
    for (const url of [`/api/v1/staff/${s.id}`, `/api/v1/staff/${s.id}/history`, `/api/v1/staff/${s.id}/roles`, `/api/v1/governance-bodies/${body.id}`]) {
      expect((await call(b.host, 'GET', url, { cookie: sb })).status, url).toBe(404);
    }
    expect((await call(b.host, 'POST', `/api/v1/appointments/${ap.body.id as string}/end`, { cookie: sb, body: { now: true, reason: 'x' } })).status).toBe(404);
    expect((await call(b.host, 'PATCH', `/api/v1/staff/${s.id}`, { cookie: sb, headers: { 'if-match': s.etag }, body: { surname: 'Changed' } })).status).toBe(404);
    expect((await appoint(b, sb, { office: 'department_head', staffId: s.id, unitId: b.units.csc, startsOn: today() })).status).toBe(404);
    expect(((await call(b.host, 'GET', '/api/v1/staff', { cookie: sb })).body.data as { id: string }[]).map((r) => r.id)).not.toContain(s.id);
    expect(((await call(b.host, 'GET', '/api/v1/appointments', { cookie: sb })).body.data as { id: string }[]).map((r) => r.id)).not.toContain(ap.body.id);
  });

  it('a faculty-scoped manager manages, appoints and grants within the faculty, and is refused outside it', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const role = await db(i).role.create({
      data: { tenantId: i.id, key: 'FACULTY_OFFICER', name: 'Faculty officer', permissions: ['staff.profile.view', 'staff.profile.manage', 'staff.appointment.manage', 'identity.role.assign'], grantableAt: ['ORG_UNIT'] },
    });
    i.roles.set('FACULTY_OFFICER', role.id);
    const officer = await person(i, 'FACULTY_OFFICER', { unit: i.units.sci });
    const fsid = await signIn(i, officer);
    const inside = await newStaff(i, sid, { unit: i.units.csc });
    const outside = await newStaff(i, sid, { unit: i.units.reg });
    // staff.profile.view and .manage
    expect((await call(i.host, 'GET', `/api/v1/staff/${inside.id}`, { cookie: fsid })).status).toBe(200);
    expect((await call(i.host, 'GET', `/api/v1/staff/${outside.id}`, { cookie: fsid })).status).toBe(404);
    expect((await patch(i, fsid, inside, { surname: 'Renamed' })).status).toBe(200);
    expect((await call(i.host, 'PATCH', `/api/v1/staff/${outside.id}`, { cookie: fsid, headers: { 'if-match': outside.etag }, body: { surname: 'Renamed' } })).status).toBe(404);
    expect((await newStaff(i, fsid, { unit: i.units.phy })).res.status).toBe(201);
    expect((await newStaff(i, fsid, { unit: i.units.reg })).res.status).toBe(404);
    // staff.appointment.manage
    expect((await appoint(i, fsid, { office: 'department_head', staffId: inside.id, unitId: i.units.csc, startsOn: today() })).status).toBe(201);
    expect((await appoint(i, fsid, { office: 'director', staffId: outside.id, unitId: i.units.reg, startsOn: today() })).status).toBe(404);
    expect((await appoint(i, fsid, { office: 'registrar', staffId: inside.id, startsOn: today() })).status).toBe(404);
    // identity.role.assign, on the target scope too
    const lect = await call(i.host, 'POST', `/api/v1/staff/${inside.id}/roles`, { cookie: fsid, body: { roleId: i.roles.get('LECTURER'), scope: 'ORG_UNIT', unitId: i.units.csc, reason: 'Teaches' } });
    expect(lect.status, JSON.stringify(lect.body)).toBe(201);
    expect((await call(i.host, 'POST', `/api/v1/staff/${inside.id}/roles`, { cookie: fsid, body: { roleId: i.roles.get('LIBRARIAN'), scope: 'INSTITUTION', reason: 'x' } })).status).toBe(404);
    expect((await call(i.host, 'POST', `/api/v1/staff/${outside.id}/roles`, { cookie: fsid, body: { roleId: i.roles.get('CLEARANCE_OFFICER'), scope: 'ORG_UNIT', unitId: i.units.reg, reason: 'x' } })).status).toBe(404);
  });
});

// ─── 11. Emails

describe('[11] emails about authority (Q28)', () => {
  it('a suspension and a separation email an activated account in the same transaction that disables it; a never-activated one gets none', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const active = await newStaff(i, sid);
    await activate(i, active.userId);
    const never = await newStaff(i, sid);
    await setStatus(i, sid, active, 'on_suspension');
    await setStatus(i, sid, never, 'on_suspension');
    expect((await mailsTo(i, await emailOf(i, active.userId))).map((m) => m.subject)).toEqual([expect.stringContaining('your account is on hold')]);
    expect(await mailsTo(i, await emailOf(i, never.userId))).toEqual([]);
    await setStatus(i, sid, active, 'terminated');
    const mails = await mailsTo(i, await emailOf(i, active.userId));
    expect(mails.at(-1)?.text).toContain('separated from the institution');
    expect((await db(i).userAccount.findUniqueOrThrow({ where: { id: active.userId } })).status).toBe('DISABLED');
  });

  it('appointments, grants and their ends are each emailed to an activated holder', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const s = await newStaff(i, sid);
    await activate(i, s.userId);
    const ap = await appoint(i, sid, { office: 'department_head', staffId: s.id, unitId: i.units.csc, startsOn: today(), endsOn: daysAhead(30) });
    await call(i.host, 'POST', `/api/v1/appointments/${ap.body.id as string}/extend`, { cookie: sid, body: { endsOn: daysAhead(60), reason: 'Renewed' } });
    const g = await call(i.host, 'POST', `/api/v1/staff/${s.id}/roles`, { cookie: sid, body: { roleId: i.roles.get('LECTURER'), scope: 'ORG_UNIT', unitId: i.units.csc, reason: 'Teaches' } });
    await call(i.host, 'POST', `/api/v1/staff/${s.id}/roles/${g.body.id as string}/revoke`, { cookie: sid, body: { reason: 'Stops' } });
    await call(i.host, 'POST', `/api/v1/appointments/${ap.body.id as string}/end`, { cookie: sid, body: { now: true, reason: 'Ends' } });
    const subjects = (await mailsTo(i, await emailOf(i, s.userId))).map((m) => m.subject);
    for (const re of [/appointed/, /extended/, /given the/, /role has ended/, /appointment as .* ends/]) expect(subjects.some((x) => re.test(x)), String(re)).toBe(true);
  });
});

// ─── 12. The Staff screens' reads (PR C)

describe('[12] the desk, vacancies, role options and the invitable filter (PR C)', () => {
  const desk = async (i: Inst, sid: string) => call(i.host, 'GET', '/api/v1/staff/desk', { cookie: sid });

  it('the desk counts what waits on the caller, in their scope: invitations, held email changes, terms ending within 60 days', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    expect((await desk(i, sid)).body).toEqual({ emailChanges: 0, termsEnding: 0, notInvited: 0 });
    const a = await newStaff(i, sid, { unit: i.units.csc });
    const b = await newStaff(i, sid, { unit: i.units.csc });
    await newStaff(i, sid, { unit: i.units.csc, email: null }); // no email: can't be invited
    const reg = await newStaff(i, sid, { unit: i.units.reg });
    expect((await desk(i, sid)).body).toEqual({ emailChanges: 0, termsEnding: 0, notInvited: 3 });
    expect((await call(i.host, 'POST', `/api/v1/staff/${b.id}/invite`, { cookie: sid })).status).toBe(200);
    await activate(i, reg.userId);
    expect((await desk(i, sid)).body.notInvited).toBe(1);

    // Terms: one ending on the 60th day counts, one on the 61st doesn't, nor one with no end or one ended.
    expect((await appoint(i, sid, { office: 'department_head', staffId: a.id, unitId: i.units.csc, startsOn: today(), endsOn: daysAhead(60) })).status).toBe(201);
    expect((await appoint(i, sid, { office: 'department_head', staffId: b.id, unitId: i.units.phy, startsOn: today(), endsOn: daysAhead(61) })).status).toBe(201);
    expect((await appoint(i, sid, { office: 'examination_officer', staffId: b.id, unitId: i.units.csc, startsOn: today() })).status).toBe(201);
    const ended = await appoint(i, sid, { office: 'director', staffId: reg.id, unitId: i.units.reg, startsOn: today(), endsOn: daysAhead(10) });
    expect((await call(i.host, 'POST', `/api/v1/appointments/${ended.body.id as string}/end`, { cookie: sid, body: { now: true, reason: 'Left' } })).status).toBe(200);
    expect((await desk(i, sid)).body.termsEnding).toBe(1);

    // A held email change counts for another manager, not for the one who asked for it.
    const heldChange = await call(i.host, 'POST', `/api/v1/staff/${a.id}/email`, { cookie: sid, body: { email: 'new.head@staff.test', reason: 'Asked' } });
    expect(heldChange.body).toMatchObject({ applied: false });
    expect((await desk(i, sid)).body.emailChanges).toBe(0);
    const second = await signIn(i, await person(i, 'INSTITUTION_ADMIN'));
    expect((await desk(i, second)).body).toEqual({ emailChanges: 1, termsEnding: 1, notInvited: 1 });
  });

  it('a unit-scoped manager’s desk counts their units only; a viewer’s desk is all nulls; another institution counts its own', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const role = await db(i).role.create({
      data: { tenantId: i.id, key: 'FACULTY_OFFICER', name: 'Faculty officer', permissions: ['staff.profile.view', 'staff.profile.manage', 'staff.appointment.manage'], grantableAt: ['ORG_UNIT'] },
    });
    i.roles.set('FACULTY_OFFICER', role.id);
    const officer = await signIn(i, await person(i, 'FACULTY_OFFICER', { unit: i.units.sci }));
    const inside = await newStaff(i, sid, { unit: i.units.csc });
    const outside = await newStaff(i, sid, { unit: i.units.reg });
    await appoint(i, sid, { office: 'department_head', staffId: inside.id, unitId: i.units.csc, startsOn: today(), endsOn: daysAhead(5) });
    await appoint(i, sid, { office: 'director', staffId: outside.id, unitId: i.units.reg, startsOn: today(), endsOn: daysAhead(5) });
    await appoint(i, sid, { office: 'bursar', staffId: outside.id, startsOn: today(), endsOn: daysAhead(5) });
    await call(i.host, 'POST', `/api/v1/staff/${outside.id}/email`, { cookie: sid, body: { email: 'moved@staff.test', reason: 'Asked' } });
    expect((await desk(i, officer)).body).toEqual({ emailChanges: 0, termsEnding: 1, notInvited: 1 });
    expect((await desk(i, await signIn(i, await person(i, 'INSTITUTION_ADMIN')))).body).toEqual({ emailChanges: 1, termsEnding: 3, notInvited: 2 });

    const hod = await signIn(i, await person(i, 'HOD', { unit: i.units.csc }), false);
    const viewed = await desk(i, hod);
    expect(viewed.status).toBe(200);
    expect(viewed.body).toEqual({ emailChanges: null, termsEnding: null, notInvited: null });
    const lecturer = await signIn(i, await person(i, 'LECTURER', { unit: i.units.csc, mfa: false }), false);
    expect((await desk(i, lecturer)).status).toBe(403);

    const other = await institution();
    expect((await desk(other, await signIn(other, other.admin))).body).toEqual({ emailChanges: 0, termsEnding: 0, notInvited: 0 });
  });

  it('vacancies: single-holder offices with no substantive holder, in the caller’s units, with a vacancy’s acting holder', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const vacancies = async (s: string) => {
      const r = await call(i.host, 'GET', '/api/v1/offices/vacancies', { cookie: s });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.data as { office: { key: string }; unit: { id: string } | null; acting: { staff: { id: string }; endsOn: string | null } | null }[];
    };
    const at = (rows: Awaited<ReturnType<typeof vacancies>>, office: string, unit: string | null) => rows.filter((v) => v.office.key === office && (v.unit?.id ?? null) === unit);
    let all = await vacancies(sid);
    expect(at(all, 'department_head', i.units.csc)).toHaveLength(1);
    expect(at(all, 'department_head', i.units.phy)).toHaveLength(1);
    expect(at(all, 'registrar', null)).toHaveLength(1);
    expect(all.some((v) => v.office.key === 'examination_officer' || v.office.key === 'deputy_dean')).toBe(false); // not single-holder

    const head = await newStaff(i, sid, { unit: i.units.csc });
    const actingHead = await newStaff(i, sid, { unit: i.units.phy });
    expect((await appoint(i, sid, { office: 'department_head', staffId: head.id, unitId: i.units.csc, startsOn: today() })).status).toBe(201);
    expect((await appoint(i, sid, { office: 'department_head', staffId: actingHead.id, unitId: i.units.phy, startsOn: today(), endsOn: daysAhead(30), acting: true })).status).toBe(201);
    // A future term doesn't fill today's vacancy.
    expect((await appoint(i, sid, { office: 'registrar', staffId: head.id, startsOn: daysAhead(3) })).status).toBe(201);
    all = await vacancies(sid);
    expect(at(all, 'department_head', i.units.csc)).toHaveLength(0);
    expect(at(all, 'department_head', i.units.phy)).toEqual([expect.objectContaining({ acting: { appointmentId: expect.any(String), staff: expect.objectContaining({ id: actingHead.id }), endsOn: daysAhead(30) } })]);
    expect(at(all, 'registrar', null)).toHaveLength(1);

    // The Physics HOD sees Physics only: no institution office, no Computer Science, no faculty above.
    const hod = await signIn(i, await person(i, 'HOD', { unit: i.units.phy }), false);
    const theirs = await vacancies(hod);
    expect(theirs.map((v) => v.unit?.id ?? null)).toEqual(theirs.map(() => i.units.phy));
    expect(at(theirs, 'department_head', i.units.phy)).toHaveLength(1);
    // Without staff.profile.view: refused; another institution's are never listed.
    const lecturer = await signIn(i, await person(i, 'LECTURER', { unit: i.units.csc, mfa: false }), false);
    expect((await call(i.host, 'GET', '/api/v1/offices/vacancies', { cookie: lecturer })).status).toBe(403);
    const other = await institution();
    const theirOwn = (await call(other.host, 'GET', '/api/v1/offices/vacancies', { cookie: await signIn(other, other.admin) })).body.data as { unit: { id: string } | null }[];
    expect(theirOwn.some((v) => v.unit !== null && Object.values(i.units).includes(v.unit.id))).toBe(false);
  });

  it('role options need staff.profile.view (no step-up), leave out the roles no staff member holds, and mark a role that grants roles', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const r = await call(i.host, 'GET', '/api/v1/staff/roles', { cookie: sid });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const rows = r.body.data as { key: string; grantsGrants: boolean; grantableAt: string[]; directGrant: boolean }[];
    const byKey = new Map(rows.map((x) => [x.key, x]));
    expect(byKey.get('HOD')).toMatchObject({ grantsGrants: false, grantableAt: ['ORG_UNIT'] });
    expect(byKey.get('INSTITUTION_ADMIN')?.grantsGrants).toBe(true);
    expect(byKey.has('STUDENT')).toBe(false);
    // A Registrar (no identity.role.assign) reads them for an office's role, without a fresh step-up.
    const registrar = await signIn(i, await person(i, 'REGISTRAR'), false);
    expect((await call(i.host, 'GET', '/api/v1/staff/roles', { cookie: registrar })).status).toBe(200);
    const lecturer = await signIn(i, await person(i, 'LECTURER', { unit: i.units.csc, mfa: false }), false);
    expect((await call(i.host, 'GET', '/api/v1/staff/roles', { cookie: lecturer })).status).toBe(403);
  });

  it('invitable=true lists only invitable staff in the manager’s units; a viewer’s filter is ignored, as the exact status is', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const a = await newStaff(i, sid, { unit: i.units.csc });
    const invited = await newStaff(i, sid, { unit: i.units.csc });
    const noEmail = await newStaff(i, sid, { unit: i.units.csc, email: null });
    const active = await newStaff(i, sid, { unit: i.units.csc });
    const separated = await newStaff(i, sid, { unit: i.units.csc });
    await call(i.host, 'POST', `/api/v1/staff/${invited.id}/invite`, { cookie: sid });
    await activate(i, active.userId);
    expect((await setStatus(i, sid, separated, 'resigned')).status).toBe(200);
    const ids = async (s: string, q = 'invitable=true') => ((await call(i.host, 'GET', `/api/v1/staff?${q}`, { cookie: s })).body.data as { id: string }[]).map((x) => x.id);
    expect(await ids(sid)).toEqual([a.id]);
    const not = await ids(sid, 'invitable=false');
    expect(not).toEqual(expect.arrayContaining([invited.id, noEmail.id, active.id, separated.id]));
    expect(not).not.toContain(a.id);
    const hod = await signIn(i, await person(i, 'HOD', { unit: i.units.csc }), false);
    expect(await ids(hod)).toEqual(expect.arrayContaining([a.id, invited.id, active.id]));
  });
});

describe('[F4, F5] a create sent again', () => {
  interface Create {
    readonly name: string;
    readonly url: string;
    readonly body: Record<string, unknown>;
    /** The same key with one thing different: never answered with the first. */
    readonly others: readonly Record<string, unknown>[];
    readonly count: () => Promise<number>;
  }

  /** The four creates that take an Idempotency-Key, over two staff of one institution. */
  async function creates(i: Inst, sid: string): Promise<Create[]> {
    const [s, other] = [await newStaff(i, sid), await newStaff(i, sid)];
    const bodies = await db(i).governanceBody.findMany({ where: { scope: 'INSTITUTION' }, orderBy: { key: 'asc' }, take: 2, select: { id: true } });
    const number = staffNumber();
    const bodyName = `Committee ${randomBytes(3).toString('hex')}`;
    return [
      { name: 'staff', url: '/api/v1/staff', body: { staffNumber: number, surname: 'Again', firstName: 'Ada', primaryUnitId: i.units.csc }, others: [{ staffNumber: staffNumber() }], count: () => db(i).staffProfile.count({ where: { staffNumber: number } }) },
      {
        name: 'appointment',
        url: '/api/v1/appointments',
        body: { officeId: i.offices.get('department_head'), staffId: s.id, unitId: i.units.csc, startsOn: today(), reason: 'Appointed by council' },
        others: [{ staffId: other.id }, { officeId: i.offices.get('examination_officer') }, { unitId: i.units.phy }, { startsOn: daysAhead(1) }, { reason: 'Another' }, { acting: true, endsOn: daysAhead(30) }],
        count: () => db(i).appointment.count({ where: { staffId: s.id } }),
      },
      { name: 'body', url: '/api/v1/governance-bodies', body: { name: bodyName, kind: 'ACADEMIC', scope: 'INSTITUTION' }, others: [{ name: `${bodyName} B` }, { kind: 'ADMINISTRATIVE' }, { scope: 'UNIT' }, { function: 'executive_management' }], count: () => db(i).governanceBody.count({ where: { name: bodyName } }) },
      {
        name: 'member',
        url: `/api/v1/governance-bodies/${bodies[0]!.id}/members`,
        body: { staffId: s.id, position: 'MEMBER', startsOn: today() },
        others: [{ staffId: other.id }, { position: 'SECRETARY' }, { exOfficio: true }, { startsOn: daysAhead(1) }, { reason: 'Another' }],
        count: () => db(i).governanceMembership.count({ where: { staffId: s.id } }),
      },
    ];
  }
  const send = (i: Inst, sid: string, url: string, body: unknown, key: string) => call(i.host, 'POST', url, { cookie: sid, headers: { 'idempotency-key': key }, body });

  it('answers the person who sent it with what it made, and nobody else, nor another request', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const second = await signIn(i, await person(i, 'INSTITUTION_ADMIN'));
    for (const c of await creates(i, sid)) {
      const key = randomUUID();
      const first = await send(i, sid, c.url, c.body, key);
      expect(first.status, `${c.name}: ${JSON.stringify(first.body)}`).toBe(201);
      const again = await send(i, sid, c.url, c.body, key);
      expect([c.name, again.status, again.headers['idempotent-replayed'], again.body.id]).toEqual([c.name, 201, 'true', first.body.id]);
      const theirs = await send(i, second, c.url, c.body, key);
      expect([c.name, theirs.status, theirs.body.code, theirs.body.id]).toEqual([c.name, 409, 'staff.key_reused', undefined]);
      for (const different of c.others) {
        const r = await send(i, sid, c.url, { ...c.body, ...different }, key);
        expect([c.name, different, r.status, r.body.code]).toEqual([c.name, different, 409, 'staff.key_reused']);
      }
      expect([c.name, await c.count()]).toEqual([c.name, 1]);
    }
    // A member of another body, with a membership's key.
    const bodies = await db(i).governanceBody.findMany({ where: { scope: 'INSTITUTION' }, orderBy: { key: 'asc' }, take: 2, select: { id: true } });
    const m = { staffId: (await newStaff(i, sid)).id, position: 'MEMBER', startsOn: today() };
    const key = randomUUID();
    expect((await send(i, sid, `/api/v1/governance-bodies/${bodies[0]!.id}/members`, m, key)).status).toBe(201);
    expect((await send(i, sid, `/api/v1/governance-bodies/${bodies[1]!.id}/members`, m, key)).body.code).toBe('staff.key_reused');
  });

  it('sent twice at once, makes one, and both are answered with it', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    for (const c of await creates(i, sid)) {
      const key = randomUUID();
      const both = await Promise.all([send(i, sid, c.url, c.body, key), send(i, sid, c.url, c.body, key)]);
      expect([c.name, ...both.map((r) => r.status)], JSON.stringify(both.map((r) => r.body))).toEqual([c.name, 201, 201]);
      expect(both[0].body.id).toBe(both[1].body.id);
      expect(both.filter((r) => r.headers['idempotent-replayed'] === 'true')).toHaveLength(1);
      expect([c.name, await c.count()]).toEqual([c.name, 1]);
    }
  });

  it('still answers once the record has changed, but not a person who may no longer see it', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const key = randomUUID();
    const body = { staffNumber: staffNumber(), surname: 'Corrected', firstName: 'Ada', primaryUnitId: i.units.csc };
    const made = await send(i, sid, '/api/v1/staff', body, key);
    expect(made.status).toBe(201);
    const fixed = await call(i.host, 'PATCH', `/api/v1/staff/${String(made.body.id)}`, { cookie: sid, headers: { 'if-match': String(made.headers.etag) }, body: { staffNumber: staffNumber(), reason: 'Mistyped' } });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    expect((await send(i, sid, '/api/v1/staff', body, key)).body.id).toBe(made.body.id);

    const appointment = { officeId: i.offices.get('department_head'), staffId: made.body.id, unitId: i.units.csc, startsOn: daysAgo(5), reason: 'Appointed by council' };
    const apptKey = randomUUID();
    const appt = await send(i, sid, '/api/v1/appointments', appointment, apptKey);
    expect(appt.status, JSON.stringify(appt.body)).toBe(201);
    expect((await send(i, sid, '/api/v1/appointments', appointment, apptKey)).body.id).toBe(appt.body.id);
    // The person may now do both over Physics only.
    const officer = await db(i).role.create({ data: { tenantId: i.id, key: 'PHYSICS_OFFICER', name: 'Physics officer', permissions: ['staff.profile.view', 'staff.profile.manage', 'staff.appointment.manage'], grantableAt: ['ORG_UNIT'] } });
    await db(i).roleAssignment.updateMany({ where: { userId: i.admin.id }, data: { revokedAt: new Date() } });
    await db(i).roleAssignment.create({ data: { tenantId: i.id, userId: i.admin.id, roleId: officer.id, scopeType: 'ORG_UNIT', scopeId: i.units.phy } });
    for (const [url, b, k] of [['/api/v1/staff', body, key], ['/api/v1/appointments', appointment, apptKey]] as const) {
      const r = await send(i, sid, url, b, k);
      expect([url, r.status, r.body.id]).toEqual([url, 404, undefined]);
    }
  });
});

describe('[13] the Offices board’s filters: since, withinUnitId, openUnits (pages at an institution’s size)', () => {
  const list = async (i: Inst, sid: string, query: string) => {
    const r = await call(i.host, 'GET', `/api/v1/appointments?limit=200&${query}`, { cookie: sid });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return new Set((r.body.data as { id: string }[]).map((x) => x.id));
  };
  const at = (day: string) => new Date(`${day}T00:00:00.000Z`);

  it('narrows to the window, the unit and everything under it, and units that aren’t archived; a viewer still sees only running terms in scope', async () => {
    const i = await institution();
    const sid = await signIn(i, i.admin);
    const [a, b, c, d, e, f, g] = await Promise.all([...Array(7)].map(() => newStaff(i, sid, { unit: i.units.csc })));
    const made = async (body: Parameters<typeof appoint>[2]) => {
      const r = await appoint(i, sid, body);
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body.id as string;
    };
    const running = await made({ office: 'department_head', staffId: a!.id, unitId: i.units.csc, startsOn: today() });
    const endedNow = await made({ office: 'examination_officer', staffId: b!.id, unitId: i.units.csc, startsOn: today() });
    expect((await call(i.host, 'POST', `/api/v1/appointments/${endedNow}/end`, { cookie: sid, body: { now: true, reason: 'Left' } })).status).toBe(200);
    // Terms long over: one with no end day, ended early 200 days ago; one whose end day passed 150 days ago; one cancelled.
    // The window is 120 days.
    const endedLongAgo = await made({ office: 'director', staffId: c!.id, unitId: i.units.reg, startsOn: today() });
    await db(i).appointment.update({ where: { id: endedLongAgo }, data: { startsOn: at(daysAgo(300)), endsOn: null, endedAt: at(daysAgo(200)) } });
    const lapsed = await made({ office: 'dean', staffId: d!.id, unitId: i.units.sci, startsOn: today() });
    await db(i).appointment.update({ where: { id: lapsed }, data: { startsOn: at(daysAgo(300)), endsOn: at(daysAgo(150)) } });
    const cancelled = await made({ office: 'deputy_department_head', staffId: e!.id, unitId: i.units.phy, startsOn: today() });
    await db(i).appointment.update({ where: { id: cancelled }, data: { cancelledAt: new Date() } });
    // An archived department's head, and an institution office.
    const lab = await call(i.host, 'POST', '/api/v1/org/units', { cookie: sid, body: { parentId: i.units.sci, typeId: i.types.get('department'), name: 'Old Lab', code: 'OLB' }, headers: { 'idempotency-key': randomUUID() } });
    expect(lab.status).toBe(201);
    const inArchived = await made({ office: 'department_head', staffId: f!.id, unitId: lab.body.id as string, startsOn: today() });
    await db(i).orgUnit.update({ where: { id: lab.body.id as string }, data: { state: 'ARCHIVED' } });
    const bursar = await made({ office: 'bursar', staffId: g!.id, startsOn: today() });

    const since = `current=false&since=${daysAgo(120)}`;
    expect(await list(i, sid, 'current=false')).toEqual(new Set([running, endedNow, endedLongAgo, lapsed, cancelled, inArchived, bursar]));
    expect(await list(i, sid, since)).toEqual(new Set([running, endedNow, inArchived, bursar]));
    expect(await list(i, sid, `${since}&openUnits=true`)).toEqual(new Set([running, endedNow, bursar]));
    // The faculty and what's under it: its departments and the faculty itself, not the Registry nor an institution office.
    expect(await list(i, sid, `current=false&withinUnitId=${i.units.sci}`)).toEqual(new Set([running, endedNow, lapsed, cancelled, inArchived]));
    expect(await list(i, sid, `${since}&openUnits=true&withinUnitId=${i.units.sci}`)).toEqual(new Set([running, endedNow]));
    expect(await list(i, sid, `current=false&withinUnitId=${i.units.reg}`)).toEqual(new Set([endedLongAgo]));
    // Today's terms only (the default), narrowed the same way.
    expect(await list(i, sid, `openUnits=true&withinUnitId=${i.units.sci}`)).toEqual(new Set([running]));

    // A viewer: current=false and since give them no ended or cancelled term, and nothing outside their department.
    const hod = await signIn(i, await person(i, 'HOD', { unit: i.units.csc }), false);
    expect(await list(i, hod, `${since}&openUnits=true&withinUnitId=${i.units.sci}`)).toEqual(new Set([running]));
    expect(await list(i, hod, `${since}&withinUnitId=${i.units.reg}`)).toEqual(new Set());

    // A day that isn't one is refused; with no session, nothing.
    expect((await call(i.host, 'GET', '/api/v1/appointments?current=false&since=2026-02-30', { cookie: sid })).status).toBe(400);
    expect((await call(i.host, 'GET', `/api/v1/appointments?withinUnitId=${i.units.sci}`)).status).toBe(401);
  });

  it('another institution’s unit narrows to nothing, both ways', async () => {
    const i = await institution();
    const j = await institution();
    const si = await signIn(i, i.admin);
    const sj = await signIn(j, j.admin);
    const s = await newStaff(i, si, { unit: i.units.csc });
    const t = await newStaff(j, sj, { unit: j.units.csc });
    expect((await appoint(i, si, { office: 'department_head', staffId: s.id, unitId: i.units.csc, startsOn: today() })).status).toBe(201);
    expect((await appoint(j, sj, { office: 'department_head', staffId: t.id, unitId: j.units.csc, startsOn: today() })).status).toBe(201);
    expect(await list(j, sj, `current=false&withinUnitId=${i.units.sci}`)).toEqual(new Set());
    expect(await list(i, si, `current=false&withinUnitId=${j.units.sci}`)).toEqual(new Set());
    expect((await list(i, si, `current=false&withinUnitId=${i.units.sci}`)).size).toBe(1);
  });
});
