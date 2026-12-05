/**
 * Spec 0044 acceptance 1 and 7: the tenant migration 20261204120000_staff against an institution already live. A scratch
 * database is made by the migrator (which may create databases in development) and migrated to the release before;
 * an institution is written into it as that release left it (its profile, its roles, a Lecturer granted at the
 * institution, an account already disabled); then the staff migration runs. The institution has its profile's five
 * groups, the legacy grant is revoked for both the new and the rollback images' grant query, and the disabled account
 * is held. The database is dropped at the end.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { staffProjection, TEMPLATES } from '@univarse/domain';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const rootEnv = new URL('../../../../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const STAFF = '20261204120000_staff';
const TENANT_PRISMA = fileURLToPath(new URL('../../../../../packages/db/prisma/tenant', import.meta.url));
const PRISMA_CLI = createRequire(join(TENANT_PRISMA, '..', '..', 'package.json')).resolve('prisma/build/index.js');
const POOL_MIGRATOR = process.env.TENANT_POOL_01_MIGRATOR_URL ?? '';
const at = (database: string) => POOL_MIGRATOR.replace(/\/univarse_pool_01(?=$|\?)/, `/${database}`);

let dir = '';
let config = '';
const database = `univarse_t_${randomBytes(6).toString('hex')}`;
let created = false;

async function sql<T extends pg.QueryResultRow = pg.QueryResultRow>(url: string, text: string, values: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query<T>(text, values)).rows;
  } finally {
    await c.end();
  }
}

/** Statements under one institution's context, as the migrator (RLS is forced on the owner too). */
async function asTenant<T extends pg.QueryResultRow = pg.QueryResultRow>(tenantId: string, text: string, values: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: at(database) });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    const rows = (await c.query<T>(text, values)).rows;
    await c.query('COMMIT');
    return rows;
  } finally {
    await c.end();
  }
}

function deploy(): void {
  const r = spawnSync(process.execPath, [PRISMA_CLI, 'migrate', 'deploy', '--config', config], {
    env: { ...process.env, TENANT_MIGRATE_URL: at(database), CHECKPOINT_DISABLE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1' },
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`migrate deploy failed: ${r.stdout}\n${r.stderr}`);
}

const T = randomUUID();
const ids = { lecturer: '', disabled: '', grant: '', revokedBefore: '' };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'uv-staff-migration-'));
  const migrations = join(dir, 'migrations');
  // The release before: every migration but the staff one.
  cpSync(join(TENANT_PRISMA, 'migrations'), migrations, { recursive: true, filter: (src) => !src.includes(STAFF) });
  config = join(dir, 'tenant.config.mjs');
  writeFileSync(
    config,
    `export default { schema: ${JSON.stringify(join(TENANT_PRISMA, 'schema.prisma'))}, migrations: { path: ${JSON.stringify(migrations)} }, datasource: { url: process.env.TENANT_MIGRATE_URL } };\n`,
  );
  await sql(POOL_MIGRATOR, `CREATE DATABASE ${database} TEMPLATE template0`);
  created = true;
  deploy();

  // An institution as the release before left it.
  const profile = JSON.stringify(TEMPLATES.university.profile);
  await asTenant(T, `INSERT INTO institution_profile (tenant_id, template, template_version, content_hash, profile, source) VALUES ($1, 'university', 2, $2, $3::jsonb, 'BACKFILL')`, [T, '0'.repeat(64), profile]);
  for (const [k, kind] of [['department', 'ACADEMIC'], ['faculty', 'ACADEMIC'], ['directorate', 'ADMINISTRATIVE']] as const) {
    await asTenant(T, `INSERT INTO org_unit_type (tenant_id, key, name, kind, sort_order, updated_at) VALUES ($1, $2, $2, $3::"UnitTypeKind", 0, now())`, [T, k, kind]);
  }
  const roles = new Map<string, string>();
  for (const key of ['INSTITUTION_ADMIN', 'REGISTRAR', 'BURSAR', 'LIBRARIAN', 'DEAN', 'HOD', 'LECTURER', 'MANAGEMENT_VIEWER', 'STUDENT']) {
    const [r] = await asTenant<{ id: string }>(T, `INSERT INTO role (tenant_id, key, name, is_system, permissions, updated_at) VALUES ($1, $2, $2, true, ARRAY['org.unit.view'], now()) RETURNING id::text`, [T, key]);
    roles.set(key, r?.id ?? '');
  }
  const user = async (name: string, status: string, password: string | null) =>
    (await asTenant<{ id: string }>(T, `INSERT INTO user_account (tenant_id, username, display_name, status, password_hash, updated_at) VALUES ($1, $2, $2, $3::"UserStatus", $4, now()) RETURNING id::text`, [T, name, status, password]))[0]?.id ?? '';
  ids.lecturer = await user('LECT1', 'ACTIVE', 'not-a-real-hash');
  ids.disabled = await user('GONE1', 'DISABLED', null);
  const grant = async (role: string, scope: string, revoked: boolean) =>
    (
      await asTenant<{ id: string }>(
        T,
        `INSERT INTO role_assignment (tenant_id, user_id, role_id, scope_type, revoked_at) VALUES ($1, $2, $3, $4::"ScopeType", $5) RETURNING id::text`,
        [T, ids.lecturer, roles.get(role), scope, revoked ? new Date(Date.now() - 86_400_000) : null],
      )
    )[0]?.id ?? '';
  ids.grant = await grant('LECTURER', 'INSTITUTION', false);
  ids.revokedBefore = await grant('LIBRARIAN', 'INSTITUTION', true);

  // The staff migration, as the release deploys it.
  cpSync(join(TENANT_PRISMA, 'migrations', STAFF), join(migrations, STAFF), { recursive: true });
  deploy();
}, 300_000);

