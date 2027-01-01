/**
 * Spec 0009 — the API route sweep (isolation layer 3). Every AC ID appears in a test name.
 * Tenant A = the sweep's own institution, made as the seed makes demo-uni and removed after the run (so its records never
 * land in demo-uni); tenant B = test-poly, seeded. Markers are random per run.
 * Prereqs: `pnpm db:migrate && pnpm db:seed`, Valkey and Vault running, `pnpm --filter @univarse/api build`
 * (RS8 boots the compiled production build).
 */
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createPlatformClient, createTenantShardClient, type PlatformClient, type TenantShardClient } from '@univarse/db';
import { NoticeBoard } from './modules/notices/notice-board.service.js';
import { forTenant } from '@univarse/db';
import { addDays, lagosToday } from '@univarse/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from './bootstrap.js';
import { APP_CONFIG, loadConfig, type AppConfig } from './config/config.js';
import { hashPassword } from './modules/identity/password.js';
import { hashOneTimeCode } from './modules/identity/tokens.js';
import { base32Decode } from './modules/identity/totp.js';
import { integrationSecretAad } from './modules/integrations/secret-aad.js';
import { codeIn, createHarness, HOSTS, PASSWORD, randomIp, type Harness, type InjectResult } from './testing/int-harness.js';
import { makeSweepInstitution, removeSweepInstitutions, type SweepInstitution } from './testing/sweep-institution.js';
import { enrolTestTotp, resetReplayGuard, testFieldCrypto, totpCode } from './testing/mfa-helpers.js';
import { FileScanWorker } from './modules/files/file-scan.worker.js';
import { FileStorage } from './modules/files/file-storage.js';
import { exportArchiveKey } from './modules/exports/export-keys.js';
import { CONTROL_ROUTES, LEAK_VICTIM, LeakyControlsController } from './testing/route-controls.js';
import { attachConformance } from './testing/conformance.js';
import {
  captureRoutes,
  checkCollection,
  checkResource,
  containsAny,
  crossCheckRoutes,
  nestRoutes,
  type AuthKind,
  type Finding,
  type IsolationClass,
  type RouteKey,
} from './testing/route-sweep.js';

/** The sweep's own institution's host, set before anything runs. */
let A: string = HOSTS.demo;
const B = HOSTS.poly;
const PAUSED = 'paused-uni.univarse.localhost';
const run = randomBytes(3).toString('hex').toUpperCase();
// Random per run: no credential literal in the repo (gitleaks), still meets the password policy.
const pw = (tag: string) => `${tag}-${randomBytes(9).toString('base64url')}-7a`;
const OTHER_PASSWORD = pw('Other');

let h: Harness;
let app: NestFastifyApplication;
let config: AppConfig;
const fastifyRoutes = new Set<RouteKey>();
let nestCount = 0;
const tenant = { A: '', B: '' };
let sweepA: SweepInstitution;
let shardId = '';

// ---------------------------------------------------------------------------------------------------
// HTTP against the sweep app (real guards, filters, CSRF hook, rate limiting by client IP)
// ---------------------------------------------------------------------------------------------------
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
interface Req {
  method: Method;
  host: string;
  url: string;
  cookie?: string;
  body?: unknown;
  headers?: Record<string, string>;
}
const send = (r: Req): Promise<InjectResult> =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method: r.method,
      url: r.url,
      remoteAddress: randomIp(),
      headers: {
        host: r.host,
        ...(r.method !== 'GET' ? { 'sec-fetch-site': 'same-origin' } : {}),
        ...(r.cookie ? { cookie: r.cookie } : {}),
        ...r.headers,
      },
      ...(r.body !== undefined ? { payload: r.body as object } : {}),
    });

const cookies = (res: InjectResult): string[] => {
  const raw = res.headers['set-cookie'];
  return (Array.isArray(raw) ? raw : raw ? [String(raw)] : []).map((c) => c.split(';')[0]!);
};
const sessionOf = (res: InjectResult) => cookies(res).find((c) => c.startsWith('__Host-uv_sid=') && c.length > 20);
const challengeOf = (res: InjectResult) => cookies(res).find((c) => c.startsWith('__Host-uv_mfa=') && c.length > 20);
const json = (res: InjectResult): Record<string, unknown> => {
  try {
    return res.json() as Record<string, unknown>;
  } catch {
    return {};
  }
};
const db = (t: 'A' | 'B') => forTenant(h.shard, tenant[t]);

// ---------------------------------------------------------------------------------------------------
// Identities (RS9): real users, real MFA, real sessions
// ---------------------------------------------------------------------------------------------------
interface Person {
  id: string;
  username: string;
  email: string;
  host: string;
  t: 'A' | 'B';
  secret?: Buffer;
  session: string;
}

async function user(t: 'A' | 'B', role: string, opts: { username?: string; email?: string; status?: 'ACTIVE' | 'PENDING_ACTIVATION' } = {}) {
  const u = await h.makeUser(t === 'A' ? 'demo' : 'poly', {
    role,
    ...(opts.username ? { username: opts.username } : {}),
    ...(opts.email !== undefined ? { email: opts.email } : {}),
    ...(opts.status ? { status: opts.status } : {}),
  });
  return { ...u, email: u.email ?? '' };
}

/** Password login (+ code when the user has a factor). Returns the session cookie. */
async function signIn(host: string, username: string, password: string, secret?: Buffer, t?: 'A' | 'B', id?: string): Promise<string> {
  const res = await send({ method: 'POST', host, url: '/api/v1/auth/login', body: { username, password } });
  expect(res.statusCode).toBe(200);
  if (!secret) return sessionOf(res)!;
  const v = await send({ method: 'POST', host, url: '/api/v1/auth/mfa/verify', cookie: challengeOf(res)!, body: { code: totpCode(secret) } });
  expect(v.statusCode).toBe(200);
  if (t && id) await resetReplayGuard(h.shard, tenant[t], id);
  return sessionOf(v)!;
}

/** A user of `role` with a TOTP factor (seeded), signed in with password + code. */
async function mfaPerson(t: 'A' | 'B', role: string, opts: { username?: string; email?: string } = {}): Promise<Person> {
  const u = await user(t, role, opts);
  const secret = await enrolTestTotp(h.shard, tenant[t], u.id);
  const host = t === 'A' ? A : B;
  const session = await signIn(host, u.username, PASSWORD, secret, t, u.id);
  return { id: u.id, username: u.username, email: u.email, host, t, secret, session };
}

/** Fresh step-up on the person's session (the cookie rotates). */
async function stepUp(p: Person): Promise<string> {
  const res = await send({ method: 'POST', host: p.host, url: '/api/v1/auth/step-up', cookie: p.session, body: { password: PASSWORD, code: totpCode(p.secret!) } });
  expect(res.statusCode).toBe(200);
  await resetReplayGuard(h.shard, tenant[p.t], p.id);
  p.session = sessionOf(res)!;
  return p.session;
}

/** A privileged user with no factor: the M8 enrolment-only session. */
async function restrictedSession(t: 'A' | 'B' = 'A') {
  const u = await user(t, 'INSTITUTION_ADMIN');
  const res = await send({ method: 'POST', host: t === 'A' ? A : B, url: '/api/v1/auth/login', body: { username: u.username, password: PASSWORD } });
  expect(res.statusCode).toBe(200);
  expect(json(res)).toMatchObject({ mfaEnrolmentRequired: true });
  return { ...u, session: sessionOf(res)! };
}

// Snapshots of persisted state, without fields that move on every request (last_seen, idle expiry).
async function accountState(t: 'A' | 'B', userId: string) {
  const d = db(t);
  const [u, sessions, factors, codes] = await Promise.all([
    d.userAccount.findUnique({ where: { id: userId }, select: { id: true, username: true, email: true, status: true, passwordHash: true } }),
    d.session.findMany({ where: { userId }, select: { id: true, restricted: true, mfaAt: true, stepUpAt: true, revokedAt: true }, orderBy: { id: 'asc' } }),
    d.mfaFactor.findMany({ where: { userId }, select: { id: true, confirmedAt: true, secretEnc: true }, orderBy: { id: 'asc' } }),
    d.recoveryCode.findMany({ where: { userId }, select: { id: true, usedAt: true }, orderBy: { id: 'asc' } }),
  ]);
  return JSON.stringify({ u, sessions, factors, codes });
}

/** Everything of tenant B this sweep could disturb. Compared around every A operation. */
async function tenantBState(): Promise<string> {
  const d = db('B');
  const [users, sessions, factors, codes, settings, outbox, products] = await Promise.all([
    d.userAccount.findMany({ select: { id: true, username: true, status: true, passwordHash: true, email: true }, orderBy: { id: 'asc' } }),
    d.session.findMany({ select: { id: true, restricted: true, mfaAt: true, stepUpAt: true, revokedAt: true }, orderBy: { id: 'asc' } }),
    d.mfaFactor.findMany({ select: { id: true, confirmedAt: true }, orderBy: { id: 'asc' } }),
    d.recoveryCode.findMany({ select: { id: true, usedAt: true }, orderBy: { id: 'asc' } }),
    d.setting.findMany({ select: { id: true, key: true, value: true, version: true }, orderBy: { id: 'asc' } }),
    d.outboxEvent.count(),
    h.platform.tenantProduct.findMany({ where: { tenantId: tenant.B }, select: { product: true, entitled: true, enabled: true }, orderBy: { product: 'asc' } }),
  ]);
  return JSON.stringify({ users, sessions, factors, codes, settings, outbox, products });
}

// ---------------------------------------------------------------------------------------------------
// Fixtures shared by the sweep
// ---------------------------------------------------------------------------------------------------
let adminA: Person;
let regA: Person;
let regB: Person;

// Spec 0037 Q10: notices are written as the migrator (the console's own role publishes; here the sweep needs them in
// place). A's are maintenance, so every person at A sees them; B's one is the cross-tenant marker. Removed at the end.
let migrator: PlatformClient;
let noticeAuthor = '';
let noticeB = '';
const sweepNotices: string[] = [];
async function publishNotice(tenantId: string): Promise<string> {
  const now = Date.now();
  const n = await migrator.platformNotice.create({
    data: { kind: 'MAINTENANCE', title: `Sweep ${run}`, body: 'Route sweep notice.', audience: 'TENANTS', tenantIds: [tenantId], startsAt: new Date(now + 3_600_000), endsAt: new Date(now + 7_200_000), createdBy: noticeAuthor },
    select: { id: true },
  });
  await migrator.platformNotice.update({ where: { id: n.id }, data: { status: 'PUBLISHED', publishedAt: new Date(now), publishedBy: noticeAuthor, shownUntil: new Date(now + 7_200_000) } });
  await migrator.platformNoticeDelivery.create({ data: { noticeId: n.id, tenantId } });
  sweepNotices.push(n.id);
  app.get(NoticeBoard).invalidate();
  return n.id;
}
// "00" sorts before seeded and generated usernames: GET /users returns the first 50 by username.
const marker = { userA: `00ZZA${run}`, userB: `00ZZB${run}` };
let markerUserA = '';
let markerUserB = '';
const SETTING_A = { min: 13, max: 37 };
const SETTING_B = { min: 2, max: 59 };
const ETAG = async (cookie: string) => String((await send({ method: 'GET', host: A, url: '/api/v1/settings/registration.unitLimits', cookie })).headers.etag);

/** B's names that must never appear through A. */
const bMarkers = () => [marker.userB, '"max":59', 'Test State Polytechnic', tenant.B, FILE_B_NAME, ...(exportB ? [exportB] : [])];

/** Spec 0038: a READY export of `t`'s, its archive in the exports bucket, as the builder leaves one. */
async function readyExport(t: 'A' | 'B'): Promise<{ id: string; bytes: Buffer }> {
  const id = randomUUID();
  sweepExports.add(id);
  const key = exportArchiveKey(tenant[t], id, randomUUID());
  const bytes = Buffer.concat([Buffer.from('PK'), randomBytes(64)]);
  const storage = app.get(FileStorage);
  await storage.put(storage.exports, key, bytes, 'application/zip');
  const now = new Date();
  // Inserted as built: the trigger guards updates, and a waiting one would block the sweep's own request.
  await db(t).dataExport.create({
    data: { id, tenantId: tenant[t], state: 'READY', passphraseEnc: null, objectKey: key, sizeBytes: BigInt(bytes.length), sha256: createHash('sha256').update(bytes).digest(), tables: 1, rows: 1n, files: 0, readyAt: now, expiresAt: new Date(now.getTime() + 7 * 86_400_000) },
  });
  return { id, bytes };
}

// Files (spec 0010 FU2): A's Registrar owns A's files; a second A user and B's Registrar own others.
const FILE_A_NAME = `00FA${run}.pdf`;
const FILE_B_NAME = `00FB${run}.pdf`;
const pdfBytes = (tag: string) => Buffer.from(`%PDF-1.4\n% ${tag} ${randomBytes(6).toString('hex')}\n%%EOF\n`);
let fileA = '';
let fileA2 = '';
let fileB = '';
// Spec 0038: a ready export of B's (inserted directly, as the worker leaves one), and its id as a B marker.
let exportB = '';
const sweepExports = new Set<string>();
/** The export routes' own IT Admin, so their step-ups don't spend the shared admin's rate limit. */
let exporterA: Person;
let exporterSteppedAt = 0;
/** The tenant migrator: exports can't be deleted by the app's role (spec 0038), only cleared by the sweep's owner. */
let tenantMigrator: TenantShardClient;
/** A step-up lasts 5 minutes: renewed only when the last is over 3 minutes old. */
async function exporterSession(): Promise<string> {
  if (Date.now() - exporterSteppedAt > 3 * 60_000) {
    await stepUp(exporterA);
    exporterSteppedAt = Date.now();
  }
  return exporterA.session;
}
let scanner: FileScanWorker;

// Spec 0042: the org routes' own Registrar (their step-ups don't spend the shared one's), and two faculties of A's for
// the sweep's own units, archived at the end so A's tree shows none of them. B's seeded school is the B marker.
let orgA: Person;
let orgSteppedAt = 0;
const org = { parentA: '', parentB: '', department: '', unitB: '', sci: '' };
async function orgSession(): Promise<string> {
  if (Date.now() - orgSteppedAt > 3 * 60_000) {
    await stepUp(orgA);
    orgSteppedAt = Date.now();
  }
  return orgA.session;
}
/** Spec 0043: an import's clean file of the person's own, as the scan would leave it. */
async function importFile(who: Person): Promise<string> {
  return (
    await db('A').fileObject.create({
      data: { tenantId: tenant.A, bucketKey: `sweep/import/${randomUUID()}`, originalName: 'units.csv', mime: 'text/csv', sizeBytes: 16n, state: 'CLEAN', cleanKey: `sweep/import/clean/${randomUUID()}`, sha256: new Uint8Array(randomBytes(32)), detectedType: 'text/csv', ownerType: 'import', uploadedById: who.id },
    })
  ).id;
}
/** Spec 0043: an import of the person's, mapped or not, its two rows read (a header and one unit). */
async function importAt(who: Person, state: 'MAPPING' | 'PREVIEW_READY'): Promise<string> {
  const fileId = await importFile(who);
  const preview = state === 'PREVIEW_READY';
  const job = await db('A').importJob.create({
    data: {
      tenantId: tenant.A,
      importer: 'org.units',
      fileId,
      fileSha256: new Uint8Array(randomBytes(32)),
      createdBy: who.id,
      state,
      expiresAt: new Date(Date.now() + 86_400_000),
      sheets: [{ index: 0, name: 'CSV', hidden: false, rows: 2, formulasWithoutValue: 0 }],
      ...(preview ? { mapping: { sheet: 0, headerRow: 1, layout: { kind: 'list', name: { column: 0 }, code: { column: 1 }, defaultTypeId: org.department } }, rows: 1, toCreate: 1, existing: 0, skipped: 0, errors: 0 } : {}),
    },
  });
  await db('A').importRow.createMany({
    data: [
      { tenantId: tenant.A, importId: job.id, sheet: 0, n: 1, cells: ['Name', 'Code'] },
      { tenantId: tenant.A, importId: job.id, sheet: 0, n: 2, cells: [`Sweep import ${run}`, ''], ...(preview ? { outcome: 'CREATE' as const, notes: { errors: [], warnings: [] } } : {}) },
    ],
  });
  return job.id;
}
async function orgUnit(opts: { parent?: string; type?: string; name?: string; code?: string } = {}): Promise<string> {
  const res = await send({
    method: 'POST',
    host: A,
    url: '/api/v1/org/units',
    cookie: await orgSession(),
    body: { parentId: opts.parent ?? org.parentA, typeId: opts.type ?? org.department, name: opts.name ?? `Sweep ${run} ${randomBytes(3).toString('hex')}`, ...(opts.code ? { code: opts.code } : {}) },
    headers: { 'idempotency-key': randomUUID() },
  });
  expectStatus(res, 201);
  return String(json(res).id);
}
const orgCode = () => `SW${randomBytes(4).toString('hex').toUpperCase()}`;
// Spec 0044: the staff routes' own people (their step-ups don't spend the shared ones'), two departments of the sweep's
// own (under its archived faculty), a marker staff member in each tenant, and a held email change.
let staffAdminA: Person;
let staffRegA: Person;
let staffSteppedAt = 0;
let staffRegSteppedAt = 0;
const stf = { dept: '', joint: '', surname: `Sweep${run}`, marker: '', markerB: `00ZSB${run}`, staffB: '', appointee: '', appointmentB: '', heldChange: '', hodOffice: '', lecturer: '', body: '', bodyB: '' };
async function staffSession(): Promise<string> {
  if (Date.now() - staffSteppedAt > 3 * 60_000) {
    await stepUp(staffAdminA);
    staffSteppedAt = Date.now();
  }
  return staffAdminA.session;
}
async function staffRegSession(): Promise<string> {
  if (Date.now() - staffRegSteppedAt > 3 * 60_000) {
    await stepUp(staffRegA);
    staffRegSteppedAt = Date.now();
  }
  return staffRegA.session;
}
const staffNo = () => `SW${run}${randomBytes(3).toString('hex').toUpperCase()}`;
/** A staff member of the sweep's own, with an email, in its department. */
async function sweepStaff(): Promise<{ id: string; userId: string; etag: string }> {
  const res = await send({
    method: 'POST',
    host: A,
    url: '/api/v1/staff',
    cookie: await staffSession(),
    body: { staffNumber: staffNo(), surname: stf.surname, firstName: 'Staff', primaryUnitId: stf.dept, email: `sw-${randomBytes(5).toString('hex')}@sweep.test` },
    headers: { 'idempotency-key': randomUUID() },
  });
  expectStatus(res, 201);
  const id = String(json(res).id);
  return { id, userId: (await db('A').staffProfile.findUniqueOrThrow({ where: { id }, select: { userId: true } })).userId, etag: String(res.headers.etag) };
}
/** A department head from today, in a fresh department of the sweep's own. */
async function sweepAppointment(opts: { staffId?: string; endsOn?: string } = {}): Promise<string> {
  const staffId = opts.staffId ?? (await sweepStaff()).id;
  const res = await send({
    method: 'POST',
    host: A,
    url: '/api/v1/appointments',
    cookie: await staffSession(),
    body: { officeId: stf.hodOffice, staffId, unitId: await orgUnit(), startsOn: lagosToday(new Date()), ...(opts.endsOn ? { endsOn: opts.endsOn } : {}), reason: 'Appointed' },
    headers: { 'idempotency-key': randomUUID() },
  });
  expectStatus(res, 201);
  return String(json(res).id);
}
/** Q10: an email change held for approval (the staff member bears authority, their account isn't activated). */
async function heldChange(): Promise<string> {
  const s = await sweepStaff();
  await sweepAppointment({ staffId: s.id });
  const res = await send({ method: 'POST', host: A, url: `/api/v1/staff/${s.id}/email`, cookie: await staffSession(), body: { email: `held-${randomBytes(5).toString('hex')}@sweep.test` } });
  expectStatus(res, 200);
  return String(json(res).heldChangeId);
}
/** A unit board of the sweep's own. */
async function sweepBody(): Promise<string> {
  const res = await send({
    method: 'POST',
    host: A,
    url: '/api/v1/governance-bodies',
    cookie: await staffSession(),
    body: { name: `Sweep board ${run} ${randomBytes(3).toString('hex')}`, kind: 'ACADEMIC', scope: 'UNIT' },
    headers: { 'idempotency-key': randomUUID() },
  });
  expectStatus(res, 201);
  return String(json(res).id);
}

// Spec 0047: the catalogue routes' own Registrar, a programme of B's with an accreditation record (B's markers), and, for
// every write, a programme of the sweep's own in a department of the sweep's own. Removed at the end, as the migrator.
let catRegA: Person;
let catSteppedAt = 0;
const cat = { bsc: '', utme: '', programme: '', record: '', programmeB: '', recordB: '', nameB: `00ZPB${run}`, name: `Sweep programme ${run}` };
async function catSession(): Promise<string> {
  if (Date.now() - catSteppedAt > 3 * 60_000) {
    await stepUp(catRegA);
    catSteppedAt = Date.now();
  }
  return catRegA.session;
}
const programmeBody = () => ({ name: `${cat.name} ${randomBytes(3).toString('hex')}`, qualificationId: cat.bsc, studyMode: 'FULL_TIME', ownerId: stf.dept, normalSemesters: 8 });
async function sweepProgramme(): Promise<string> {
  const res = await send({ method: 'POST', host: A, url: '/api/v1/programmes', cookie: await catSession(), body: programmeBody(), headers: { 'idempotency-key': randomUUID() } });
  expectStatus(res, 201);
  return String(json(res).id);
}
const recordBody = (programmeId: string) => ({ programmeId, regulator: 'nuc', decision: 'FULL', decidedOn: lagosToday(new Date()) });
async function sweepRecord(programmeId: string): Promise<string> {
  const res = await send({ method: 'POST', host: A, url: '/api/v1/accreditation', cookie: await catSession(), body: recordBody(programmeId), headers: { 'idempotency-key': randomUUID() } });
  expectStatus(res, 201);
  return String(json(res).id);
}
/** A write to a programme of the sweep's own, made fresh for every call. */
const programmeWrite = (method: Method, suffix: string, body: () => Promise<object> | object, after: object, ready?: (id: string) => Promise<unknown>): Decl => ({
  auth: 'session',
  classes: [],
  strictBody: true,
  skeleton: (cookie) => ({ method, host: A, url: `/api/v1/programmes/${randomUUID()}${suffix}`, ...(cookie ? { cookie } : {}), body: {}, headers: { 'if-match': '"v0"' } }),
  prepare: async () => {
    const id = await sweepProgramme();
    await ready?.(id);
    return {
      req: { method, host: A, url: `/api/v1/programmes/${id}${suffix}`, cookie: await catSession(), body: await body(), headers: { 'if-match': '"v0"' } },
      verify: (r) => {
        expectStatus(r, 200);
        expect(json(r)).toMatchObject({ id, ...after });
      },
    };
  },
});
/** A read of the sweep's marker programme. */
const programmeRead = (suffix: string, after: () => object, strictQuery = false): Decl => ({
  auth: 'session',
  classes: [],
  ...(strictQuery ? { strictQuery } : {}),
  skeleton: (cookie) => ({ method: 'GET', host: A, url: `/api/v1/programmes/${randomUUID()}${suffix}`, ...(cookie ? { cookie } : {}) }),
  prepare: () => ({
    req: { method: 'GET', host: A, url: `/api/v1/programmes/${cat.programme}${suffix}`, cookie: regA.session },
    verify: (r) => {
      expectStatus(r, 200);
      expect(json(r)).toMatchObject(after());
    },
  }),
});
// Its courses and equivalences: regA proposes and the catalogue's own Registrar decides, as two people must.
const crs = { course: '', equivalence: '', title: `Sweep course ${run}`, courseB: '', titleB: `00ZCB${run}`, equivalenceB: '' };
const courseCode = () => `Z${Array.from({ length: 5 }, () => String.fromCharCode(65 + randomInt(26))).join('')} ${String(randomInt(1000, 10_000))}`;
const courseBody = () => ({ code: courseCode(), title: crs.title, creditUnits: 3, ownerId: stf.dept });
const made = async (url: string, cookie: string, body: object): Promise<string> => {
  const res = await send({ method: 'POST', host: A, url, cookie, body, headers: { 'idempotency-key': randomUUID() } });
  expectStatus(res, 201);
  return String(json(res).id);
};
const sweepCourse = async () => made('/api/v1/courses', await catSession(), courseBody());
const equivalenceBody = async () => ({ passed: [await sweepCourse()], countsAs: [await sweepCourse()], oneWay: false, appliesFrom: '2025/2026', reason: 'Renumbered' });
const sweepEquivalence = async () => made('/api/v1/equivalences', regA.session, await equivalenceBody());
const approval = { body: 'Senate', decidedOn: '2026-01-15' };
const approved = async () => {
  const id = await sweepEquivalence();
  expectStatus(await send({ method: 'POST', host: A, url: `/api/v1/equivalences/${id}/approve`, cookie: await catSession(), body: approval, headers: { 'if-match': '"v0"' } }), 200);
  return id;
};
/** A write to a course or an equivalence of the sweep's own, made fresh for every call. */
const ownWrite = (method: Method, route: string, make: () => Promise<string>, as: () => Promise<string> | string, body: object | null, after: object, etag = '"v0"'): Decl => {
  const req = (id: string, cookie: string | undefined, b: object | null) => ({ method, host: A, url: `/api/v1/${route.replace(':id', id)}`, ...(cookie ? { cookie } : {}), ...(b ? { body: b } : {}), headers: { 'if-match': etag } });
  return {
    auth: 'session',
    classes: [],
    ...(body ? { strictBody: true } : {}),
    skeleton: (cookie) => req(randomUUID(), cookie, body ? {} : null),
    prepare: async () => {
      const id = await make();
      return {
        req: req(id, await as(), body),
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id, ...after });
        },
      };
    },
  };
};
// Spec 0050 PR B: A's payment connection, and the rows B has of its own.
/** These routes' own IT Admin, whose step-up is reused for three minutes: step-up has a per-user limit. */
let intA: Person;
let intSteppedAt = 0;
async function intSession(): Promise<string> {
  if (Date.now() - intSteppedAt > 180_000) {
    await stepUp(intA);
    intSteppedAt = Date.now();
  }
  return intA.session;
}
const INT = { publicA: `pk_test_aaaa${run}`, secretA: `sk_test_aaaa${run}`, publicB: `pk_test_bbbb${run}` };
const connectionBody = () => ({ publicValues: { publicKey: INT.publicA }, secrets: { secretKey: INT.secretA } });
const connectionTag = async () => `"v${String((await db('A').integrationConnection.findFirst({ where: { provider: 'paystack' } }))?.version ?? 0)}"`;
const connect = async (cookie: string) => send({ method: 'PUT', host: A, url: '/api/v1/integrations/paystack', cookie, body: connectionBody(), headers: { 'if-match': await connectionTag() } });
async function clearIntegrationsAtB(): Promise<void> {
  // By the tables' owner: the app can't delete a connection. test-poly has none of its own.
  const d = forTenant(tenantMigrator, tenant.B);
  await d.integrationSecret.deleteMany({});
  await d.integrationConnection.deleteMany({});
  await d.messagingIdentity.deleteMany({});
}
async function integrationsAtB(): Promise<void> {
  await clearIntegrationsAtB();
  const c = await db('B').integrationConnection.create({ data: { tenantId: tenant.B, provider: 'paystack', publicValues: { publicKey: INT.publicB }, updatedById: randomUUID() }, select: { id: true } });
  const valueEnc = await testFieldCrypto().encrypt(tenant.B, Buffer.from('b'), integrationSecretAad(tenant.B, c.id, 'secretKey'));
  await db('B').integrationSecret.create({ data: { tenantId: tenant.B, connectionId: c.id, field: 'secretKey', valueEnc, setById: randomUUID(), setAt: new Date() } });
  await db('B').messagingIdentity.create({ data: { tenantId: tenant.B, senderId: 'SWEEPB', senderStatus: 'REQUESTED', senderRequestedAt: new Date(), updatedById: randomUUID() } });
}
// Spec 0050 PR C: B's letterhead and its logo are markers that must never reach A.
const LH = { mottoB: `Letterhead B ${run}`, addressB: `B Road ${run}` };
/** A PNG's signature and header, then `mark`: enough for the API, which checks the header only. */
const sweepPng = (mark: string): Uint8Array<ArrayBuffer> => {
  const head = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head);
  head.writeUInt32BE(13, 8);
  head.write('IHDR', 12, 'ascii');
  head.writeUInt32BE(8, 16);
  head.writeUInt32BE(8, 20);
  return new Uint8Array(Buffer.concat([head, Buffer.from(mark)]));
};
async function publishedLetterhead(t: 'A' | 'B', motto: string, address: string): Promise<number> {
  const number = ((await db(t).letterheadVersion.aggregate({ _max: { number: true } }))._max.number ?? 0) + 1;
  const logo = sweepPng(motto);
  const by = randomUUID();
  await db(t).letterheadVersion.create({
    data: { tenantId: tenant[t], status: 'PUBLISHED', number, motto, address: [address], phones: [], registeredName: motto, logo, logoMime: 'image/png', logoSha256: createHash('sha256').update(logo).digest('hex'), template: 1, updatedById: by, publishedById: by, publishedAt: new Date() },
  });
  return number;
}
/** By the table's owner: the app can't delete a version. Only the sweep's own (test-poly is seeded and stays). */
const clearLetterheadAtB = () => forTenant(tenantMigrator, tenant.B).letterheadVersion.deleteMany({ where: { motto: { startsWith: 'Letterhead B ' } } });
const letterheadNow = async () => json(await send({ method: 'GET', host: A, url: '/api/v1/letterhead', cookie: regA.session })) as { fingerprint: string; version: number };
const brandingAtB = () => h.platform.tenantBranding.findUnique({ where: { tenantId: tenant.B }, select: { primaryColor: true, logoSha256: true } });
/** A write of A's own colour or logo: B's is as it was. */
const ownBranding = (method: 'PUT' | 'DELETE', part: string, body: object | undefined, after: object): Decl => {
  const req = (cookie?: string): Req => ({ method, host: A, url: `/api/v1/branding/${part}`, ...(cookie ? { cookie } : {}), ...(body ? { body } : {}) });
  return {
    auth: 'session',
    classes: ['self'],
    ...(body ? { strictBody: true } : {}),
    skeleton: req,
    prepare: async () => {
      const before = await brandingAtB();
      return {
        req: req(await intSession()),
        verify: async (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject(after);
          expect(await brandingAtB()).toEqual(before);
        },
      };
    },
  };
};
const ownRead = (url: () => string, skeleton: string, after: () => object, strictQuery = false): Decl => ({
  auth: 'session',
  classes: [],
  ...(strictQuery ? { strictQuery } : {}),
  skeleton: (cookie) => ({ method: 'GET', host: A, url: skeleton.replace(':id', randomUUID()), ...(cookie ? { cookie } : {}) }),
  prepare: () => ({
    req: { method: 'GET', host: A, url: url(), cookie: regA.session },
    verify: (r) => {
      expectStatus(r, 200);
      expect(json(r)).toMatchObject(after());
    },
  }),
});
const ownList = (route: string, url: () => string, expected: () => string, elsewhere: () => string[]): Decl => ({
  auth: 'session',
  classes: ['collection'],
  strictQuery: true,
  skeleton: (cookie) => ({ method: 'GET', host: A, url: route, ...(cookie ? { cookie } : {}) }),
  prepare: () => ({
    req: { method: 'GET', host: A, url: url(), cookie: regA.session },
    verify: (r) => {
      expectStatus(r, 200);
      expect(checkCollection(`GET ${route}`, json(r), [expected()], [...bMarkers(), ...elsewhere()])).toEqual([]);
    },
  }),
});
const ownCreate = (url: string, as: () => Promise<string> | string, body: () => Promise<object> | object, skeletonBody: object, after: object): Decl => ({
  auth: 'session',
  classes: ['self'],
  strictBody: true,
  skeleton: (cookie) => ({ method: 'POST', host: A, url, ...(cookie ? { cookie } : {}), body: skeletonBody, headers: { 'idempotency-key': randomUUID() } }),
  prepare: async () => ({
    req: { method: 'POST', host: A, url, cookie: await as(), body: await body(), headers: { 'idempotency-key': randomUUID() } },
    verify: (r) => {
      expectStatus(r, 201);
      expect(json(r)).toMatchObject(after);
    },
  }),
});
// Spec 0049: the calendar (Core). The sweep's own Registrar sets it. Each write makes the sessions and windows it consumes,
// each session in a year of its own (sessions never overlap) far in the future, so every window there is upcoming. One
// session spans today, for closing an open window.
let calA: Person;
const cal = { session: '', window: '', now: '', rollover: '', year: 2300 + randomInt(0, 300), n: 0 };
const calSessionBody = () => {
  const y = ++cal.year;
  return { name: `${String(y)}/${String(y + 1)}`, startDay: `${String(y)}-09-01`, endDay: `${String(y + 1)}-08-31` };
};
const calSession = async () => {
  const b = calSessionBody();
  return { id: await made('/api/v1/calendar/sessions', calA.session, b), year: Number(b.name.slice(0, 4)) };
};
const calSemester = (s: { id: string; year: number }, number: 1 | 2 = 1) =>
  made(`/api/v1/calendar/sessions/${s.id}/periods`, calA.session, {
    typeKey: 'semester',
    number,
    name: number === 1 ? 'First Semester' : 'Second Semester',
    ...(number === 1 ? { startDay: `${String(s.year)}-09-01`, endDay: `${String(s.year + 1)}-01-31` } : { startDay: `${String(s.year + 1)}-02-01`, endDay: `${String(s.year + 1)}-07-31` }),
  });
