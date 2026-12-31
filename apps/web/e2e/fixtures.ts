// E2E fixtures: real API + DB (spec 0005 W10). Users are created per run with known credentials.
// Helpers come from the API source so hashing and TOTP match the server exactly.
import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createPlatformClient, createTenantShardClient, forTenant, lagosDay, withTenantTx } from '@univarse/db';
import type { Page } from '@playwright/test';
// API source (not dist): plain functions, no decorators; keeps hashing and TOTP identical to the server.
import { hashPassword } from '../../api/src/modules/identity/password.js';
import { enrolTestTotp, resetReplayGuard, totpCode } from '../../api/src/testing/mfa-helpers.js';
import { base32Decode, hotp, timeStep } from '../../api/src/modules/identity/totp.js';
import { loadE2eEnv } from './env.js';

const rootEnv = new URL('../../../.env', import.meta.url);
// Spec 0019 B4: the dev chain reads the root .env; the stack run gets everything from `pnpm stack:e2e` instead.
export const E2E = loadE2eEnv(process.env, () => {
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
});

export type Slug = 'demo-uni' | 'test-poly';
export const hostUrl = (slug: Slug) => E2E.origin(slug);
/** Random per run: no credential literal in the repo (gitleaks), and still meets the password policy. */
export const PASSWORD = `E2e-${randomBytes(12).toString('base64url')}-7a`;

const platform = createPlatformClient(process.env.PLATFORM_DATABASE_URL!);
const shard = createTenantShardClient(process.env.TENANT_POOL_01_DATABASE_URL!);
const tenantIds = new Map<string, string>();
const created: { tenantId: string; userId: string }[] = [];

async function tenantId(slug: Slug): Promise<string> {
  const known = tenantIds.get(slug);
  if (known) return known;
  const id = (await platform.tenant.findUniqueOrThrow({ where: { slug } })).id;
  tenantIds.set(slug, id);
  return id;
}

export interface TestUser {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly secret?: Buffer;
  readonly recoveryCode?: string;
}

/** Same derivation as MfaService.recoveryHash (the API's step-up tests use it too). */
const recoveryHash = (userId: string, code: string) =>
  new Uint8Array(
    createHmac('sha256', process.env.SESSION_PEPPER!)
      .update(`${userId}:recovery:${code.toUpperCase().replace(/[^A-Z2-7]/g, '')}`)
      .digest(),
  );

/** An ACTIVE user with a known password (or PENDING_ACTIVATION with none), optionally with TOTP. */
export async function makeUser(
  slug: Slug,
  /**
   * `unitId`: where a unit-only role is granted (spec 0047 PR D2: the run's own department); CSC if left out.
   * `programmeId`: a programme-scoped role's programme (spec 0048 PR D2b: a Programme Coordinator).
   */
  opts: { role: string; mfa?: boolean; recoveryCode?: boolean; pending?: boolean; unitId?: string; programmeId?: string },
): Promise<TestUser & { email: string }> {
  const tid = await tenantId(slug);
  const db = forTenant(shard, tid);
  const tag = randomBytes(3).toString('hex').toUpperCase();
  const username = `E2E-${tag}`;
  const displayName = `Ada E2E ${tag}`;
  const user = await db.userAccount.create({
    data: {
      tenantId: tid,
      username,
      displayName,
      email: `${username.toLowerCase()}@test.local`,
      status: opts.pending ? 'PENDING_ACTIVATION' : 'ACTIVE',
      passwordHash: opts.pending ? null : await hashPassword(PASSWORD),
    },
  });
  const role = await db.role.findUniqueOrThrow({ where: { tenantId_key: { tenantId: tid, key: opts.role } } });
  // Spec 0044 Q14: a unit-only role (Dean, HOD, Lecturer) is granted on a department, never the institution.
  if (opts.programmeId) {
    await db.roleAssignment.create({ data: { tenantId: tid, userId: user.id, roleId: role.id, scopeType: 'PROGRAMME', scopeId: opts.programmeId } });
  } else if (role.grantableAt.includes('INSTITUTION')) {
    await db.roleAssignment.create({ data: { tenantId: tid, userId: user.id, roleId: role.id, scopeType: 'INSTITUTION' } });
  } else {
    const dept = opts.unitId ?? (await db.orgUnit.findUniqueOrThrow({ where: { tenantId_code: { tenantId: tid, code: 'CSC' } }, select: { id: true } })).id;
    await db.roleAssignment.create({ data: { tenantId: tid, userId: user.id, roleId: role.id, scopeType: 'ORG_UNIT', scopeId: dept } });
  }
  created.push({ tenantId: tid, userId: user.id });
  if (E2E.stack && (opts.mfa || opts.recoveryCode)) {
    const enrolled = await enrolThroughApp(slug, username);
    await resetReplayGuard(shard, tid, user.id); // the confirm step used this step's code
    const recoveryCode = opts.recoveryCode ? enrolled.recoveryCodes[0] : undefined;
    return { id: user.id, username, displayName, email: user.email!, secret: enrolled.secret, ...(recoveryCode ? { recoveryCode } : {}) };
  }
  const secret = opts.mfa || opts.recoveryCode ? await enrolTestTotp(shard, tid, user.id) : undefined;
  let recoveryCode: string | undefined;
  if (opts.recoveryCode) {
    recoveryCode = `${randomBase32(5)}-${randomBase32(5)}`; // the API's format: "ABCDE-FGHJK"
    await db.recoveryCode.create({ data: { tenantId: tid, userId: user.id, codeHash: recoveryHash(user.id, recoveryCode) } });
  }
  return { id: user.id, username, displayName, email: user.email!, ...(secret ? { secret } : {}), ...(recoveryCode ? { recoveryCode } : {}) };
}