/**
 * Drops the scratch database. Not `WITH (FORCE)`: that ends every other session in it, and the migrator (no superuser)
 * may not end one it doesn't own, such as an autovacuum worker started by the migration's writes (42501 in CI). A plain
 * DROP has autovacuum stop by itself, and refuses (55006) only while another session is still connected: retried.
 */
async function dropScratch(): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await sql(POOL_MIGRATOR, `DROP DATABASE IF EXISTS ${database}`);
      return;
    } catch (e) {
      if ((e as { code?: string }).code !== '55006' || attempt === 10) throw e;
      await new Promise((r) => setTimeout(r, 1_000));
    }
  }
}

afterAll(async () => {
  if (created) await dropScratch();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('[1, 7] the staff migration on an institution already live', () => {
  it('gives the institution its profile’s five groups, with the defaults by key', async () => {
    const p = staffProjection(TEMPLATES.university.profile);
    const count = async (table: string) => Number((await asTenant<{ n: number }>(T, `SELECT count(*)::int AS n FROM ${table}`))[0]?.n);
    expect(await count('staff_category')).toBe(p.categories.length);
    expect(await count('staff_cadre')).toBe(p.cadres.length);
    expect(await count('staff_rank')).toBe(p.cadres.reduce((n, c) => n + c.ranks.length, 0));
    expect(await count('employment_type')).toBe(p.employmentTypes.length);
    expect(await count('governance_body')).toBe(p.governanceBodies.length);
    expect(await count('office')).toBe(p.offices.length);
    const statuses = await asTenant<{ key: string; status_class: string; is_final: boolean }>(T, 'SELECT key, status_class::text, is_final FROM employment_status');
    expect(Object.fromEntries(statuses.map((s) => [s.key, [s.status_class, s.is_final]]))).toEqual(Object.fromEntries(p.employmentStatuses.map((s) => [s.key, [s.statusClass, s.isFinal]])));
    const offices = await asTenant<{ key: string; single_holder: boolean; role: string | null; types: string[] }>(
      T,
      `SELECT o.key, o.single_holder, r.key AS role, ARRAY(SELECT t.key FROM office_unit_type x JOIN org_unit_type t ON t.id = x.unit_type_id WHERE x.office_id = o.id ORDER BY t.key) AS types
       FROM office o LEFT JOIN role r ON r.id = o.role_id`,
    );
    // The projection's offices, restricted to the unit types this institution has (the rest are skipped, as the code does).
    const known = new Set(['department', 'faculty', 'directorate']);
    expect(Object.fromEntries(offices.map((o) => [o.key, [o.single_holder, o.role, o.types]]))).toEqual(
      Object.fromEntries(p.offices.map((o) => [o.key, [o.singleHolder, o.role, o.unitTypes.filter((k) => known.has(k)).sort()]])),
    );
  });

  it('revokes the legacy institution-wide Lecturer grant for both images, keeps an earlier revocation’s time, and holds the disabled account', async () => {
    const [g] = await asTenant<{ revoked_at: Date; revoked_effective_at: Date; revoke_reason: string; revoked_by_id: string | null }>(T, 'SELECT revoked_at, revoked_effective_at, revoke_reason, revoked_by_id FROM role_assignment WHERE id = $1', [ids.grant]);
    expect(g).toMatchObject({ revoke_reason: 'scope_not_grantable', revoked_by_id: null });
    expect(g?.revoked_effective_at).toEqual(g?.revoked_at);
    const [before] = await asTenant<{ revoked_at: Date; revoked_effective_at: Date; revoke_reason: string | null }>(T, 'SELECT revoked_at, revoked_effective_at, revoke_reason FROM role_assignment WHERE id = $1', [ids.revokedBefore]);
    expect(before?.revoked_effective_at).toEqual(before?.revoked_at);
    expect(before?.revoke_reason).toBeNull();
    // The rollback images' grant query (revoked rows skipped) and the new one (scopes too) count nothing for the Lecturer.
    const old = await asTenant(T, `SELECT 1 FROM role_assignment WHERE user_id = $1 AND revoked_at IS NULL AND valid_from <= now() AND (valid_to IS NULL OR valid_to > now())`, [ids.lecturer]);
    expect(old).toEqual([]);
    const [lecturer] = await asTenant<{ grantable_at: string[]; direct_grant: boolean }>(T, `SELECT grantable_at::text[] AS grantable_at, direct_grant FROM role WHERE key = 'LECTURER'`);
    expect(lecturer).toEqual({ grantable_at: ['ORG_UNIT'], direct_grant: true });
    const [hod] = await asTenant<{ grantable_at: string[]; direct_grant: boolean; permissions: string[] }>(T, `SELECT grantable_at::text[] AS grantable_at, direct_grant, permissions FROM role WHERE key = 'HOD'`);
    expect(hod).toMatchObject({ grantable_at: ['ORG_UNIT'], direct_grant: false });
    expect(hod?.permissions).toContain('staff.profile.view');
    const holds = await asTenant<{ user_id: string; reason: string; restore_to: string }>(T, 'SELECT user_id::text, reason::text, restore_to::text FROM account_hold');
    expect(holds).toEqual([{ user_id: ids.disabled, reason: 'ADMINISTRATIVE', restore_to: 'PENDING_ACTIVATION' }]);
  });

  it('leaves row-level security forced on every table it touched', async () => {
    const rows = await sql<{ relname: string; forced: boolean }>(
      at(database),
      `SELECT relname, relforcerowsecurity AS forced FROM pg_class WHERE relname = ANY($1)`,
      [['institution_profile', 'role', 'role_assignment', 'user_account', 'org_unit_type', 'staff_profile', 'appointment', 'account_hold']],
    );
    expect(rows.every((r) => r.forced)).toBe(true);
    expect(rows).toHaveLength(8);
  });
});
