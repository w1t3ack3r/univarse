/**
 * Spec 0047 (P2-S4) PR A, acceptance 1 to 8: the academic lists, programmes, accreditation, the PROGRAMME scope, the
 * Programme Coordinator and a unit's uses, against the real database through the tenant API. Every response is checked
 * against the OpenAPI document. Institutions here are their own (slug `cat-…`), removed at the end as the migrator.
 */
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { keyProviderFrom, provisionTenantKey } from '@univarse/crypto';
import {
  createPlatformClient,
  createTenantShardClient,
  forTenant,
  projectCatalogue,
  projectStaff,
  projectUnitTypes,
  seedTenantBase,
  withTenantTx,
  type PlatformClient,
  type TenantShardClient,
} from '@univarse/db';
import { addDays, catalogueProjection, lagosToday, staffProjection, TEMPLATES, type TemplateId } from '@univarse/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../bootstrap.js';
import { loadConfig } from '../../config/config.js';
import { attachConformance } from '../../testing/conformance.js';
import { enrolTestTotp, resetReplayGuard, totpCode } from '../../testing/mfa-helpers.js';
import { pruneTestTenants } from '../../testing/tenant-cleanup.js';
import { hashPassword } from '../identity/password.js';
import { loadGrants } from '../identity/session.service.js';
import { AccreditationService } from './accreditation.service.js';