const calWindow = (s: { id: string; year: number }) => made(`/api/v1/calendar/sessions/${s.id}/windows`, calA.session, { typeKey: 'clearance', opensOn: `${String(s.year)}-10-01`, closesOn: `${String(s.year)}-10-20` });
const calSchedule = async (id: string, version = 0) =>
  expectStatus(await send({ method: 'POST', host: A, url: `/api/v1/calendar/sessions/${id}/schedule`, cookie: calA.session, headers: { 'if-match': `"v${String(version)}"` } }), 200);
/** A scheduled session with its first semester, activated (the session active before is completed). */
const calActive = async () => {
  const s = await calSession();
  await calSemester(s);
  await calSchedule(s.id);
  expectStatus(await send({ method: 'POST', host: A, url: `/api/v1/calendar/sessions/${s.id}/activate`, cookie: await calStepUp(), headers: { 'if-match': '"v1"' } }), 200);
  return s;
};
/** One step-up reused while it's fresh: the step-up route is rate-limited, and the calendar's fixtures activate often. */
let calSteppedAt = 0;
const calStepUp = async (): Promise<string> => {
  if (Date.now() - calSteppedAt > 120_000) {
    await stepUp(calA);
    calSteppedAt = Date.now();
  }
  return calA.session;
};
const lagosDayNow = (n: number) => lagosToday(new Date(Date.now() + n * 86_400_000));
/** A custom calendar write: `make` sets up what it consumes, `req` builds the request, `after` is what it answers with. */
const calWrite = (
  method: Method,
  skeleton: (id: string) => string,
  make: () => Promise<{ url: string; headers?: Record<string, string>; body?: object; stepUp?: true }>,
  status: number,
  after: object,
  skeletonBody?: object,
): Decl => ({
  auth: 'session',
  classes: [],
  ...(skeletonBody ? { strictBody: true } : {}),
  skeleton: (cookie) => ({ method, host: A, url: skeleton(randomUUID()), ...(cookie ? { cookie } : {}), ...(skeletonBody ? { body: skeletonBody } : {}), headers: { 'if-match': '"v0"', 'idempotency-key': randomUUID() } }),
  prepare: async () => {
    const m = await make();
    return {
      req: { method, host: A, url: m.url, cookie: m.stepUp ? await calStepUp() : calA.session, ...(m.body ? { body: m.body } : {}), headers: { ...(m.headers ?? {}) } },
      verify: (r) => {
        expectStatus(r, status);
        if (status !== 204) expect(json(r)).toMatchObject(after);
      },
    };
  },
});
// Spec 0049 PR B: the rollover. An institution has one open run, so each write first ends any left open, as the tables'
// owner may (a run that's running fails: no worker runs here). Each dry run moves to a session of the sweep's own, a draft
// later than any active one.
const OPEN_RUNS = ['CONFIRMED', 'RUNNING', 'AWAITING_ACTIVATION', 'PARTIAL'] as const;
const rollClear = async () => {
  for (const r of await db('A').rolloverRun.findMany({ where: { status: { in: [...OPEN_RUNS] } }, select: { id: true, status: true } }))
    await db('A').rolloverRun.update({ where: { id: r.id }, data: r.status === 'RUNNING' ? { status: 'FAILED', failure: 'calendar.rollover.operation_failed', endedAt: new Date() } : { status: 'CANCELLED', failure: null, endedAt: new Date() } });
};
const rollTarget = async () => {
  await rollClear();
  const s = await calSession();
  return { ...s, name: `${String(s.year)}/${String(s.year + 1)}` };
};
const rollDryRun = async (targetName?: string) => {
  const name = targetName ?? (await rollTarget()).name;
  const r = await send({ method: 'POST', host: A, url: '/api/v1/calendar/rollover', cookie: calA.session, body: { targetName: name }, headers: { 'idempotency-key': randomUUID() } });
  expectStatus(r, 201);
  return json(r) as { id: string; planDigest: string; version: number };
};
// Spec 0048: curricula, Academics'. An HOD of the sweep's own department prepares them; the marker version is published
// (by the tables' owner, as PR B's publishing will) so the Registrar, who only reads published ones, sees it. B's marker is
// written directly: B has no Academics.
let curA: Person;
const cur = { programme: '', published: '', versionB: '', labelB: `Z${run}` };
const sweepCurriculum = async () => made('/api/v1/curricula', curA.session, { programmeId: cur.programme, cohort: '2025/2026' });
const curriculumBody = () => ({ programmeId: cur.programme, cohort: '2025/2026' });
const EMPTY_CONTENTS = { entries: [], groups: [], rules: [], requirements: [] };
// Spec 0048 PR B: an HOD appointed in a department of the sweep's own decides the first stage there; a programme it owns is
// where the review routes act. Each cohort is the sweep's own, so publishing never meets another version's.
const review = { dept: '', programme: '', holder: null as Person | null };
let cohortYear = 2200 + randomInt(0, 400);
const nextCohort = () => {
  cohortYear += 1;
  return `${String(cohortYear)}/${String(cohortYear + 1)}`;
};
/** A version of the review programme with one course in it, at v1, ready to submit. */
async function readyCurriculum(): Promise<string> {
  const id = await made('/api/v1/curricula', curA.session, { programmeId: review.programme, cohort: nextCohort() });
  const res = await send({
    method: 'PUT',
    host: A,
    url: `/api/v1/curricula/${id}/contents`,
    cookie: curA.session,
    body: { ...EMPTY_CONTENTS, entries: [{ courseId: crs.course, level: 1, period: { semester: 1 }, kind: 'COMPULSORY', group: null }] },
    headers: { 'if-match': '"v0"' },
  });
  expectStatus(res, 200);
  return id;
}
/** One submitted by the sweep's HOD, at v2, waiting at the department head's stage. */
async function submittedCurriculum(): Promise<string> {
  const id = await readyCurriculum();
  expectStatus(await send({ method: 'POST', host: A, url: `/api/v1/curricula/${id}/submit`, cookie: curA.session, headers: { 'if-match': '"v1"' } }), 200);
  return id;
}
/** One approved by its chain (moved along by the tables' owner, as the review tests do through the API), at v1. */
async function approvedCurriculum(): Promise<string> {
  const id = await readyCurriculum();
  const owner = forTenant(tenantMigrator, tenant.A);
  await owner.curriculumVersion.update({ where: { id }, data: { status: 'IN_REVIEW', submittedAt: new Date() }, select: { id: true } });
  await owner.curriculumVersion.update({ where: { id }, data: { status: 'APPROVED' }, select: { id: true } });
  return id;
}
let holderSteppedAt = 0;
/** The HOD's session, its step-up renewed only when it's older than three minutes (as catSession: the limiter counts them). */
const holderSession = async () => {
  if (!review.holder) throw new Error('the review holder is set up in beforeAll');
  if (Date.now() - holderSteppedAt > 3 * 60_000) {
    await stepUp(review.holder);
    holderSteppedAt = Date.now();
  }
  return review.holder.session;
};


/** One entry of an academic list, the sweep's own, archived (or not offered) from the start. */
const listWrite = (list: string, body: (key: string) => object): Decl => ({
  auth: 'session',
  classes: ['keyed'],
  strictBody: true,
  skeleton: (cookie) => ({ method: 'PUT', host: A, url: `/api/v1/catalogue/settings/${list}/sweep_skeleton`, ...(cookie ? { cookie } : {}), body: body('sweep_skeleton'), headers: { 'if-match': '"v0"' } }),
  prepare: async () => {
    const key = `sweep_${run.toLowerCase()}_${randomBytes(3).toString('hex')}`;
    return {
      req: { method: 'PUT', host: A, url: `/api/v1/catalogue/settings/${list}/${key}`, cookie: await catSession(), body: body(key), headers: { 'if-match': '"v0"' } },
      verify: (r) => {
        expectStatus(r, 200);
        expect(json(r)).toMatchObject({ key, version: 1 });
      },
    };
  },
});
const sweepQualification = (key: string) => ({ abbreviation: key.slice(-18), name: `Sweep ${key}`, family: 'bachelor', award: 'degree', levels: ['Sweep 1'], regulators: ['nuc'], offered: false });
const sweepEntry = (key: string) => ({ name: `Sweep ${key}`, status: 'ARCHIVED' });

/** Upload through the real flow (slot → presigned POST → complete) and scan it; returns the id. */
async function uploadFile(p: Person, name: string, opts: { complete?: boolean; scan?: boolean } = {}): Promise<string> {
  const bytes = pdfBytes(name);
  const res = await send({ method: 'POST', host: p.host, url: '/api/v1/files/uploads', cookie: p.session, body: { name, mime: 'application/pdf', sizeBytes: bytes.length } });
  expectStatus(res, 201);
  const slot = json(res) as { file: { id: string }; upload: { url: string; fields: Record<string, string> } };
  const form = new FormData();
  for (const [k, v] of Object.entries(slot.upload.fields)) form.append(k, v);
  form.append('file', new Blob([bytes], { type: 'application/pdf' }), 'upload');
  expect((await fetch(slot.upload.url, { method: 'POST', body: form })).status).toBe(204);
  if (opts.complete === false) return slot.file.id;
  expectStatus(await send({ method: 'POST', host: p.host, url: `/api/v1/files/${slot.file.id}/complete`, cookie: p.session }), 200);
  if (opts.scan !== false) {
    const ref = { id: tenant[p.t], shardId };
    for (let i = 0; i < 3; i++) {
      await scanner.scanTenant(ref);
      if ((await db(p.t).fileObject.findUniqueOrThrow({ where: { id: slot.file.id } })).state === 'CLEAN') break;
    }
  }
  return slot.file.id;
}
const fileState = async (t: 'A' | 'B', id: string) =>
  JSON.stringify(await db(t).fileObject.findUniqueOrThrow({ where: { id }, select: { state: true, reservedBytes: true, cleanKey: true, deletedAt: true } }), (_k, v: unknown) =>
    typeof v === 'bigint' ? v.toString() : v,
  );

// ---------------------------------------------------------------------------------------------------
// Route declarations: authentication kind, isolation classes, and the exact legitimate fixture (RS0)
// ---------------------------------------------------------------------------------------------------
interface Prepared {
  req: Req;
  /** Exact status, business fields and persisted effects of the legitimate operation. */
  verify: (res: InjectResult) => void | Promise<void>;
}
interface Decl {
  auth: AuthKind;
  classes: IsolationClass[];
  /** Synthetic negative control (RS8): never in production. */
  control?: boolean;
  /** A request that would succeed if the credential were valid (RS2 probes). */
  skeleton?: (cookie?: string) => Req;
  /** RS0: a fresh, fully-equipped legitimate request for tenant A. */
  prepare?: () => Prepared | Promise<Prepared>;
  /** The route parses a strict JSON body: an unknown `tenantId` field is the documented 400. */
  strictBody?: boolean;
  /**
   * Spec 0021: the route parses a strict query: an unknown `tenantId` parameter is the documented 400 (refused, not
   * ignored). Must match the contract: set exactly where the OpenAPI document has query parameters (checked below).
   */
  strictQuery?: boolean;
  /**
   * Spec 0048 (ADR-020): an Academics route. B has no Academics, and a product that's off answers 404 before any credential
   * is read (ProductGuard runs ahead of AccessGuard), so on B's host the RS2 probe is 404, not 401.
   */
  academics?: true;
}

const expectStatus = (res: InjectResult, status: number) => {
  if (res.statusCode !== status) throw new Error(`expected ${String(status)}, got ${String(res.statusCode)}: ${res.body.slice(0, 300)}`);
};