/** Spec 0048 PR D2b: a role across the institution for an account made elsewhere (a staff member's), as `makeUser` grants one. */
export async function grantInstitutionRole(slug: Slug, userId: string, roleKey: string): Promise<void> {
  const tid = await tenantId(slug);
  const db = forTenant(shard, tid);
  const role = await db.role.findUniqueOrThrow({ where: { tenantId_key: { tenantId: tid, key: roleKey } } });
  const grant = await db.roleAssignment.create({ data: { tenantId: tid, userId, roleId: role.id, scopeType: 'INSTITUTION' }, select: { id: true } });
  granted.push({ tenantId: tid, id: grant.id });
}

/**
 * Spec 0021: `n` accounts that only fill a list (not activated: no password, no role), cleaned up with the rest. Their
 * usernames share one prefix, so a list paged by username shows them together.
 */
export async function makeListFiller(slug: Slug, n: number): Promise<string[]> {
  const tid = await tenantId(slug);
  const db = forTenant(shard, tid);
  const prefix = `E2E-LIST-${randomBytes(3).toString('hex').toUpperCase()}`;
  const usernames: string[] = [];
  for (let i = 0; i < n; i++) {
    const username = `${prefix}-${String(i).padStart(3, '0')}`;
    const user = await db.userAccount.create({ data: { tenantId: tid, username, displayName: `List Filler ${String(i)}`, status: 'PENDING_ACTIVATION' } });
    created.push({ tenantId: tid, userId: user.id });
    usernames.push(username);
  }
  return usernames;
}

/**
 * Spec 0019 B4 (stack only): TOTP enrolled through the app's own enrolment requests, as its screens make them, through
 * the edge. The server encrypts the secret with its tenant key through its own Vault, so the run never needs the stack's
 * Vault. Returns the key and the recovery codes the app shows once.
 */