const rootEnv = new URL('../../../../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const PREFIX = 'cat-';
const PASSWORD = 'Correct-Horse-Battery-9';

let app: NestFastifyApplication;
let migrator: PlatformClient;
/** The tenant pool as the migrator (fixtures), and as the app's own role. */
let shard: TenantShardClient;
let appShard: TenantShardClient;
let poolId: string;

const today = () => lagosToday(new Date());
const daysAgo = (n: number) => addDays(today(), -n);
const daysAhead = (n: number) => addDays(today(), n);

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

interface Inst {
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
const db = (i: { id: string }) => forTenant(shard, i.id);
const ids = (rows: readonly { id: string; key: string }[]) => new Map(rows.map((r) => [r.key, r.id]));

async function institution(template: TemplateId = 'university'): Promise<Inst> {
  const slug = `${PREFIX}${randomBytes(4).toString('hex')}`;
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

const key = () => ({ 'idempotency-key': randomUUID() });
const ok = (r: Res, status = 200): Res => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r;
};
const refused = (r: Res, status: number, code: string) => expect([r.status, r.body.code], JSON.stringify(r.body)).toEqual([status, code]);

async function unit(i: Inst, parentId: string, type: string, name: string, code: string): Promise<string> {
  return ok(await call(i.host, 'POST', '/api/v1/org/units', { cookie: i.admin, headers: key(), body: { parentId, typeId: i.types.get(type), name, code } }), 201).body.id as string;
}

/** Someone with a role at the institution, or on a unit, signed in and stepped up. */
async function person(i: Pick<Inst, 'id' | 'host' | 'roles'>, role: string | null, unitId?: string): Promise<{ id: string; session: string }> {
  const username = `CP-${randomBytes(3).toString('hex').toUpperCase()}`;
  const u = await db(i).userAccount.create({
    data: { tenantId: i.id, username, displayName: `Person ${username}`, status: 'ACTIVE', email: `${username.toLowerCase()}@test.local`, passwordHash: await hashPassword(PASSWORD) },
    select: { id: true },
  });
  if (role) await db(i).roleAssignment.create({ data: { tenantId: i.id, userId: u.id, roleId: i.roles.get(role) ?? '', ...(unitId ? { scopeType: 'ORG_UNIT', scopeId: unitId } : { scopeType: 'INSTITUTION' }) } });
  return { id: u.id, session: await signIn(i, u.id, username) };
}

async function signIn(i: Pick<Inst, 'id' | 'host'>, userId: string, username: string, stepUp = true): Promise<string> {
  const secret = await enrolTestTotp(shard, i.id, userId);
  const login = ok(await call(i.host, 'POST', '/api/v1/auth/login', { body: { username, password: PASSWORD } }));
  await resetReplayGuard(shard, i.id, userId);
  const v = ok(await call(i.host, 'POST', '/api/v1/auth/mfa/verify', { cookie: cookie(login, '__Host-uv_mfa'), body: { code: totpCode(secret) } }));
  if (!stepUp) return cookie(v, '__Host-uv_sid');
  await resetReplayGuard(shard, i.id, userId);
  return cookie(ok(await call(i.host, 'POST', '/api/v1/auth/step-up', { cookie: cookie(v, '__Host-uv_sid'), body: { password: PASSWORD, code: totpCode(secret) } })), '__Host-uv_sid');
}

/** A staff member in `unitId`, whose account is activated. */
async function staff(i: Inst, unitId: string): Promise<{ id: string; userId: string; username: string }> {
  const staffNumber = `CT/${randomBytes(4).toString('hex').toUpperCase()}`;
  const r = ok(await call(i.host, 'POST', '/api/v1/staff', { cookie: i.admin, headers: key(), body: { staffNumber, surname: 'Test', firstName: 'Ada', primaryUnitId: unitId, email: `${randomBytes(4).toString('hex')}@staff.test` } }), 201);
  const { userId } = await db(i).staffProfile.findUniqueOrThrow({ where: { id: r.body.id as string }, select: { userId: true } });
  const { username } = await db(i).userAccount.update({ where: { id: userId }, data: { passwordHash: await hashPassword(PASSWORD), status: 'ACTIVE' }, select: { username: true } });
  return { id: r.body.id as string, userId, username };
}

let named = 0;
type Body = Record<string, unknown>;
const facts = (i: Inst, over: Body = {}): Body => ({ name: `Programme ${String(++named)}`, qualificationId: i.qualifications.get('bsc'), studyMode: 'FULL_TIME', ownerId: i.units.csc, normalSemesters: 8, ...over });
const create = (i: Inst, over: Body = {}, cookie = i.admin, headers = key()) => call(i.host, 'POST', '/api/v1/programmes', { cookie, headers, body: facts(i, over) });
const made = async (i: Inst, over: Body = {}) => ok(await create(i, over), 201).body;
const get = async (i: Inst, id: string, asAt?: string, cookie = i.admin) => call(i.host, 'GET', `/api/v1/programmes/${id}${asAt ? `?asAt=${asAt}` : ''}`, { cookie });

/** A write to a programme at its present version. */
async function write(i: Inst, id: string, what: string, body: Body, cookie = i.admin): Promise<Res> {
  const { version } = await db(i).programme.findUniqueOrThrow({ where: { id }, select: { version: true } });
  const method = what === '' ? 'PATCH' : ['owner', 'status', 'code'].includes(what) ? 'POST' : 'PUT';
  return call(i.host, method, `/api/v1/programmes/${id}${what === '' ? '' : `/${what}`}`, { cookie, body, headers: { 'if-match': `"v${String(version)}"` } });
}
const status = (i: Inst, id: string, to: string, over: Body = {}) => write(i, id, 'status', { status: to, reason: 'Senate decided', ...over });
/** An active programme: a code and a UTME route. */
async function active(i: Inst, over: Body = {}) {
  const p = await made(i, { code: `AC${randomBytes(3).toString('hex')}`, ...over });
  ok(await write(i, p.id, 'entry-routes', { routes: [{ entryModeId: i.modes.get('utme'), entryLevel: 1 }] }));
  return ok(await status(i, p.id, 'ACTIVE')).body;
}

async function saveSetting(i: Inst, list: string, entry: string, version: number, body: Body, cookie = i.admin): Promise<Res> {
  return call(i.host, 'PUT', `/api/v1/catalogue/settings/${list}/${entry}`, { cookie, body, headers: { 'if-match': `"v${String(version)}"` } });
}
const settings = async (i: Inst) => ok(await call(i.host, 'GET', '/api/v1/catalogue/settings', { cookie: i.admin })).body;
const entry = async (i: Inst, list: string, k: string) => (await settings(i))[list].find((x: { key: string }) => x.key === k);
const asQualification = ({ abbreviation, name, family, award, levels, regulators, offered }: Body): Body => ({ abbreviation, name, family, award, levels, regulators, offered });

let uni: Inst;
let poly: Inst;
let coe: Inst;

beforeAll(async () => {
  migrator = createPlatformClient(process.env.PLATFORM_MIGRATOR_URL!);
  shard = createTenantShardClient(process.env.TENANT_POOL_01_MIGRATOR_URL!);
  appShard = createTenantShardClient(process.env.TENANT_POOL_01_DATABASE_URL!);
  poolId = (await migrator.shard.findUniqueOrThrow({ where: { name: 'pool-01' }, select: { id: true } })).id;
  app = await createApp(loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent' }));
  attachConformance(app.getHttpAdapter().getInstance());
  uni = await institution('university');
  poly = await institution('polytechnic');
  coe = await institution('college-of-education');
}, 180_000);

afterAll(async () => {
  await Promise.all([shard.$disconnect(), appShard.$disconnect(), migrator.$disconnect()]);
  await pruneTestTenants({ platformMigratorUrl: process.env.PLATFORM_MIGRATOR_URL, tenantMigratorUrl: process.env.TENANT_POOL_01_MIGRATOR_URL }, PREFIX);
  await app.close();
});

describe('[1] the lists (Q3, Q4)', () => {
  it('are projected once, and an edit is kept', async () => {
    const i = await institution('polytechnic');
    const { version, ...nd } = await entry(i, 'qualifications', 'nd');
    ok(await saveSetting(i, 'qualifications', 'nd', version, { ...asQualification(nd), name: 'Our National Diploma' }));
    const again = await withTenantTx(shard, i.id, (tx) => projectCatalogue(tx, i.id, catalogueProjection(TEMPLATES.polytechnic.profile)));
    expect(again).toEqual([]);
    const s = await settings(i);
    expect(s.qualifications.find((q: { key: string }) => q.key === 'nd').name).toBe('Our National Diploma');
    expect(s.qualifications).toHaveLength(TEMPLATES.polytechnic.profile.qualifications.length);
    expect(s.entryModes.map((m: { key: string }) => m.key)).toEqual(['utme', 'hnd_admission', 'transfer', 'direct_application']);
  });

  it('a college that turns a degree on, with a reason, holds NCE and degree programmes side by side', async () => {
    const { version, ...bsc } = await entry(coe, 'qualifications', 'bsc_ed');
    expect(bsc).toMatchObject({ offered: false, regulators: ['ncce', 'nuc'] });
    const degree = await made(coe, { qualificationId: coe.qualifications.get('bsc_ed'), code: 'BSCED-CSC' });
    ok(await write(coe, degree.id, 'entry-routes', { routes: [{ entryModeId: coe.modes.get('utme'), entryLevel: 1 }] }));
    refused(await status(coe, degree.id, 'ACTIVE'), 422, 'catalogue.programme.not_ready');
    refused(await saveSetting(coe, 'qualifications', 'bsc_ed', version, { ...asQualification(bsc), offered: true }), 422, 'catalogue.settings.reason_required');
    ok(await saveSetting(coe, 'qualifications', 'bsc_ed', version, { ...asQualification(bsc), offered: true, reason: 'The degree programme starts' }));
    ok(await status(coe, degree.id, 'ACTIVE'));
    const nce = await active(coe, { qualificationId: coe.qualifications.get('nce'), normalSemesters: 6 });
    expect(nce.levels).toEqual(['NCE 100 Level', 'NCE 200 Level', 'NCE 300 Level']);
    const list = ok(await call(coe.host, 'GET', '/api/v1/programmes?status=ACTIVE', { cookie: coe.admin })).body.data;
    expect(list.map((p: { id: string }) => p.id).sort()).toEqual([degree.id, nce.id].sort());
    const audit = await db(coe).auditEvent.findFirstOrThrow({ where: { action: 'catalogue.settings.saved', reason: 'The degree programme starts' } });
    expect([audit.before, audit.after]).toMatchObject([{ offered: false }, { offered: true }]);
  });

  it('what a programme uses of a qualification can be renamed, not removed', async () => {
    await made(poly, { qualificationId: poly.qualifications.get('hnd'), normalSemesters: 4 });
    const { version, ...hnd } = await entry(poly, 'qualifications', 'hnd');
    const save = (over: Body) => saveSetting(poly, 'qualifications', 'hnd', version, { ...asQualification(hnd), ...over });
    refused(await save({ family: 'nd' }), 422, 'catalogue.settings.family_fixed');
    refused(await save({ award: 'certificate' }), 422, 'catalogue.settings.family_fixed');
    refused(await save({ levels: ['HND1'] }), 422, 'catalogue.settings.level_used');
    refused(await save({ levels: ['HND I', 'hnd i'] }), 422, 'catalogue.settings.level_repeated');
    expect(ok(await save({ levels: ['HND I', 'HND II', 'HND III'] })).body.levels).toEqual(['HND I', 'HND II', 'HND III']);
    refused(await save({}), 412, 'precondition.failed');
    // Its own: a new one, in one of the families there are.
    const own = { abbreviation: 'B.Pharm.', name: 'Bachelor of Pharmacy', family: 'bachelor', award: 'degree', levels: ['100 Level'], regulators: ['nuc'], offered: false };
    expect(ok(await saveSetting(uni, 'qualifications', 'bpharm', 0, own)).body).toMatchObject({ key: 'bpharm', programmes: 0, version: 1 });
    refused(await saveSetting(uni, 'qualifications', 'bpharm_two', 0, { ...own, name: 'bachelor of PHARMACY', abbreviation: 'B.Ph.' }), 422, 'catalogue.settings.name_taken');
    refused(await saveSetting(uni, 'qualifications', 'bpharm_two', 0, { ...own, name: 'Other', abbreviation: 'b.pharm.' }), 422, 'catalogue.settings.name_taken');
    expect((await saveSetting(uni, 'qualifications', 'mystery', 0, { ...own, family: 'mystery' })).status).toBe(400);
  });

  it('HND Admission stays HND’s, Direct Entry never takes HND, and a used family stays on its mode', async () => {
    const hnd = await entry(poly, 'entryModes', 'hnd_admission');
    refused(await saveSetting(poly, 'entry-modes', 'hnd_admission', hnd.version, { name: 'HND Admission', families: ['hnd', 'nd'], status: 'ACTIVE' }), 422, 'catalogue.settings.hnd_admission_fixed');
    refused(await saveSetting(poly, 'entry-modes', 'direct_entry', 0, { name: 'Direct Entry', families: ['hnd'], status: 'ACTIVE' }), 422, 'catalogue.settings.direct_entry_hnd');
    const p = await made(poly, { qualificationId: poly.qualifications.get('nd'), normalSemesters: 4 });
    ok(await write(poly, p.id, 'entry-routes', { routes: [{ entryModeId: poly.modes.get('utme'), entryLevel: 1 }] }));
    const utme = await entry(poly, 'entryModes', 'utme');
    const narrowed = () => saveSetting(poly, 'entry-modes', 'utme', utme.version, { name: 'UTME', families: ['bachelor'], status: 'ACTIVE' });
    refused(await narrowed(), 422, 'catalogue.settings.family_used');
    // Closed, it could be planned again with that route.
    ok(await status(poly, p.id, 'CLOSED'));
    refused(await narrowed(), 422, 'catalogue.settings.family_used');
    const own = ok(await saveSetting(poly, 'entry-modes', 'staff_release', 0, { name: 'Staff release', families: ['nd', 'nd'], status: 'ACTIVE' })).body;
    expect(own.families).toEqual(['nd']);
  });

  it('course levels, course tags and teaching subjects; a subject is an active teaching unit’s', async () => {
    expect(ok(await saveSetting(uni, 'course-levels', 'level_foundation', 0, { name: 'Foundation', status: 'ACTIVE' })).body).toMatchObject({ key: 'level_foundation', version: 1 });
    refused(await saveSetting(uni, 'course-tags', 'sem', 0, { name: 'seminar', status: 'ACTIVE' }), 422, 'catalogue.settings.name_taken');
    ok(await saveSetting(uni, 'course-tags', 'studio', 0, { name: 'Studio', status: 'ACTIVE' }));
    const subject = (k: string, over: Body) => saveSetting(coe, 'teaching-subjects', k, 0, { name: k, unitId: coe.units.csc, status: 'ACTIVE', ...over });
    refused(await subject('a1', { unitId: coe.units.reg }), 422, 'catalogue.settings.subject_unit');
    refused(await subject('a2', { unitId: uni.units.csc }), 404, 'catalogue.unit_not_found');
    refused(await subject('a3', { code: '1' }), 422, 'catalogue.settings.code_invalid');
    expect(ok(await subject('a4', { name: 'Igbo', code: ' igb ' })).body).toMatchObject({ code: 'IGB', unit: { id: coe.units.csc } });
    refused(await subject('a5', { code: 'IGB' }), 422, 'catalogue.settings.code_taken');
    refused(await subject('a6', { name: 'IGBO' }), 422, 'catalogue.settings.name_taken');
    const audit = await db(coe).auditEvent.findFirstOrThrow({ where: { entityType: 'teaching_subject' } });
    expect(audit.after).toMatchObject({ acronym: 'IGB' });
  });

  it('only the institution’s own administrators change a list, stepped up', async () => {
    const hod = await person(uni, 'HOD', uni.units.csc);
    const body = { name: 'Taken', status: 'ACTIVE' };
    expect((await saveSetting(uni, 'course-tags', 'taken', 0, body, hod.session)).status).toBe(403);
    expect(ok(await call(uni.host, 'GET', '/api/v1/catalogue/settings', { cookie: hod.session })).body.canManage).toBe(false);
    const u = await db(uni).userAccount.findUniqueOrThrow({ where: { id: (await person(uni, 'REGISTRAR')).id }, select: { id: true, username: true } });
    await db(uni).mfaFactor.deleteMany({ where: { userId: u.id } });
    refused(await saveSetting(uni, 'course-tags', 'taken', 0, body, await signIn(uni, u.id, u.username, false)), 428, 'auth.step_up_required');
  });
});

describe('[2] programme rules (Q5 to Q10)', () => {
  it('sets one up, planned, with the durations and code suggested; a replay answers with the same one', async () => {
    const headers = key();
    const body = { name: 'Computer Science', description: ' ' };
    const first = ok(await create(uni, body, uni.admin, headers), 201);
    expect(first.body).toMatchObject({
      name: 'Computer Science',
      description: null,
      code: null,
      suggestedCode: 'BSC-CSC',
      status: 'PLANNED',
      normalSemesters: 8,
      minSemesters: 8,
      maxSemesters: 12,
      levels: ['100 Level', '200 Level', '300 Level', '400 Level'],
      owner: { id: uni.units.csc },
      moves: ['ACTIVE', 'CLOSED'],
      accreditation: [{ regulator: 'nuc', standing: 'NONE_RECORDED', recordId: null }],
      can: { manage: true, accredit: true },
    });
    const replay = ok(await create(uni, body, uni.admin, headers), 201);
    expect([replay.body.id, replay.headers['idempotent-replayed']]).toEqual([first.body.id, 'true']);
    refused(await create(uni, { name: 'Other' }, (await person(uni, 'REGISTRAR')).session, headers), 409, 'catalogue.key_reused');
    expect((await create(uni, {}, uni.admin, {} as never)).status).toBe(400);
  });

  it('two at once with one key make one programme', async () => {
    // The second may meet the first's name or code before its key, whichever moment it arrives.
    for (let round = 0; round < 10; round += 1) {
      const headers = key();
      const body = facts(uni, round % 2 === 0 ? {} : { code: `TW${randomBytes(3).toString('hex')}` });
      const both = await Promise.all([1, 2].map(() => call(uni.host, 'POST', '/api/v1/programmes', { cookie: uni.admin, headers, body })));
      expect(both.map((r) => r.status)).toEqual([201, 201]);
      expect(both[0]?.body.id).toBe(both[1]?.body.id);
      expect(await db(uni).programme.count({ where: { name: body.name as string } })).toBe(1);
    }
  });

  it('[Q5] one open programme of a qualification, name and study mode', async () => {
    const p = await made(uni, { name: 'Statistics' });
    refused(await create(uni, { name: 'STATISTICS' }), 409, 'catalogue.programme.duplicate');
    ok(await create(uni, { name: 'Statistics', studyMode: 'PART_TIME' }), 201);
    ok(await create(uni, { name: 'Statistics', qualificationId: uni.qualifications.get('msc'), normalSemesters: 3 }), 201);
    ok(await status(uni, p.id, 'CLOSED'));
    const next = await made(uni, { name: 'Statistics' });
    // The closed one can't come back beside it, and a rename can't bring another to its name.
    refused(await status(uni, p.id, 'PLANNED'), 409, 'catalogue.programme.duplicate');
    const other = await made(uni);
    refused(await write(uni, other.id, '', { name: 'statistics' }), 409, 'catalogue.programme.duplicate');
    expect(next.id).not.toBe(p.id);
    // A race the check can't see: the index decides, in the API's words.
    const racing = facts(uni);
    const race = await Promise.all([1, 2].map(() => call(uni.host, 'POST', '/api/v1/programmes', { cookie: uni.admin, headers: key(), body: racing })));
    expect(race.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(race.find((r) => r.status === 409)?.body.code).toBe('catalogue.programme.duplicate');
  });

  it('[Q6] a code is normalised, checked, and never another programme’s, current or former', async () => {
    const p = await made(uni, { code: ' bsc-mth ' });
    expect(p).toMatchObject({ code: 'BSC-MTH', suggestedCode: null, codeLocked: false });
    for (const code of ['X', 'BSC_MTH', '-BSC', 'A'.repeat(21)]) refused(await create(uni, { code }), 422, 'catalogue.programme.code_invalid');
    refused(await create(uni, { code: 'BSC-MTH' }), 409, 'catalogue.programme.code_taken');
    // Corrected: the old one is free again.
    ok(await write(uni, p.id, '', { code: 'BSC-MAT' }));
    const q = await made(uni, { code: 'BSC-MTH' });
    refused(await write(uni, q.id, '', { code: 'BSC-MAT' }), 409, 'catalogue.programme.code_taken');
    refused(await write(uni, p.id, 'code', { code: 'BSC-MTS', reason: 'x' }), 409, 'catalogue.programme.code_not_locked');
    // Locked (an issued identifier carries it): replaced, and the old one stays its own for ever.
    await db(uni).programme.update({ where: { id: p.id as string }, data: { codeLockedAt: new Date() } });
    refused(await write(uni, p.id, '', { code: 'BSC-MTX' }), 409, 'catalogue.programme.code_locked');
    refused(await write(uni, p.id, 'code', { code: ' ', reason: 'x' }), 422, 'catalogue.programme.code_required');
    refused(await write(uni, p.id, 'code', { code: 'bsc-mat', reason: 'x' }), 422, 'catalogue.programme.same_code');
    expect(ok(await write(uni, p.id, 'code', { code: 'BSC-MTX', reason: 'Renumbered' })).body).toMatchObject({ code: 'BSC-MTX', codeLocked: true });
    refused(await create(uni, { code: 'BSC-MAT' }), 409, 'catalogue.programme.code_taken');
    // Its own former one, back again.
    ok(await write(uni, p.id, 'code', { code: 'BSC-MAT', reason: 'Back' }));
    const kinds = ok(await call(uni.host, 'GET', `/api/v1/programmes/${String(p.id)}/history`, { cookie: uni.admin })).body.data.map((c: { kinds: string[] }) => c.kinds.join());
    expect(kinds).toEqual(['CODE_CHANGED', 'CODE_CHANGED', 'CODE_CORRECTED', 'CREATED']);
    // The audit names the code (as an identifier: a key called "code" is blanked).
    const audit = await db(uni).auditEvent.findFirstOrThrow({ where: { entityId: p.id as string, reason: 'Renumbered' } });
    expect([audit.before, audit.after]).toMatchObject([{ identifier: 'BSC-MAT' }, { identifier: 'BSC-MTX' }]);
  });

  it('[Q7] its owner and participants are active academic or research units', async () => {
    refused(await create(uni, { ownerId: uni.units.reg }), 422, 'catalogue.programme.owner_kind');
    refused(await create(uni, { ownerId: uni.root }), 422, 'catalogue.programme.owner_kind');
    refused(await create(uni, { ownerId: randomUUID() }), 404, 'catalogue.unit_not_found');
    refused(await create(uni, { ownerId: poly.units.csc }), 404, 'catalogue.unit_not_found');
    // A faculty with no department for it may own it.
    const p = await made(uni, { ownerId: uni.units.sci });
    const set = (unitIds: unknown[]) => write(uni, p.id, 'participants', { unitIds });
    refused(await set([uni.units.sci]), 422, 'catalogue.programme.participant_is_owner');
    refused(await set([uni.units.reg]), 422, 'catalogue.programme.participant_kind');
    expect(ok(await set([uni.units.phy, uni.units.csc, uni.units.phy])).body.participants.map((u: { name: string }) => u.name)).toEqual(['Computer Science', 'Physics']);
    refused(await write(uni, p.id, 'owner', { ownerId: uni.units.sci, reason: 'x' }), 422, 'catalogue.programme.same_owner');
    refused(await write(uni, p.id, 'owner', { ownerId: uni.units.reg, reason: 'x' }), 422, 'catalogue.programme.owner_kind');
    // A participant that becomes the owner is no longer also a participant.
    const moved = ok(await write(uni, p.id, 'owner', { ownerId: uni.units.phy, reason: 'Its department now' })).body;
    expect([moved.owner.id, moved.participants.map((u: { id: string }) => u.id)]).toEqual([uni.units.phy, [uni.units.csc]]);
    const old = await unit(uni, uni.units.sci ?? '', 'department', 'Old Department', 'OLD');
    ok(await call(uni.host, 'POST', `/api/v1/org/units/${old}/deactivate`, { cookie: uni.admin, headers: { 'if-match': '"v0"' }, body: {} }));
    refused(await create(uni, { ownerId: old }), 422, 'catalogue.programme.owner_inactive');
    refused(await set([old]), 422, 'catalogue.programme.participant_inactive');
  });

  it('[Q8] whole semesters in order, with a level for each year', async () => {
    refused(await create(uni, { minSemesters: 9 }), 422, 'catalogue.programme.duration_order');
    refused(await create(uni, { maxSemesters: 7 }), 422, 'catalogue.programme.duration_order');
    refused(await create(uni, { normalSemesters: 31, maxSemesters: 31 }), 422, 'catalogue.programme.duration_invalid');
    const tooLong = await create(uni, { qualificationId: uni.qualifications.get('msc'), normalSemesters: 7 });
    refused(tooLong, 422, 'catalogue.programme.too_few_levels');
    // Eighteen months is three semesters: two levels.
    const msc = await made(uni, { qualificationId: uni.qualifications.get('msc'), normalSemesters: 3 });
    expect([msc.levels.length, msc.maxSemesters]).toEqual([2, 5]);
    refused(await write(uni, msc.id, '', { normalSemesters: 6 }), 422, 'catalogue.programme.duration_order');
    expect((await create(uni, { normalSemesters: 1.5 })).status).toBe(400);
    refused(await create(uni, { firstSession: '2025/2027' }), 422, 'catalogue.session_invalid');
  });

  it('[Q9] each route: a mode of its family, a level it has, and what’s left from there', async () => {
    const p = await made(uni);
    const set = (routes: Body[], id = p.id, i = uni) => write(i, id, 'entry-routes', { routes });
    const direct = { entryModeId: uni.modes.get('direct_entry'), entryLevel: 2 };
    const r = ok(await set([direct, { entryModeId: uni.modes.get('utme'), entryLevel: 1 }])).body.entryRoutes;
    expect(r.map((x: { entryMode: { key: string }; entryLevelLabel: string; durationSemesters: number }) => [x.entryMode.key, x.entryLevelLabel, x.durationSemesters])).toEqual([['utme', '100 Level', 8], ['direct_entry', '200 Level', 6]]);
    refused(await set([{ entryModeId: randomUUID(), entryLevel: 1 }]), 422, 'catalogue.programme.entry_mode_unknown');
    refused(await set([{ entryModeId: uni.modes.get('postgraduate'), entryLevel: 1 }]), 422, 'catalogue.programme.entry_mode_family');
    refused(await set([{ ...direct, entryLevel: 5 }]), 422, 'catalogue.programme.entry_level_invalid');
    refused(await set([{ ...direct, durationSemesters: 9 }]), 422, 'catalogue.programme.route_duration_invalid');
    refused(await set([direct, direct]), 422, 'catalogue.programme.route_repeated');
    // A shorter programme still has to hold its routes.
    refused(await write(uni, p.id, '', { normalSemesters: 5, minSemesters: 5 }), 422, 'catalogue.programme.route_duration_invalid');
    // Direct Entry on an HND, however it's tried: the mode can't take HND, and another family's mode isn't HND's.
    const hnd = await made(poly, { qualificationId: poly.qualifications.get('hnd'), normalSemesters: 4 });
    const own = ok(await saveSetting(poly, 'entry-modes', 'direct_entry', 0, { name: 'Direct Entry', families: ['bachelor'], status: 'ACTIVE' })).body;
    refused(await set([{ entryModeId: own.id, entryLevel: 1 }], hnd.id, poly), 422, 'catalogue.programme.entry_mode_family');
    refused(await set([{ entryModeId: poly.modes.get('utme'), entryLevel: 1 }], hnd.id, poly), 422, 'catalogue.programme.entry_mode_family');
    ok(await set([{ entryModeId: poly.modes.get('hnd_admission'), entryLevel: 1 }], hnd.id, poly));
    // An archived mode stays where it is, and joins nothing.
    const transfer = await entry(uni, 'entryModes', 'transfer');
    const at2 = { entryModeId: transfer.id, entryLevel: 2 };
    ok(await set([at2]));
    ok(await saveSetting(uni, 'entry-modes', 'transfer', transfer.version, { name: transfer.name, families: transfer.families, status: 'ARCHIVED' }));
    ok(await set([at2, direct]));
    refused(await set([at2], (await made(uni)).id), 422, 'catalogue.programme.entry_mode_archived');
  });

  it('[Q10] every status move, and only those; active needs a code, an offered qualification, an active owner and a route', async () => {
    const ALL = ['PLANNED', 'ACTIVE', 'PHASING_OUT', 'CLOSED'];
    const allowed: Record<string, string[]> = { PLANNED: ['ACTIVE', 'CLOSED'], ACTIVE: ['PHASING_OUT'], PHASING_OUT: ['ACTIVE', 'CLOSED'], CLOSED: ['PLANNED'] };
    const p = await made(uni);
    refused(await status(uni, p.id, 'ACTIVE'), 422, 'catalogue.programme.not_ready');
    ok(await write(uni, p.id, '', { code: 'ST-MOVES' }));
    refused(await status(uni, p.id, 'ACTIVE'), 422, 'catalogue.programme.not_ready');
    ok(await write(uni, p.id, 'entry-routes', { routes: [{ entryModeId: uni.modes.get('utme'), entryLevel: 1 }] }));
    for (const at of ['PLANNED', 'ACTIVE', 'PHASING_OUT', 'CLOSED']) {
      const now = ok(await get(uni, p.id)).body;
      expect([now.status, [...now.moves].sort()]).toEqual([at, [...(allowed[at] ?? [])].sort()]);
      for (const to of ALL.filter((x) => !allowed[at]?.includes(x))) refused(await status(uni, p.id, to), 422, to === at ? 'catalogue.programme.same_status' : 'catalogue.programme.status_move');
      if (at === 'CLOSED') {
        refused(await write(uni, p.id, '', { name: 'x' }), 422, 'catalogue.programme.closed');
        ok(await status(uni, p.id, 'PLANNED'));
      } else ok(await status(uni, p.id, ALL[ALL.indexOf(at) + 1] ?? ''));
    }
    // Back the other way, and an active one keeps its code and its routes.
    const q = await active(uni);
    ok(await status(uni, q.id, 'PHASING_OUT'));
    ok(await status(uni, q.id, 'ACTIVE'));
    refused(await write(uni, q.id, '', { code: null }), 422, 'catalogue.programme.code_required');
    refused(await write(uni, q.id, 'entry-routes', { routes: [] }), 422, 'catalogue.programme.needs_route');
    // Its award and study mode are fixed from then on; a planned one's can be corrected.
    refused(await write(uni, q.id, '', { studyMode: 'PART_TIME' }), 422, 'catalogue.programme.award_fixed');
    refused(await write(uni, q.id, '', { qualificationId: uni.qualifications.get('ba') }), 422, 'catalogue.programme.award_fixed');
    const fresh = await made(uni);
    expect(ok(await write(uni, fresh.id, '', { qualificationId: uni.qualifications.get('ba'), studyMode: 'PART_TIME' })).body).toMatchObject({ qualification: { key: 'ba' }, studyMode: 'PART_TIME' });
    // Closed and planned again, it has still been active.
    ok(await status(uni, q.id, 'PHASING_OUT'));
    ok(await status(uni, q.id, 'CLOSED'));
    ok(await status(uni, q.id, 'PLANNED'));
    refused(await write(uni, q.id, '', { studyMode: 'PART_TIME' }), 422, 'catalogue.programme.award_fixed');
  });

  it('the owner, the status and a locked code need step-up; a stale version is refused', async () => {
    const p = await made(uni);
    const u = await db(uni).userAccount.findUniqueOrThrow({ where: { id: (await person(uni, 'REGISTRAR')).id }, select: { id: true, username: true } });
    await db(uni).mfaFactor.deleteMany({ where: { userId: u.id } });
    const plain = await signIn(uni, u.id, u.username, false);
    refused(await write(uni, p.id, 'owner', { ownerId: uni.units.phy, reason: 'x' }, plain), 428, 'auth.step_up_required');
    refused(await write(uni, p.id, 'status', { status: 'CLOSED', reason: 'x' }, plain), 428, 'auth.step_up_required');
    refused(await write(uni, p.id, 'code', { code: 'XX', reason: 'x' }, plain), 428, 'auth.step_up_required');
    ok(await write(uni, p.id, '', { name: 'Renamed without it' }, plain));
    refused(await call(uni.host, 'PATCH', `/api/v1/programmes/${String(p.id)}`, { cookie: uni.admin, body: { name: 'y' }, headers: { 'if-match': '"v0"' } }), 412, 'precondition.failed');
    expect((await call(uni.host, 'PATCH', `/api/v1/programmes/${String(p.id)}`, { cookie: uni.admin, body: { name: 'y' } })).status).toBe(428);
  });

  it('lists by name in pages, filters, and leaves closed ones out unless asked', async () => {
    const i = await institution('polytechnic');
    const nd = { qualificationId: i.qualifications.get('nd'), normalSemesters: 4 };
    for (const name of ['Banking', 'Accountancy', 'Catering']) await made(i, { ...nd, name, ...(name === 'Catering' ? { ownerId: i.units.eng, code: 'ND-CAT' } : {}) });
    ok(await status(i, (await made(i, { ...nd, name: 'Dyeing' })).id, 'CLOSED'));
    const names = async (q: string) => ok(await call(i.host, 'GET', `/api/v1/programmes?${q}`, { cookie: i.admin })).body;
    expect((await names('')).data.map((p: { name: string }) => p.name)).toEqual(['Accountancy', 'Banking', 'Catering']);
    const first = await names('limit=2');
    expect([first.data.length, first.page.hasMore]).toEqual([2, true]);
    expect((await names(`limit=2&cursor=${String(first.page.nextCursor)}`)).data.map((p: { name: string }) => p.name)).toEqual(['Catering']);
    expect((await names('status=CLOSED')).data.map((p: { name: string }) => p.name)).toEqual(['Dyeing']);
    expect((await names('q=nd-c')).data.map((p: { name: string }) => p.name)).toEqual(['Catering']);
    expect((await names(`unitId=${String(i.units.arts)}`)).data.map((p: { name: string }) => p.name)).toEqual(['Catering']);
    expect((await names(`unitId=${String(uni.units.sci)}`)).data).toEqual([]);
    expect((await call(i.host, 'GET', '/api/v1/programmes?cursor=nonsense', { cookie: i.admin })).status).toBe(400);
  });
});

describe('[3] history (Q11)', () => {
  it('reads as at before and after its owner changed, with who and why only for those who may change it', async () => {
    const p = await made(uni, { name: 'Geophysics', effectiveFrom: daysAgo(100) });
    refused(await write(uni, p.id, 'owner', { ownerId: uni.units.phy, reason: 'x', effectiveFrom: daysAhead(1) }), 422, 'catalogue.effective_date_future');
    ok(await write(uni, p.id, 'owner', { ownerId: uni.units.phy, reason: 'Physics teaches it', effectiveFrom: daysAgo(10) }));
    refused(await write(uni, p.id, '', { name: 'Earlier', effectiveFrom: daysAgo(11) }), 422, 'catalogue.effective_date_out_of_order');
    ok(await write(uni, p.id, '', { name: 'Applied Geophysics', effectiveFrom: daysAgo(5) }));
    const at = async (day: string) => {
      const b = ok(await get(uni, p.id, day)).body;
      return [b.name, b.owner.name, b.lastChangedOn, b.moves.length, b.asAt];
    };
    expect(await at(daysAgo(100))).toEqual(['Geophysics', 'Computer Science', daysAgo(100), 0, daysAgo(100)]);
    expect(await at(daysAgo(11))).toEqual(['Geophysics', 'Computer Science', daysAgo(100), 0, daysAgo(11)]);
    expect(await at(daysAgo(10))).toEqual(['Geophysics', 'Physics', daysAgo(10), 0, daysAgo(10)]);
    expect(await at(daysAgo(5))).toEqual(['Applied Geophysics', 'Physics', daysAgo(5), 0, daysAgo(5)]);
    refused(await get(uni, p.id, daysAgo(101)), 404, 'catalogue.programme.not_yet');
    refused(await get(uni, p.id, daysAhead(1)), 422, 'catalogue.effective_date_future');
    const history = async (cookie: string) => ok(await call(uni.host, 'GET', `/api/v1/programmes/${String(p.id)}/history`, { cookie })).body;
    const full = await history(uni.admin);
    expect(full.detailed).toBe(true);
    expect(full.data.map((c: { kinds: string[]; reason: string | null; actor: { id: string } }) => [c.kinds, c.reason, c.actor.id])).toEqual([
      [['RENAMED'], null, uni.adminId],
      [['OWNER_CHANGED'], 'Physics teaches it', uni.adminId],
      [['CREATED'], null, uni.adminId],
    ]);
    // Q24: an HOD of another faculty reads it, and not who or why.
    const hod = await person(uni, 'HOD', uni.units.eng);
    const partial = await history(hod.session);
    expect([partial.detailed, partial.data.every((c: { actor: unknown; reason: unknown }) => c.actor === null && c.reason === null), partial.data.length]).toEqual([false, true, 3]);
  });

  it('a write that changes nothing records nothing, and the app can’t touch a change', async () => {
    const p = await made(uni);
    const same = ok(await write(uni, p.id, '', { name: p.name, description: null })).body;
    expect(same.version).toBe(p.version);
    expect(await db(uni).programmeChange.count({ where: { programmeId: p.id as string } })).toBe(1);
    const asApp = (f: Parameters<typeof withTenantTx<unknown>>[2]) => withTenantTx(appShard, uni.id, f);
    const id = p.id as string;
    await expect(asApp((tx) => tx.programmeChange.updateMany({ where: { programmeId: id }, data: { name: 'x' } }))).rejects.toThrow(/permission denied/);
    await expect(asApp((tx) => tx.programmeChange.deleteMany({ where: { programmeId: id } }))).rejects.toThrow(/permission denied/);
    await expect(asApp((tx) => tx.programme.deleteMany({ where: { id } }))).rejects.toThrow(/permission denied/);
  });
});

describe('[4] options and links (Q12, Q13)', () => {
  it('an NCE programme takes only combinations, in order; others only options', async () => {
    const [mth, phy] = [
      ok(await saveSetting(coe, 'teaching-subjects', 'mathematics', 0, { name: 'Mathematics', unitId: coe.units.csc, status: 'ACTIVE' })).body,
      ok(await saveSetting(coe, 'teaching-subjects', 'physics', 0, { name: 'Physics', unitId: coe.units.phy, status: 'ACTIVE' })).body,
    ];
    const nce = await made(coe, { qualificationId: coe.qualifications.get('nce'), normalSemesters: 6 });
    const set = (options: Body[], i = coe, id = nce.id) => write(i, id, 'options', { options });
    const pair = { firstSubjectId: mth.id, secondSubjectId: phy.id };
    refused(await set([{ name: 'An option' }]), 422, 'catalogue.programme.combination_required');
    refused(await set([{ firstSubjectId: mth.id }]), 422, 'catalogue.programme.combination_shape');
    refused(await set([{ ...pair, doubleMajor: true }]), 422, 'catalogue.programme.combination_shape');
    refused(await set([{ firstSubjectId: mth.id, secondSubjectId: mth.id }]), 422, 'catalogue.programme.combination_same');
    refused(await set([{ ...pair, secondSubjectId: randomUUID() }]), 404, 'catalogue.subject_not_found');
    refused(await set([pair, pair]), 422, 'catalogue.programme.option_repeated');
    const all = ok(await set([pair, { firstSubjectId: phy.id, secondSubjectId: mth.id }, { firstSubjectId: mth.id, doubleMajor: true }])).body.options;
    expect(all.map((o: { label: string }) => o.label)).toEqual(['Mathematics/Physics', 'Physics/Mathematics', 'Mathematics (Double Major)']);
    refused(await set([{ id: all[0].id, secondSubjectId: null, doubleMajor: true }]), 422, 'catalogue.programme.combination_fixed');
    // One left out is archived, and comes back by its id; adding it again is the same combination.
    const kept = ok(await set([{ id: all[2].id }])).body.options;
    expect(kept.map((o: { label: string; status: string }) => [o.label, o.status])).toEqual([['Mathematics (Double Major)', 'ACTIVE'], ['Mathematics/Physics', 'ARCHIVED'], ['Physics/Mathematics', 'ARCHIVED']]);
    refused(await set([{ id: all[2].id }, pair]), 422, 'catalogue.programme.option_repeated');
    // An archived subject keeps the combinations it's in, and opens none.
    ok(await saveSetting(coe, 'teaching-subjects', 'physics', phy.version, { name: 'Physics', unitId: coe.units.phy, status: 'ARCHIVED' }));
    refused(await set([{ id: all[2].id }, { id: all[0].id, status: 'ACTIVE' }]), 422, 'catalogue.programme.subject_archived');

    const bsc = await made(uni);
    refused(await set([{ firstSubjectId: mth.id, doubleMajor: true }], uni, bsc.id), 422, 'catalogue.programme.option_not_combination');
    refused(await set([{ code: 'SE' }], uni, bsc.id), 422, 'catalogue.programme.option_name_required');
    refused(await set([{ name: 'Software', code: 'S-E' }], uni, bsc.id), 422, 'catalogue.programme.option_code_invalid');
    const options = ok(await set([{ name: 'Software', code: 'se' }, { name: 'Networks' }], uni, bsc.id)).body.options;
    expect(options.map((o: { label: string; code: string | null }) => [o.label, o.code])).toEqual([['Software', 'SE'], ['Networks', null]]);
    refused(await set([{ name: 'Software' }, { name: 'SOFTWARE' }], uni, bsc.id), 422, 'catalogue.programme.option_repeated');
    refused(await set([{ id: all[0].id }], uni, bsc.id), 404, 'catalogue.option_not_found');
    // Swapping two options' names is one change.
    expect(ok(await set([{ id: options[0].id, name: 'Networks' }, { id: options[1].id, name: 'Software' }], uni, bsc.id)).body.options.map((o: { label: string }) => o.label)).toEqual(['Networks', 'Software']);
  });

  it('only an ND programme leads to an HND one', async () => {
    const nd = await made(poly, { qualificationId: poly.qualifications.get('nd'), normalSemesters: 4 });
    const hnd = await made(poly, { qualificationId: poly.qualifications.get('hnd'), normalSemesters: 4 });
    const set = (id: string, to: unknown[]) => write(poly, id, 'progressions', { leadsTo: to.map((programmeId) => ({ programmeId, conditions: 'Lower credit' })) });
    refused(await set(hnd.id, [nd.id]), 422, 'catalogue.programme.progression_family');
    refused(await set(nd.id, [nd.id]), 422, 'catalogue.programme.progression_family');
    refused(await set(nd.id, [hnd.id, hnd.id]), 422, 'catalogue.programme.progression_repeated');
    refused(await set(nd.id, [(await made(uni)).id]), 404, 'catalogue.programme_not_found');
    expect(ok(await set(nd.id, [hnd.id])).body.leadsTo).toEqual([{ programme: { id: hnd.id, code: null, name: hnd.name }, conditions: 'Lower credit' }]);
    expect(ok(await get(poly, hnd.id)).body.ledFrom).toEqual([{ id: nd.id, code: null, name: nd.name }]);
    // Its award can't change under the link, and a closed programme is linked to by nothing new.
    refused(await write(poly, nd.id, '', { qualificationId: poly.qualifications.get('hnd') }), 422, 'catalogue.programme.award_parts');
    refused(await write(poly, hnd.id, '', { qualificationId: poly.qualifications.get('nd') }), 422, 'catalogue.programme.award_parts');
    ok(await status(poly, hnd.id, 'CLOSED'));
    ok(await set(nd.id, [hnd.id]));
    refused(await set((await made(poly, { qualificationId: poly.qualifications.get('nd'), normalSemesters: 4 })).id, [hnd.id]), 422, 'catalogue.programme.progression_closed');
  });
});

describe('[5] accreditation (Q14, T47)', () => {
  const record = (i: Inst, body: Body, cookie = i.admin, headers = key()) => call(i.host, 'POST', '/api/v1/accreditation', { cookie, headers, body: { programmeId: null, regulator: 'nuc', decision: 'FULL', decidedOn: daysAgo(10), ...body } });
  const standing = async (i: Inst, id: string) => ok(await get(i, id)).body.accreditation.map((s: { regulator: string; standing: string }) => [s.regulator, s.standing]);

  it('is worked out for the day: current on its last day, expired the next, in Africa/Lagos', async () => {
    const p = await made(uni);
    expect(await standing(uni, p.id)).toEqual([['nuc', 'NONE_RECORDED']]);
    ok(await record(uni, { programmeId: p.id, decidedOn: daysAgo(400), validFrom: daysAgo(400), validTo: today() }), 201);
    expect(await standing(uni, p.id)).toEqual([['nuc', 'FULL']]);
    // The service at two instants either side of midnight in Lagos (23:00 UTC).
    const service = app.get(AccreditationService);
    const tenant = { tenantId: uni.id, shardId: poolId } as never;
    const actor = { userId: uni.adminId, grants: [{ permission: 'catalogue.accreditation.view', scopeType: 'INSTITUTION', scopeId: null, roleKey: 'X' }] } as never;
    const at = async (instant: string) => (await service.ofProgramme(tenant, actor, p.id as string, new Date(instant))).standings.map((s) => s.standing);
    expect(await at(`${today()}T22:59:59Z`)).toEqual(['FULL']);
    expect(await at(`${today()}T23:00:00Z`)).toEqual(['EXPIRED']);
    // A later decision stands over it, and the list says the same.
    ok(await record(uni, { programmeId: p.id, decision: 'WITHDRAWN', decidedOn: daysAgo(1) }), 201);
    expect(await standing(uni, p.id)).toEqual([['nuc', 'WITHDRAWN']]);
    const row = ok(await call(uni.host, 'GET', `/api/v1/programmes?q=${encodeURIComponent(p.name as string)}`, { cookie: uni.admin })).body.data.find((x: { id: string }) => x.id === p.id);
    expect(row.accreditation[0].standing).toBe('WITHDRAWN');
  });

  it('is recorded once per key, never edited, and voided once with a reason', async () => {
    const p = await made(uni);
    const headers = key();
    const r = ok(await record(uni, { programmeId: p.id, reference: 'NUC/1', conditions: 'More staff' }, uni.admin, headers), 201).body;
    expect(r).toMatchObject({ programme: { id: p.id }, reference: 'NUC/1', recordedBy: { id: uni.adminId }, voidedAt: null });
    const again = ok(await record(uni, { programmeId: p.id }, uni.admin, headers), 201);
    expect([again.body.id, again.headers['idempotent-replayed']]).toEqual([r.id, 'true']);
    refused(await record(uni, { programmeId: p.id }, (await person(uni, 'REGISTRAR')).session, headers), 409, 'catalogue.key_reused');
    const asApp = (f: Parameters<typeof withTenantTx<unknown>>[2]) => withTenantTx(appShard, uni.id, f);
    await expect(asApp((tx) => tx.accreditationRecord.updateMany({ where: { id: r.id as string }, data: { decision: 'DENIED' } }))).rejects.toThrow(/permission denied/);
    await expect(asApp((tx) => tx.accreditationRecord.deleteMany({ where: { id: r.id as string } }))).rejects.toThrow(/permission denied/);
    const voidIt = () => call(uni.host, 'POST', `/api/v1/accreditation/${String(r.id)}/void`, { cookie: uni.admin, body: { reason: 'Wrong programme' } });
    expect(ok(await voidIt()).body).toMatchObject({ id: r.id, voidReason: 'Wrong programme', voidedBy: { id: uni.adminId } });
    refused(await voidIt(), 409, 'catalogue.accreditation.voided');
    expect(await standing(uni, p.id)).toEqual([['nuc', 'NONE_RECORDED']]);
    const all = (q: string) => call(uni.host, 'GET', `/api/v1/accreditation?programmeId=${String(p.id)}${q}`, { cookie: uni.admin });
    expect([ok(await all('')).body.data.length, ok(await all('&includeVoided=true')).body.data.length]).toEqual([0, 1]);
    expect(ok(await call(uni.host, 'GET', `/api/v1/programmes/${String(p.id)}/accreditation`, { cookie: uni.admin })).body.data).toHaveLength(1);
    expect(await db(uni).auditEvent.count({ where: { entityId: r.id as string, action: { in: ['catalogue.accreditation.recorded', 'catalogue.accreditation.voided'] } } })).toBe(2);
  });

  it('names a regulator its qualification has, with dates that make sense; the institution has its own records', async () => {
    const p = await made(coe, { qualificationId: coe.qualifications.get('ba_ed') });
    expect(await standing(coe, p.id)).toEqual([['ncce', 'NONE_RECORDED'], ['nuc', 'NONE_RECORDED']]);
    refused(await record(coe, { programmeId: p.id, regulator: 'nbte' }), 422, 'catalogue.accreditation.regulator');
    refused(await record(coe, { programmeId: null, regulator: 'nbte' }), 422, 'catalogue.accreditation.regulator');
    refused(await record(coe, { programmeId: p.id, decidedOn: daysAhead(1) }), 422, 'catalogue.accreditation.decided_future');
    refused(await record(coe, { programmeId: p.id, decidedOn: '2026-02-30' }), 422, 'catalogue.accreditation.date_invalid');
    refused(await record(coe, { programmeId: p.id, validFrom: daysAgo(1), validTo: daysAgo(2) }), 422, 'catalogue.accreditation.dates_order');
    refused(await record(coe, { programmeId: p.id, decision: 'DENIED', validTo: daysAhead(9) }), 422, 'catalogue.accreditation.no_end');
    refused(await record(coe, { programmeId: (await made(uni)).id }), 404, 'catalogue.programme_not_found');
    ok(await record(coe, { programmeId: p.id, regulator: 'nuc', decision: 'APPROVED_TO_RUN' }), 201);
    expect(await standing(coe, p.id)).toEqual([['ncce', 'NONE_RECORDED'], ['nuc', 'APPROVED_TO_RUN']]);
    // The qualification can't drop a regulator a record names.
    const { version, ...ba } = await entry(coe, 'qualifications', 'ba_ed');
    refused(await saveSetting(coe, 'qualifications', 'ba_ed', version, { ...asQualification(ba), regulators: ['ncce'] }), 422, 'catalogue.settings.regulator_used');
    // The institution's own is neither the programme's nor counted for it.
    ok(await record(coe, { programmeId: null, regulator: 'ncce' }), 201);
    expect(await standing(coe, p.id)).toEqual([['ncce', 'NONE_RECORDED'], ['nuc', 'APPROVED_TO_RUN']]);
    const list = ok(await call(coe.host, 'GET', '/api/v1/accreditation?institution=true', { cookie: coe.admin })).body;
    expect([list.data.length, list.institution.map((s: { regulator: string; standing: string }) => [s.regulator, s.standing])]).toEqual([1, [['nuc', 'NONE_RECORDED'], ['ncce', 'FULL']]]);
    // Newest first, in pages.
    const page = ok(await call(coe.host, 'GET', '/api/v1/accreditation?limit=1', { cookie: coe.admin })).body;
    expect([page.data[0].programme, page.page.hasMore]).toEqual([null, true]);
    expect(ok(await call(coe.host, 'GET', `/api/v1/accreditation?limit=1&cursor=${String(page.page.nextCursor)}`, { cookie: coe.admin })).body.data[0].programme.id).toBe(p.id);
    // A regulator none of its qualifications names any more still shows while a record of the institution's own names it.
    const old = await db(coe).accreditationRecord.create({ data: { tenantId: coe.id, programmeId: null, regulator: 'nbte', decision: 'FULL', decidedOn: new Date(`${daysAgo(9)}T00:00:00Z`), creationKey: randomUUID(), recordedById: coe.adminId } });
    const own = async () => ok(await call(coe.host, 'GET', '/api/v1/accreditation', { cookie: coe.admin })).body.institution.map((x: { regulator: string }) => x.regulator);
    expect(await own()).toEqual(['nuc', 'nbte', 'ncce']);
    ok(await call(coe.host, 'POST', `/api/v1/accreditation/${old.id}/void`, { cookie: coe.admin, body: { reason: 'x' } }));
    expect(await own()).toEqual(['nuc', 'ncce']);
  });
});

describe('[6][7] the PROGRAMME scope and the coordinator (Q22 to Q26)', () => {
  const appoint = (i: Inst, body: Body, cookie = i.admin) => call(i.host, 'POST', '/api/v1/appointments', { cookie, headers: key(), body: { officeId: i.office, startsOn: today(), reason: 'Appointed', ...body } });
  const grants = async (i: Inst, userId: string, at = new Date()) =>
    (await withTenantTx(shard, i.id, (tx) => loadGrants(tx, userId, at))).grants.filter((g) => g.permission === 'catalogue.accreditation.view').map((g) => [g.roleKey, g.scopeType, g.scopeId]);
  const accreditation = (i: Inst, id: string, cookie: string) => call(i.host, 'GET', `/api/v1/programmes/${id}/accreditation`, { cookie });
  const record = async (i: Inst, programmeId: string | null) =>
    ok(await call(i.host, 'POST', '/api/v1/accreditation', { cookie: i.admin, headers: key(), body: { programmeId, regulator: 'nuc', decision: 'FULL', decidedOn: daysAgo(10) } }), 201).body.id as string;

  it('a coordinator reaches their own programme’s accreditation and nothing else', async () => {
    const i = await institution();
    const mine = await made(i);
    const other = await made(i);
    const [a] = [await record(i, mine.id), await record(i, other.id), await record(i, null)];
    const s = await staff(i, i.units.csc ?? '');
    const r = ok(await appoint(i, { staffId: s.id, programmeId: mine.id }), 201).body;
    expect(r).toMatchObject({ unit: null, programme: { id: mine.id, name: mine.name }, office: { key: 'programme_coordinator' } });
    expect(await grants(i, s.userId)).toEqual([['PROGRAMME_COORDINATOR', 'PROGRAMME', mine.id]]);
    const cookie = await signIn(i, s.userId, s.username);
    const seen = ok(await accreditation(i, mine.id, cookie)).body;
    expect([seen.data.map((x: { id: string }) => x.id), seen.canManage, seen.data[0].recordedBy]).toEqual([[a], false, null]);
    refused(await accreditation(i, other.id, cookie), 404, 'resource.not_found');
    const list = ok(await call(i.host, 'GET', '/api/v1/accreditation?includeVoided=true', { cookie })).body;
    expect([list.data.map((x: { id: string }) => x.id), list.institution]).toEqual([[a], null]);
    // Reading programmes isn't limited (Q24), but the other's standing is.
    const programmes = ok(await call(i.host, 'GET', '/api/v1/programmes', { cookie })).body.data;
    expect(Object.fromEntries(programmes.map((p: { id: string; accreditation: unknown }) => [p.id, p.accreditation === null]))).toEqual({ [mine.id]: false, [other.id]: true });
    expect(ok(await get(i, other.id, undefined, cookie)).body).toMatchObject({ accreditation: null, can: { manage: false, accredit: false } });
    // No change, on their own programme either; and no unit, staff member or appointment.
    expect((await write(i, mine.id, '', { name: 'x' }, cookie)).status).toBe(403);
    for (const url of ['/api/v1/org/units', '/api/v1/staff', '/api/v1/appointments', '/api/v1/offices/vacancies', `/api/v1/org/units/${String(i.units.csc)}`, `/api/v1/staff/${s.id}`]) {
      expect((await call(i.host, 'GET', url, { cookie })).status, url).toBe(403);
    }
  });

  it('a programme grant of a unit permission adds nothing to the structure and staff lists', async () => {
    const i = await institution();
    const p = await made(i);
    // A role this institution made, which holds unit permissions and may be given on a programme.
    const role = await db(i).role.create({ data: { tenantId: i.id, key: 'ODD', name: 'Odd', permissions: ['org.unit.view', 'staff.profile.view', 'staff.appointment.manage', 'catalogue.programme.manage'], grantableAt: ['PROGRAMME'] } });
    const u = await person(i, null);
    const onto = (scopeId: string) => db(i).roleAssignment.create({ data: { tenantId: i.id, userId: u.id, roleId: role.id, scopeType: 'PROGRAMME', scopeId } });
    await onto(p.id as string);
    // The worst case: a programme grant whose id is a unit's.
    await onto(i.units.sci ?? '');
    const list = async (url: string) => ok(await call(i.host, 'GET', url, { cookie: u.session })).body.data;
    await staff(i, i.units.csc ?? '');
    expect([await list('/api/v1/org/units'), await list('/api/v1/staff'), await list('/api/v1/offices/vacancies')]).toEqual([[], [], []]);
    refused(await call(i.host, 'GET', `/api/v1/org/units/${String(i.units.sci)}`, { cookie: u.session }), 404, 'resource.not_found');
    // What it does cover: that programme, and no other.
    ok(await write(i, p.id, '', { name: 'Mine' }, u.session));
    refused(await write(i, (await made(i)).id, '', { name: 'x' }, u.session), 404, 'resource.not_found');
    refused(await create(i, {}, u.session), 404, 'catalogue.unit_not_found');
    // Giving it away needs the permission on the new owner too.
    refused(await write(i, p.id, 'owner', { ownerId: i.units.phy, reason: 'x' }, u.session), 404, 'catalogue.unit_not_found');
  });

  it('recording and voiding a decision need the permission on that programme; the institution’s own, institution-wide', async () => {
    const i = await institution();
    const [mine, other] = [await made(i), await made(i, { ownerId: i.units.phy })];
    const [theirs, own] = [await record(i, other.id), await record(i, null)];
    const role = await db(i).role.create({ data: { tenantId: i.id, key: 'ODD', name: 'Odd', permissions: ['catalogue.accreditation.view', 'catalogue.accreditation.manage'], grantableAt: ['PROGRAMME', 'ORG_UNIT'] } });
    for (const [scopeType, scopeId] of [['PROGRAMME', mine.id as string], ['ORG_UNIT', i.units.csc ?? '']] as const) {
      const u = await person(i, null);
      await db(i).roleAssignment.create({ data: { tenantId: i.id, userId: u.id, roleId: role.id, scopeType, scopeId } });
      const add = (programmeId: string | null) => call(i.host, 'POST', '/api/v1/accreditation', { cookie: u.session, headers: key(), body: { programmeId, regulator: 'nuc', decision: 'FULL', decidedOn: daysAgo(5) } });
      const voidIt = (id: string) => call(i.host, 'POST', `/api/v1/accreditation/${id}/void`, { cookie: u.session, body: { reason: 'Entered twice' } });
      const r = ok(await add(mine.id), 201).body;
      ok(await voidIt(r.id));
      refused(await add(other.id), 404, 'catalogue.programme_not_found');
      refused(await add(null), 404, 'resource.not_found');
      refused(await voidIt(theirs), 404, 'resource.not_found');
      refused(await voidIt(own), 404, 'resource.not_found');
    }
    expect(await db(i).accreditationRecord.count({ where: { id: { in: [theirs, own] }, voidedAt: null } })).toBe(2);
    expect(await db(i).accreditationRecord.count({ where: { OR: [{ programmeId: other.id }, { programmeId: null }] } })).toBe(2);
  });

  it('an HOD and a Dean reach the programmes under them; a participating unit’s HOD doesn’t', async () => {
    const i = await institution();
    const csc = await made(i);
    const phy = await made(i, { ownerId: i.units.phy });
    const eng = await made(i, { ownerId: i.units.eng });
    ok(await write(i, csc.id, 'participants', { unitIds: [i.units.phy, i.units.eng] }));
    const reach = async (role: string, unitId: string | undefined) => {
      const { session } = await person(i, role, unitId);
      const out: number[] = [];
      for (const p of [csc, phy, eng]) out.push((await accreditation(i, p.id, session)).status);
      return out;
    };
    expect(await reach('HOD', i.units.csc)).toEqual([200, 404, 404]);
    expect(await reach('HOD', i.units.phy)).toEqual([404, 200, 404]);
    expect(await reach('HOD', i.units.eng)).toEqual([404, 404, 200]);
    expect(await reach('DEAN', i.units.sci)).toEqual([200, 200, 404]);
    expect(await reach('MANAGEMENT_VIEWER', undefined)).toEqual([200, 200, 200]);
    expect(await reach('LECTURER', i.units.csc)).toEqual([403, 403, 403]);
    // A new owner means a new head over it, at once.
    const { session } = await person(i, 'HOD', i.units.phy);
    ok(await write(i, csc.id, 'owner', { ownerId: i.units.phy, reason: 'Moved' }));
    expect((await accreditation(i, csc.id, session)).status).toBe(200);
  });

  it('one coordinator at a time, covered while away, ended "now", with the grants following', async () => {
    const i = await institution();
    const p = await active(i);
    const [a, b, c] = [await staff(i, i.units.csc ?? ''), await staff(i, i.units.csc ?? ''), await staff(i, i.units.csc ?? '')];
    refused(await appoint(i, { staffId: a.id }), 422, 'staff.appointment.programme_required');
    refused(await appoint(i, { staffId: a.id, unitId: i.units.csc }), 422, 'staff.appointment.programme_not_unit');
    refused(await appoint(i, { staffId: a.id, unitId: i.units.csc, programmeId: p.id }), 422, 'staff.appointment.programme_not_unit');
    refused(await appoint(i, { staffId: a.id, programmeId: randomUUID() }), 404, 'staff.programme_not_found');
    refused(await appoint(i, { staffId: a.id, programmeId: (await made(uni)).id }), 404, 'staff.programme_not_found');
    const hodOffice = (await db(i).office.findUniqueOrThrow({ where: { tenantId_key: { tenantId: i.id, key: 'department_head' } } })).id;
    refused(await appoint(i, { staffId: a.id, officeId: hodOffice, programmeId: p.id }), 422, 'staff.appointment.no_programme');
    const held = ok(await appoint(i, { staffId: a.id, programmeId: p.id, endsOn: daysAhead(300) }), 201).body;
    refused(await appoint(i, { staffId: b.id, programmeId: p.id }), 422, 'staff.appointment.office_held');
    // The same office on another programme is another place.
    const p2 = await made(i);
    ok(await appoint(i, { staffId: b.id, programmeId: p2.id }), 201);
    // Two at once for one programme: one holder.
    const p3 = await made(i);
    const race = await Promise.all([a, b].map((s) => appoint(i, { staffId: s.id, programmeId: p3.id })));
    expect(race.map((r) => r.status).sort()).toEqual([201, 422]);

    // Away, and covered: the cover has the authority, and the holder none until they return.
    const statuses = ids(await db(i).employmentStatus.findMany({ select: { id: true, key: true } }));
    const setStatus = async (k: string) => {
      const { version } = await db(i).staffProfile.findUniqueOrThrow({ where: { id: a.id }, select: { version: true } });
      ok(await call(i.host, 'PATCH', `/api/v1/staff/${a.id}`, { cookie: i.admin, headers: { 'if-match': `"v${String(version)}"` }, body: { statusId: statuses.get(k), effectiveOn: today(), reason: k } }));
    };
    const away = (await db(i).employmentStatus.findFirstOrThrow({ where: { statusClass: 'AWAY' }, select: { key: true } })).key;
    await setStatus(away);
    const cover = ok(await appoint(i, { staffId: c.id, programmeId: p.id, acting: true, coversAppointmentId: held.id }), 201).body;
    expect((await grants(i, c.userId)).map((g) => g[2])).toEqual([p.id]);
    expect((await grants(i, a.userId)).map((g) => g[2])).not.toContain(p.id);
    const list = async (q: string) => ok(await call(i.host, 'GET', `/api/v1/appointments?${q}`, { cookie: i.admin })).body.data.map((x: { id: string }) => x.id).sort();
    expect(await list(`programmeId=${String(p.id)}`)).toEqual([held.id, cover.id].sort());
    ok(await call(i.host, 'POST', `/api/v1/appointments/${String(held.id)}/extend`, { cookie: i.admin, body: { endsOn: daysAhead(400), reason: 'Renewed' } }));

    // Ended now: the holder's and the cover's authority both end.
    ok(await call(i.host, 'POST', `/api/v1/appointments/${String(held.id)}/end`, { cookie: i.admin, body: { now: true, reason: 'Resigned it' } }));
    expect([(await grants(i, a.userId)).map((g) => g[2]).includes(p.id), await grants(i, c.userId)]).toEqual([false, []]);
    // The holder's page and grants name the programme.
    const view = ok(await call(i.host, 'GET', `/api/v1/staff/${b.id}`, { cookie: i.admin })).body;
    expect(view.offices.map((o: { programme: { id: string } }) => o.programme.id)).toContain(p2.id);
    const roles = ok(await call(i.host, 'GET', `/api/v1/staff/${b.id}/roles`, { cookie: i.admin })).body.data;
    expect(roles.find((g: { programme: { id: string } | null }) => g.programme?.id === p2.id)).toMatchObject({ scope: 'PROGRAMME', unit: null, source: 'APPOINTMENT' });
    // A programme isn't a unit's vacancy.
    const vacancies = ok(await call(i.host, 'GET', '/api/v1/offices/vacancies', { cookie: i.admin })).body.data;
    expect(vacancies.some((v: { office: { key: string } }) => v.office.key === 'programme_coordinator')).toBe(false);
  });

  it('closing a programme ends its appointments with it: the day before, or cancelled if not yet started', async () => {
    const i = await institution();
    const p = await made(i);
    const [a, b, c] = [await staff(i, i.units.csc ?? ''), await staff(i, i.units.csc ?? ''), await staff(i, i.units.csc ?? '')];
    const past = ok(await appoint(i, { staffId: a.id, programmeId: p.id, startsOn: daysAgo(90), endsOn: daysAgo(60) }), 201).body;
    const acting = ok(await appoint(i, { staffId: b.id, programmeId: p.id, startsOn: daysAgo(30), endsOn: daysAhead(10), acting: true }), 201).body;
    const next = ok(await appoint(i, { staffId: c.id, programmeId: p.id, startsOn: daysAhead(5) }), 201).body;
    // Another programme's appointment is untouched.
    const q = await made(i);
    const elsewhere = ok(await appoint(i, { staffId: a.id, programmeId: q.id }), 201).body;
    expect((await grants(i, b.userId)).length).toBe(1);
    ok(await status(i, p.id, 'CLOSED', { effectiveFrom: today() }));
    const row = (id: string) => db(i).appointment.findUniqueOrThrow({ where: { id }, include: { changes: { orderBy: { seq: 'asc' }, select: { kind: true, reason: true } } } });
    const of = async (x: { id: string }) => {
      const r = await row(x.id);
      return [r.endsOn?.toISOString().slice(0, 10) ?? null, r.cancelledAt !== null, r.changes.filter((y) => y.reason === 'programme_closed').map((y) => y.kind)];
    };
    expect(await of(past)).toEqual([daysAgo(60), false, []]);
    expect(await of(acting)).toEqual([daysAgo(1), false, ['ENDED']]);
    expect(await of(next)).toEqual([null, true, ['CANCELLED']]);
    expect(await of(elsewhere)).toEqual([null, false, []]);
    expect([await grants(i, b.userId), await grants(i, c.userId, new Date(Date.now() + 30 * 86_400_000))]).toEqual([[], []]);
    refused(await appoint(i, { staffId: b.id, programmeId: p.id }), 422, 'staff.appointment.programme_closed');
    // Planned again, it has no coordinator until someone is appointed.
    ok(await status(i, p.id, 'PLANNED'));
    ok(await appoint(i, { staffId: b.id, programmeId: p.id }), 201);
  });

  it('a covered holder and the cover each end once when it closes', async () => {
    const i = await institution();
    const p = await made(i);
    const [a, b] = [await staff(i, i.units.csc ?? ''), await staff(i, i.units.csc ?? '')];
    const held = ok(await appoint(i, { staffId: a.id, programmeId: p.id, startsOn: daysAgo(30) }), 201).body;
    const away = await db(i).employmentStatus.findFirstOrThrow({ where: { statusClass: 'AWAY' }, select: { id: true } });
    const { version } = await db(i).staffProfile.findUniqueOrThrow({ where: { id: a.id }, select: { version: true } });
    ok(await call(i.host, 'PATCH', `/api/v1/staff/${a.id}`, { cookie: i.admin, headers: { 'if-match': `"v${String(version)}"` }, body: { statusId: away.id, effectiveOn: daysAgo(20), reason: 'Away' } }));
    const cover = ok(await appoint(i, { staffId: b.id, programmeId: p.id, startsOn: daysAgo(10), acting: true, coversAppointmentId: held.id }), 201).body;
    ok(await status(i, p.id, 'CLOSED'));
    const ends = (id: string) => db(i).appointmentChange.findMany({ where: { appointmentId: id, kind: { not: 'MADE' } }, select: { kind: true, reason: true } });
    expect(await ends(held.id)).toEqual([{ kind: 'ENDED', reason: 'programme_closed' }]);
    expect(await ends(cover.id)).toEqual([{ kind: 'ENDED', reason: 'covered_appointment_ended' }]);
    expect([await grants(i, a.userId), await grants(i, b.userId)]).toEqual([[], []]);
  });

  it('[7] the role is given only on a programme, and only through the office', async () => {
    const i = await institution();
    const p = await made(i);
    const s = await staff(i, i.units.csc ?? '');
    const roleId = i.roles.get('PROGRAMME_COORDINATOR') ?? '';
    const direct = (body: Body) => call(i.host, 'POST', `/api/v1/staff/${s.id}/roles`, { cookie: i.admin, body: { roleId, reason: 'x', ...body } });
    refused(await direct({ scope: 'INSTITUTION' }), 422, 'staff.grant.office_only');
    refused(await direct({ scope: 'ORG_UNIT', unitId: i.units.csc }), 422, 'staff.grant.office_only');
    expect((await direct({ scope: 'PROGRAMME', programmeId: p.id })).status).toBe(400);
    const asApp = (data: { scopeType: 'INSTITUTION' | 'ORG_UNIT'; scopeId?: string }) => withTenantTx(appShard, i.id, (tx) => tx.roleAssignment.create({ data: { tenantId: i.id, userId: s.userId, roleId, ...data } }));
    await expect(asApp({ scopeType: 'INSTITUTION' })).rejects.toThrow(/isn't granted at scope/);
    await expect(asApp({ scopeType: 'ORG_UNIT', scopeId: i.units.csc ?? '' })).rejects.toThrow(/isn't granted at scope/);
    // No other office gives it, and the programme office gives no unit role; where it's held is fixed.
    const office = async (k: string, body: Body) => {
      const o = ok(await call(i.host, 'GET', '/api/v1/offices', { cookie: i.admin })).body.data.find((x: { key: string }) => x.key === k);
      return call(i.host, 'PUT', `/api/v1/offices/${k}`, {
        cookie: i.admin,
        headers: { 'if-match': `"v${String(o.version)}"` },
        body: { name: o.name, scope: o.scope, singleHolder: o.singleHolder, unitTypes: o.unitTypes, roleKey: o.role?.key ?? null, status: o.status, reason: 'x', ...body },
      });
    };
    refused(await office('department_head', { roleKey: 'PROGRAMME_COORDINATOR' }), 422, 'staff.office.role_scope');
    refused(await office('programme_coordinator', { roleKey: 'HOD' }), 422, 'staff.office.role_scope');
    refused(await office('programme_coordinator', { unitTypes: ['department'] }), 422, 'staff.office.unknown_unit_type');
    expect((await office('programme_coordinator', { onProgramme: false })).status).toBe(400);
    expect(ok(await office('programme_coordinator', { name: 'Course Leader' })).body).toMatchObject({ onProgramme: true, scope: 'UNIT', unitTypes: [], role: { key: 'PROGRAMME_COORDINATOR' } });
    // Its role taken away takes it from the holder, and given back gives it back, on the programme.
    ok(await appoint(i, { staffId: s.id, programmeId: p.id }), 201);
    ok(await office('programme_coordinator', { roleKey: null }));
    expect(await grants(i, s.userId)).toEqual([]);
    expect(ok(await office('programme_coordinator', { roleKey: 'PROGRAMME_COORDINATOR' })).body.holdersAffected).toBe(1);
    expect(await grants(i, s.userId)).toEqual([['PROGRAMME_COORDINATOR', 'PROGRAMME', p.id]]);
  });
});

describe('[8] a unit’s uses (Q27)', () => {
  it('a unit that owns, takes part in or teaches something isn’t archived, and the counts say why', async () => {
    const i = await institution();
    const archive = async (id: string | undefined) => {
      const { version } = await db(i).orgUnit.findUniqueOrThrow({ where: { id: id ?? '' }, select: { version: true } });
      return call(i.host, 'POST', `/api/v1/org/units/${String(id)}/archive`, { cookie: i.admin, headers: { 'if-match': `"v${String(version)}"` }, body: { reason: 'x' } });
    };
    const [p, q, r] = [await made(i), await made(i), await made(i, { ownerId: i.units.phy })];
    ok(await write(i, r.id, 'participants', { unitIds: [i.units.csc] }));
    ok(await saveSetting(i, 'teaching-subjects', 'computing', 0, { name: 'Computing', unitId: i.units.csc, status: 'ACTIVE' }));
    const full = await archive(i.units.csc);
    refused(full, 422, 'org.unit.in_use');
    expect(full.body.detail).toContain('2 programmes it owns, 1 programme it takes part in, 1 teaching subject');
    // Closed, given away, left out, archived: then it can go.
    ok(await status(i, p.id, 'CLOSED'));
    ok(await write(i, q.id, 'owner', { ownerId: i.units.phy, reason: 'Merged' }));
    ok(await write(i, r.id, 'participants', { unitIds: [] }));
    refused(await archive(i.units.csc), 422, 'org.unit.in_use');
    ok(await saveSetting(i, 'teaching-subjects', 'computing', 1, { name: 'Computing', unitId: i.units.csc, status: 'ARCHIVED' }));
    ok(await archive(i.units.csc));
    // The closed one's owner is archived: it can be planned again, and not made active until a unit that can owns it.
    ok(await status(i, p.id, 'PLANNED'));
    ok(await write(i, p.id, '', { code: 'BACK' }));
    ok(await write(i, p.id, 'entry-routes', { routes: [{ entryModeId: i.modes.get('utme'), entryLevel: 1 }] }));
    refused(await status(i, p.id, 'ACTIVE'), 422, 'catalogue.programme.not_ready');
    ok(await write(i, p.id, 'owner', { ownerId: i.units.phy, reason: 'A new home' }));
    ok(await status(i, p.id, 'ACTIVE'));
  });

  it('a programme’s owner isn’t retyped to an administrative unit', async () => {
    const i = await institution();
    await made(i);
    const { version } = await db(i).orgUnit.findUniqueOrThrow({ where: { id: i.units.csc ?? '' }, select: { version: true } });
    const r = await call(i.host, 'PATCH', `/api/v1/org/units/${String(i.units.csc)}`, { cookie: i.admin, headers: { 'if-match': `"v${String(version)}"` }, body: { typeId: i.types.get('administrative_department') } });
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect((await db(i).orgUnit.findUniqueOrThrow({ where: { id: i.units.csc ?? '' }, select: { typeId: true } })).typeId).toBe(i.types.get('department'));
  });

  it('a unit archived and given a programme at the same moment: one of them is refused', async () => {
    const i = await institution();
    for (let n = 0; n < 5; n += 1) {
      const u = await unit(i, i.units.sci ?? '', 'department', `Race ${String(n)}`, `RC${String(n)}`);
      const [archived, programme] = await Promise.all([
        call(i.host, 'POST', `/api/v1/org/units/${u}/archive`, { cookie: i.admin, headers: { 'if-match': '"v0"' }, body: { reason: 'x' } }),
        create(i, { ownerId: u }),
      ]);
      expect([archived.status, programme.status].sort(), JSON.stringify([archived.body, programme.body])).toEqual(archived.status === 200 ? [200, 422] : [201, 422]);
    }
  });
});