const DECLS: Record<RouteKey, Decl> = {
  'GET /health/live': { auth: 'none', classes: [], prepare: () => ({ req: { method: 'GET', host: A, url: '/health/live' }, verify: (r) => { expectStatus(r, 200); expect(json(r)).toEqual({ status: 'ok' }); } }) },
  'GET /health/ready': { auth: 'none', classes: [], prepare: () => ({ req: { method: 'GET', host: A, url: '/health/ready' }, verify: (r) => { expectStatus(r, 200); expect(json(r)).toEqual({ status: 'ready' }); } }) },

  'GET /api/v1/tenant/public-profile': {
    auth: 'public',
    classes: ['collection'],
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/tenant/public-profile' },
      verify: (r) => {
        expectStatus(r, 200);
        expect(json(r)).toMatchObject({ slug: sweepA.slug });
      },
    }),
  },
  // Spec 0033 Q11: the seeded institutions have no logo; serving one is covered by tenant-logo.int.spec.ts.
  'GET /api/v1/tenant/logo': {
    auth: 'public',
    classes: [],
    strictQuery: true,
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/tenant/logo' },
      verify: (r) => {
        expectStatus(r, 404);
        expect(json(r)).toMatchObject({ code: 'resource.not_found' });
      },
    }),
  },

  // Spec 0037 Q10: this host's notices only (B's is a marker that must never appear).
  'GET /api/v1/tenant/notices': {
    auth: 'public',
    classes: ['collection'],
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/tenant/notices' },
      verify: (r) => {
        expectStatus(r, 200);
        const ids = (json(r).data as { id: string }[]).map((n) => n.id);
        expect(ids).not.toContain(noticeB);
      },
    }),
  },
  // Spec 0037 Q14: this host's incidents only (none seeded; covered end to end by incidents.int.spec.ts).
  'GET /api/v1/tenant/incidents': {
    auth: 'public',
    classes: ['collection'],
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/tenant/incidents' },
      verify: (r) => {
        expectStatus(r, 200);
        expect(Array.isArray(json(r).data)).toBe(true);
      },
    }),
  },
  'GET /api/v1/notices': {
    auth: 'session',
    classes: ['collection'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/notices', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/notices', cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect((json(r).data as { id: string }[]).map((n) => n.id)).not.toContain(noticeB);
      },
    }),
  },
  'POST /api/v1/notices/:id/dismiss': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/notices/${randomUUID()}/dismiss`, ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const id = await publishNotice(tenant.A);
      return {
        req: { method: 'POST', host: A, url: `/api/v1/notices/${id}/dismiss`, cookie: regA.session },
        verify: async (r) => {
          expectStatus(r, 204);
          expect(await db('A').noticeDismissal.count({ where: { noticeId: id, userId: regA.id } })).toBe(1);
        },
      };
    },
  },

  'POST /api/v1/auth/login': {
    auth: 'public',
    classes: ['public-auth'],
    strictBody: true,
    prepare: async () => {
      const u = await user('A', 'STUDENT');
      const before = await db('A').session.count({ where: { userId: u.id } });
      return {
        req: { method: 'POST', host: A, url: '/api/v1/auth/login', body: { username: u.username, password: PASSWORD } },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ user: { id: u.id, username: u.username } });
          expect(sessionOf(r)).toBeDefined();
          expect(await db('A').session.count({ where: { userId: u.id } })).toBe(before + 1);
        },
      };
    },
  },

  'POST /api/v1/auth/activation/request': {
    auth: 'public',
    classes: ['public-auth'],
    strictBody: true,
    prepare: async () => {
      const u = await user('A', 'STUDENT', { status: 'PENDING_ACTIVATION' });
      const before = h.mailsTo(u.email).length;
      return {
        req: { method: 'POST', host: A, url: '/api/v1/auth/activation/request', body: { username: u.username } },
        verify: async (r) => {
          expectStatus(r, 202);
          await h.waitForMail(u.email, /activation code/, before);
        },
      };
    },
  },

  'POST /api/v1/auth/activation/confirm': {
    auth: 'public',
    classes: ['public-auth'],
    strictBody: true,
    prepare: async () => {
      const u = await user('A', 'STUDENT', { status: 'PENDING_ACTIVATION' });
      expectStatus(await send({ method: 'POST', host: A, url: '/api/v1/auth/activation/request', body: { username: u.username } }), 202);
      const code = codeIn(await h.waitForMail(u.email, /activation code/, 0));
      return {
        req: { method: 'POST', host: A, url: '/api/v1/auth/activation/confirm', body: { username: u.username, code, password: pw('Act') } },
        verify: async (r) => {
          expectStatus(r, 204);
          expect((await db('A').userAccount.findUniqueOrThrow({ where: { id: u.id } })).status).toBe('ACTIVE');
        },
      };
    },
  },

  'POST /api/v1/auth/password-reset/request': {
    auth: 'public',
    classes: ['public-auth'],
    strictBody: true,
    prepare: async () => {
      const u = await user('A', 'STUDENT');
      const before = h.mailsTo(u.email).length;
      return {
        req: { method: 'POST', host: A, url: '/api/v1/auth/password-reset/request', body: { username: u.username } },
        verify: async (r) => {
          expectStatus(r, 202);
          await h.waitForMail(u.email, /password reset code/, before);
        },
      };
    },
  },

  'POST /api/v1/auth/password-reset/confirm': {
    auth: 'public',
    classes: ['public-auth'],
    strictBody: true,
    prepare: async () => {
      const u = await user('A', 'STUDENT');
      expectStatus(await send({ method: 'POST', host: A, url: '/api/v1/auth/password-reset/request', body: { username: u.username } }), 202);
      const code = codeIn(await h.waitForMail(u.email, /password reset code/, 0));
      const hashBefore = (await db('A').userAccount.findUniqueOrThrow({ where: { id: u.id } })).passwordHash;
      return {
        req: { method: 'POST', host: A, url: '/api/v1/auth/password-reset/confirm', body: { username: u.username, code, password: pw('Reset') } },
        verify: async (r) => {
          expectStatus(r, 204);
          expect((await db('A').userAccount.findUniqueOrThrow({ where: { id: u.id } })).passwordHash).not.toEqual(hashBefore);
        },
      };
    },
  },

  'POST /api/v1/auth/mfa/verify': {
    auth: 'mfa-challenge',
    classes: ['public-auth', 'self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/auth/mfa/verify', ...(cookie ? { cookie } : {}), body: { code: '000000' } }),
    prepare: async () => {
      const u = await user('A', 'STUDENT');
      const secret = await enrolTestTotp(h.shard, tenant.A, u.id);
      const login = await send({ method: 'POST', host: A, url: '/api/v1/auth/login', body: { username: u.username, password: PASSWORD } });
      expectStatus(login, 200);
      return {
        req: { method: 'POST', host: A, url: '/api/v1/auth/mfa/verify', cookie: challengeOf(login)!, body: { code: totpCode(secret) } },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ user: { id: u.id } });
          expect(await db('A').session.count({ where: { userId: u.id, mfaAt: { not: null } } })).toBe(1);
        },
      };
    },
  },

  'POST /api/v1/auth/step-up': {
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/auth/step-up', ...(cookie ? { cookie } : {}), body: { password: PASSWORD, code: '000000' } }),
    prepare: async () => {
      const p = await mfaPerson('A', 'STUDENT');
      return {
        req: { method: 'POST', host: A, url: '/api/v1/auth/step-up', cookie: p.session, body: { password: PASSWORD, code: totpCode(p.secret!) } },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(json(r)).toEqual({ stepUp: true });
          expect(await db('A').session.count({ where: { userId: p.id, stepUpAt: { not: null }, revokedAt: null } })).toBe(1);
        },
      };
    },
  },

  'POST /api/v1/auth/logout': {
    auth: 'restricted-session',
    classes: ['self'],
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/auth/logout', ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const u = await user('A', 'STUDENT');
      const session = await signIn(A, u.username, PASSWORD);
      return {
        req: { method: 'POST', host: A, url: '/api/v1/auth/logout', cookie: session },
        verify: async (r) => {
          expectStatus(r, 204);
          expect(await db('A').session.count({ where: { userId: u.id, revokedAt: null } })).toBe(0);
        },
      };
    },
  },

  'GET /api/v1/auth/me': {
    auth: 'restricted-session',
    classes: ['self'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/auth/me', ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const u = await user('A', 'STUDENT');
      const session = await signIn(A, u.username, PASSWORD);
      return {
        req: { method: 'GET', host: A, url: '/api/v1/auth/me', cookie: session },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id: u.id, username: u.username, restricted: false });
        },
      };
    },
  },

  'POST /api/v1/auth/mfa/totp/enrol': {
    auth: 'restricted-session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/auth/mfa/totp/enrol', ...(cookie ? { cookie } : {}), body: { password: PASSWORD } }),
    prepare: async () => {
      const u = await user('A', 'STUDENT');
      const session = await signIn(A, u.username, PASSWORD);
      return {
        req: { method: 'POST', host: A, url: '/api/v1/auth/mfa/totp/enrol', cookie: session, body: { password: PASSWORD } },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(String(json(r).otpauthUri)).toMatch(/^otpauth:\/\/totp\//);
          expect(await db('A').mfaFactor.count({ where: { userId: u.id, confirmedAt: null } })).toBe(1);
        },
      };
    },
  },

  'POST /api/v1/auth/mfa/totp/confirm': {
    auth: 'restricted-session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/auth/mfa/totp/confirm', ...(cookie ? { cookie } : {}), body: { code: '000000' } }),
    prepare: async () => {
      const u = await user('A', 'STUDENT');
      const session = await signIn(A, u.username, PASSWORD);
      const begin = await send({ method: 'POST', host: A, url: '/api/v1/auth/mfa/totp/enrol', cookie: session, body: { password: PASSWORD } });
      expectStatus(begin, 200);
      const secret = base32Decode(String(json(begin).secret));
      return {
        req: { method: 'POST', host: A, url: '/api/v1/auth/mfa/totp/confirm', cookie: session, body: { code: totpCode(secret) } },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(json(r).recoveryCodes).toHaveLength(10);
          expect(await db('A').mfaFactor.count({ where: { userId: u.id, confirmedAt: { not: null } } })).toBe(1);
        },
      };
    },
  },

  'POST /api/v1/auth/mfa/totp/disable': {
    auth: 'session',
    classes: ['self'],
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/auth/mfa/totp/disable', ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const p = await mfaPerson('A', 'STUDENT');
      await stepUp(p);
      return {
        req: { method: 'POST', host: A, url: '/api/v1/auth/mfa/totp/disable', cookie: p.session },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(json(r)).toEqual({ mfa: false });
          expect(await db('A').mfaFactor.count({ where: { userId: p.id } })).toBe(0);
        },
      };
    },
  },

  'POST /api/v1/auth/mfa/recovery-codes/regenerate': {
    auth: 'session',
    classes: ['self'],
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/auth/mfa/recovery-codes/regenerate', ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const p = await mfaPerson('A', 'STUDENT');
      await stepUp(p);
      return {
        req: { method: 'POST', host: A, url: '/api/v1/auth/mfa/recovery-codes/regenerate', cookie: p.session },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(json(r).recoveryCodes).toHaveLength(10);
          expect(await db('A').recoveryCode.count({ where: { userId: p.id, usedAt: null } })).toBe(10);
        },
      };
    },
  },

  // Spec 0032: changing an address.
  'GET /api/v1/auth/email': {
    auth: 'session',
    classes: ['self'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/auth/email', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/auth/email', cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect(json(r)).toEqual({ address: regA.email, pending: null });
      },
    }),
  },

  'POST /api/v1/auth/email': {
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/auth/email', ...(cookie ? { cookie } : {}), body: { email: 'x@sweep.test' } }),
    prepare: async () => {
      const p = await mfaPerson('A', 'STUDENT');
      await stepUp(p);
      const to = `new-${randomBytes(4).toString('hex')}@sweep.test`;
      return {
        req: { method: 'POST', host: A, url: '/api/v1/auth/email', cookie: p.session, body: { email: to } },
        verify: async (r) => {
          expectStatus(r, 202);
          await h.waitForMail(to, /confirm your new address/, 0);
        },
      };
    },
  },

  'POST /api/v1/auth/email/confirm': {
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/auth/email/confirm', ...(cookie ? { cookie } : {}), body: { code: '000000' } }),
    prepare: async () => {
      const p = await mfaPerson('A', 'STUDENT');
      await stepUp(p);
      const to = `new-${randomBytes(4).toString('hex')}@sweep.test`;
      expectStatus(await send({ method: 'POST', host: A, url: '/api/v1/auth/email', cookie: p.session, body: { email: to } }), 202);
      const code = codeIn(await h.waitForMail(to, /confirm your new address/, 0));
      return {
        req: { method: 'POST', host: A, url: '/api/v1/auth/email/confirm', cookie: p.session, body: { code } },
        verify: async (r) => {
          expectStatus(r, 204);
          expect((await db('A').userAccount.findUniqueOrThrow({ where: { id: p.id } })).email).toBe(to);
        },
      };
    },
  },

  'POST /api/v1/auth/contact-change/confirm': {
    auth: 'public',
    classes: ['public-auth'],
    strictBody: true,
    prepare: async () => {
      const u = await user('A', 'STUDENT');
      const admin = await mfaPerson('A', 'INSTITUTION_ADMIN'); // its own: step-up has a per-user limit
      await stepUp(admin);
      const to = `fix-${randomBytes(4).toString('hex')}@sweep.test`;
      expectStatus(await send({ method: 'POST', host: A, url: `/api/v1/users/${u.id}/email`, cookie: admin.session, body: { email: to, oldAddressWrong: true } }), 202);
      const code = codeIn(await h.waitForMail(to, /being corrected|confirm your new address/, 0));
      return {
        req: { method: 'POST', host: A, url: '/api/v1/auth/contact-change/confirm', body: { username: u.username, code, password: PASSWORD } },
        verify: async (r) => {
          expectStatus(r, 204);
          expect((await db('A').userAccount.findUniqueOrThrow({ where: { id: u.id } })).email).toBe(to);
        },
      };
    },
  },

  'POST /api/v1/auth/contact-change/undo': {
    auth: 'public',
    classes: ['public-auth'],
    strictBody: true,
    prepare: async () => {
      const p = await mfaPerson('A', 'STUDENT');
      await stepUp(p);
      const to = `new-${randomBytes(4).toString('hex')}@sweep.test`;
      expectStatus(await send({ method: 'POST', host: A, url: '/api/v1/auth/email', cookie: p.session, body: { email: to } }), 202);
      const code = codeIn(await h.waitForMail(to, /confirm your new address/, 0));
      expectStatus(await send({ method: 'POST', host: A, url: '/api/v1/auth/email/confirm', cookie: p.session, body: { code } }), 204);
      const told = await h.waitForMail(p.email, /your address was changed/, 0);
      const undo = /undo code is ([A-Z2-7-]+)/.exec(told.text)?.[1] ?? '';
      return {
        req: { method: 'POST', host: A, url: '/api/v1/auth/contact-change/undo', body: { username: p.username, code: undo } },
        verify: async (r) => {
          expectStatus(r, 204);
          expect((await db('A').userAccount.findUniqueOrThrow({ where: { id: p.id } })).email).toBe(p.email);
        },
      };
    },
  },

  // Not the files' `resource` class: an administrator rightly reaches another user here. B's id is checked below.
  'POST /api/v1/users/:id/email': {
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/users/${randomUUID()}/email`, ...(cookie ? { cookie } : {}), body: { email: 'x@sweep.test', oldAddressWrong: false } }),
    prepare: async () => {
      const u = await user('A', 'STUDENT');
      const admin = await mfaPerson('A', 'INSTITUTION_ADMIN'); // its own: step-up has a per-user limit
      await stepUp(admin);
      const to = `fix-${randomBytes(4).toString('hex')}@sweep.test`;
      return {
        req: { method: 'POST', host: A, url: `/api/v1/users/${u.id}/email`, cookie: admin.session, body: { email: to, oldAddressWrong: false } },
        verify: async (r) => {
          expectStatus(r, 202);
          await h.waitForMail(to, /being corrected|confirm your new address/, 0);
        },
      };
    },
  },

  'GET /api/v1/users': {
    auth: 'session',
    classes: ['collection'],
    strictQuery: true,
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/users', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/users', cookie: adminA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect(checkCollection('GET /api/v1/users', json(r), [marker.userA], bMarkers())).toEqual([]);
      },
    }),
  },

  'GET /api/v1/products': {
    auth: 'session',
    classes: ['self', 'collection'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/products', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/products', cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        // A has Academics on and Admissions off; B the reverse (set for this sweep).
        expect(json(r)).toEqual({ data: ['academics', 'core'] });
      },
    }),
  },

  'GET /api/v1/admin/products': {
    auth: 'session',
    classes: ['collection'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/admin/products', ...(cookie ? { cookie } : {}) }),
    prepare: async () => ({
      req: { method: 'GET', host: A, url: '/api/v1/admin/products', cookie: await stepUp(adminA) },
      verify: (r) => {
        expectStatus(r, 200);
        const rows = json(r).data as { product: string; enabled: boolean }[];
        // B's opposite states must not show through: A sees its own Academics on, Admissions off.
        expect(rows.find((x) => x.product === 'academics')).toMatchObject({ enabled: true });
        expect(rows.find((x) => x.product === 'admissions')).toMatchObject({ enabled: false });
      },
    }),
  },

  // Spec 0038 Q7, Q8: the institution's export. IT Admins only, stepped up; the tenant is the Host's.
  'POST /api/v1/exports': {
    auth: 'session',
    classes: ['self'],
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/exports', ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      // One at a time, one a day: each fixture starts from none (the migrator's client, as the sweep's own).
      await forTenant(tenantMigrator, tenant.A).dataExport.deleteMany({ where: { OR: [{ state: { in: ['REQUESTED', 'BUILDING'] } }, { requestedAt: { gt: new Date(Date.now() - 2 * 86_400_000) } }] } });
      const cookie = await exporterSession();
      return {
        req: { method: 'POST', host: A, url: '/api/v1/exports', cookie },
        verify: async (r) => {
          expectStatus(r, 201);
          const body = json(r) as { export: { id: string; state: string }; passphrase: string };
          sweepExports.add(body.export.id);
          expect(body.export.state).toBe('REQUESTED');
          expect(body.passphrase).toMatch(/^[0-9A-Z]{5}(-[0-9A-Z]{5}){5}$/);
          expect(await db('A').dataExport.findUniqueOrThrow({ where: { id: body.export.id } })).toMatchObject({ tenantId: tenant.A, requestedBy: exporterA.id, state: 'REQUESTED' });
        },
      };
    },
  },

  'GET /api/v1/exports': {
    auth: 'session',
    classes: ['collection'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/exports', ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const own = await readyExport('A');
      const cookie = await exporterSession();
      return {
        req: { method: 'GET', host: A, url: '/api/v1/exports', cookie },
        verify: (r) => {
          expectStatus(r, 200);
          const ids = (json(r) as { data: { id: string }[] }).data.map((e) => e.id);
          expect(ids).toContain(own.id);
          expect(ids).not.toContain(exportB);
          expect(checkCollection('GET /api/v1/exports', json(r), [own.id], bMarkers())).toEqual([]);
        },
      };
    },
  },

  'GET /api/v1/exports/:id/content': {
    auth: 'session',
    classes: ['keyed'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: `/api/v1/exports/${randomUUID()}/content`, ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const own = await readyExport('A');
      const cookie = await exporterSession();
      return {
        req: { method: 'GET', host: A, url: `/api/v1/exports/${own.id}/content`, cookie },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(r.headers['content-type']).toBe('application/zip');
          expect(r.rawPayload.equals(own.bytes)).toBe(true);
          expect(await db('A').auditEvent.count({ where: { entityType: 'data_export', entityId: own.id, action: 'data.export.downloaded' } })).toBeGreaterThanOrEqual(1);
        },
      };
    },
  },

  'PUT /api/v1/admin/products/:product': {
    auth: 'session',
    classes: ['keyed'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'PUT', host: A, url: '/api/v1/admin/products/bursary', ...(cookie ? { cookie } : {}), body: { enabled: true } }),
    prepare: async () => {
      const cookie = await stepUp(adminA);
      const before = await h.platform.tenantProduct.findUniqueOrThrow({ where: { tenantId_product: { tenantId: tenant.A, product: 'bursary' } } });
      return {
        req: { method: 'PUT', host: A, url: '/api/v1/admin/products/bursary', cookie, body: { enabled: !before.enabled } },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ product: 'bursary', enabled: !before.enabled });
          const after = await h.platform.tenantProduct.findUniqueOrThrow({ where: { tenantId_product: { tenantId: tenant.A, product: 'bursary' } } });
          expect(after.enabled).toBe(!before.enabled);
          // Restore through the API (keeps the app's product cache honest).
          expectStatus(await send({ method: 'PUT', host: A, url: '/api/v1/admin/products/bursary', cookie, body: { enabled: before.enabled } }), 200);
        },
      };
    },
  },

  // Spec 0050 A12: this institution's own limit and use, two numbers from its own rows.
  'GET /api/v1/storage': {
    auth: 'session',
    classes: ['keyed'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/storage', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/storage', cookie: regA.session },
      verify: async (r) => {
        expectStatus(r, 200);
        const own = await forTenant(h.shard, tenant.A).fileObject.aggregate({ _sum: { reservedBytes: true } });
        expect(json(r)).toEqual({ limitBytes: 1024 ** 3, usedBytes: Number(own._sum.reservedBytes ?? 0) });
      },
    }),
  },

  'GET /api/v1/settings': {
    auth: 'session',
    classes: ['collection'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/settings', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/settings', cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect(checkCollection('GET /api/v1/settings', json(r), ['"max":37'], bMarkers())).toEqual([]);
      },
    }),
  },

  'GET /api/v1/settings/:key': {
    auth: 'session',
    classes: ['keyed'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/settings/registration.unitLimits', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/settings/registration.unitLimits', cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect(json(r)).toMatchObject({ key: 'registration.unitLimits', value: SETTING_A, source: 'tenant' });
      },
    }),
  },

  'PUT /api/v1/settings/:key': {
    auth: 'session',
    classes: ['keyed'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'PUT', host: A, url: '/api/v1/settings/registration.unitLimits', ...(cookie ? { cookie } : {}), body: { value: SETTING_A }, headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      const cookie = await stepUp(regA);
      const etag = await ETAG(cookie);
      return {
        req: { method: 'PUT', host: A, url: '/api/v1/settings/registration.unitLimits', cookie, body: { value: SETTING_A }, headers: { 'if-match': etag } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ value: SETTING_A, source: 'tenant' });
          expect(String(r.headers.etag)).not.toBe(etag);
        },
      };
    },
  },

  'DELETE /api/v1/settings/:key': {
    auth: 'session',
    classes: ['keyed'],
    skeleton: (cookie) => ({ method: 'DELETE', host: A, url: '/api/v1/settings/registration.unitLimits', ...(cookie ? { cookie } : {}), headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      const cookie = await stepUp(regA);
      return {
        req: { method: 'DELETE', host: A, url: '/api/v1/settings/registration.unitLimits', cookie, headers: { 'if-match': await ETAG(cookie) } },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ source: 'default', value: { min: 15, max: 24 } });
          // Put A's marker value back for the other checks.
          expectStatus(
            await send({ method: 'PUT', host: A, url: '/api/v1/settings/registration.unitLimits', cookie, body: { value: SETTING_A }, headers: { 'if-match': String(r.headers.etag) } }),
            200,
          );
        },
      };
    },
  },

  // Spec 0050 PR B: payment connections and how messages are signed. The sweep's IT Admin changes both; B has rows of its
  // own, whose values must never show.
  'GET /api/v1/integrations': {
    auth: 'session',
    classes: ['collection'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/integrations', ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      expectStatus(await connect(await intSession()), 200);
      return {
        req: { method: 'GET', host: A, url: '/api/v1/integrations', cookie: regA.session },
        verify: (r) => {
          expectStatus(r, 200);
          expect(checkCollection('GET /api/v1/integrations', json(r), [INT.publicA], [...bMarkers(), INT.publicB, INT.secretA])).toEqual([]);
        },
      };
    },
  },
  'PUT /api/v1/integrations/:provider': {
    auth: 'session',
    classes: ['keyed'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'PUT', host: A, url: '/api/v1/integrations/paystack', ...(cookie ? { cookie } : {}), body: connectionBody(), headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      const cookie = await intSession();
      return {
        req: { method: 'PUT', host: A, url: '/api/v1/integrations/paystack', cookie, body: connectionBody(), headers: { 'if-match': await connectionTag() } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ provider: 'paystack', connected: true, publicValues: { publicKey: INT.publicA } });
          expect(r.body).not.toContain(INT.secretA);
        },
      };
    },
  },
  'POST /api/v1/integrations/:provider/remove': {
    auth: 'session',
    classes: ['keyed'],
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/integrations/paystack/remove', ...(cookie ? { cookie } : {}), headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      const cookie = await intSession();
      expectStatus(await connect(cookie), 200);
      return {
        req: { method: 'POST', host: A, url: '/api/v1/integrations/paystack/remove', cookie, headers: { 'if-match': await connectionTag() } },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ connected: false, secrets: [] });
          expect(await db('B').integrationSecret.count()).toBe(1);
        },
      };
    },
  },
  'GET /api/v1/messaging/identity': ownRead(() => '/api/v1/messaging/identity', '/api/v1/messaging/identity', () => ({ canManage: true })),
  'PUT /api/v1/messaging/identity': {
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'PUT', host: A, url: '/api/v1/messaging/identity', ...(cookie ? { cookie } : {}), body: { emailName: 'LEGAL' }, headers: { 'if-match': '"v0"' } }),
    prepare: async () => ({
      req: { method: 'PUT', host: A, url: '/api/v1/messaging/identity', cookie: await intSession(), body: { senderId: 'SWEEPA' }, headers: { 'if-match': `"v${String((await db('A').messagingIdentity.findFirst())?.version ?? 0)}"` } },
      verify: async (r) => {
        expectStatus(r, 200);
        expect(json(r)).toMatchObject({ sms: { senderId: 'SWEEPA', status: 'REQUESTED' } });
        expect((await db('B').messagingIdentity.findFirstOrThrow()).senderId).toBe('SWEEPB');
      },
    }),
  },
  'POST /api/v1/messaging/identity/reply-to/confirm': {
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/messaging/identity/reply-to/confirm', ...(cookie ? { cookie } : {}), body: { code: '123456' } }),
    prepare: async () => {
      const cookie = await intSession();
      const address = `reply-${randomBytes(4).toString('hex')}@sweep.test`;
      const pendingCodeHash = hashOneTimeCode(app.get<AppConfig>(APP_CONFIG).SESSION_PEPPER, tenant.A, `reply-to:${address}`, '424242');
      const pending = { pendingReplyTo: address, pendingCodeHash, pendingExpiresAt: new Date(Date.now() + 600_000), pendingAttempts: 0 };
      await db('A').messagingIdentity.upsert({ where: { tenantId: tenant.A }, create: { tenantId: tenant.A, updatedById: regA.id, ...pending }, update: pending });
      return {
        req: { method: 'POST', host: A, url: '/api/v1/messaging/identity/reply-to/confirm', cookie, body: { code: '424242' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ replyTo: { address }, pendingReplyTo: null });
        },
      };
    },
  },

  // Spec 0050 PR C: the colour and logo, the letterhead, and the setup checklist.
  'PUT /api/v1/branding/colour': ownBranding('PUT', 'colour', { primaryColor: '#0B3D91' }, { primaryColor: '#0B3D91' }),
  'PUT /api/v1/branding/logo': ownBranding('PUT', 'logo', { base64: Buffer.from(sweepPng('A')).toString('base64') }, { logoSha256: createHash('sha256').update(sweepPng('A')).digest('hex') }),
  'DELETE /api/v1/branding/logo': ownBranding('DELETE', 'logo', undefined, { logoSha256: null }),
  'GET /api/v1/letterhead': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/letterhead', ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const number = await publishedLetterhead('A', 'Letterhead A', 'A Road');
      return {
        req: { method: 'GET', host: A, url: '/api/v1/letterhead', cookie: regA.session },
        verify: (r) => {
          expectStatus(r, 200);
          expect((json(r).versions as { number: number }[])[0]).toMatchObject({ number, sheet: { motto: 'Letterhead A' } });
          expect(containsAny(r.body, [LH.mottoB, LH.addressB])).toEqual([]);
        },
      };
    },
  },
  'PUT /api/v1/letterhead/draft': {
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'PUT', host: A, url: '/api/v1/letterhead/draft', ...(cookie ? { cookie } : {}), body: { motto: null, address: ['A Road'], phones: [], email: null, website: null }, headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      const motto = `Draft A ${randomBytes(4).toString('hex')}`;
      return {
        req: { method: 'PUT', host: A, url: '/api/v1/letterhead/draft', cookie: await intSession(), body: { motto, address: ['A Road'], phones: [], email: null, website: null }, headers: { 'if-match': `"v${String((await letterheadNow()).version)}"` } },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ preview: { motto, address: ['A Road'] } });
          expect(await db('B').letterheadVersion.count({ where: { motto } })).toBe(0);
        },
      };
    },
  },
  'POST /api/v1/letterhead/publish': {
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/letterhead/publish', ...(cookie ? { cookie } : {}), body: { fingerprint: '0'.repeat(64) }, headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      const cookie = await intSession();
      const motto = `Published A ${randomBytes(4).toString('hex')}`;
      expectStatus(await send({ method: 'PUT', host: A, url: '/api/v1/letterhead/draft', cookie, body: { motto, address: ['A Road'], phones: [], email: null, website: null }, headers: { 'if-match': `"v${String((await letterheadNow()).version)}"` } }), 200);
      const now = await letterheadNow();
      return {
        req: { method: 'POST', host: A, url: '/api/v1/letterhead/publish', cookie, body: { fingerprint: now.fingerprint }, headers: { 'if-match': `"v${String(now.version)}"` } },
        verify: async (r) => {
          expectStatus(r, 200);
          expect((json(r).versions as object[])[0]).toMatchObject({ sheet: { motto } });
          expect(await db('B').letterheadVersion.count({ where: { motto } })).toBe(0);
        },
      };
    },
  },
  'GET /api/v1/letterhead/versions/:number/logo': {
    auth: 'session',
    classes: ['keyed'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/letterhead/versions/1/logo', ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const number = await publishedLetterhead('A', 'Letterhead A', 'A Road');
      return {
        req: { method: 'GET', host: A, url: `/api/v1/letterhead/versions/${String(number)}/logo`, cookie: regA.session },
        verify: (r) => {
          expectStatus(r, 200);
          expect([r.headers['content-type'], r.body.includes('Letterhead A'), r.body.includes(LH.mottoB)]).toEqual(['image/png', true, false]);
        },
      };
    },
  },
  'GET /api/v1/setup': ownRead(() => '/api/v1/setup', '/api/v1/setup', () => ({ complete: false })),

  // Files (spec 0010): one creation route, one collection, four resource routes (RS6, FU2).
  'POST /api/v1/files/uploads': {
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/files/uploads', ...(cookie ? { cookie } : {}), body: { name: 'x.pdf', mime: 'application/pdf', sizeBytes: 10 } }),
    prepare: () => ({
      req: { method: 'POST', host: A, url: '/api/v1/files/uploads', cookie: regA.session, body: { name: 'slot.pdf', mime: 'application/pdf', sizeBytes: 42 } },
      verify: async (r) => {
        expectStatus(r, 201);
        const body = json(r) as { file: { id: string; state: string }; upload: { url: string } };
        expect(body.file.state).toBe('PENDING_UPLOAD');
        expect(body.upload.url).toMatch(/^http/);
        expect(await db('A').fileObject.findUniqueOrThrow({ where: { id: body.file.id } })).toMatchObject({ reservedBytes: 42n, uploadedById: regA.id });
      },
    }),
  },

  'GET /api/v1/files': {
    auth: 'session',
    classes: ['collection'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/files', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/files', cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect(checkCollection('GET /api/v1/files', json(r), [FILE_A_NAME], bMarkers())).toEqual([]);
      },
    }),
  },

  'GET /api/v1/files/:id': {
    auth: 'session',
    classes: ['resource'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: `/api/v1/files/${randomUUID()}`, ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: `/api/v1/files/${fileA}`, cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect(json(r)).toMatchObject({ id: fileA, name: FILE_A_NAME, state: 'CLEAN' });
      },
    }),
  },

  'POST /api/v1/files/:id/complete': {
    auth: 'session',
    classes: ['resource'],
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/files/${randomUUID()}/complete`, ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const id = await uploadFile(regA, `complete-${randomBytes(3).toString('hex')}.pdf`, { complete: false });
      return {
        req: { method: 'POST', host: A, url: `/api/v1/files/${id}/complete`, cookie: regA.session },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id, state: 'UPLOADED' });
          expect((await db('A').fileObject.findUniqueOrThrow({ where: { id } })).state).toBe('UPLOADED');
        },
      };
    },
  },

  'GET /api/v1/files/:id/content': {
    auth: 'session',
    classes: ['resource'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: `/api/v1/files/${randomUUID()}/content`, ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: `/api/v1/files/${fileA}/content`, cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect(r.headers['content-type']).toBe('application/pdf');
        expect(r.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
      },
    }),
  },

  'DELETE /api/v1/files/:id': {
    auth: 'session',
    classes: ['resource'],
    skeleton: (cookie) => ({ method: 'DELETE', host: A, url: `/api/v1/files/${randomUUID()}`, ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const id = await uploadFile(regA, `delete-${randomBytes(3).toString('hex')}.pdf`);
      return {
        req: { method: 'DELETE', host: A, url: `/api/v1/files/${id}`, cookie: regA.session },
        verify: async (r) => {
          expectStatus(r, 204);
          expect(await db('A').fileObject.findUniqueOrThrow({ where: { id } })).toMatchObject({ state: 'DELETED', reservedBytes: 0n });
        },
      };
    },
  },

  // Spec 0043: imports. Signed-in routes; the use case decides by the importer's permission (Q-A5). Imports and
  // files are the sweep's own, written in the state each route needs.
  'GET /api/v1/importers': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/importers', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/importers', cookie: orgA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect((json(r).data as { key: string }[]).map((i) => i.key)).toContain('org.units');
      },
    }),
  },
  'GET /api/v1/importers/:key/template': {
    auth: 'session',
    classes: [],
    strictQuery: true,
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/importers/org.units/template', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/importers/org.units/template?format=csv', cookie: orgA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect(r.body).toContain('"Name"');
      },
    }),
  },
  'POST /api/v1/imports': {
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/imports', ...(cookie ? { cookie } : {}), body: { importer: 'org.units', fileId: randomUUID() } }),
    prepare: async () => {
      const fileId = await importFile(orgA);
      return {
        req: { method: 'POST', host: A, url: '/api/v1/imports', cookie: orgA.session, body: { importer: 'org.units', fileId } },
        verify: async (r) => {
          expectStatus(r, 202);
          expect(json(r)).toMatchObject({ importer: 'org.units', state: 'READING' });
          expect(await db('A').importJob.count({ where: { fileId } })).toBe(1);
        },
      };
    },
  },
  'GET /api/v1/imports': {
    auth: 'session',
    classes: [],
    strictQuery: true,
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/imports', ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const id = await importAt(orgA, 'MAPPING');
      return {
        req: { method: 'GET', host: A, url: '/api/v1/imports', cookie: orgA.session },
        verify: (r) => {
          expectStatus(r, 200);
          expect((json(r).data as { id: string }[]).map((i) => i.id)).toContain(id);
        },
      };
    },
  },
  'GET /api/v1/imports/:id': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: `/api/v1/imports/${randomUUID()}`, ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const id = await importAt(orgA, 'MAPPING');
      return {
        req: { method: 'GET', host: A, url: `/api/v1/imports/${id}`, cookie: orgA.session },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id, state: 'MAPPING', fileName: 'units.csv' });
        },
      };
    },
  },
  'GET /api/v1/imports/:id/sheets/:sheet': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: `/api/v1/imports/${randomUUID()}/sheets/0`, ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const id = await importAt(orgA, 'MAPPING');
      return {
        req: { method: 'GET', host: A, url: `/api/v1/imports/${id}/sheets/0`, cookie: orgA.session },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ suggestedHeaderRow: 1, savedMapping: null });
        },
      };
    },
  },
  'PUT /api/v1/imports/:id/mapping': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'PUT', host: A, url: `/api/v1/imports/${randomUUID()}/mapping`, ...(cookie ? { cookie } : {}), body: { sheet: 0, headerRow: 1, layout: { kind: 'list', name: { column: 0 }, defaultTypeId: org.department } }, headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      const id = await importAt(orgA, 'MAPPING');
      return {
        req: { method: 'PUT', host: A, url: `/api/v1/imports/${id}/mapping`, cookie: orgA.session, body: { sheet: 0, headerRow: 1, layout: { kind: 'list', name: { column: 0 }, defaultTypeId: org.department } }, headers: { 'if-match': '"v0"' } },
        verify: (r) => {
          expectStatus(r, 202);
          expect(json(r)).toMatchObject({ id, state: 'VALIDATING' });
        },
      };
    },
  },
  'GET /api/v1/imports/:id/rows': {
    auth: 'session',
    classes: [],
    strictQuery: true,
    skeleton: (cookie) => ({ method: 'GET', host: A, url: `/api/v1/imports/${randomUUID()}/rows`, ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const id = await importAt(orgA, 'PREVIEW_READY');
      return {
        req: { method: 'GET', host: A, url: `/api/v1/imports/${id}/rows`, cookie: orgA.session },
        verify: (r) => {
          expectStatus(r, 200);
          expect((json(r).data as { n: number; outcome: string }[]).map((x) => [x.n, x.outcome])).toEqual([[2, 'CREATE']]);
        },
      };
    },
  },
  // Spec 0044 Q23: the values a mapping's catalogue fields hold, and the name splits confirmed. Any importer's import
  // answers them (an org import has neither: an empty list, nothing to confirm).
  'GET /api/v1/imports/:id/values': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: `/api/v1/imports/${randomUUID()}/values`, ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const id = await importAt(orgA, 'PREVIEW_READY');
      return {
        req: { method: 'GET', host: A, url: `/api/v1/imports/${id}/values`, cookie: orgA.session },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toEqual({ data: [] });
        },
      };
    },
  },
  'POST /api/v1/imports/:id/names': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/imports/${randomUUID()}/names`, ...(cookie ? { cookie } : {}), body: { all: true }, headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      const id = await importAt(orgA, 'PREVIEW_READY');
      return {
        req: { method: 'POST', host: A, url: `/api/v1/imports/${id}/names`, cookie: orgA.session, body: { all: true }, headers: { 'if-match': '"v0"' } },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id, state: 'PREVIEW_READY', held: null });
          expect(await db('A').auditEvent.count({ where: { action: 'import.names.confirmed', entityId: id } })).toBe(1);
        },
      };
    },
  },
  'GET /api/v1/imports/:id/report': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: `/api/v1/imports/${randomUUID()}/report`, ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const id = await importAt(orgA, 'PREVIEW_READY');
      return {
        req: { method: 'GET', host: A, url: `/api/v1/imports/${id}/report`, cookie: orgA.session },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(r.headers['content-type']).toContain('text/csv');
          expect(await db('A').auditEvent.count({ where: { action: 'import.report.downloaded', entityId: id } })).toBe(1);
        },
      };
    },
  },
  'POST /api/v1/imports/:id/commit': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/imports/${randomUUID()}/commit`, ...(cookie ? { cookie } : {}), body: { takesEffect: lagosToday(new Date()), skipRowsInError: false }, headers: { 'if-match': '"v0"', 'idempotency-key': randomUUID() } }),
    prepare: async () => {
      // Q11: one open commit per importer; no worker runs here, so an earlier fixture's is ended as a crash would leave it.
      await db('A').importJob.updateMany({ where: { state: 'COMMITTING' }, data: { state: 'FAILED', failure: 'import.failed', endedAt: new Date() } });
      const id = await importAt(orgA, 'PREVIEW_READY');
      return {
        req: { method: 'POST', host: A, url: `/api/v1/imports/${id}/commit`, cookie: await orgSession(), body: { takesEffect: lagosToday(new Date()), skipRowsInError: false }, headers: { 'if-match': '"v0"', 'idempotency-key': randomUUID() } },
        verify: (r) => {
          expectStatus(r, 202);
          expect(json(r)).toMatchObject({ id, state: 'COMMITTING' });
        },
      };
    },
  },
  'POST /api/v1/imports/:id/cancel': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/imports/${randomUUID()}/cancel`, ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const id = await importAt(orgA, 'MAPPING');
      return {
        req: { method: 'POST', host: A, url: `/api/v1/imports/${id}/cancel`, cookie: orgA.session },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id, state: 'CANCELLED' });
        },
      };
    },
  },
  'GET /api/v1/import-mappings': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/import-mappings', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/import-mappings', cookie: orgA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect(Array.isArray(json(r).data)).toBe(true);
      },
    }),
  },
  'DELETE /api/v1/import-mappings/:id': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'DELETE', host: A, url: `/api/v1/import-mappings/${randomUUID()}`, ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const m = await db('A').importMapping.create({ data: { tenantId: tenant.A, importer: 'org.units', name: 'Sweep', signature: `sweep|${randomUUID()}`, mapping: { sheet: 0 }, savedBy: orgA.id } });
      return {
        req: { method: 'DELETE', host: A, url: `/api/v1/import-mappings/${m.id}`, cookie: orgA.session },
        verify: async (r) => {
          expectStatus(r, 204);
          expect(await db('A').importMapping.count({ where: { id: m.id } })).toBe(0);
        },
      };
    },
  },

  // Spec 0042: the org tree. Scoped routes; each write on a unit of the sweep's own, made fresh for every call.
  'GET /api/v1/org/units': {
    auth: 'session',
    classes: ['collection'],
    strictQuery: true,
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/org/units', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/org/units', cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        const ids = (json(r).data as { id: string }[]).map((u) => u.id);
        expect(ids).toContain(org.sci);
        expect(ids).not.toContain(org.unitB);
      },
    }),
  },
  'GET /api/v1/org/units/:id': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: `/api/v1/org/units/${org.sci}`, ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: `/api/v1/org/units/${org.sci}`, cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect(json(r)).toMatchObject({ id: org.sci, code: 'SCI' });
      },
    }),
  },
  'GET /api/v1/org/units/:id/history': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: `/api/v1/org/units/${org.sci}/history`, ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: `/api/v1/org/units/${org.sci}/history`, cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect((json(r).data as { kind: string }[]).at(-1)?.kind).toBe('CREATED');
      },
    }),
  },
  'POST /api/v1/org/units': {
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/org/units', ...(cookie ? { cookie } : {}), body: { parentId: org.parentA, typeId: org.department, name: 'Skeleton' }, headers: { 'idempotency-key': randomUUID() } }),
    prepare: async () => {
      const name = `Sweep ${run} ${randomBytes(3).toString('hex')}`;
      return {
        req: { method: 'POST', host: A, url: '/api/v1/org/units', cookie: await orgSession(), body: { parentId: org.parentA, typeId: org.department, name }, headers: { 'idempotency-key': randomUUID() } },
        verify: async (r) => {
          expectStatus(r, 201);
          expect(json(r)).toMatchObject({ name, parentId: org.parentA, state: 'ACTIVE' });
          expect(await db('A').orgUnitChange.count({ where: { unitId: String(json(r).id), kind: 'CREATED' } })).toBe(1);
        },
      };
    },
  },
  'PATCH /api/v1/org/units/:id': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'PATCH', host: A, url: `/api/v1/org/units/${org.parentA}`, ...(cookie ? { cookie } : {}), body: { name: 'Skeleton' }, headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      const id = await orgUnit();
      return {
        req: { method: 'PATCH', host: A, url: `/api/v1/org/units/${id}`, cookie: await orgSession(), body: { name: `Renamed ${run}` }, headers: { 'if-match': '"v0"' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id, name: `Renamed ${run}`, version: 1 });
        },
      };
    },
  },
  'POST /api/v1/org/units/:id/move': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/org/units/${org.parentA}/move`, ...(cookie ? { cookie } : {}), body: { parentId: org.parentB, reason: 'Skeleton' }, headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      const id = await orgUnit();
      return {
        req: { method: 'POST', host: A, url: `/api/v1/org/units/${id}/move`, cookie: await orgSession(), body: { parentId: org.parentB, reason: 'Route sweep' }, headers: { 'if-match': '"v0"' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id, parentId: org.parentB, version: 1 });
        },
      };
    },
  },
  'POST /api/v1/org/units/:id/deactivate': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/org/units/${org.parentA}/deactivate`, ...(cookie ? { cookie } : {}), body: {}, headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      const id = await orgUnit();
      return {
        req: { method: 'POST', host: A, url: `/api/v1/org/units/${id}/deactivate`, cookie: await orgSession(), body: {}, headers: { 'if-match': '"v0"' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id, state: 'INACTIVE' });
        },
      };
    },
  },
  'POST /api/v1/org/units/:id/archive': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/org/units/${org.parentA}/archive`, ...(cookie ? { cookie } : {}), body: { reason: 'Skeleton' }, headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      const id = await orgUnit();
      return {
        req: { method: 'POST', host: A, url: `/api/v1/org/units/${id}/archive`, cookie: await orgSession(), body: { reason: 'Route sweep' }, headers: { 'if-match': '"v0"' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id, state: 'ARCHIVED' });
        },
      };
    },
  },
  'POST /api/v1/org/units/:id/reactivate': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/org/units/${org.parentA}/reactivate`, ...(cookie ? { cookie } : {}), body: {}, headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      const id = await orgUnit();
      const cookie = await orgSession();
      expectStatus(await send({ method: 'POST', host: A, url: `/api/v1/org/units/${id}/deactivate`, cookie, body: {}, headers: { 'if-match': '"v0"' } }), 200);
      return {
        req: { method: 'POST', host: A, url: `/api/v1/org/units/${id}/reactivate`, cookie, body: {}, headers: { 'if-match': '"v1"' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id, state: 'ACTIVE', version: 2 });
        },
      };
    },
  },
  'POST /api/v1/org/units/:id/code': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/org/units/${org.parentA}/code`, ...(cookie ? { cookie } : {}), body: { code: 'SKEL', reason: 'Skeleton' }, headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      const id = await orgUnit({ code: orgCode() });
      // Locked as an issued identifier will lock it (Phase 3).
      await forTenant(tenantMigrator, tenant.A).orgUnit.update({ where: { id }, data: { codeLockedAt: new Date() } });
      const code = orgCode();
      return {
        req: { method: 'POST', host: A, url: `/api/v1/org/units/${id}/code`, cookie: await orgSession(), body: { code, reason: 'Route sweep' }, headers: { 'if-match': '"v0"' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id, code, codeLocked: true });
        },
      };
    },
  },
  'GET /api/v1/org/unit-types': {
    auth: 'session',
    classes: ['collection'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/org/unit-types', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/org/unit-types', cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect((json(r).data as { key: string }[]).map((t) => t.key)).toContain('faculty');
      },
    }),
  },
  'PUT /api/v1/org/unit-types/:key': {
    auth: 'session',
    classes: ['keyed'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'PUT', host: A, url: '/api/v1/org/unit-types/sweep_skeleton', ...(cookie ? { cookie } : {}), body: { name: 'Skeleton', kind: 'ACADEMIC', status: 'ARCHIVED', mayContain: [] }, headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      // A new type of the sweep's own, archived from the start, so A's lists don't offer it.
      const key = `sweep_${run.toLowerCase()}_${randomBytes(3).toString('hex')}`;
      return {
        req: { method: 'PUT', host: A, url: `/api/v1/org/unit-types/${key}`, cookie: await orgSession(), body: { name: `Sweep ${key}`, kind: 'ACADEMIC', status: 'ARCHIVED', mayContain: [] }, headers: { 'if-match': '"v0"' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ key, version: 1, status: 'ARCHIVED' });
        },
      };
    },
  },

  // Spec 0044: staff, appointments, grants, catalogues, offices and governance bodies. Scoped routes; each write on a
  // record of the sweep's own, made fresh for every call, in a department of the sweep's own.
  'GET /api/v1/staff': {
    auth: 'session',
    classes: ['collection'],
    strictQuery: true,
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/staff', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: `/api/v1/staff?q=${stf.surname}`, cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect(checkCollection('GET /api/v1/staff', json(r), [stf.surname], [...bMarkers(), stf.markerB])).toEqual([]);
      },
    }),
  },
  'POST /api/v1/staff': {
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/staff', ...(cookie ? { cookie } : {}), body: { staffNumber: 'SKEL1', surname: 'Skeleton', firstName: 'S', primaryUnitId: stf.dept }, headers: { 'idempotency-key': randomUUID() } }),
    prepare: async () => {
      const staffNumber = staffNo();
      return {
        req: { method: 'POST', host: A, url: '/api/v1/staff', cookie: await staffSession(), body: { staffNumber, surname: stf.surname, firstName: 'Made', primaryUnitId: stf.dept }, headers: { 'idempotency-key': randomUUID() } },
        verify: async (r) => {
          expectStatus(r, 201);
          expect(json(r)).toMatchObject({ staffNumber, serviceState: 'IN_SERVICE', account: { state: 'PENDING_ACTIVATION', activated: false } });
          expect((await db('A').userAccount.findFirstOrThrow({ where: { username: staffNumber } })).passwordHash).toBeNull();
        },
      };
    },
  },
  'GET /api/v1/staff/email-changes': {
    auth: 'session',
    classes: ['collection'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/staff/email-changes', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/staff/email-changes', cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect((json(r).data as { id: string }[]).map((c) => c.id)).toContain(stf.heldChange);
      },
    }),
  },
  'POST /api/v1/staff/email-changes/:id/approve': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/staff/email-changes/${stf.heldChange}/approve`, ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const id = await heldChange();
      return {
        req: { method: 'POST', host: A, url: `/api/v1/staff/email-changes/${id}/approve`, cookie: await staffRegSession() },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(json(r)).toEqual({ applied: true, heldChangeId: null });
          expect((await db('A').staffEmailChange.findUniqueOrThrow({ where: { id } })).state).toBe('APPROVED');
        },
      };
    },
  },
  'POST /api/v1/staff/email-changes/:id/reject': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/staff/email-changes/${stf.heldChange}/reject`, ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const id = await heldChange();
      return {
        req: { method: 'POST', host: A, url: `/api/v1/staff/email-changes/${id}/reject`, cookie: await staffSession() },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toEqual({ applied: false, heldChangeId: id });
        },
      };
    },
  },
  'GET /api/v1/staff/desk': {
    auth: 'session',
    classes: ['self'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/staff/desk', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/staff/desk', cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        const d = json(r) as { emailChanges: number; termsEnding: number; notInvited: number };
        // The held change is the sweep's own (asked for by another person); counts only, never a person.
        expect(d.emailChanges).toBeGreaterThanOrEqual(1);
        expect(Object.keys(d).sort()).toEqual(['emailChanges', 'notInvited', 'termsEnding']);
      },
    }),
  },
  'GET /api/v1/staff/roles': {
    auth: 'session',
    classes: ['collection'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/staff/roles', ...(cookie ? { cookie } : {}) }),
    prepare: async () => ({
      req: { method: 'GET', host: A, url: '/api/v1/staff/roles', cookie: await staffSession() },
      verify: (r) => {
        expectStatus(r, 200);
        const keys = (json(r).data as { key: string }[]).map((x) => x.key);
        expect(keys).toContain('HOD');
        expect(keys).not.toContain('STUDENT');
      },
    }),
  },
  'GET /api/v1/staff/catalogues': {
    auth: 'session',
    classes: ['collection'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/staff/catalogues', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/staff/catalogues', cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect((json(r).employmentStatuses as { key: string }[]).map((s) => s.key)).toContain('on_suspension');
      },
    }),
  },
  'PUT /api/v1/staff/catalogues/:list/:key': {
    auth: 'session',
    classes: ['keyed'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'PUT', host: A, url: '/api/v1/staff/catalogues/grades/sweep_skeleton', ...(cookie ? { cookie } : {}), body: { name: 'Skeleton', status: 'ARCHIVED' }, headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      // A new grade of the sweep's own, archived from the start, so A's lists don't offer it.
      const key = `sweep_${run.toLowerCase()}_${randomBytes(3).toString('hex')}`;
      return {
        req: { method: 'PUT', host: A, url: `/api/v1/staff/catalogues/grades/${key}`, cookie: await staffSession(), body: { name: `Sweep ${key}`, status: 'ARCHIVED' }, headers: { 'if-match': '"v0"' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ key, status: 'ARCHIVED', version: 1 });
        },
      };
    },
  },
  'POST /api/v1/staff/invite': {
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/staff/invite', ...(cookie ? { cookie } : {}), body: { staffIds: [randomUUID()] } }),
    prepare: async () => {
      const s = await sweepStaff();
      return {
        req: { method: 'POST', host: A, url: '/api/v1/staff/invite', cookie: await staffSession(), body: { staffIds: [s.id] } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ sent: 1, bearingAuthority: 0 });
        },
      };
    },
  },
  'GET /api/v1/staff/:id': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: `/api/v1/staff/${stf.marker}`, ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: `/api/v1/staff/${stf.marker}`, cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect(json(r)).toMatchObject({ id: stf.marker, surname: stf.surname });
      },
    }),
  },
  'PATCH /api/v1/staff/:id': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'PATCH', host: A, url: `/api/v1/staff/${stf.marker}`, ...(cookie ? { cookie } : {}), body: { firstName: 'Skeleton' }, headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      const s = await sweepStaff();
      return {
        req: { method: 'PATCH', host: A, url: `/api/v1/staff/${s.id}`, cookie: await staffSession(), body: { firstName: 'Renamed' }, headers: { 'if-match': s.etag } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id: s.id, firstName: 'Renamed', version: 1 });
        },
      };
    },
  },
  'GET /api/v1/staff/:id/history': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: `/api/v1/staff/${stf.marker}/history`, ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: `/api/v1/staff/${stf.marker}/history`, cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect((json(r).changes as { field: string }[]).map((c) => c.field)).toContain('staff_number');
      },
    }),
  },
  'POST /api/v1/staff/:id/units': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/staff/${stf.marker}/units`, ...(cookie ? { cookie } : {}), body: { unitId: stf.joint } }),
    prepare: async () => {
      const s = await sweepStaff();
      return {
        req: { method: 'POST', host: A, url: `/api/v1/staff/${s.id}/units`, cookie: await staffSession(), body: { unitId: stf.joint, reason: 'Joint appointment' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect((json(r).units as { unit: { id: string } }[]).map((u) => u.unit.id)).toEqual([stf.dept, stf.joint]);
        },
      };
    },
  },
  'POST /api/v1/staff/:id/units/:unitId/end': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/staff/${stf.marker}/units/${stf.joint}/end`, ...(cookie ? { cookie } : {}), body: { reason: 'Skeleton' } }),
    prepare: async () => {
      const s = await sweepStaff();
      const cookie = await staffSession();
      expectStatus(await send({ method: 'POST', host: A, url: `/api/v1/staff/${s.id}/units`, cookie, body: { unitId: stf.joint } }), 200);
      return {
        req: { method: 'POST', host: A, url: `/api/v1/staff/${s.id}/units/${stf.joint}/end`, cookie, body: { reason: 'Joint appointment ends' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect((json(r).units as { unit: { id: string } }[]).map((u) => u.unit.id)).toEqual([stf.dept]);
        },
      };
    },
  },
  'POST /api/v1/staff/:id/email': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/staff/${stf.marker}/email`, ...(cookie ? { cookie } : {}), body: { email: 'skeleton@sweep.test' } }),
    prepare: async () => {
      const s = await sweepStaff();
      const email = `moved-${randomBytes(4).toString('hex')}@sweep.test`;
      return {
        req: { method: 'POST', host: A, url: `/api/v1/staff/${s.id}/email`, cookie: await staffSession(), body: { email } },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(json(r)).toEqual({ applied: true, heldChangeId: null });
          expect((await db('A').userAccount.findUniqueOrThrow({ where: { id: s.userId } })).email).toBe(email);
        },
      };
    },
  },
  'POST /api/v1/staff/:id/invite': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/staff/${stf.marker}/invite`, ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const s = await sweepStaff();
      return {
        req: { method: 'POST', host: A, url: `/api/v1/staff/${s.id}/invite`, cookie: await staffSession() },
        verify: async (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ sent: 1 });
          expect((await db('A').staffProfile.findUniqueOrThrow({ where: { id: s.id } })).lastInvitedAt).not.toBeNull();
        },
      };
    },
  },
  'GET /api/v1/staff/:id/roles': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: `/api/v1/staff/${stf.marker}/roles`, ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: `/api/v1/staff/${stf.marker}/roles`, cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect(json(r).data).toEqual([]);
      },
    }),
  },
  'POST /api/v1/staff/:id/roles': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/staff/${stf.marker}/roles`, ...(cookie ? { cookie } : {}), body: { roleId: stf.lecturer, scope: 'ORG_UNIT', unitId: stf.dept, reason: 'Skeleton' } }),
    prepare: async () => {
      const s = await sweepStaff();
      return {
        req: { method: 'POST', host: A, url: `/api/v1/staff/${s.id}/roles`, cookie: await staffSession(), body: { roleId: stf.lecturer, scope: 'ORG_UNIT', unitId: stf.dept, reason: 'Teaches' } },
        verify: (r) => {
          expectStatus(r, 201);
          expect(json(r)).toMatchObject({ role: { key: 'LECTURER' }, scope: 'ORG_UNIT', unit: { id: stf.dept }, source: 'DIRECT', revokedAt: null });
        },
      };
    },
  },
  'POST /api/v1/staff/:id/roles/:grantId/revoke': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/staff/${stf.marker}/roles/${randomUUID()}/revoke`, ...(cookie ? { cookie } : {}), body: { reason: 'Skeleton' } }),
    prepare: async () => {
      const s = await sweepStaff();
      const cookie = await staffSession();
      const g = await send({ method: 'POST', host: A, url: `/api/v1/staff/${s.id}/roles`, cookie, body: { roleId: stf.lecturer, scope: 'ORG_UNIT', unitId: stf.dept, reason: 'Teaches' } });
      expectStatus(g, 201);
      const grantId = String(json(g).id);
      return {
        req: { method: 'POST', host: A, url: `/api/v1/staff/${s.id}/roles/${grantId}/revoke`, cookie, body: { reason: 'Stops teaching' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id: grantId, revokeReason: 'Stops teaching', revokedAt: expect.any(String) });
        },
      };
    },
  },
  'GET /api/v1/appointments': {
    auth: 'session',
    classes: ['collection'],
    strictQuery: true,
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/appointments', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: `/api/v1/appointments?staffId=${stf.appointee}`, cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect(checkCollection('GET /api/v1/appointments', json(r), [stf.appointee], [...bMarkers(), stf.markerB])).toEqual([]);
      },
    }),
  },
  'POST /api/v1/appointments': {
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({
      method: 'POST',
      host: A,
      url: '/api/v1/appointments',
      ...(cookie ? { cookie } : {}),
      body: { officeId: stf.hodOffice, staffId: stf.marker, unitId: stf.dept, startsOn: lagosToday(new Date()), reason: 'Skeleton' },
      headers: { 'idempotency-key': randomUUID() },
    }),
    prepare: async () => {
      const s = await sweepStaff();
      const unitId = await orgUnit();
      return {
        req: { method: 'POST', host: A, url: '/api/v1/appointments', cookie: await staffSession(), body: { officeId: stf.hodOffice, staffId: s.id, unitId, startsOn: lagosToday(new Date()), reason: 'Appointed' }, headers: { 'idempotency-key': randomUUID() } },
        verify: async (r) => {
          expectStatus(r, 201);
          expect(json(r)).toMatchObject({ office: { key: 'department_head' }, staff: { id: s.id }, unit: { id: unitId }, acting: false });
          expect(await db('A').roleAssignment.count({ where: { appointmentId: String(json(r).id), revokedAt: null } })).toBe(1);
        },
      };
    },
  },
  'POST /api/v1/appointments/:id/end': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/appointments/${randomUUID()}/end`, ...(cookie ? { cookie } : {}), body: { now: true, reason: 'Skeleton' } }),
    prepare: async () => {
      const id = await sweepAppointment();
      return {
        req: { method: 'POST', host: A, url: `/api/v1/appointments/${id}/end`, cookie: await staffSession(), body: { now: true, reason: 'Ended' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id, endedAt: expect.any(String) });
        },
      };
    },
  },
  'POST /api/v1/appointments/:id/extend': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/appointments/${randomUUID()}/extend`, ...(cookie ? { cookie } : {}), body: { endsOn: null, reason: 'Skeleton' } }),
    prepare: async () => {
      const id = await sweepAppointment({ endsOn: addDays(lagosToday(new Date()), 30) });
      return {
        req: { method: 'POST', host: A, url: `/api/v1/appointments/${id}/extend`, cookie: await staffSession(), body: { endsOn: null, reason: 'Renewed' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id, endsOn: null });
        },
      };
    },
  },
  'POST /api/v1/appointments/:id/cancel': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/appointments/${randomUUID()}/cancel`, ...(cookie ? { cookie } : {}), body: { reason: 'Skeleton' } }),
    prepare: async () => {
      const id = await sweepAppointment();
      return {
        req: { method: 'POST', host: A, url: `/api/v1/appointments/${id}/cancel`, cookie: await staffSession(), body: { reason: 'A mistake' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id, cancelled: true });
        },
      };
    },
  },
  'GET /api/v1/offices': {
    auth: 'session',
    classes: ['collection'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/offices', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/offices', cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect((json(r).data as { id: string }[]).map((o) => o.id)).toContain(stf.hodOffice);
      },
    }),
  },
  'GET /api/v1/offices/vacancies': {
    auth: 'session',
    classes: ['collection'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/offices/vacancies', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/offices/vacancies', cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        const rows = json(r).data as { office: { id: string }; unit: { id: string } | null }[];
        expect(rows.length).toBeGreaterThan(0);
        // Every unit named is tenant A's own.
        expect(JSON.stringify(rows)).not.toContain(stf.markerB);
      },
    }),
  },
  'PUT /api/v1/offices/:key': {
    auth: 'session',
    classes: ['keyed'],
    strictBody: true,
    skeleton: (cookie) => ({
      method: 'PUT',
      host: A,
      url: '/api/v1/offices/sweep_skeleton',
      ...(cookie ? { cookie } : {}),
      body: { name: 'Skeleton', scope: 'INSTITUTION', singleHolder: false, unitTypes: [], roleKey: null, status: 'ARCHIVED' },
      headers: { 'if-match': '"v0"' },
    }),
    prepare: async () => {
      // A new office of the sweep's own, archived from the start, granting nothing.
      const key = `sweep_${run.toLowerCase()}_${randomBytes(3).toString('hex')}`;
      return {
        req: {
          method: 'PUT',
          host: A,
          url: `/api/v1/offices/${key}`,
          cookie: await staffSession(),
          body: { name: `Sweep ${key}`, scope: 'INSTITUTION', singleHolder: false, unitTypes: [], roleKey: null, status: 'ARCHIVED' },
          headers: { 'if-match': '"v0"' },
        },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ key, status: 'ARCHIVED', role: null, holdersAffected: 0 });
        },
      };
    },
  },
  'GET /api/v1/governance-bodies': {
    auth: 'session',
    classes: ['collection'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/governance-bodies', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/governance-bodies', cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect((json(r).data as { id: string }[]).map((b) => b.id)).toContain(stf.body);
      },
    }),
  },
  'POST /api/v1/governance-bodies': {
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/governance-bodies', ...(cookie ? { cookie } : {}), body: { name: 'Skeleton board', kind: 'ACADEMIC', scope: 'UNIT' }, headers: { 'idempotency-key': randomUUID() } }),
    prepare: async () => {
      const name = `Sweep board ${run} ${randomBytes(3).toString('hex')}`;
      return {
        req: { method: 'POST', host: A, url: '/api/v1/governance-bodies', cookie: await staffSession(), body: { name, kind: 'ACADEMIC', scope: 'UNIT' }, headers: { 'idempotency-key': randomUUID() } },
        verify: (r) => {
          expectStatus(r, 201);
          expect(json(r)).toMatchObject({ name, kind: 'ACADEMIC', scope: 'UNIT', status: 'ACTIVE', members: [] });
        },
      };
    },
  },
  'GET /api/v1/governance-bodies/:id': {
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: `/api/v1/governance-bodies/${stf.body}`, ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: `/api/v1/governance-bodies/${stf.body}`, cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect(json(r)).toMatchObject({ id: stf.body, key: 'senate' });
      },
    }),
  },
  'PATCH /api/v1/governance-bodies/:id': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'PATCH', host: A, url: `/api/v1/governance-bodies/${stf.body}`, ...(cookie ? { cookie } : {}), body: { name: 'Skeleton' }, headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      const id = await sweepBody();
      const name = `Renamed board ${run} ${randomBytes(3).toString('hex')}`;
      return {
        req: { method: 'PATCH', host: A, url: `/api/v1/governance-bodies/${id}`, cookie: await staffSession(), body: { name, status: 'ARCHIVED' }, headers: { 'if-match': '"v1"' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id, name, status: 'ARCHIVED', version: 2 });
        },
      };
    },
  },
  'POST /api/v1/governance-bodies/:id/members': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({
      method: 'POST',
      host: A,
      url: `/api/v1/governance-bodies/${stf.body}/members`,
      ...(cookie ? { cookie } : {}),
      body: { staffId: stf.marker, position: 'MEMBER', startsOn: lagosToday(new Date()) },
      headers: { 'idempotency-key': randomUUID() },
    }),
    prepare: async () => {
      const id = await sweepBody();
      const s = await sweepStaff();
      return {
        req: { method: 'POST', host: A, url: `/api/v1/governance-bodies/${id}/members`, cookie: await staffSession(), body: { staffId: s.id, unitId: stf.dept, position: 'CHAIR', startsOn: lagosToday(new Date()) }, headers: { 'idempotency-key': randomUUID() } },
        verify: (r) => {
          expectStatus(r, 201);
          expect(json(r)).toMatchObject({ staff: { id: s.id }, unit: { id: stf.dept }, position: 'CHAIR', endsOn: null });
        },
      };
    },
  },
  'POST /api/v1/governance-bodies/:id/members/:memberId/end': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/governance-bodies/${stf.body}/members/${randomUUID()}/end`, ...(cookie ? { cookie } : {}), body: { reason: 'Skeleton' } }),
    prepare: async () => {
      const id = await sweepBody();
      const s = await sweepStaff();
      const cookie = await staffSession();
      const m = await send({ method: 'POST', host: A, url: `/api/v1/governance-bodies/${id}/members`, cookie, body: { staffId: s.id, unitId: stf.dept, position: 'MEMBER', startsOn: addDays(lagosToday(new Date()), -10) }, headers: { 'idempotency-key': randomUUID() } });
      expectStatus(m, 201);
      const memberId = String(json(m).id);
      return {
        req: { method: 'POST', host: A, url: `/api/v1/governance-bodies/${id}/members/${memberId}/end`, cookie, body: { reason: 'Term ended' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id: memberId, endsOn: lagosToday(new Date()) });
        },
      };
    },
  },

  // Spec 0047: programmes, accreditation and the academic lists. Reading programmes isn't limited by scope (Q24); every
  // write is on a programme or a list entry of the sweep's own.
  'GET /api/v1/catalogue/settings': {
    auth: 'session',
    classes: ['collection'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/catalogue/settings', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/catalogue/settings', cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect((json(r).qualifications as { id: string }[]).map((q) => q.id)).toContain(cat.bsc);
      },
    }),
  },
  'PUT /api/v1/catalogue/settings/qualifications/:key': listWrite('qualifications', sweepQualification),
  'PUT /api/v1/catalogue/settings/entry-modes/:key': listWrite('entry-modes', (key) => ({ ...sweepEntry(key), families: ['bachelor'] })),
  'PUT /api/v1/catalogue/settings/course-levels/:key': listWrite('course-levels', sweepEntry),
  'PUT /api/v1/catalogue/settings/course-tags/:key': listWrite('course-tags', sweepEntry),
  'PUT /api/v1/catalogue/settings/teaching-subjects/:key': listWrite('teaching-subjects', (key) => ({ ...sweepEntry(key), unitId: stf.dept })),
  'GET /api/v1/catalogue/desk': {
    auth: 'session',
    classes: ['self'],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/catalogue/desk', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: '/api/v1/catalogue/desk', cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        // Counts only, never a programme or an equivalence; the registrar records accreditation and approves equivalences
        // (spec 0047 PR D2), so none is null.
        const d = json(r) as { accreditationEnding: number; accreditationNone: number; equivalencesToDecide: number };
        expect(Object.keys(d).sort()).toEqual(['accreditationEnding', 'accreditationNone', 'equivalencesToDecide']);
        expect([typeof d.accreditationEnding, typeof d.accreditationNone, typeof d.equivalencesToDecide]).toEqual(['number', 'number', 'number']);
      },
    }),
  },
  'GET /api/v1/programmes': {
    auth: 'session',
    classes: ['collection'],
    strictQuery: true,
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/programmes', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: `/api/v1/programmes?q=${encodeURIComponent(cat.name)}&limit=100`, cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect(checkCollection('GET /api/v1/programmes', json(r), [cat.name], [...bMarkers(), cat.nameB])).toEqual([]);
      },
    }),
  },
  'POST /api/v1/programmes': {
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/programmes', ...(cookie ? { cookie } : {}), body: programmeBody(), headers: { 'idempotency-key': randomUUID() } }),
    prepare: async () => {
      const body = programmeBody();
      return {
        req: { method: 'POST', host: A, url: '/api/v1/programmes', cookie: await catSession(), body, headers: { 'idempotency-key': randomUUID() } },
        verify: (r) => {
          expectStatus(r, 201);
          expect(json(r)).toMatchObject({ name: body.name, status: 'PLANNED', owner: { id: stf.dept } });
        },
      };
    },
  },
  'GET /api/v1/programmes/:id': programmeRead('', () => ({ id: cat.programme, can: { manage: true } }), true),
  'GET /api/v1/programmes/:id/history': programmeRead('/history', () => ({ detailed: true, data: [{ kinds: ['CREATED'] }] })),
  'GET /api/v1/programmes/:id/accreditation': programmeRead('/accreditation', () => ({ data: [{ id: cat.record }] })),
  'PATCH /api/v1/programmes/:id': programmeWrite('PATCH', '', () => ({ description: 'Changed' }), { description: 'Changed', version: 1 }),
  'POST /api/v1/programmes/:id/owner': programmeWrite('POST', '/owner', () => ({ ownerId: stf.joint, reason: 'Moved' }), { version: 1 }),
  'POST /api/v1/programmes/:id/status': programmeWrite('POST', '/status', () => ({ status: 'CLOSED', reason: 'Closed' }), { status: 'CLOSED' }),
  // Its code locked, as an issued identifier would (nothing in S4 issues one yet).
  'POST /api/v1/programmes/:id/code': programmeWrite('POST', '/code', () => ({ code: orgCode(), reason: 'Renumbered' }), { codeLocked: true }, async (id) => {
    const code = orgCode();
    await db('A').programmeCode.create({ data: { tenantId: tenant.A, code, programmeId: id } });
    await db('A').programme.update({ where: { id }, data: { code, codeLockedAt: new Date() } });
  }),
  'PUT /api/v1/programmes/:id/participants': programmeWrite('PUT', '/participants', () => ({ unitIds: [stf.joint] }), { version: 1 }),
  'PUT /api/v1/programmes/:id/entry-routes': programmeWrite('PUT', '/entry-routes', () => ({ routes: [{ entryModeId: cat.utme, entryLevel: 1 }] }), { entryRoutes: [{ entryLevel: 1, durationSemesters: 8 }] }),
  'PUT /api/v1/programmes/:id/options': programmeWrite('PUT', '/options', () => ({ options: [{ name: 'Sweep option' }] }), { options: [{ label: 'Sweep option', status: 'ACTIVE' }] }),
  // A university has no ND: none to set, and setting none succeeds.
  'PUT /api/v1/programmes/:id/progressions': programmeWrite('PUT', '/progressions', () => ({ leadsTo: [] }), { leadsTo: [] }),
  'GET /api/v1/courses': ownList('/api/v1/courses', () => `/api/v1/courses?q=${encodeURIComponent(crs.title)}&limit=100`, () => crs.title, () => [crs.titleB, crs.courseB]),
  'POST /api/v1/courses': ownCreate('/api/v1/courses', catSession, courseBody, { code: 'ZZZ 101', title: 'Skeleton', creditUnits: 3, ownerId: randomUUID() }, { status: 'ACTIVE', creditUnits: 3 }),
  'GET /api/v1/courses/:id': ownRead(() => `/api/v1/courses/${crs.course}`, '/api/v1/courses/:id', () => ({ id: crs.course, can: { manage: true } }), true),
  'GET /api/v1/courses/:id/history': ownRead(() => `/api/v1/courses/${crs.course}/history`, '/api/v1/courses/:id/history', () => ({ detailed: true, data: [{ kinds: ['CREATED'] }] })),
  'PATCH /api/v1/courses/:id': ownWrite('PATCH', 'courses/:id', sweepCourse, catSession, { description: 'Changed' }, { description: 'Changed', version: 1 }),
  'POST /api/v1/courses/:id/retire': ownWrite('POST', 'courses/:id/retire', sweepCourse, catSession, { reason: 'Not taught' }, { status: 'RETIRED', version: 1 }),
  'POST /api/v1/courses/:id/reactivate': ownWrite('POST', 'courses/:id/reactivate', async () => {
    const id = await sweepCourse();
    expectStatus(await send({ method: 'POST', host: A, url: `/api/v1/courses/${id}/retire`, cookie: await catSession(), body: { reason: 'Not taught' }, headers: { 'if-match': '"v0"' } }), 200);
    return id;
  }, catSession, { reason: 'Taught again' }, { status: 'ACTIVE', version: 2 }, '"v1"'),
  'GET /api/v1/equivalences': ownList('/api/v1/equivalences', () => `/api/v1/equivalences?courseId=${crs.course}`, () => crs.equivalence, () => [crs.titleB, crs.equivalenceB]),
  'GET /api/v1/equivalences/:id': ownRead(() => `/api/v1/equivalences/${crs.equivalence}`, '/api/v1/equivalences/:id', () => ({ id: crs.equivalence, detailed: true })),
  'POST /api/v1/equivalences': ownCreate(
    '/api/v1/equivalences',
    () => regA.session,
    equivalenceBody,
    { passed: [randomUUID()], countsAs: [randomUUID()], oneWay: false, appliesFrom: '2025/2026', reason: 'Skeleton' },
    { status: 'PROPOSED', passedUnits: 3, countsAsUnits: 3 },
  ),
  'POST /api/v1/equivalences/:id/withdraw': ownWrite('POST', 'equivalences/:id/withdraw', sweepEquivalence, () => regA.session, null, { status: 'WITHDRAWN', version: 1 }),
  'POST /api/v1/equivalences/:id/propose-end': ownWrite('POST', 'equivalences/:id/propose-end', approved, () => regA.session, { endsFrom: '2027/2028', reason: 'Replaced' }, { status: 'APPROVED', endsFrom: null, version: 2 }, '"v1"'),
  'POST /api/v1/equivalences/:id/approve': ownWrite('POST', 'equivalences/:id/approve', sweepEquivalence, catSession, approval, { status: 'APPROVED', approval, version: 1 }),
  'POST /api/v1/equivalences/:id/reject': ownWrite('POST', 'equivalences/:id/reject', sweepEquivalence, catSession, { reason: 'Not the same' }, { status: 'REJECTED', version: 1 }),
  'GET /api/v1/curricula': { ...ownList('/api/v1/curricula', () => `/api/v1/curricula?programmeId=${cur.programme}`, () => cur.published, () => [cur.versionB, cur.labelB]), academics: true },
  'GET /api/v1/curricula/for': { ...ownRead(() => `/api/v1/curricula/for?programmeId=${cur.programme}&cohort=2030%2F2031`, '/api/v1/curricula/for', () => ({ curriculum: { id: cur.published } }), true), academics: true },
  'GET /api/v1/curricula/:id': { ...ownRead(() => `/api/v1/curricula/${cur.published}`, '/api/v1/curricula/:id', () => ({ id: cur.published, status: 'PUBLISHED', checks: null })), academics: true },
  'GET /api/v1/curricula/:id/changes': { ...ownRead(() => `/api/v1/curricula/${cur.published}/changes`, '/api/v1/curricula/:id/changes', () => ({ from: null })), academics: true },
  'POST /api/v1/curricula': { ...ownCreate('/api/v1/curricula', () => curA.session, curriculumBody, { programmeId: randomUUID(), cohort: '2025/2026' }, { status: 'DRAFT', cohort: '2025/2026' }), academics: true },
  'POST /api/v1/curricula/:id/copy': {
    academics: true,
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/curricula/${randomUUID()}/copy`, ...(cookie ? { cookie } : {}), body: { cohort: '2026/2027' }, headers: { 'idempotency-key': randomUUID() } }),
    prepare: () => ({
      req: { method: 'POST', host: A, url: `/api/v1/curricula/${cur.published}/copy`, cookie: curA.session, body: { cohort: '2026/2027' }, headers: { 'idempotency-key': randomUUID() } },
      verify: (r) => {
        expectStatus(r, 201);
        expect(json(r)).toMatchObject({ status: 'DRAFT', copiedFrom: { id: cur.published } });
      },
    }),
  },
  'PATCH /api/v1/curricula/:id': { ...ownWrite('PATCH', 'curricula/:id', sweepCurriculum, () => curA.session, { notes: 'Changed' }, { notes: 'Changed', version: 1 }), academics: true },
  'PUT /api/v1/curricula/:id/contents': { ...ownWrite('PUT', 'curricula/:id/contents', sweepCurriculum, () => curA.session, EMPTY_CONTENTS, { entries: [], version: 1 }), academics: true },
  'DELETE /api/v1/curricula/:id': {
    academics: true,
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'DELETE', host: A, url: `/api/v1/curricula/${randomUUID()}`, ...(cookie ? { cookie } : {}), headers: { 'if-match': '"v0"' } }),
    prepare: async () => {
      const id = await sweepCurriculum();
      return { req: { method: 'DELETE', host: A, url: `/api/v1/curricula/${id}`, cookie: curA.session, headers: { 'if-match': '"v0"' } }, verify: (r) => expectStatus(r, 204) };
    },
  },
  'POST /api/v1/curricula/:id/submit': { ...ownWrite('POST', 'curricula/:id/submit', readyCurriculum, () => curA.session, null, { status: 'IN_REVIEW' }, '"v1"'), academics: true },
  'POST /api/v1/curricula/:id/withdraw': { ...ownWrite('POST', 'curricula/:id/withdraw', submittedCurriculum, () => curA.session, null, { status: 'DRAFT' }, '"v2"'), academics: true },
  'POST /api/v1/curricula/:id/approve': { ...ownWrite('POST', 'curricula/:id/approve', submittedCurriculum, holderSession, {}, { status: 'IN_REVIEW' }, '"v2"'), academics: true },
  // Spec 0048 D2a: a document on a stage's decision, read by the HOD who decided it with that document.
  'GET /api/v1/curricula/:id/documents/:fileId': {
    academics: true,
    auth: 'session',
    classes: [],
    skeleton: (cookie) => ({ method: 'GET', host: A, url: `/api/v1/curricula/${randomUUID()}/documents/${randomUUID()}`, ...(cookie ? { cookie } : {}) }),
    prepare: async () => {
      const id = await submittedCurriculum();
      const holder = review.holder;
      if (!holder) throw new Error('the review holder is set up in beforeAll');
      const file = await uploadFile(holder, `minutes-${randomBytes(3).toString('hex')}.pdf`);
      expectStatus(await send({ method: 'POST', host: A, url: `/api/v1/curricula/${id}/approve`, cookie: await holderSession(), body: { documents: [file] }, headers: { 'if-match': '"v2"' } }), 200);
      return {
        req: { method: 'GET', host: A, url: `/api/v1/curricula/${id}/documents/${file}`, cookie: holder.session },
        verify: (r) => {
          expectStatus(r, 200);
          expect(r.headers['content-type']).toBe('application/pdf');
          expect(r.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
        },
      };
    },
  },
  'POST /api/v1/curricula/:id/return': { ...ownWrite('POST', 'curricula/:id/return', submittedCurriculum, holderSession, { comment: 'Correct it' }, { status: 'RETURNED' }, '"v2"'), academics: true },
  'POST /api/v1/curricula/:id/reject': { ...ownWrite('POST', 'curricula/:id/reject', submittedCurriculum, holderSession, { comment: 'Not this one' }, { status: 'REJECTED' }, '"v2"'), academics: true },
  'POST /api/v1/curricula/:id/publish': { ...ownWrite('POST', 'curricula/:id/publish', approvedCurriculum, catSession, null, { status: 'PUBLISHED' }, '"v1"'), academics: true },
  'POST /api/v1/curricula/:id/regulator-decisions': {
    academics: true,
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/curricula/${randomUUID()}/regulator-decisions`, ...(cookie ? { cookie } : {}), body: { regulator: 'nuc', outcome: 'APPROVED', decidedOn: '2026-01-15' } }),
    prepare: () => ({
      req: { method: 'POST', host: A, url: `/api/v1/curricula/${cur.published}/regulator-decisions`, cookie: regA.session, body: { regulator: 'nuc', outcome: 'APPROVED', decidedOn: '2026-01-15' } },
      verify: (r) => {
        expectStatus(r, 201);
        expect(json(r)).toMatchObject({ id: cur.published, regulatorDecisions: expect.arrayContaining([expect.objectContaining({ regulator: 'nuc' })]) });
      },
    }),
  },
  'GET /api/v1/curriculum/chain': { ...ownRead(() => '/api/v1/curriculum/chain', '/api/v1/curriculum/chain', () => ({ canManage: true })), academics: true },
  'PUT /api/v1/curriculum/chain': {
    academics: true,
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'PUT', host: A, url: '/api/v1/curriculum/chain', ...(cookie ? { cookie } : {}), body: { stages: [{ holder: { kind: 'OFFICE', key: 'department_head' }, enabled: true }] }, headers: { 'if-match': '"v0"' } }),
    // The chain as it is, saved again: the sweep changes nothing other routes rely on.
    prepare: async () => {
      const chain = await forTenant(tenantMigrator, tenant.A).approvalChain.findFirstOrThrow({
        where: { key: 'curriculum' },
        select: { version: true, stages: { orderBy: { position: 'asc' }, select: { holderKind: true, holderKey: true, enabled: true } } },
      });
      const stages = chain.stages.map((x) => ({ holder: { kind: x.holderKind, key: x.holderKey }, enabled: x.enabled }));
      return {
        req: { method: 'PUT', host: A, url: '/api/v1/curriculum/chain', cookie: await catSession(), body: { stages }, headers: { 'if-match': `"v${String(chain.version)}"` } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ version: chain.version + 1, canManage: true });
        },
      };
    },
  },
  'GET /api/v1/curriculum/desk': { ...ownRead(() => '/api/v1/curriculum/desk', '/api/v1/curriculum/desk', () => ({ toPublish: { count: expect.any(Number) } })), academics: true },
  'GET /api/v1/accreditation': {
    auth: 'session',
    classes: ['collection'],
    strictQuery: true,
    skeleton: (cookie) => ({ method: 'GET', host: A, url: '/api/v1/accreditation', ...(cookie ? { cookie } : {}) }),
    prepare: () => ({
      req: { method: 'GET', host: A, url: `/api/v1/accreditation?programmeId=${cat.programme}`, cookie: regA.session },
      verify: (r) => {
        expectStatus(r, 200);
        expect(checkCollection('GET /api/v1/accreditation', json(r), [cat.record], [...bMarkers(), cat.nameB, cat.recordB])).toEqual([]);
      },
    }),
  },
  'POST /api/v1/accreditation': {
    auth: 'session',
    classes: ['self'],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: '/api/v1/accreditation', ...(cookie ? { cookie } : {}), body: recordBody(cat.programme), headers: { 'idempotency-key': randomUUID() } }),
    prepare: async () => {
      const programmeId = await sweepProgramme();
      return {
        req: { method: 'POST', host: A, url: '/api/v1/accreditation', cookie: await catSession(), body: recordBody(programmeId), headers: { 'idempotency-key': randomUUID() } },
        verify: (r) => {
          expectStatus(r, 201);
          expect(json(r)).toMatchObject({ programme: { id: programmeId }, decision: 'FULL', voidedAt: null });
        },
      };
    },
  },
  'POST /api/v1/accreditation/:id/void': {
    auth: 'session',
    classes: [],
    strictBody: true,
    skeleton: (cookie) => ({ method: 'POST', host: A, url: `/api/v1/accreditation/${randomUUID()}/void`, ...(cookie ? { cookie } : {}), body: { reason: 'Skeleton' } }),
    prepare: async () => {
      const id = await sweepRecord(await sweepProgramme());
      return {
        req: { method: 'POST', host: A, url: `/api/v1/accreditation/${id}/void`, cookie: await catSession(), body: { reason: 'A mistake' } },
        verify: (r) => {
          expectStatus(r, 200);
          expect(json(r)).toMatchObject({ id, voidReason: 'A mistake' });
        },
      };
    },
  },

  // Spec 0049: the calendar (Core).
  'GET /api/v1/calendar': ownRead(() => '/api/v1/calendar', '/api/v1/calendar', () => ({})),
  'GET /api/v1/calendar/types': { ...ownRead(() => '/api/v1/calendar/types', '/api/v1/calendar/types', () => ({ canManage: true })) },
  'PUT /api/v1/calendar/period-types/:key': calWrite('PUT', () => '/api/v1/calendar/period-types/sweep_none', () => Promise.resolve({ url: `/api/v1/calendar/period-types/sweep_${run.toLowerCase()}_${String(++cal.n)}`, headers: { 'if-match': '"v0"' }, body: { name: 'Sweep leave', status: 'ACTIVE' } }), 200, { special: true }, { name: 'x', status: 'ACTIVE' }),
  'PUT /api/v1/calendar/window-types/:key': calWrite('PUT', () => '/api/v1/calendar/window-types/sweep_none', () => Promise.resolve({ url: `/api/v1/calendar/window-types/sweep_${run.toLowerCase()}_${String(++cal.n)}`, headers: { 'if-match': '"v0"' }, body: { name: 'Sweep window', status: 'ACTIVE' } }), 200, { needsPeriod: null }, { name: 'x', status: 'ACTIVE' }),
  'GET /api/v1/calendar/sessions': ownRead(() => '/api/v1/calendar/sessions', '/api/v1/calendar/sessions', () => ({ canManage: true })),
  'POST /api/v1/calendar/sessions': ownCreate('/api/v1/calendar/sessions', () => calA.session, calSessionBody, { name: '2900/2901', startDay: '2900-09-01', endDay: '2901-08-31' }, { status: 'DRAFT' }),
  'GET /api/v1/calendar/sessions/:id': ownRead(() => `/api/v1/calendar/sessions/${cal.session}`, '/api/v1/calendar/sessions/:id', () => ({ id: cal.session })),
  'PATCH /api/v1/calendar/sessions/:id': calWrite('PATCH', (id) => `/api/v1/calendar/sessions/${id}`, async () => {
    const s = await calSession();
    return { url: `/api/v1/calendar/sessions/${s.id}`, headers: { 'if-match': '"v0"' }, body: { endDay: `${String(s.year + 1)}-08-30` } };
  }, 200, { status: 'DRAFT' }, { endDay: '2901-08-30' }),
  'DELETE /api/v1/calendar/sessions/:id': calWrite('DELETE', (id) => `/api/v1/calendar/sessions/${id}`, async () => ({ url: `/api/v1/calendar/sessions/${(await calSession()).id}`, headers: { 'if-match': '"v0"' } }), 204, {}),
  'POST /api/v1/calendar/sessions/:id/schedule': calWrite('POST', (id) => `/api/v1/calendar/sessions/${id}/schedule`, async () => ({ url: `/api/v1/calendar/sessions/${(await calSession()).id}/schedule`, headers: { 'if-match': '"v0"' } }), 200, { status: 'SCHEDULED' }),
  'POST /api/v1/calendar/sessions/:id/activate': calWrite('POST', (id) => `/api/v1/calendar/sessions/${id}/activate`, async () => {
    const s = await calSession();
    await calSemester(s);
    await calSchedule(s.id);
    return { url: `/api/v1/calendar/sessions/${s.id}/activate`, headers: { 'if-match': '"v1"' }, stepUp: true };
  }, 200, { status: 'ACTIVE' }),
  'POST /api/v1/calendar/sessions/:id/archive': calWrite('POST', (id) => `/api/v1/calendar/sessions/${id}/archive`, async () => {
    const done = await calActive();
    await calActive(); // completes `done`
    const v = (await db('A').academicSession.findUniqueOrThrow({ where: { id: done.id }, select: { version: true } })).version;
    return { url: `/api/v1/calendar/sessions/${done.id}/archive`, headers: { 'if-match': `"v${String(v)}"` } };
  }, 200, { status: 'ARCHIVED' }),
  'POST /api/v1/calendar/sessions/:id/periods': calWrite('POST', (id) => `/api/v1/calendar/sessions/${id}/periods`, async () => {
    const s = await calSession();
    return { url: `/api/v1/calendar/sessions/${s.id}/periods`, body: { typeKey: 'semester', number: 1, name: 'First Semester', startDay: `${String(s.year)}-09-01`, endDay: `${String(s.year + 1)}-01-31` } };
  }, 201, { number: 1, status: 'SCHEDULED' }, { typeKey: 'semester', number: 1, name: 'x', startDay: '2900-09-01', endDay: '2901-01-31' }),
  'PATCH /api/v1/calendar/periods/:id': calWrite('PATCH', (id) => `/api/v1/calendar/periods/${id}`, async () => ({ url: `/api/v1/calendar/periods/${await calSemester(await calSession())}`, headers: { 'if-match': '"v0"' }, body: { name: 'Harmattan Semester' } }), 200, { name: 'Harmattan Semester' }, { name: 'x' }),
  'DELETE /api/v1/calendar/periods/:id': calWrite('DELETE', (id) => `/api/v1/calendar/periods/${id}`, async () => ({ url: `/api/v1/calendar/periods/${await calSemester(await calSession())}`, headers: { 'if-match': '"v0"' } }), 204, {}),
  'POST /api/v1/calendar/periods/:id/start': calWrite('POST', (id) => `/api/v1/calendar/periods/${id}/start`, async () => {
    const s = await calSession();
    await calSemester(s, 1);
    const second = await calSemester(s, 2);
    await calSchedule(s.id);
    expectStatus(await send({ method: 'POST', host: A, url: `/api/v1/calendar/sessions/${s.id}/activate`, cookie: await calStepUp(), headers: { 'if-match': '"v1"' } }), 200);
    return { url: `/api/v1/calendar/periods/${second}/start`, headers: { 'if-match': '"v0"' }, stepUp: true };
  }, 200, { number: 2, status: 'ACTIVE' }),
  'POST /api/v1/calendar/sessions/:id/windows': calWrite('POST', (id) => `/api/v1/calendar/sessions/${id}/windows`, async () => {
    const s = await calSession();
    return { url: `/api/v1/calendar/sessions/${s.id}/windows`, headers: { 'idempotency-key': randomUUID() }, body: { typeKey: 'clearance', opensOn: `${String(s.year)}-10-01`, closesOn: `${String(s.year)}-10-20` } };
  }, 201, { typeKey: 'clearance', state: 'UPCOMING' }, { typeKey: 'clearance', opensOn: '2900-10-01', closesOn: '2900-10-20' }),
  'GET /api/v1/calendar/windows/:id': ownRead(() => `/api/v1/calendar/windows/${cal.window}`, '/api/v1/calendar/windows/:id', () => ({ id: cal.window, canManage: true })),
  'PATCH /api/v1/calendar/windows/:id': calWrite('PATCH', (id) => `/api/v1/calendar/windows/${id}`, async () => {
    const s = await calSession();
    return { url: `/api/v1/calendar/windows/${await calWindow(s)}`, headers: { 'if-match': '"v0"' }, body: { closesOn: `${String(s.year)}-10-25` } };
  }, 200, { state: 'UPCOMING' }, { closesOn: '2900-10-25' }),
  'DELETE /api/v1/calendar/windows/:id': calWrite('DELETE', (id) => `/api/v1/calendar/windows/${id}`, async () => ({ url: `/api/v1/calendar/windows/${await calWindow(await calSession())}`, headers: { 'if-match': '"v0"' } }), 204, {}),
  'POST /api/v1/calendar/windows/:id/close': calWrite('POST', (id) => `/api/v1/calendar/windows/${id}/close`, async () => {
    // A window type of its own each time, in the session spanning today: open now, so it can be closed.
    const key = `swclose_${run.toLowerCase()}_${String(++cal.n)}`;
    expectStatus(await send({ method: 'PUT', host: A, url: `/api/v1/calendar/window-types/${key}`, cookie: calA.session, body: { name: 'Sweep close', status: 'ACTIVE' }, headers: { 'if-match': '"v0"' } }), 200);
    const id = await made(`/api/v1/calendar/sessions/${cal.now}/windows`, calA.session, { typeKey: key, opensOn: lagosDayNow(-1), closesOn: lagosDayNow(5) });
    return { url: `/api/v1/calendar/windows/${id}/close`, headers: { 'if-match': '"v0"' }, body: { reason: 'Closed by the sweep' }, stepUp: true };
  }, 200, { state: 'CLOSED' }, { reason: 'x' }),
  'POST /api/v1/calendar/windows/:id/overrides': calWrite('POST', (id) => `/api/v1/calendar/windows/${id}/overrides`, async () => {
    const s = await calSession();
    return { url: `/api/v1/calendar/windows/${await calWindow(s)}/overrides`, headers: { 'if-match': '"v0"' }, body: { unitId: org.sci, opensOn: `${String(s.year)}-10-01`, closesOn: `${String(s.year)}-10-22`, reason: 'Faculty request' } };
  }, 200, { overrides: 1 }, { unitId: randomUUID(), opensOn: '2900-10-01', closesOn: '2900-10-22', reason: 'x' }),
  'POST /api/v1/calendar/overrides/:id/remove': calWrite('POST', (id) => `/api/v1/calendar/overrides/${id}/remove`, async () => {
    const s = await calSession();
    const w = await calWindow(s);
    expectStatus(await send({ method: 'POST', host: A, url: `/api/v1/calendar/windows/${w}/overrides`, cookie: calA.session, body: { unitId: org.sci, opensOn: `${String(s.year)}-10-01`, closesOn: `${String(s.year)}-10-22`, reason: 'Faculty request' }, headers: { 'if-match': '"v0"' } }), 200);
    const o = (await db('A').calendarWindowOverride.findFirstOrThrow({ where: { windowId: w }, select: { id: true } })).id;
    return { url: `/api/v1/calendar/overrides/${o}/remove`, headers: { 'if-match': '"v1"' }, body: {} };
  }, 200, { overrides: 0 }, {}),
  'GET /api/v1/calendar/windows/:id/applies': ownRead(() => `/api/v1/calendar/windows/${cal.window}/applies?programmeId=${cat.programme}`, '/api/v1/calendar/windows/:id/applies', () => ({ decidedBy: { kind: 'WINDOW' } }), true),
  'GET /api/v1/calendar/applies': ownRead(() => `/api/v1/calendar/applies?programmeId=${cat.programme}`, '/api/v1/calendar/applies', () => ({}), true),
  // Spec 0049 PR B: the rollover.
  'GET /api/v1/calendar/rollover': ownRead(() => '/api/v1/calendar/rollover', '/api/v1/calendar/rollover', () => ({})),
  'POST /api/v1/calendar/rollover': ownCreate('/api/v1/calendar/rollover', () => calA.session, async () => ({ targetName: (await rollTarget()).name }), { targetName: '2900/2901' }, { status: 'DRY_RUN', operations: [{ key: 'prepare' }, { key: 'check' }, { key: 'activate' }] }),
  'GET /api/v1/calendar/rollover/:id': ownRead(() => `/api/v1/calendar/rollover/${cal.rollover}`, '/api/v1/calendar/rollover/:id', () => ({ id: cal.rollover, status: 'DRY_RUN' })),
  'POST /api/v1/calendar/rollover/:id/confirm': calWrite('POST', (id) => `/api/v1/calendar/rollover/${id}/confirm`, async () => {
    const r = await rollDryRun();
    return { url: `/api/v1/calendar/rollover/${r.id}/confirm`, headers: { 'idempotency-key': randomUUID() }, body: { planDigest: r.planDigest }, stepUp: true };
  }, 200, { status: 'CONFIRMED' }, { planDigest: '0'.repeat(64) }),
  'POST /api/v1/calendar/rollover/:id/activate': calWrite('POST', (id) => `/api/v1/calendar/rollover/${id}/activate`, async () => {
    // A target with a semester, scheduled; the run confirmed, then moved to its pause as the worker would (no worker here).
    const t = await rollTarget();
    await calSemester(t);
    await calSchedule(t.id);
    const r = await rollDryRun(t.name);
    expectStatus(await send({ method: 'POST', host: A, url: `/api/v1/calendar/rollover/${r.id}/confirm`, cookie: await calStepUp(), body: { planDigest: r.planDigest }, headers: { 'idempotency-key': randomUUID() } }), 200);
    await db('A').rolloverRun.update({ where: { id: r.id }, data: { status: 'RUNNING' } });
    await db('A').rolloverRun.update({ where: { id: r.id }, data: { status: 'AWAITING_ACTIVATION', targetSessionId: t.id } });
    const v = json(await send({ method: 'GET', host: A, url: `/api/v1/calendar/rollover/${r.id}`, cookie: calA.session })) as { version: number; activation: { digest: string } };
    return { url: `/api/v1/calendar/rollover/${r.id}/activate`, headers: { 'if-match': `"v${String(v.version)}"` }, body: { planDigest: v.activation.digest }, stepUp: true };
  }, 200, { status: 'RUNNING' }, { planDigest: '0'.repeat(64) }),
  'POST /api/v1/calendar/rollover/:id/cancel': calWrite('POST', (id) => `/api/v1/calendar/rollover/${id}/cancel`, async () => {
    const r = await rollDryRun();
    return { url: `/api/v1/calendar/rollover/${r.id}/cancel`, headers: { 'if-match': `"v${String(r.version)}"` } };
  }, 200, { status: 'CANCELLED' }),

  // Synthetic negative controls (RS8). Registered only in this test app.
  'GET /api/v1/__test/leaky-user/:id': { auth: 'session', classes: ['resource'], control: true },
  'GET /api/v1/__test/leaky-users': { auth: 'session', classes: ['collection'], control: true },
};

const real = Object.entries(DECLS).filter(([, d]) => !d.control);
const withCredential = real.filter(([, d]) => d.auth === 'session' || d.auth === 'restricted-session');
const RESTRICTED_ALLOWED = new Set(['POST /api/v1/auth/mfa/totp/enrol', 'POST /api/v1/auth/mfa/totp/confirm', 'POST /api/v1/auth/logout', 'GET /api/v1/auth/me']);

const coverage: Record<string, number> = {};
const count = (k: string) => (coverage[k] = (coverage[k] ?? 0) + 1);

// ---------------------------------------------------------------------------------------------------
beforeAll(async () => {
  // A stopped run's institution goes first, then this run's is made.
  await removeSweepInstitutions();
  sweepA = await makeSweepInstitution();
  A = sweepA.host;
  h = await createHarness({ demoId: sweepA.id });
  tenant.A = h.tenants.demo;
  tenant.B = h.tenants.poly;
  shardId = (await h.platform.tenant.findUniqueOrThrow({ where: { id: tenant.A } })).shardId;
  // Opposite product states in A and B (before the sweep app caches anything).
  const setProduct = (tenantId: string, product: string, enabled: boolean) =>
    h.platform.tenantProduct.update({ where: { tenantId_product: { tenantId, product } }, data: { enabled } });
  await setProduct(tenant.A, 'academics', true);
  await setProduct(tenant.A, 'admissions', false);
  await setProduct(tenant.B, 'admissions', true);

  config = loadConfig({ ...process.env, NODE_ENV: 'test' });
  const opts: CreateAppOptions = {
    extraControllers: [LeakyControlsController],
    extraProviders: [{ provide: LEAK_VICTIM, useValue: { tenantId: tenant.B, shardId } }],
    beforeInit: (f) => {
      captureRoutes(f, fastifyRoutes);
      attachConformance(f);
    },
  };
  app = await createApp(config, opts);

  markerUserA = (await user('A', 'STUDENT', { username: marker.userA })).id;
  markerUserB = (await user('B', 'STUDENT', { username: marker.userB, email: `${marker.userB.toLowerCase()}@poly.test` })).id;
  adminA = await mfaPerson('A', 'INSTITUTION_ADMIN');
  regA = await mfaPerson('A', 'REGISTRAR');
  regB = await mfaPerson('B', 'REGISTRAR');
  migrator = createPlatformClient(process.env.PLATFORM_MIGRATOR_URL!);
  noticeAuthor = (await migrator.platformUser.create({ data: { email: `sweep-${run.toLowerCase()}@staff.test`, displayName: 'Route sweep', role: 'READ_ONLY', isActive: false }, select: { id: true } })).id;
  noticeB = await publishNotice(tenant.B);
  scanner = h.workerCtx.get(FileScanWorker);
  fileA = await uploadFile(regA, FILE_A_NAME);
  fileA2 = await uploadFile(await mfaPerson('A', 'STUDENT'), `00FA2${run}.pdf`);
  fileB = await uploadFile(regB, FILE_B_NAME);
  tenantMigrator = createTenantShardClient(process.env.TENANT_POOL_01_MIGRATOR_URL!);
  exporterA = await mfaPerson('A', 'INSTITUTION_ADMIN');
  exportB = (await readyExport('B')).id;
  intA = await mfaPerson('A', 'INSTITUTION_ADMIN');
  await integrationsAtB();
  await clearLetterheadAtB(); // of a run that stopped halfway
  await publishedLetterhead('B', LH.mottoB, LH.addressB);
  // Spec 0042: the seed's units (A's Faculty of Science, B's school), and two faculties of the sweep's own.
  org.sci = (await db('A').orgUnit.findFirstOrThrow({ where: { code: 'SCI' }, select: { id: true } })).id;
  org.unitB = (await db('B').orgUnit.findFirstOrThrow({ where: { code: 'SICT' }, select: { id: true } })).id;
  org.department = (await db('A').unitType.findFirstOrThrow({ where: { key: 'department' }, select: { id: true } })).id;
  orgA = await mfaPerson('A', 'REGISTRAR');
  const faculty = (await db('A').unitType.findFirstOrThrow({ where: { key: 'faculty' }, select: { id: true } })).id;
  const root = (await db('A').orgUnit.findFirstOrThrow({ where: { parentId: null }, select: { id: true } })).id;
  org.parentA = await orgUnit({ parent: root, type: faculty, name: `Sweep ${run} faculty A` });
  org.parentB = await orgUnit({ parent: root, type: faculty, name: `Sweep ${run} faculty B` });

  // Spec 0044: the staff routes' people and records, and B's marker staff member and appointment (through B's API).
  staffAdminA = await mfaPerson('A', 'INSTITUTION_ADMIN');
  staffRegA = await mfaPerson('A', 'REGISTRAR');
  stf.dept = await orgUnit({ name: `Sweep ${run} staff department` });
  stf.joint = await orgUnit({ name: `Sweep ${run} joint department` });
  stf.hodOffice = (await db('A').office.findUniqueOrThrow({ where: { tenantId_key: { tenantId: tenant.A, key: 'department_head' } }, select: { id: true } })).id;
  stf.lecturer = (await db('A').role.findUniqueOrThrow({ where: { tenantId_key: { tenantId: tenant.A, key: 'LECTURER' } }, select: { id: true } })).id;
  stf.body = (await db('A').governanceBody.findUniqueOrThrow({ where: { tenantId_key: { tenantId: tenant.A, key: 'senate' } }, select: { id: true } })).id;
  stf.bodyB = (await db('B').governanceBody.findFirstOrThrow({ select: { id: true } })).id;
  stf.marker = (await sweepStaff()).id;
  stf.appointee = (await sweepStaff()).id;
  await sweepAppointment({ staffId: stf.appointee });
  stf.heldChange = await heldChange();
  const bCookie = await stepUp(regB);
  const madeB = await send({ method: 'POST', host: B, url: '/api/v1/staff', cookie: bCookie, body: { staffNumber: `SWB${run}`, surname: stf.markerB, firstName: 'Other', primaryUnitId: org.unitB }, headers: { 'idempotency-key': randomUUID() } });
  expectStatus(madeB, 201);
  stf.staffB = String(json(madeB).id);
  const deputy = (await db('B').office.findUniqueOrThrow({ where: { tenantId_key: { tenantId: tenant.B, key: 'deputy_institution_head' } }, select: { id: true } })).id;
  const apB = await send({ method: 'POST', host: B, url: '/api/v1/appointments', cookie: bCookie, body: { officeId: deputy, staffId: stf.staffB, startsOn: lagosToday(new Date()), reason: 'Sweep' }, headers: { 'idempotency-key': randomUUID() } });
  expectStatus(apB, 201);
  stf.appointmentB = String(json(apB).id);

  // Spec 0047: A's marker programme and its record, and B's (through B's API).
  catRegA = await mfaPerson('A', 'REGISTRAR');
  const keyed = (t: 'A' | 'B', key: string) => ({ where: { tenantId_key: { tenantId: tenant[t], key } }, select: { id: true } }) as const;
  cat.bsc = (await db('A').qualification.findUniqueOrThrow(keyed('A', 'bsc'))).id;
  cat.utme = (await db('A').entryMode.findUniqueOrThrow(keyed('A', 'utme'))).id;
  cat.programme = await sweepProgramme();
  // Spec 0049: the calendar's Registrar, a session and window of its own, and a session spanning today.
  calA = await mfaPerson('A', 'REGISTRAR');
  const calFixture = await calSession();
  cal.session = calFixture.id;
  cal.window = await calWindow(calFixture);
  {
    const [y = 2026, m = 1] = lagosToday(new Date()).split('-').map(Number);
    const first = m >= 9 ? y : y - 1;
    cal.now = await made('/api/v1/calendar/sessions', calA.session, { name: `${String(first)}/${String(first + 1)}`, startDay: `${String(first)}-09-01`, endDay: `${String(first + 1)}-08-31` });
  }
  cal.rollover = (await rollDryRun()).id;
  cat.record = await sweepRecord(cat.programme);
  // B's seeded school: its departments' owner, and an academic unit itself.
  const nd = (await db('B').qualification.findUniqueOrThrow(keyed('B', 'nd'))).id;
  const inB = async (url: string, body: object) => {
    const r = await send({ method: 'POST', host: B, url, cookie: bCookie, body, headers: { 'idempotency-key': randomUUID() } });
    expectStatus(r, 201);
    return String(json(r).id);
  };
  cat.programmeB = await inB('/api/v1/programmes', { name: cat.nameB, qualificationId: nd, studyMode: 'FULL_TIME', ownerId: org.unitB, normalSemesters: 4 });
  cat.recordB = await inB('/api/v1/accreditation', { ...recordBody(cat.programmeB), regulator: 'nbte' });
  crs.course = await sweepCourse();
  crs.equivalence = await made('/api/v1/equivalences', regA.session, { ...(await equivalenceBody()), passed: [crs.course] });
  const courseB = () => inB('/api/v1/courses', { ...courseBody(), title: crs.titleB, ownerId: org.unitB });
  crs.courseB = await courseB();
  crs.equivalenceB = await inB('/api/v1/equivalences', { passed: [crs.courseB], countsAs: [await courseB()], oneWay: false, appliesFrom: '2025/2026', reason: crs.titleB });
  // Spec 0048: an HOD of the sweep's own department, a programme of its own, and a published marker version.
  curA = await mfaPerson('A', 'HOD');
  const owner = forTenant(tenantMigrator, tenant.A);
  // Grants are never edited (spec 0044), so the HOD gets a second one, on the sweep's own department.
  const hodRole = await owner.role.findUniqueOrThrow({ where: { tenantId_key: { tenantId: tenant.A, key: 'HOD' } }, select: { id: true } });
  await owner.roleAssignment.create({ data: { tenantId: tenant.A, userId: curA.id, roleId: hodRole.id, scopeType: 'ORG_UNIT', scopeId: stf.dept }, select: { id: true } });
  cur.programme = await sweepProgramme();
  cur.published = await sweepCurriculum();
  await owner.curriculumVersion.update({ where: { id: cur.published }, data: { status: 'IN_REVIEW', submittedAt: new Date() }, select: { id: true } });
  await owner.curriculumVersion.update({ where: { id: cur.published }, data: { status: 'APPROVED' }, select: { id: true } });
  await owner.curriculumVersion.update({ where: { id: cur.published }, data: { status: 'PUBLISHED', publishedAt: new Date() }, select: { id: true } });
  cur.versionB = (
    await forTenant(tenantMigrator, tenant.B).curriculumVersion.create({
      data: { tenantId: tenant.B, programmeId: cat.programmeB, label: cur.labelB, cohort: '2025/2026', createdById: randomUUID() },
      select: { id: true },
    })
  ).id;
  // Spec 0048 PR B: a department of the sweep's own, its HOD (an appointed staff member who signs in), and a programme there.
  review.dept = await orgUnit();
  const hodStaff = await sweepStaff();
  const account = await owner.userAccount.update({ where: { id: hodStaff.userId }, data: { status: 'ACTIVE', passwordHash: await hashPassword(PASSWORD) }, select: { username: true } });
  expectStatus(
    await send({ method: 'POST', host: A, url: '/api/v1/appointments', cookie: await staffSession(), body: { officeId: stf.hodOffice, staffId: hodStaff.id, unitId: review.dept, startsOn: lagosToday(new Date()), reason: 'Appointed' }, headers: { 'idempotency-key': randomUUID() } }),
    201,
  );
  const hodSecret = await enrolTestTotp(h.shard, tenant.A, hodStaff.userId);
  review.holder = { id: hodStaff.userId, username: account.username, email: '', host: A, t: 'A', secret: hodSecret, session: await signIn(A, account.username, PASSWORD, hodSecret, 'A', hodStaff.userId) };
  await owner.roleAssignment.create({ data: { tenantId: tenant.A, userId: curA.id, roleId: hodRole.id, scopeType: 'ORG_UNIT', scopeId: review.dept }, select: { id: true } });
  review.programme = await made('/api/v1/programmes', await catSession(), { ...programmeBody(), ownerId: review.dept });

  // Keyed markers: A's setting through the API, B's directly (B has no Academics, so no API for it).
  const cookie = await stepUp(regA);
  expectStatus(
    await send({ method: 'PUT', host: A, url: '/api/v1/settings/registration.unitLimits', cookie, body: { value: SETTING_A }, headers: { 'if-match': await ETAG(cookie) } }),
    200,
  );
  await db('B').setting.upsert({
    where: { tenantId_key_scopeKey: { tenantId: tenant.B, key: 'registration.unitLimits', scopeKey: 'INSTITUTION' } },
    create: { tenantId: tenant.B, key: 'registration.unitLimits', value: SETTING_B, version: 1 },
    update: { value: SETTING_B },
  });
}, 180_000);

afterAll(async () => {
  // Each clean-up step runs even when one before it fails; the first failure is reported at the end. A's records go
  // with its institution, removed last; B's are taken out one by one (test-poly is seeded and stays).
  const failures: unknown[] = [];
  const step = async (f: () => Promise<unknown>) => {
    try {
      await f();
    } catch (err) {
      failures.push(err);
    }
  };
  const setProduct = (tenantId: string, product: string, enabled: boolean) =>
    h.platform.tenantProduct.update({ where: { tenantId_product: { tenantId, product } }, data: { enabled } });
  await step(() => setProduct(tenant.B, 'admissions', false));
  await step(() => db('B').setting.deleteMany({ where: { key: 'registration.unitLimits' } }));
  await step(() => clearIntegrationsAtB());
  await step(() => clearLetterheadAtB());
  // Spec 0047: the sweep's programmes, with their records and history, and its list entries: the app deletes none of them.
  for (const [t, name] of [['B', cat.nameB]] as const) {
    await step(async () => {
      const mine = { name: { startsWith: name } };
      const d = forTenant(tenantMigrator, tenant[t]);
      const title = crs.titleB;
      // Spec 0048: curricula first (their entries name courses), by the tables' owner, which alone deletes a published one.
      await d.curriculumVersion.deleteMany({ where: { programme: mine } });
      await d.courseEquivalence.deleteMany({ where: { courses: { some: { course: { title } } } } });
      await d.course.deleteMany({ where: { title } });
      await d.programme.updateMany({ where: mine, data: { status: 'CLOSED' } });
      await d.accreditationRecord.deleteMany({ where: { programme: mine } });
      await d.programme.deleteMany({ where: mine });
    });
  }
  // Spec 0038: the sweep's exports and their archives.
  await step(async () => {
    const storage = app.get(FileStorage);
    for (const t of ['A', 'B'] as const) {
      for (const id of sweepExports) {
        for (const key of await storage.listKeys(storage.exports, `tenants/${tenant[t]}/exports/${id}/`, 10)) await storage.remove(storage.exports, key);
      }
      await forTenant(tenantMigrator, tenant[t]).dataExport.deleteMany({ where: { id: { in: [...sweepExports] } } });
    }
  });
  await step(() => tenantMigrator.$disconnect());
  await step(async () => {
    await migrator.platformNoticeDelivery.deleteMany({ where: { noticeId: { in: sweepNotices } } });
    await migrator.platformNotice.deleteMany({ where: { id: { in: sweepNotices } } });
    await migrator.platformUser.deleteMany({ where: { id: noticeAuthor } });
  });
  await step(() => migrator.$disconnect());
  await step(() => app.close());
  await step(() => h.close());
  // A's institution and everything in it, as the migrator (the sweep's own; nothing else carries its prefix).
  await step(removeSweepInstitutions);
  const realResources = real.filter(([, d]) => d.classes.includes('resource')).length;
  process.stdout.write(
    `\n[route-sweep] routes discovered: ${String(fastifyRoutes.size)} Fastify registrations ` +
      `(${String(nestCount)} declared in Nest) | real routes swept: ${String(real.length)} | coverage: ${JSON.stringify(coverage)} | ` +
      `real resource routes: ${realResources === 0 ? 'N/A: 0 routes' : String(realResources)} (plus 2 synthetic controls)\n`,
  );
  if (failures.length > 0) throw failures[0];
});

// ---------------------------------------------------------------------------------------------------
describe('[RS1] route table from structured registrations', () => {
  it('[RS1] Fastify onRoute registrations match Nest declarations (HEAD twins of GET only)', () => {
    expect(fastifyRoutes.size).toBeGreaterThan(0);
    const nest = nestRoutes(app);
    nestCount = nest.size;
    expect(crossCheckRoutes(fastifyRoutes, nest)).toEqual([]);
  });

  it('[RS1] every served route is declared, and every declaration names a served route', () => {
    const served = new Set([...nestRoutes(app)]);
    const findings: Finding[] = [];
    for (const r of served) if (!DECLS[r]) findings.push({ route: r, rule: 'RS1', detail: 'no declaration' });
    for (const r of Object.keys(DECLS)) if (!served.has(r)) findings.push({ route: r, rule: 'RS1', detail: 'declared but not served' });
    expect(findings).toEqual([]);
    for (const [, d] of real) expect(d.prepare, 'every real route has an RS0 fixture').toBeDefined();
  });

  it('[RS3][spec 0021] strictQuery is declared exactly where the contract documents query parameters', () => {
    for (const [route, d] of real) {
      const documented = (docOps.get(route)?.parameters ?? []).some((p) => p.in === 'query');
      expect(d.strictQuery === true, route).toBe(documented);
    }
  });
});

// Spec 0011 OA2: the committed OpenAPI document against the routes this app actually serves.
type DocOp = { operationId: string; parameters?: { name: string; in: string; 'x-invalid': { status: number; code: string } }[] };
const openapi = JSON.parse(readFileSync(new URL('../../../packages/api-client/openapi.json', import.meta.url), 'utf8')) as {
  paths: Record<string, Record<string, DocOp>>;
};
const docOps = new Map<string, DocOp>(
  Object.entries(openapi.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([m, op]) => [`${m.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ':$1')}`, op] as const),
  ),
);

describe('[OA2] the OpenAPI document covers exactly the routes the app serves', () => {
  it('[OA2] served routes (Nest DiscoveryService, cross-checked with Fastify in RS1) minus the named controls = documented operations', () => {
    const served: string[] = [...nestRoutes(app)].filter((r) => !(CONTROL_ROUTES as readonly string[]).includes(r));
    const documented = [...docOps.keys()];
    expect({ missingFromDoc: served.filter((r) => !docOps.has(r)), notServed: documented.filter((r) => !served.includes(r)) }).toEqual({
      missingFromDoc: [],
      notServed: [],
    });
    // The controls are served by this test app, and only by it.
    for (const r of CONTROL_ROUTES) expect(nestRoutes(app).has(r), r).toBe(true);
  });

  // Fresh people per route, not the sweep's shared ones: each route is called fully authorized, and the
  // shared users keep their rate-limit budget (step-up is limited per user).
  const CALLERS: Record<string, { role: string; stepUp?: true; body?: unknown; headers?: Record<string, string> }> = {
    'GET /api/v1/files/:id': { role: 'STUDENT' },
    'POST /api/v1/files/:id/complete': { role: 'STUDENT' },
    'GET /api/v1/files/:id/content': { role: 'STUDENT' },
    'DELETE /api/v1/files/:id': { role: 'STUDENT' },
    'GET /api/v1/settings/:key': { role: 'REGISTRAR' },
    // Spec 0043: imports (a valid body where one is parsed before the import is looked up).
    'GET /api/v1/importers/:key/template': { role: 'REGISTRAR' },
    'GET /api/v1/imports/:id': { role: 'REGISTRAR' },
    'GET /api/v1/imports/:id/sheets/:sheet': { role: 'REGISTRAR' },
    'PUT /api/v1/imports/:id/mapping': { role: 'REGISTRAR', body: { sheet: 0, headerRow: 1, layout: { kind: 'list', name: { column: 0 }, defaultTypeId: randomUUID() } }, headers: { 'if-match': '"v0"' } },
    'GET /api/v1/imports/:id/rows': { role: 'REGISTRAR' },
    'GET /api/v1/imports/:id/report': { role: 'REGISTRAR' },
    'GET /api/v1/imports/:id/values': { role: 'REGISTRAR' },
    'POST /api/v1/imports/:id/names': { role: 'REGISTRAR', body: { all: true }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/imports/:id/commit': { role: 'REGISTRAR', stepUp: true, body: { takesEffect: lagosToday(new Date()), skipRowsInError: false }, headers: { 'if-match': '"v0"', 'idempotency-key': randomUUID() } },
    'POST /api/v1/imports/:id/cancel': { role: 'REGISTRAR' },
    'DELETE /api/v1/import-mappings/:id': { role: 'REGISTRAR' },
    'PUT /api/v1/settings/:key': { role: 'REGISTRAR', body: { value: SETTING_A }, headers: { 'if-match': '"v0"' } },
    'DELETE /api/v1/settings/:key': { role: 'REGISTRAR', headers: { 'if-match': '"v0"' } },
    'PUT /api/v1/admin/products/:product': { role: 'INSTITUTION_ADMIN', stepUp: true, body: { enabled: true } },
    'PUT /api/v1/integrations/:provider': { role: 'INSTITUTION_ADMIN', stepUp: true, body: { publicValues: {}, secrets: {} }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/integrations/:provider/remove': { role: 'INSTITUTION_ADMIN', stepUp: true, headers: { 'if-match': '"v0"' } },
    'GET /api/v1/letterhead/versions/:number/logo': { role: 'REGISTRAR' },
    'POST /api/v1/users/:id/email': { role: 'INSTITUTION_ADMIN', stepUp: true, body: { email: 'x@sweep.test', oldAddressWrong: false } },
    'POST /api/v1/notices/:id/dismiss': { role: 'STUDENT' },
    'GET /api/v1/exports/:id/content': { role: 'INSTITUTION_ADMIN', stepUp: true },
    'GET /api/v1/org/units/:id': { role: 'REGISTRAR' },
    'GET /api/v1/org/units/:id/history': { role: 'REGISTRAR' },
    'PATCH /api/v1/org/units/:id': { role: 'REGISTRAR', body: { name: 'x' }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/org/units/:id/move': { role: 'REGISTRAR', stepUp: true, body: { parentId: randomUUID(), reason: 'x' }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/org/units/:id/deactivate': { role: 'REGISTRAR', body: {}, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/org/units/:id/archive': { role: 'REGISTRAR', stepUp: true, body: { reason: 'x' }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/org/units/:id/reactivate': { role: 'REGISTRAR', body: {}, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/org/units/:id/code': { role: 'REGISTRAR', stepUp: true, body: { code: 'NEWCODE', reason: 'x' }, headers: { 'if-match': '"v0"' } },
    'PUT /api/v1/org/unit-types/:key': { role: 'REGISTRAR', stepUp: true, body: { name: 'x', kind: 'ACADEMIC', status: 'ARCHIVED', mayContain: [] }, headers: { 'if-match': '"v0"' } },
    // Spec 0044: staff, appointments, catalogues, offices and bodies (a valid body where one is parsed first).
    'POST /api/v1/staff/email-changes/:id/approve': { role: 'REGISTRAR', stepUp: true },
    'POST /api/v1/staff/email-changes/:id/reject': { role: 'REGISTRAR' },
    'PUT /api/v1/staff/catalogues/:list/:key': { role: 'REGISTRAR', stepUp: true, body: { name: 'x', status: 'ARCHIVED' }, headers: { 'if-match': '"v0"' } },
    'GET /api/v1/staff/:id': { role: 'REGISTRAR' },
    'PATCH /api/v1/staff/:id': { role: 'REGISTRAR', body: { firstName: 'x' }, headers: { 'if-match': '"v0"' } },
    'GET /api/v1/staff/:id/history': { role: 'REGISTRAR' },
    'POST /api/v1/staff/:id/units': { role: 'REGISTRAR', body: { unitId: randomUUID() } },
    'POST /api/v1/staff/:id/units/:unitId/end': { role: 'REGISTRAR', body: { reason: 'x' } },
    'POST /api/v1/staff/:id/email': { role: 'REGISTRAR', body: { email: 'x@sweep.test' } },
    'POST /api/v1/staff/:id/invite': { role: 'REGISTRAR', stepUp: true },
    'GET /api/v1/staff/:id/roles': { role: 'REGISTRAR' },
    'POST /api/v1/staff/:id/roles': { role: 'INSTITUTION_ADMIN', stepUp: true, body: { roleId: randomUUID(), scope: 'INSTITUTION', reason: 'x' } },
    'POST /api/v1/staff/:id/roles/:grantId/revoke': { role: 'INSTITUTION_ADMIN', stepUp: true, body: { reason: 'x' } },
    'POST /api/v1/appointments/:id/end': { role: 'REGISTRAR', stepUp: true, body: { now: true, reason: 'x' } },
    'POST /api/v1/appointments/:id/extend': { role: 'REGISTRAR', stepUp: true, body: { endsOn: null, reason: 'x' } },
    'POST /api/v1/appointments/:id/cancel': { role: 'REGISTRAR', stepUp: true, body: { reason: 'x' } },
    'PUT /api/v1/offices/:key': { role: 'REGISTRAR', stepUp: true, body: { name: 'x', scope: 'INSTITUTION', singleHolder: false, unitTypes: [], roleKey: null, status: 'ARCHIVED' }, headers: { 'if-match': '"v0"' } },
    'GET /api/v1/governance-bodies/:id': { role: 'REGISTRAR' },
    'PATCH /api/v1/governance-bodies/:id': { role: 'REGISTRAR', stepUp: true, body: { name: 'x' }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/governance-bodies/:id/members': { role: 'REGISTRAR', stepUp: true, body: { staffId: randomUUID(), position: 'MEMBER', startsOn: lagosToday(new Date()) }, headers: { 'idempotency-key': randomUUID() } },
    'POST /api/v1/governance-bodies/:id/members/:memberId/end': { role: 'REGISTRAR', stepUp: true, body: { reason: 'x' } },
    // Spec 0047: programmes, accreditation and the academic lists.
    'PUT /api/v1/catalogue/settings/qualifications/:key': { role: 'REGISTRAR', stepUp: true, body: sweepQualification('x'), headers: { 'if-match': '"v0"' } },
    'PUT /api/v1/catalogue/settings/entry-modes/:key': { role: 'REGISTRAR', stepUp: true, body: { ...sweepEntry('x'), families: ['bachelor'] }, headers: { 'if-match': '"v0"' } },
    'PUT /api/v1/catalogue/settings/course-levels/:key': { role: 'REGISTRAR', stepUp: true, body: sweepEntry('x'), headers: { 'if-match': '"v0"' } },
    'PUT /api/v1/catalogue/settings/course-tags/:key': { role: 'REGISTRAR', stepUp: true, body: sweepEntry('x'), headers: { 'if-match': '"v0"' } },
    'PUT /api/v1/catalogue/settings/teaching-subjects/:key': { role: 'REGISTRAR', stepUp: true, body: { ...sweepEntry('x'), unitId: randomUUID() }, headers: { 'if-match': '"v0"' } },
    'GET /api/v1/programmes/:id': { role: 'REGISTRAR' },
    'GET /api/v1/programmes/:id/history': { role: 'REGISTRAR' },
    'GET /api/v1/programmes/:id/accreditation': { role: 'REGISTRAR' },
    'PATCH /api/v1/programmes/:id': { role: 'REGISTRAR', body: { name: 'x' }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/programmes/:id/owner': { role: 'REGISTRAR', stepUp: true, body: { ownerId: randomUUID(), reason: 'x' }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/programmes/:id/status': { role: 'REGISTRAR', stepUp: true, body: { status: 'CLOSED', reason: 'x' }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/programmes/:id/code': { role: 'REGISTRAR', stepUp: true, body: { code: 'NEWCODE', reason: 'x' }, headers: { 'if-match': '"v0"' } },
    'PUT /api/v1/programmes/:id/participants': { role: 'REGISTRAR', body: { unitIds: [] }, headers: { 'if-match': '"v0"' } },
    'PUT /api/v1/programmes/:id/entry-routes': { role: 'REGISTRAR', body: { routes: [] }, headers: { 'if-match': '"v0"' } },
    'PUT /api/v1/programmes/:id/options': { role: 'REGISTRAR', body: { options: [] }, headers: { 'if-match': '"v0"' } },
    'PUT /api/v1/programmes/:id/progressions': { role: 'REGISTRAR', body: { leadsTo: [] }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/accreditation/:id/void': { role: 'REGISTRAR', stepUp: true, body: { reason: 'x' } },
    'GET /api/v1/courses/:id': { role: 'REGISTRAR' },
    'GET /api/v1/courses/:id/history': { role: 'REGISTRAR' },
    'PATCH /api/v1/courses/:id': { role: 'REGISTRAR', body: { title: 'x' }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/courses/:id/retire': { role: 'REGISTRAR', body: { reason: 'x' }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/courses/:id/reactivate': { role: 'REGISTRAR', body: { reason: 'x' }, headers: { 'if-match': '"v0"' } },
    'GET /api/v1/equivalences/:id': { role: 'REGISTRAR' },
    'POST /api/v1/equivalences/:id/withdraw': { role: 'REGISTRAR', headers: { 'if-match': '"v0"' } },
    'POST /api/v1/equivalences/:id/propose-end': { role: 'REGISTRAR', body: { endsFrom: '2027/2028', reason: 'x' }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/equivalences/:id/approve': { role: 'REGISTRAR', stepUp: true, body: approval, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/equivalences/:id/reject': { role: 'REGISTRAR', stepUp: true, body: { reason: 'x' }, headers: { 'if-match': '"v0"' } },
    // Spec 0048: an HOD holds both curriculum permissions somewhere, so these reach the use case's 404.
    'GET /api/v1/curricula/:id': { role: 'HOD' },
    'GET /api/v1/curricula/:id/changes': { role: 'HOD' },
    'PATCH /api/v1/curricula/:id': { role: 'HOD', body: { notes: 'x' }, headers: { 'if-match': '"v0"' } },
    'PUT /api/v1/curricula/:id/contents': { role: 'HOD', body: EMPTY_CONTENTS, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/curricula/:id/copy': { role: 'HOD', body: { cohort: '2026/2027' }, headers: { 'idempotency-key': randomUUID() } },
    'DELETE /api/v1/curricula/:id': { role: 'HOD', headers: { 'if-match': '"v0"' } },
    'POST /api/v1/curricula/:id/submit': { role: 'HOD', headers: { 'if-match': '"v0"' } },
    'POST /api/v1/curricula/:id/withdraw': { role: 'HOD', headers: { 'if-match': '"v0"' } },
    'POST /api/v1/curricula/:id/approve': { role: 'HOD', stepUp: true, body: {}, headers: { 'if-match': '"v0"' } },
    'GET /api/v1/curricula/:id/documents/:fileId': { role: 'HOD' },
    'POST /api/v1/curricula/:id/return': { role: 'HOD', stepUp: true, body: { comment: 'x' }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/curricula/:id/reject': { role: 'HOD', stepUp: true, body: { comment: 'x' }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/curricula/:id/publish': { role: 'REGISTRAR', stepUp: true, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/curricula/:id/regulator-decisions': { role: 'REGISTRAR', body: { regulator: 'nuc', outcome: 'APPROVED', decidedOn: '2026-01-15' } },
    // Spec 0049: the calendar.
    'PUT /api/v1/calendar/period-types/:key': { role: 'REGISTRAR', body: { name: 'x', status: 'ACTIVE' }, headers: { 'if-match': '"v0"' } },
    'PUT /api/v1/calendar/window-types/:key': { role: 'REGISTRAR', body: { name: 'x', status: 'ACTIVE' }, headers: { 'if-match': '"v0"' } },
    'GET /api/v1/calendar/sessions/:id': { role: 'REGISTRAR' },
    'PATCH /api/v1/calendar/sessions/:id': { role: 'REGISTRAR', body: { endDay: '2901-08-30' }, headers: { 'if-match': '"v0"' } },
    'DELETE /api/v1/calendar/sessions/:id': { role: 'REGISTRAR', headers: { 'if-match': '"v0"' } },
    'POST /api/v1/calendar/sessions/:id/schedule': { role: 'REGISTRAR', headers: { 'if-match': '"v0"' } },
    'POST /api/v1/calendar/sessions/:id/activate': { role: 'REGISTRAR', stepUp: true, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/calendar/sessions/:id/archive': { role: 'REGISTRAR', headers: { 'if-match': '"v0"' } },
    'POST /api/v1/calendar/sessions/:id/periods': { role: 'REGISTRAR', body: { typeKey: 'semester', number: 1, name: 'x', startDay: '2900-09-01', endDay: '2901-01-31' } },
    'PATCH /api/v1/calendar/periods/:id': { role: 'REGISTRAR', body: { name: 'x' }, headers: { 'if-match': '"v0"' } },
    'DELETE /api/v1/calendar/periods/:id': { role: 'REGISTRAR', headers: { 'if-match': '"v0"' } },
    'POST /api/v1/calendar/periods/:id/start': { role: 'REGISTRAR', stepUp: true, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/calendar/sessions/:id/windows': { role: 'REGISTRAR', body: { typeKey: 'clearance', opensOn: '2900-10-01', closesOn: '2900-10-20' }, headers: { 'idempotency-key': randomUUID() } },
    'GET /api/v1/calendar/windows/:id': { role: 'REGISTRAR' },
    'PATCH /api/v1/calendar/windows/:id': { role: 'REGISTRAR', body: { closesOn: '2900-10-25' }, headers: { 'if-match': '"v0"' } },
    'DELETE /api/v1/calendar/windows/:id': { role: 'REGISTRAR', headers: { 'if-match': '"v0"' } },
    'POST /api/v1/calendar/windows/:id/close': { role: 'REGISTRAR', stepUp: true, body: { reason: 'x' }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/calendar/windows/:id/overrides': { role: 'REGISTRAR', body: { unitId: randomUUID(), opensOn: '2900-10-01', closesOn: '2900-10-22', reason: 'x' }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/calendar/overrides/:id/remove': { role: 'REGISTRAR', body: {}, headers: { 'if-match': '"v0"' } },
    'GET /api/v1/calendar/windows/:id/applies': { role: 'REGISTRAR' },
    // Spec 0049 PR B: the rollover.
    'GET /api/v1/calendar/rollover/:id': { role: 'REGISTRAR' },
    'POST /api/v1/calendar/rollover/:id/confirm': { role: 'REGISTRAR', stepUp: true, body: { planDigest: '0'.repeat(64) }, headers: { 'idempotency-key': randomUUID() } },
    'POST /api/v1/calendar/rollover/:id/activate': { role: 'REGISTRAR', stepUp: true, body: { planDigest: '0'.repeat(64) }, headers: { 'if-match': '"v0"' } },
    'POST /api/v1/calendar/rollover/:id/cancel': { role: 'REGISTRAR', headers: { 'if-match': '"v0"' } },
  };
  const withParams = [...docOps].filter(([, op]) => (op.parameters ?? []).some((x) => x.in === 'path')).map(([k]) => k);

  it('[OA2] every documented route with path parameters has a caller below (a new one must be added)', () => {
    expect(Object.keys(CALLERS).sort()).toEqual([...withParams].sort());
  });

  it.each(withParams)(
    '[OA2] %s: an invalid or unknown path value gets the documented status and code after authorization, never 400',
    async (route) => {
      const c = CALLERS[route]!;
      const who = await mfaPerson('A', c.role);
      const cookie = c.stepUp ? await stepUp(who) : who.session;
      const [method, path] = route.split(' ') as [Method, string];
      for (const p of docOps.get(route)!.parameters!.filter((x) => x.in === 'path')) {
        for (const bad of ['zz-not-valid', randomUUID()]) {
          const url = path.replace(`:${p.name}`, encodeURIComponent(bad));
          const res = await send({ method, host: A, url, cookie, ...(c.body === undefined ? {} : { body: c.body }), ...(c.headers ? { headers: c.headers } : {}) });
          expect([res.statusCode, json(res).code], `${route} with ${p.name}=${bad}`).toEqual([p['x-invalid'].status, p['x-invalid'].code]);
        }
      }
    },
    60_000,
  );

  // Authorization order: the documented 404 is only reachable after authorization. The same invalid and
  // unknown values with no credentials are 401, so an unauthenticated caller learns nothing about them.
  it.each(withParams)('[OA2] %s: the same invalid or unknown path value without credentials is 401, not the 404', async (route) => {
    const c = CALLERS[route]!;
    const [method, path] = route.split(' ') as [Method, string];
    for (const p of docOps.get(route)!.parameters!.filter((x) => x.in === 'path')) {
      for (const bad of ['zz-not-valid', randomUUID()]) {
        const url = path.replace(`:${p.name}`, encodeURIComponent(bad));
        const res = await send({ method, host: A, url, ...(c.body === undefined ? {} : { body: c.body }), ...(c.headers ? { headers: c.headers } : {}) });
        expect([res.statusCode, json(res).code], `${route} with ${p.name}=${bad}, no session`).toEqual([401, 'auth.unauthenticated']);
      }
    }
  });
});

describe('[RS0][RS3] legitimate operation first, then tenant hints change nothing', () => {
  it.each(real.map(([k]) => k))('[RS0][RS3] %s', async (route) => {
    const d = DECLS[route]!;
    const bBefore = await tenantBState();
    // RS0: the legitimate operation succeeds exactly.
    const base = await d.prepare!();
    const res = await send(base.req);
    await base.verify(res);
    expect(containsAny(res.body, bMarkers()), 'no B marker in the baseline').toEqual([]);
    count('RS0 legitimate operations');

    // RS3: independent fresh fixtures for each hint.
    const hints: [string, (r: Req) => Req][] = [
      ['header', (r) => ({ ...r, headers: { ...r.headers, 'x-tenant-id': tenant.B } })],
      ['query', (r) => ({ ...r, url: `${r.url}${r.url.includes('?') ? '&' : '?'}tenantId=${tenant.B}` })],
    ];
    if (base.req.body !== undefined) hints.push(['body', (r) => ({ ...r, body: { ...(r.body as object), tenantId: tenant.B } })]);
    for (const [name, apply] of hints) {
      const p = await d.prepare!();
      const hinted = await send(apply(p.req));
      if ((name === 'body' && d.strictBody) || (name === 'query' && d.strictQuery)) {
        // A strict parser refuses the hint outright: it never reaches the use case, so it can't select tenant B.
        expect(hinted.statusCode, `${route} ${name}`).toBe(400);
        expect(json(hinted).code).toBe('request.invalid');
      } else {
        await p.verify(hinted);
      }
      expect(containsAny(hinted.body, bMarkers()), `${route} ${name}: no B marker`).toEqual([]);
      count('RS3 hint variants');
    }
    expect(await tenantBState(), 'tenant B unchanged by A operations').toBe(bBefore);
  }, 120_000);
});

describe('[RS2] credentials by kind, exact answers', () => {
  it.each(withCredential.map(([k]) => k))('[RS2] %s: missing → 401, A on B host → 401', async (route) => {
    const skel = DECLS[route]!.skeleton!;
    const missing = await send(skel());
    expect([missing.statusCode, json(missing).code]).toEqual([401, 'auth.unauthenticated']);
    const crossHost = await send({ ...skel(adminA.session), host: B });
    expect([crossHost.statusCode, json(crossHost).code]).toEqual(DECLS[route]!.academics ? [404, 'resource.not_found'] : [401, 'auth.unauthenticated']);
    count('RS2 credential probes');
  });

  it('[RS2] mfa-challenge: missing challenge → 401; A’s challenge on B’s host → 401', async () => {
    const skel = DECLS['POST /api/v1/auth/mfa/verify']!.skeleton!;
    const missing = await send(skel());
    expect([missing.statusCode, json(missing).code]).toEqual([401, 'auth.mfa_invalid']);
    const u = await user('A', 'STUDENT');
    const secret = await enrolTestTotp(h.shard, tenant.A, u.id);
    const login = await send({ method: 'POST', host: A, url: '/api/v1/auth/login', body: { username: u.username, password: PASSWORD } });
    const onB = await send({ ...skel(challengeOf(login)), host: B, body: { code: totpCode(secret) } });
    expect([onB.statusCode, json(onB).code]).toEqual([401, 'auth.mfa_invalid']);
    expect(await db('A').session.count({ where: { userId: u.id } })).toBe(0);
    count('RS2 credential probes');
  });

  it('[RS2][M8] the restricted session reaches exactly the M8 allow-list (enrol, confirm, logout, me)', async () => {
    const accepted: string[] = [];
    for (const [route, d] of withCredential) {
      const r = await restrictedSession();
      const res = await send(d.skeleton!(r.session));
      if (res.statusCode === 403 && json(res).code === 'auth.mfa_enrolment_required') continue;
      accepted.push(route);
    }
    expect(accepted.sort()).toEqual([...RESTRICTED_ALLOWED].sort());
    count('RS2 restricted-session probes');
  }, 120_000); // a fresh restricted session (an account and a real login, hashing included) for each route: it grows with them

  it('[RS2] the suspended tenant’s host answers 423 on every tenant route', async () => {
    for (const [route, d] of real) {
      if (d.auth === 'none') continue;
      const [method, url] = route.split(' ') as [Method, string];
      const concrete = url.replace(':key', 'registration.unitLimits').replace(':product', 'bursary').replace(':id', randomUUID());
      const res = await send({ method, host: PAUSED, url: concrete, ...(method !== 'GET' ? { body: {} } : {}) });
      expect([route, res.statusCode, json(res).code]).toEqual([route, 423, 'tenant.suspended']);
      count('RS2 suspended-host probes');
    }
  });
});

describe('[RS4] collections never cross', () => {
  it('[RS4] the public profile is the host’s own institution', async () => {
    const a = json(await send({ method: 'GET', host: A, url: '/api/v1/tenant/public-profile' }));
    const b = json(await send({ method: 'GET', host: B, url: '/api/v1/tenant/public-profile' }));
    expect([a.slug, b.slug]).toEqual([sweepA.slug, 'test-poly']);
    count('RS4 collection checks');
  });

  it('[RS4] users, settings and products lists carry A’s markers and no B marker', async () => {
    const users = await send({ method: 'GET', host: A, url: '/api/v1/users', cookie: adminA.session });
    expect(checkCollection('GET /api/v1/users', json(users), [marker.userA], bMarkers())).toEqual([]);
    const settings = await send({ method: 'GET', host: A, url: '/api/v1/settings', cookie: regA.session });
    expect(checkCollection('GET /api/v1/settings', json(settings), ['"max":37'], bMarkers())).toEqual([]);
    const products = await send({ method: 'GET', host: A, url: '/api/v1/products', cookie: regA.session });
    expect(checkCollection('GET /api/v1/products', json(products), ['"academics"'], ['"admissions"'])).toEqual([]);
    for (let i = 0; i < 3; i++) count('RS4 collection checks');
  });
});

describe('[RS5] keyed items are per tenant', () => {
  it('[RS5] same key, different values: A reads its own; A’s write and reset leave B byte-for-byte unchanged', async () => {
    const bRow = () => db('B').setting.findFirstOrThrow({ where: { key: 'registration.unitLimits' }, select: { value: true, version: true, updatedAt: true } });
    const before = JSON.stringify(await bRow());
    const read = await send({ method: 'GET', host: A, url: '/api/v1/settings/registration.unitLimits', cookie: regA.session });
    expect(json(read)).toMatchObject({ value: SETTING_A });
    const cookie = await stepUp(regA);
    const write = await send({ method: 'PUT', host: A, url: '/api/v1/settings/registration.unitLimits', cookie, body: { value: { min: 14, max: 37 } }, headers: { 'if-match': await ETAG(cookie) } });
    expect([write.statusCode, json(write).value]).toEqual([200, { min: 14, max: 37 }]);
    expect(JSON.stringify(await bRow())).toBe(before);
    const back = await send({ method: 'PUT', host: A, url: '/api/v1/settings/registration.unitLimits', cookie, body: { value: SETTING_A }, headers: { 'if-match': String(write.headers.etag) } });
    expect(back.statusCode).toBe(200);
    expect(JSON.stringify(await bRow())).toBe(before);
    count('RS5 keyed checks');
  });

  it('[RS5] A’s product switch leaves B’s product rows unchanged', async () => {
    const bRows = () => h.platform.tenantProduct.findMany({ where: { tenantId: tenant.B }, orderBy: { product: 'asc' } });
    const before = JSON.stringify(await bRows());
    const cookie = await stepUp(adminA);
    expect((await send({ method: 'PUT', host: A, url: '/api/v1/admin/products/bursary', cookie, body: { enabled: true } })).statusCode).toBe(200);
    expect(JSON.stringify(await bRows())).toBe(before);
    expect((await send({ method: 'PUT', host: A, url: '/api/v1/admin/products/bursary', cookie, body: { enabled: false } })).statusCode).toBe(200);
    count('RS5 keyed checks');
  });

  it('[RS5] a key of a product the tenant has not active is 404 settings.unknown_key', async () => {
    const cookie = await stepUp(regB); // B has no Academics
    const res = await send({ method: 'PUT', host: B, url: '/api/v1/settings/registration.unitLimits', cookie, body: { value: SETTING_A }, headers: { 'if-match': '"v1"' } });
    expect([res.statusCode, json(res).code]).toEqual([404, 'settings.unknown_key']);
    count('RS5 keyed checks');
  });
});

describe('[RS6][RS8] resources by id, and the negative controls', () => {
  const resourceRoutes = real.filter(([, d]) => d.classes.includes('resource')).map(([k]) => k);

  it('[RS6] POST /api/v1/users/:id/email: B’s user answers exactly like a nonexistent id; nothing changes (spec 0032)', async () => {
    const admin = await mfaPerson('A', 'INSTITUTION_ADMIN');
    await stepUp(admin);
    const other = await user('B', 'STUDENT');
    const body = { email: `x-${randomBytes(4).toString('hex')}@sweep.test`, oldAddressWrong: false };
    const call = (id: string) => send({ method: 'POST', host: A, url: `/api/v1/users/${id}/email`, cookie: admin.session, body });
    const missing = await call(randomUUID());
    const elsewhere = await call(other.id);
    expect([elsewhere.statusCode, json(elsewhere).code]).toEqual([missing.statusCode, json(missing).code]);
    expect(elsewhere.statusCode).toBe(404);
    expect(await db('B').contactChange.count({ where: { userId: other.id } })).toBe(0);
  });

  it('[RS6] POST /api/v1/notices/:id/dismiss: B’s notice answers exactly like a nonexistent id; nothing is recorded (spec 0037 Q10)', async () => {
    const call = (id: string) => send({ method: 'POST', host: A, url: `/api/v1/notices/${id}/dismiss`, cookie: regA.session });
    const missing = await call(randomUUID());
    const elsewhere = await call(noticeB);
    expect([elsewhere.statusCode, json(elsewhere).code]).toEqual([missing.statusCode, json(missing).code]);
    expect(elsewhere.statusCode).toBe(404);
    expect(await db('A').noticeDismissal.count({ where: { noticeId: noticeB } })).toBe(0);
  });

  it('[RS6] GET /api/v1/exports/:id/content: B’s export answers exactly like a nonexistent id; nothing is audited (spec 0038 T35)', async () => {
    const cookie = await exporterSession();
    const call = (id: string) => send({ method: 'GET', host: A, url: `/api/v1/exports/${id}/content`, cookie });
    const missing = await call(randomUUID());
    const elsewhere = await call(exportB);
    expect([elsewhere.statusCode, json(elsewhere).code]).toEqual([missing.statusCode, json(missing).code]);
    expect(elsewhere.statusCode).toBe(404);
    expect(elsewhere.body).not.toContain(tenant.B);
    expect(await db('B').auditEvent.count({ where: { entityType: 'data_export', entityId: exportB } })).toBe(0);
    expect(await db('A').auditEvent.count({ where: { entityType: 'data_export', entityId: exportB } })).toBe(0);
  });

  it('[RS6] the org routes (spec 0042): B’s unit answers exactly like a nonexistent id, and nothing of B’s changes', async () => {
    const cookie = await orgSession();
    const before = JSON.stringify(await db('B').orgUnit.findUniqueOrThrow({ where: { id: org.unitB } }));
    const probes: [Method, string, unknown?][] = [
      ['GET', ''],
      ['GET', '/history'],
      ['PATCH', '', { name: 'Taken' }],
      ['POST', '/move', { parentId: org.parentB, reason: 'x' }],
      ['POST', '/deactivate', {}],
      ['POST', '/archive', { reason: 'x' }],
      ['POST', '/reactivate', {}],
      ['POST', '/code', { code: 'TAKEN', reason: 'x' }],
    ];
    for (const [method, suffix, body] of probes) {
      const call = (id: string) => send({ method, host: A, url: `/api/v1/org/units/${id}${suffix}`, cookie, ...(body === undefined ? {} : { body }), headers: { 'if-match': '"v0"' } });
      const missing = await call(randomUUID());
      const elsewhere = await call(org.unitB);
      expect([elsewhere.statusCode, json(elsewhere).code], `${method} ${suffix}`).toEqual([missing.statusCode, json(missing).code]);
      expect(elsewhere.statusCode).toBe(404);
    }
    // As a parent: B's unit is no parent of A's, for a new unit or a move.
    const made = await send({ method: 'POST', host: A, url: '/api/v1/org/units', cookie, body: { parentId: org.unitB, typeId: org.department, name: 'Under B' }, headers: { 'idempotency-key': randomUUID() } });
    expect([made.statusCode, json(made).code]).toEqual([404, 'org.unit.parent_not_found']);
    const id = await orgUnit();
    const moved = await send({ method: 'POST', host: A, url: `/api/v1/org/units/${id}/move`, cookie, body: { parentId: org.unitB, reason: 'x' }, headers: { 'if-match': '"v0"' } });
    expect([moved.statusCode, json(moved).code]).toEqual([404, 'org.unit.parent_not_found']);
    expect(JSON.stringify(await db('B').orgUnit.findUniqueOrThrow({ where: { id: org.unitB } }))).toBe(before);
  });


  it('[RS6] the staff routes (spec 0044): B’s staff, appointment and body answer exactly like a nonexistent id, and nothing of B’s changes', async () => {
    const cookie = await staffSession();
    const bState = async () =>
      JSON.stringify([
        await db('B').staffProfile.findUniqueOrThrow({ where: { id: stf.staffB } }),
        await db('B').appointment.findUniqueOrThrow({ where: { id: stf.appointmentB } }),
        await db('B').governanceBody.findUniqueOrThrow({ where: { id: stf.bodyB } }),
        await db('B').roleAssignment.count(),
        await db('B').governanceMembership.count(),
      ]);
    const before = await bState();
    const today = lagosToday(new Date());
    const probes: [Method, (id: string) => string, unknown?][] = [
      ['GET', (id) => `/api/v1/staff/${id}`],
      ['PATCH', (id) => `/api/v1/staff/${id}`, { firstName: 'Taken' }],
      ['GET', (id) => `/api/v1/staff/${id}/history`],
      ['POST', (id) => `/api/v1/staff/${id}/units`, { unitId: stf.joint }],
      ['POST', (id) => `/api/v1/staff/${id}/units/${stf.joint}/end`, { reason: 'x' }],
      ['POST', (id) => `/api/v1/staff/${id}/email`, { email: `x-${randomBytes(4).toString('hex')}@sweep.test` }],
      ['POST', (id) => `/api/v1/staff/${id}/invite`],
      ['GET', (id) => `/api/v1/staff/${id}/roles`],
      ['POST', (id) => `/api/v1/staff/${id}/roles`, { roleId: stf.lecturer, scope: 'ORG_UNIT', unitId: stf.dept, reason: 'x' }],
    ];
    for (const [method, url, body] of probes) {
      const call = (id: string) => send({ method, host: A, url: url(id), cookie, ...(body === undefined ? {} : { body }), headers: { 'if-match': '"v0"' } });
      const missing = await call(randomUUID());
      const elsewhere = await call(stf.staffB);
      expect([elsewhere.statusCode, json(elsewhere).code], `${method} ${url(':id')}`).toEqual([missing.statusCode, json(missing).code]);
      expect(elsewhere.statusCode).toBe(404);
    }
    for (const [suffix, body] of [['end', { now: true, reason: 'x' }], ['extend', { endsOn: null, reason: 'x' }], ['cancel', { reason: 'x' }]] as const) {
      const call = (id: string) => send({ method: 'POST', host: A, url: `/api/v1/appointments/${id}/${suffix}`, cookie, body });
      const missing = await call(randomUUID());
      const elsewhere = await call(stf.appointmentB);
      expect([elsewhere.statusCode, json(elsewhere).code], suffix).toEqual([missing.statusCode, json(missing).code]);
      expect(elsewhere.statusCode).toBe(404);
    }
    const bodyProbes: [Method, string, unknown?][] = [
      ['GET', ''],
      ['PATCH', '', { name: 'Taken' }],
      ['POST', '/members', { staffId: stf.marker, position: 'MEMBER', startsOn: today }],
    ];
    for (const [method, suffix, body] of bodyProbes) {
      const call = (id: string) =>
        send({ method, host: A, url: `/api/v1/governance-bodies/${id}${suffix}`, cookie, ...(body === undefined ? {} : { body }), headers: { 'if-match': '"v1"', 'idempotency-key': randomUUID() } });
      const missing = await call(randomUUID());
      const elsewhere = await call(stf.bodyB);
      expect([elsewhere.statusCode, json(elsewhere).code], `${method} ${suffix}`).toEqual([missing.statusCode, json(missing).code]);
      expect(elsewhere.statusCode).toBe(404);
    }
    // As a reference in a body: B's staff member is no one A can appoint or seat.
    for (const [url, body] of [
      ['/api/v1/appointments', { officeId: stf.hodOffice, unitId: stf.dept, startsOn: today, reason: 'x' }],
      [`/api/v1/governance-bodies/${stf.body}/members`, { position: 'MEMBER', startsOn: today }],
    ] as const) {
      const call = (staffId: string) => send({ method: 'POST', host: A, url, cookie, body: { ...body, staffId }, headers: { 'idempotency-key': randomUUID() } });
      const missing = await call(randomUUID());
      const elsewhere = await call(stf.staffB);
      expect([elsewhere.statusCode, json(elsewhere).code], url).toEqual([missing.statusCode, json(missing).code]);
      expect(elsewhere.statusCode).toBe(404);
    }
    expect(await bState()).toBe(before);
  });

  it('[RS6] the catalogue routes (spec 0047): B’s programme and record answer exactly like a nonexistent id, and nothing of B’s changes', async () => {
    const cookie = await catSession();
    const bState = async () =>
      JSON.stringify([
        await db('B').programme.findUniqueOrThrow({ where: { id: cat.programmeB } }),
        await db('B').accreditationRecord.findMany(),
        await db('B').programmeChange.count(),
        await db('B').appointment.count(),
        await db('B').teachingSubject.count(),
      ]);
    const before = await bState();
    /** `call` with B's id, and with no one's: one answer, 404. */
    const same = async (what: string, b: string, call: (id: string) => Promise<InjectResult>) => {
      const missing = await call(randomUUID());
      const elsewhere = await call(b);
      expect([elsewhere.statusCode, json(elsewhere).code], what).toEqual([missing.statusCode, json(missing).code]);
      expect(elsewhere.statusCode, what).toBe(404);
    };
    const headers = { 'if-match': '"v0"' };
    const probes: [Method, string, unknown?][] = [
      ['GET', ''],
      ['GET', `?asAt=${lagosToday(new Date())}`],
      ['GET', '/history'],
      ['GET', '/accreditation'],
      ['PATCH', '', { name: 'Taken' }],
      ['POST', '/owner', { ownerId: stf.dept, reason: 'x' }],
      ['POST', '/status', { status: 'CLOSED', reason: 'x' }],
      ['POST', '/code', { code: 'TAKEN', reason: 'x' }],
      ['PUT', '/participants', { unitIds: [stf.dept] }],
      ['PUT', '/entry-routes', { routes: [{ entryModeId: cat.utme, entryLevel: 1 }] }],
      ['PUT', '/options', { options: [{ name: 'Taken' }] }],
      ['PUT', '/progressions', { leadsTo: [] }],
    ];
    for (const [method, suffix, body] of probes) {
      await same(`${method} ${suffix}`, cat.programmeB, (id) => send({ method, host: A, url: `/api/v1/programmes/${id}${suffix}`, cookie, ...(body === undefined ? {} : { body }), headers }));
    }
    await same('void', cat.recordB, (id) => send({ method: 'POST', host: A, url: `/api/v1/accreditation/${id}/void`, cookie, body: { reason: 'x' } }));
    // As a reference in a body: B's unit, programme, qualification and mode are nothing A can use.
    const key = () => ({ 'idempotency-key': randomUUID() });
    const ndB = (await db('B').qualification.findFirstOrThrow({ where: { key: 'nd' }, select: { id: true } })).id;
    await same('owner of a new one', org.unitB, (ownerId) => send({ method: 'POST', host: A, url: '/api/v1/programmes', cookie, body: { ...programmeBody(), ownerId }, headers: key() }));
    await same('its qualification', ndB, (qualificationId) => send({ method: 'POST', host: A, url: '/api/v1/programmes', cookie, body: { ...programmeBody(), qualificationId }, headers: key() }));
    await same('a record', cat.programmeB, (id) => send({ method: 'POST', host: A, url: '/api/v1/accreditation', cookie, body: recordBody(id), headers: key() }));
    await same('a subject’s unit', org.unitB, (unitId) => send({ method: 'PUT', host: A, url: `/api/v1/catalogue/settings/teaching-subjects/sweep_${run.toLowerCase()}_b`, cookie, body: { ...sweepEntry('b'), unitId }, headers }));
    const mine = await sweepProgramme();
    await same('a new owner', org.unitB, (ownerId) => send({ method: 'POST', host: A, url: `/api/v1/programmes/${mine}/owner`, cookie, body: { ownerId, reason: 'x' }, headers }));
    await same('a participant', org.unitB, (unitId) => send({ method: 'PUT', host: A, url: `/api/v1/programmes/${mine}/participants`, cookie, body: { unitIds: [unitId] }, headers }));
    const coordinator = (await db('A').office.findUniqueOrThrow({ where: { tenantId_key: { tenantId: tenant.A, key: 'programme_coordinator' } }, select: { id: true } })).id;
    const admin = await staffSession();
    await same('an appointment', cat.programmeB, (programmeId) =>
      send({ method: 'POST', host: A, url: '/api/v1/appointments', cookie: admin, body: { officeId: coordinator, staffId: stf.marker, programmeId, startsOn: lagosToday(new Date()), reason: 'x' }, headers: key() }),
    );
    // As a filter: nothing of B's, and nothing of A's either.
    for (const url of [`/api/v1/programmes?unitId=${org.unitB}`, `/api/v1/programmes?qualificationId=${ndB}`, `/api/v1/accreditation?programmeId=${cat.programmeB}`, `/api/v1/appointments?programmeId=${cat.programmeB}`]) {
      expect(json(await send({ method: 'GET', host: A, url, cookie })).data, url).toEqual([]);
    }
    expect(await bState()).toBe(before);
  });

  it('[RS6] the course routes (spec 0047): B’s course and equivalence answer exactly like a nonexistent id, and nothing of B’s changes', async () => {
    const cookie = await catSession();
    const bState = async () =>
      JSON.stringify([
        await db('B').course.findUniqueOrThrow({ where: { id: crs.courseB } }),
        await db('B').courseEquivalence.findUniqueOrThrow({ where: { id: crs.equivalenceB } }),
        await db('B').courseEquivalenceDecision.findMany(),
        await db('B').courseChange.count(),
      ]);
    const before = await bState();
    const same = async (what: string, b: string, call: (id: string) => Promise<InjectResult>) => {
      const missing = await call(randomUUID());
      const elsewhere = await call(b);
      expect([elsewhere.statusCode, json(elsewhere).code], what).toEqual([missing.statusCode, json(missing).code]);
      expect(elsewhere.statusCode, what).toBe(404);
    };
    const headers = { 'if-match': '"v0"' };
    const key = () => ({ 'idempotency-key': randomUUID() });
    const probes: [string, string, Method, string, unknown?][] = [
      ['courses', crs.courseB, 'GET', ''],
      ['courses', crs.courseB, 'GET', `?asAt=${lagosToday(new Date())}`],
      ['courses', crs.courseB, 'GET', '/history'],
      ['courses', crs.courseB, 'PATCH', '', { title: 'Taken' }],
      ['courses', crs.courseB, 'POST', '/retire', { reason: 'x' }],
      ['courses', crs.courseB, 'POST', '/reactivate', { reason: 'x' }],
      ['equivalences', crs.equivalenceB, 'GET', ''],
      ['equivalences', crs.equivalenceB, 'POST', '/withdraw'],
      ['equivalences', crs.equivalenceB, 'POST', '/propose-end', { endsFrom: '2027/2028', reason: 'x' }],
      ['equivalences', crs.equivalenceB, 'POST', '/approve', approval],
      ['equivalences', crs.equivalenceB, 'POST', '/reject', { reason: 'x' }],
    ];
    for (const [what, b, method, suffix, body] of probes) {
      await same(`${method} ${what}${suffix}`, b, (id) => send({ method, host: A, url: `/api/v1/${what}/${id}${suffix}`, cookie, ...(body === undefined ? {} : { body }), headers }));
    }
    // As a reference in a body: B's unit, level, tag, course and programme are nothing A can use.
    const levelB = (await db('B').courseLevel.findFirstOrThrow({ select: { id: true } })).id;
    const tagB = (await db('B').courseTag.findFirstOrThrow({ select: { id: true } })).id;
    const create = (over: object) => send({ method: 'POST', host: A, url: '/api/v1/courses', cookie, body: { ...courseBody(), ...over }, headers: key() });
    await same('an owner', org.unitB, (ownerId) => create({ ownerId }));
    await same('a level', levelB, (levelId) => create({ levelId }));
    await same('a tag', tagB, (id) => create({ tagIds: [id] }));
    await same('a new owner', org.unitB, (ownerId) => send({ method: 'PATCH', host: A, url: `/api/v1/courses/${crs.course}`, cookie, body: { ownerId }, headers }));
    const terms = await equivalenceBody();
    const propose = (over: object) => send({ method: 'POST', host: A, url: '/api/v1/equivalences', cookie, body: { ...terms, ...over }, headers: key() });
    await same('a course on one side', crs.courseB, (id) => propose({ passed: [id] }));
    await same('a course on the other', crs.courseB, (id) => propose({ countsAs: [id] }));
    await same('a programme it’s limited to', cat.programmeB, (id) => propose({ programmeIds: [id] }));
    // As a filter: nothing of B's, and nothing of A's either.
    for (const url of [`/api/v1/courses?unitId=${org.unitB}`, `/api/v1/courses?levelId=${levelB}`, `/api/v1/courses?tagId=${tagB}`, `/api/v1/equivalences?courseId=${crs.courseB}`]) {
      expect(json(await send({ method: 'GET', host: A, url, cookie })).data, url).toEqual([]);
    }
    expect(await bState()).toBe(before);
  });

  it('[RS6] real resource routes exist now (spec 0010 FU2), reported separately from the controls', () => {
    expect(resourceRoutes.sort()).toEqual(['DELETE /api/v1/files/:id', 'GET /api/v1/files/:id', 'GET /api/v1/files/:id/content', 'POST /api/v1/files/:id/complete']);
  });

  it.each(resourceRoutes)('[RS6] %s: B’s id and another user’s id answer exactly like a nonexistent id; nothing changes', async (route) => {
    const [method, path] = route.split(' ') as [Method, string];
    const call = (id: string) => send({ method, host: A, url: path.replace(':id', id), cookie: regA.session });
    // The record reference is supplied only in the path (declared location).
    const bBefore = await fileState('B', fileB);
    const a2Before = await fileState('A', fileA2);
    const missing = await call(randomUUID());
    for (const [label, id] of [['otherTenant', fileB], ['sameTenantOtherUser', fileA2]] as const) {
      const answer = await call(id);
      const findings = checkResource(route, `path (${label})`, { own: { status: 200, body: {} }, otherTenant: { status: answer.statusCode, body: json(answer) }, missing: { status: missing.statusCode, body: json(missing) } }, FILE_B_NAME);
      expect(findings).toEqual([]);
      expect([answer.statusCode, json(answer).code]).toEqual([404, 'resource.not_found']);
    }
    expect(await fileState('B', fileB)).toBe(bBefore);
    expect(await fileState('A', fileA2)).toBe(a2Before);
    count('RS6 real resource checks');
  });

  it('[RS8][RS6] the leaky resource control really leaks, and the sweep reports exactly that leak', async () => {
    const route = 'GET /api/v1/__test/leaky-user/:id';
    const get = (id: string) => send({ method: 'GET', host: A, url: `/api/v1/__test/leaky-user/${id}`, cookie: regA.session });
    const own = await get(markerUserA);
    const otherTenant = await get(markerUserB);
    const missing = await get(randomUUID());
    // Step 1: the control is real (B's marker comes back through A's request).
    expect(otherTenant.statusCode).toBe(200);
    expect(otherTenant.body).toContain(marker.userB);
    // Step 2: the sweep's checker names exactly this leak, and nothing else.
    const findings = checkResource(route, 'path', { own: { status: own.statusCode, body: json(own) }, otherTenant: { status: otherTenant.statusCode, body: json(otherTenant) }, missing: { status: missing.statusCode, body: json(missing) } }, marker.userB);
    expect(findings).toEqual([{ route, rule: 'RS6', location: 'path', marker: marker.userB, detail: 'other tenant record exposed' }]);
    count('RS8 controls detected');
  });

  it('[RS8][RS6] the checker passes a correct resource route: B’s id answers exactly like a nonexistent id', () => {
    const notFound = { status: 404, body: { type: 'x', title: 'Not found', status: 404, code: 'resource.not_found', requestId: 'r1' } };
    const findings = checkResource('GET /example/:id', 'path', { own: { status: 200, body: { id: 'a' } }, otherTenant: notFound, missing: { ...notFound, body: { ...notFound.body, requestId: 'r2' } } }, 'ZZB');
    expect(findings).toEqual([]);
    // …and flags an existence oracle (403 for B's id vs 404 for a missing one).
    const oracle = checkResource('GET /example/:id', 'path', { own: { status: 200, body: {} }, otherTenant: { status: 403, body: { code: 'auth.forbidden' } }, missing: notFound }, 'ZZB');
    expect(oracle).toEqual([{ route: 'GET /example/:id', rule: 'RS6', location: 'path', detail: 'other tenant id answers differently from a nonexistent id' }]);
  });

  it('[RS8][RS4] the leaky collection control really leaks, and the sweep reports exactly that leak', async () => {
    const route = 'GET /api/v1/__test/leaky-users';
    const res = await send({ method: 'GET', host: A, url: '/api/v1/__test/leaky-users', cookie: regA.session });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(marker.userB); // step 1: real leak
    expect(checkCollection(route, json(res), [marker.userA], [marker.userB])).toEqual([
      { route, rule: 'RS4', marker: marker.userB, detail: 'other tenant marker exposed' },
    ]);
    count('RS8 controls detected');
  });

  it('[RS8] the compiled production build serves none of the control routes', async () => {
    const dist = fileURLToPath(new URL('../dist/', import.meta.url));
    expect(existsSync(join(dist, 'bootstrap.js')), 'run `pnpm --filter @univarse/api build` first').toBe(true);
    // Static: no control path compiled anywhere into dist.
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(js|mjs|cjs)$/.test(e.name) && readFileSync(p, 'utf8').includes('__test')) offenders.push(p);
      }
    };
    walk(dist);
    expect(offenders).toEqual([]);
    // Booted: the production build's own route table, captured the same way.
    const { createApp: createProdApp } = (await import(pathToFileURL(join(dist, 'bootstrap.js')).href)) as { createApp: typeof createApp };
    const prodRoutes = new Set<RouteKey>();
    const prod = await createProdApp(config, { beforeInit: (f) => captureRoutes(f, prodRoutes) });
    try {
      expect(prodRoutes.size).toBeGreaterThan(0);
      expect([...prodRoutes].filter((r) => r.includes('__test'))).toEqual([]);
      expect([...prodRoutes].filter((r) => !r.startsWith('HEAD ')).sort()).toEqual(real.map(([k]) => k).sort());
    } finally {
      await prod.close();
    }
    count('RS8 production-build checks');
  }, 60_000);
});

describe('[RS7] account actions stay with their account and tenant', () => {
  const SAME = `ZZSAME${run}`;
  let sameA: { id: string; email: string };
  let sameB: { id: string; email: string };

  beforeAll(async () => {
    sameA = await user('A', 'STUDENT', { username: SAME, email: `${SAME.toLowerCase()}@a.test` });
    sameB = await user('B', 'STUDENT', { username: SAME, email: `${SAME.toLowerCase()}@b.test` });
    await db('B').userAccount.update({ where: { id: sameB.id }, data: { passwordHash: await hashPassword(OTHER_PASSWORD) } });
  }, 60_000);

  it('[RS7] login binds to the host’s tenant: A’s password on A works, B’s password on A fails, B untouched', async () => {
    const bState = await accountState('B', sameB.id);
    const ok = await send({ method: 'POST', host: A, url: '/api/v1/auth/login', body: { username: SAME, password: PASSWORD } });
    expect([ok.statusCode, (json(ok).user as { id: string }).id]).toEqual([200, sameA.id]);
    expect(await db('A').session.count({ where: { userId: sameA.id } })).toBe(1);
    const wrong = await send({ method: 'POST', host: A, url: '/api/v1/auth/login', body: { username: SAME, password: OTHER_PASSWORD } });
    expect([wrong.statusCode, json(wrong).code]).toEqual([401, 'auth.invalid_credentials']);
    expect(await db('A').session.count({ where: { userId: sameA.id } })).toBe(1);
    expect(await accountState('B', sameB.id)).toBe(bState);
    count('RS7 account checks');
  });

  it('[RS7] MFA challenges stay with their tenant and user: not on B’s host, not with B’s code', async () => {
    const uA = await user('A', 'STUDENT', { username: `ZZMFA${run}`, email: `zzmfa${run.toLowerCase()}@a.test` });
    const uB = await user('B', 'STUDENT', { username: `ZZMFA${run}`, email: `zzmfa${run.toLowerCase()}@b.test` });
    const sA = await enrolTestTotp(h.shard, tenant.A, uA.id);
    const sB = await enrolTestTotp(h.shard, tenant.B, uB.id);
    const bState = await accountState('B', uB.id);
    const login = await send({ method: 'POST', host: A, url: '/api/v1/auth/login', body: { username: uA.username, password: PASSWORD } });
    const challenge = challengeOf(login)!;
    const onB = await send({ method: 'POST', host: B, url: '/api/v1/auth/mfa/verify', cookie: challenge, body: { code: totpCode(sB) } });
    expect([onB.statusCode, json(onB).code]).toEqual([401, 'auth.mfa_invalid']);
    const bCode = await send({ method: 'POST', host: A, url: '/api/v1/auth/mfa/verify', cookie: challenge, body: { code: totpCode(sB) } });
    expect([bCode.statusCode, json(bCode).code]).toEqual([401, 'auth.mfa_invalid']);
    const ok = await send({ method: 'POST', host: A, url: '/api/v1/auth/mfa/verify', cookie: challenge, body: { code: totpCode(sA) } });
    expect([ok.statusCode, (json(ok).user as { id: string }).id]).toEqual([200, uA.id]);
    expect(await accountState('B', uB.id)).toBe(bState);
    count('RS7 account checks');
  });

  it('[RS7] activation and reset: email only to A’s address, code only valid on A’s host, only A’s account changes', async () => {
    for (const [kind, status, subject] of [
      ['activation', 'PENDING_ACTIVATION', /activation code/],
      ['password-reset', 'ACTIVE', /password reset code/],
    ] as const) {
      const name = `ZZ${kind === 'activation' ? 'ACT' : 'RST'}${run}`;
      const uA = await user('A', 'STUDENT', { username: name, email: `${name.toLowerCase()}@a.test`, status });
      const uB = await user('B', 'STUDENT', { username: name, email: `${name.toLowerCase()}@b.test`, status });
      const bState = await accountState('B', uB.id);
      const bOutbox = await db('B').outboxEvent.count();
      expect((await send({ method: 'POST', host: A, url: `/api/v1/auth/${kind}/request`, body: { username: name } })).statusCode).toBe(202);
      const code = codeIn(await h.waitForMail(uA.email, subject, 0));
      await h.deliver();
      expect(h.mailsTo(uB.email)).toHaveLength(0);
      expect(await db('B').outboxEvent.count()).toBe(bOutbox);
      const onB = await send({ method: 'POST', host: B, url: `/api/v1/auth/${kind}/confirm`, body: { username: name, code, password: pw('NotB') } });
      expect([onB.statusCode, json(onB).code]).toEqual([400, kind === 'activation' ? 'auth.activation_invalid' : 'auth.reset_invalid']);
      const ok = await send({ method: 'POST', host: A, url: `/api/v1/auth/${kind}/confirm`, body: { username: name, code, password: pw('OnlyA') } });
      expect(ok.statusCode).toBe(204);
      expect(await accountState('B', uB.id)).toBe(bState);
      count('RS7 account checks');
    }
  });

  it('[RS7] self routes change only the caller: A2 and B’s same-username user are untouched', async () => {
    const a1 = await mfaPerson('A', 'STUDENT');
    const a2 = await mfaPerson('A', 'STUDENT');
    const others = async () => [await accountState('A', a2.id), await accountState('B', sameB.id)].join('|');
    const before = await others();
    const me = await send({ method: 'GET', host: A, url: '/api/v1/auth/me', cookie: a1.session });
    expect(json(me)).toMatchObject({ id: a1.id });
    await stepUp(a1);
    expect((await send({ method: 'POST', host: A, url: '/api/v1/auth/mfa/recovery-codes/regenerate', cookie: a1.session })).statusCode).toBe(200);
    const disable = await send({ method: 'POST', host: A, url: '/api/v1/auth/mfa/totp/disable', cookie: a1.session });
    expect(disable.statusCode).toBe(200);
    a1.session = sessionOf(disable)!;
    const begin = await send({ method: 'POST', host: A, url: '/api/v1/auth/mfa/totp/enrol', cookie: a1.session, body: { password: PASSWORD } });
    expect(begin.statusCode).toBe(200);
    const confirm = await send({ method: 'POST', host: A, url: '/api/v1/auth/mfa/totp/confirm', cookie: a1.session, body: { code: totpCode(base32Decode(String(json(begin).secret))) } });
    expect(confirm.statusCode).toBe(200);
    expect((await send({ method: 'POST', host: A, url: '/api/v1/auth/logout', cookie: sessionOf(confirm)! })).statusCode).toBe(204);
    expect(await others()).toBe(before);
    count('RS7 account checks');
  });
});

describe('[RS9] same identities as production', () => {
  it('[RS9] the sweep runs as the app database role, without RLS bypass', async () => {
    const rows = await h.shard.$queryRaw<{ user: string; bypass: boolean; superuser: boolean }[]>`
      SELECT current_user::text AS user, rolbypassrls AS bypass, rolsuper AS superuser FROM pg_roles WHERE rolname = current_user`;
    expect(rows[0]).toMatchObject({ bypass: false, superuser: false });
    expect(rows[0]!.user).toMatch(/^univarse_app/);
  });
});