async function enrolThroughApp(slug: Slug, username: string): Promise<{ secret: Buffer; recoveryCodes: string[] }> {
  const origin = hostUrl(slug);
  let cookie = '';
  const post = async (path: string, body: unknown): Promise<Record<string, unknown>> => {
    const res = await fetch(`${origin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    });
    const sid = res.headers.getSetCookie().map((c) => c.split(';')[0] ?? '').find((c) => c.startsWith('__Host-uv_sid='));
    if (sid) cookie = sid;
    if (!res.ok) throw new Error(`stack MFA enrolment: ${path} answered ${String(res.status)}`);
    return res.status === 204 ? {} : ((await res.json()) as Record<string, unknown>);
  };
  await post('/api/v1/auth/login', { username, password: PASSWORD });
  const key = Buffer.from(base32Decode(String((await post('/api/v1/auth/mfa/totp/enrol', { password: PASSWORD })).secret)));
  const { recoveryCodes } = (await post('/api/v1/auth/mfa/totp/confirm', { code: hotp(key, timeStep(Date.now())) })) as { recoveryCodes: string[] };
  await post('/api/v1/auth/logout', {});
  return { secret: key, recoveryCodes };
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const randomBase32 = (n: number) => [...randomBytes(n)].map((b) => B32[b % 32]).join('');

/**
 * A distinct client IP per test. The API rate-limits per client IP and keeps counters in Valkey across
 * runs; locally every test comes from 127.0.0.1. This works only because, in dev, the browser and the
 * edge are both on loopback, which the API trusts. In production the edge's peer is the real client, so
 * a client-supplied X-Forwarded-For is never believed. The API integration tests do the same.
 */
export const randomClientIp = (): string => `10.${String(randomInt(256))}.${String(randomInt(256))}.${String(randomInt(1, 255))}`;

/** A current code for a setup key as shown on screen (spaces ignored). */
export const totpFromKey = (key: string): string => hotp(base32Decode(key.replace(/\s+/g, '')), timeStep(Date.now()));

/** Clears the TOTP replay guard for a user found by username (tests only). */
export async function clearReplayGuardFor(slug: Slug, username: string): Promise<void> {
  const tid = await tenantId(slug);
  const u = await forTenant(shard, tid).userAccount.findFirstOrThrow({ where: { username } });
  await resetReplayGuard(shard, tid, u.id);
}

const MAILPIT = process.env.MAILPIT_URL ?? 'http://127.0.0.1:8025';

/**
 * The newest 6-digit code emailed to `to` after `since`, read from Mailpit (the worker delivers it,
 * spec 0002 B7). Polls for up to 20 s.
 */
export async function emailedCode(to: string, since: Date): Promise<string> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    const list = (await res.json()) as { messages: { ID: string; Created: string }[] };
    const fresh = list.messages.find((m) => new Date(m.Created).getTime() >= since.getTime() - 1000);
    if (fresh) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${fresh.ID}`)).json()) as { Text: string };
      const m = /\b(\d{6})\b/.exec(msg.Text);
      if (m) return m[1]!;
    }
    if (Date.now() > deadline) throw new Error(`No code emailed to ${to} within 20 s`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

export const currentTotp = (u: TestUser): string => totpCode(u.secret!);

export async function clearReplayGuard(slug: Slug, u: TestUser): Promise<void> {
  await resetReplayGuard(shard, await tenantId(slug), u.id);
}

/** Sets a product's enabled flag directly (restoring seeded state after a test switched it in the UI). */
export async function setProductEnabled(slug: Slug, product: string, enabled: boolean): Promise<void> {
  const tid = await tenantId(slug);
  await platform.tenantProduct.update({ where: { tenantId_product: { tenantId: tid, product } }, data: { enabled } });
}

/**
 * Spec 0042: units are never deleted (Q5), so a test archives the ones it made, by a fragment of their names (its run
 * tag), whether it passed or not. Archived units are hidden from the chart unless asked for.
 */
export async function archiveUnitsNamed(slug: Slug, fragment: string): Promise<number> {
  const r = await forTenant(shard, await tenantId(slug)).orgUnit.updateMany({
    where: { name: { contains: fragment }, parentId: { not: null }, state: { not: 'ARCHIVED' } },
    data: { state: 'ARCHIVED' },
  });
  return r.count;
}

/**
 * Spec 0044: a department of the run's own, beside CSC under its faculty, written as the API writes a unit (the API's
 * testing/org-units.ts): its path, its code's reservation and its CREATED change. Archived at the end by its name.
 */
export async function makeDepartment(slug: Slug, name: string, code: string, parentId?: string): Promise<string> {
  const tid = await tenantId(slug);
  return withTenantTx(shard, tid, async (tx) => {
    const csc = await tx.orgUnit.findUniqueOrThrow({ where: { tenantId_code: { tenantId: tid, code: 'CSC' } }, select: { parentId: true, typeId: true } });
    const parent = await tx.orgUnit.findUniqueOrThrow({ where: { id: parentId ?? csc.parentId! }, select: { id: true, path: true } });
    const row = await tx.orgUnit.create({ data: { tenantId: tid, code, name, typeId: csc.typeId, parentId: parent.id, path: parent.path, state: 'ACTIVE' }, select: { id: true } });
    await tx.orgUnit.update({ where: { id: row.id }, data: { path: `${parent.path}${row.id}/` } });
    await tx.orgUnitCode.create({ data: { tenantId: tid, code, unitId: row.id } });
    await tx.orgUnitChange.create({ data: { tenantId: tid, unitId: row.id, kind: 'CREATED', code, name, typeId: csc.typeId, parentId: parent.id, state: 'ACTIVE', effectiveFrom: lagosDay() } });
    return row.id;
  });
}

/**
 * Spec 0048 D2a: a faculty of the run's own, beside CSC's under the institution, written as `makeDepartment` writes a unit;
 * its offices (a Dean) are the run's alone. Archived at the end by its name.
 */
export async function makeFaculty(slug: Slug, name: string, code: string): Promise<string> {
  const tid = await tenantId(slug);
  return withTenantTx(shard, tid, async (tx) => {
    const csc = await tx.orgUnit.findUniqueOrThrow({ where: { tenantId_code: { tenantId: tid, code: 'CSC' } }, select: { parentId: true } });
    const faculty = await tx.orgUnit.findUniqueOrThrow({ where: { id: csc.parentId! }, select: { parentId: true, typeId: true } });
    const root = await tx.orgUnit.findUniqueOrThrow({ where: { id: faculty.parentId! }, select: { id: true, path: true } });
    const row = await tx.orgUnit.create({ data: { tenantId: tid, code, name, typeId: faculty.typeId, parentId: root.id, path: root.path, state: 'ACTIVE' }, select: { id: true } });
    await tx.orgUnit.update({ where: { id: row.id }, data: { path: `${root.path}${row.id}/` } });
    await tx.orgUnitCode.create({ data: { tenantId: tid, code, unitId: row.id } });
    await tx.orgUnitChange.create({ data: { tenantId: tid, unitId: row.id, kind: 'CREATED', code, name, typeId: faculty.typeId, parentId: root.id, state: 'ACTIVE', effectiveFrom: lagosDay() } });
    return row.id;
  });
}

const activated: { tenantId: string; userId: string }[] = [];
/** Spec 0048 PR D2b: roles granted to accounts made elsewhere, revoked at cleanup. */
const granted: { tenantId: string; id: string }[] = [];

/**
 * Spec 0044: signs in as a staff member the run imported (their username is their staff number), standing in for the
 * invitation's activation: the account is made ACTIVE with the run's password, and TOTP enrolled. Staff are never
 * deleted (the record keeps them), so `cleanup` disables these accounts instead.
 */
export async function activateStaff(slug: Slug, staffNumber: string): Promise<TestUser> {
  const tid = await tenantId(slug);
  const db = forTenant(shard, tid);
  const user = await db.userAccount.update({ where: { tenantId_username: { tenantId: tid, username: staffNumber } }, data: { status: 'ACTIVE', passwordHash: await hashPassword(PASSWORD) } });
  activated.push({ tenantId: tid, userId: user.id });
  if (E2E.stack) {
    const enrolled = await enrolThroughApp(slug, staffNumber);
    await resetReplayGuard(shard, tid, user.id);
    return { id: user.id, username: staffNumber, displayName: user.displayName, secret: enrolled.secret };
  }
  return { id: user.id, username: staffNumber, displayName: user.displayName, secret: await enrolTestTotp(shard, tid, user.id) };
}

/**
 * Disables what a run made, accounts first: each step runs even when one before it fails (a run must never leave an
 * account active with the fixture password), and the first failure is reported afterwards.
 */
export async function cleanup(): Promise<void> {
  const failures: unknown[] = [];
  const step = async (f: () => Promise<void>) => {
    try {
      await f();
    } catch (err) {
      failures.push(err);
    }
  };
  await step(async () => {
    for (const c of created.splice(0)) await forTenant(shard, c.tenantId).userAccount.deleteMany({ where: { id: c.userId } });
  });
  await step(async () => {
    for (const a of activated.splice(0)) await forTenant(shard, a.tenantId).userAccount.updateMany({ where: { id: a.userId }, data: { status: 'DISABLED', passwordHash: null } });
  });
  // A grant is never deleted: it's revoked, its four revocation fields written once and together (spec 0044 Q13).
  await step(async () => {
    for (const g of granted.splice(0)) {
      const now = new Date();
      await forTenant(shard, g.tenantId).roleAssignment.updateMany({ where: { id: g.id, revokedAt: null }, data: { revokedAt: now, revokedEffectiveAt: now, revokeReason: 'End of the E2E run' } });
    }
  });
  await shard.$disconnect();
  await platform.$disconnect();
  if (failures.length > 0) throw failures[0];
}

/**
 * Waits for entrance/exit transitions to end, so axe scans the resting page. `toBeVisible()` passes at
 * opacity 0, and axe blends opacity into contrast: the step-up dialog's 280 ms `uv-rise` fade fails
 * color-contrast during its first ~100 ms (reproduced 2026-10-07; seen on a loaded machine). Only short
 * animations count (ours are ≤ 560 ms): spinners are infinite and the code-expiry bar (`uv-drain`) runs
 * for the code's whole validity, so waiting on those would hang. A cancelled one counts as ended.
 */
export async function animationsSettled(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => Number(a.effect?.getComputedTiming().endTime ?? Infinity) <= 2_000)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

/**
 * Follows a workspace navigation link. On a phone with more than five destinations, some are in the bar's "More" sheet
 * (spec 0038): it's opened first when the link isn't in the bar.
 */
export async function navTo(page: Page, name: string): Promise<void> {
  const nav = page.getByRole('navigation', { name: 'Workspace' });
  const link = nav.getByRole('link', { name, exact: true });
  if (!(await link.isVisible())) await nav.getByRole('button', { name: 'More' }).click();
  await link.click();
}

/**
 * Spec 0050 PR B: how the institution's messages are signed, back to "not chosen yet". Nothing in the app does that once
 * a name is chosen, and the row is never deleted.
 */
export async function clearMessagingIdentity(slug: Slug): Promise<void> {
  await forTenant(shard, await tenantId(slug)).messagingIdentity.updateMany({
    data: {
      senderId: null, senderStatus: null, senderRequestedAt: null, emailName: null, replyTo: null, replyToConfirmedAt: null,
      pendingReplyTo: null, pendingCodeHash: null, pendingExpiresAt: null, pendingAttempts: 0,
    },
  });
}
