/**
 * Spec 0044 acceptance 1 and 7: the tenant migration 20261204120000_staff against an institution already live. A scratch
 * database is made by the migrator (which may create databases in development) and migrated to the release before;
 * an institution is written into it as that release left it (its profile, its roles, a Lecturer granted at the
 * institution, an account already disabled); then the staff migration runs. The institution has its profile's five
 * groups, the legacy grant is revoked for both the new and the rollback images' grant query, and the disabled account
 * is held. Then the migrations since: the deputies' default roles go (D1) where no one has edited or held the office, and
 * stay where someone has. The database is dropped at the end.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { profileContentHash } from '@univarse/db';
import { canonicalJson, staffProjection, TEMPLATES, type InstitutionProfile } from '@univarse/domain';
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

/** Copies the migrations `which` picks into the scratch directory, in the order the releases had them. */
const add = (which: (name: string) => boolean) => {
  for (const name of readdirSync(join(TENANT_PRISMA, 'migrations')).filter(which)) cpSync(join(TENANT_PRISMA, 'migrations', name), join(dir, 'migrations', name), { recursive: true });
};

/** `@2`, which these institutions were given: `@3` with its one change undone (D3). Its pinned hash is checked below. */
const v2 = (p: InstitutionProfile): InstitutionProfile =>
  JSON.parse(JSON.stringify(p).replace('"key":"pre_retirement_leave","name":"Pre-retirement Leave"', '"key":"on_retirement","name":"On Retirement"')) as InstitutionProfile;
const UNIVERSITY_2 = v2(TEMPLATES.university.profile);
const POLYTECHNIC_2 = v2(TEMPLATES.polytechnic.profile);

const T = randomUUID();
/** A university that has edited one deputy office and appointed to the other; a polytechnic that added its own. */
const [EDITED, ADDED] = [randomUUID(), randomUUID()];
const ids = { lecturer: '', disabled: '', grant: '', revokedBefore: '' };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'uv-staff-migration-'));
  const migrations = join(dir, 'migrations');
  // The release before: every migration older than the staff one (and Prisma's lock file).
  add((name) => name < STAFF || name.endsWith('.toml'));
  config = join(dir, 'tenant.config.mjs');
  writeFileSync(
    config,
    `export default { schema: ${JSON.stringify(join(TENANT_PRISMA, 'schema.prisma'))}, migrations: { path: ${JSON.stringify(migrations)} }, datasource: { url: process.env.TENANT_MIGRATE_URL } };\n`,
  );
  await sql(POOL_MIGRATOR, `CREATE DATABASE ${database} TEMPLATE template0`);
  created = true;
  deploy();

  // An institution as the release before left it.
  for (const [t, template, profile] of [[T, 'university', UNIVERSITY_2], [EDITED, 'university', UNIVERSITY_2], [ADDED, 'polytechnic', POLYTECHNIC_2]] as const) {
    await asTenant(t, `INSERT INTO institution_profile (tenant_id, template, template_version, content_hash, profile, source) VALUES ($1, $2, 2, $3, $4::jsonb, 'BACKFILL')`, [t, template, profileContentHash(canonicalJson(profile)), JSON.stringify(profile)]);
  }
  for (const t of [EDITED, ADDED]) {
    for (const key of ['DEAN', 'HOD']) await asTenant(t, `INSERT INTO role (tenant_id, key, name, is_system, permissions, updated_at) VALUES ($1, $2, $2, true, ARRAY['org.unit.view'], now())`, [t, key]);
  }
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
  add((name) => name === STAFF);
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
  it('starts from `@2` as it was published', () => {
    expect(profileContentHash(canonicalJson(UNIVERSITY_2))).toBe('52a77041d0002aabc96bb88ebcd4f94762abe406a61e4ff387cfd81fa08d2170');
    expect(profileContentHash(canonicalJson(POLYTECHNIC_2))).toBe('b561011e91c5ae9f643764027d6c7b99e65d51ce08e1ced1467ec90eb0fe0b29');
  });

  it('gives the institution its profile’s five groups, with the defaults by key', async () => {
    const p = staffProjection(UNIVERSITY_2);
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
    // The projection's offices, restricted to the unit types this institution has (the rest are skipped, as the code
    // does), with the roles the deputies had until D1.
    const known = new Set(['department', 'faculty', 'directorate']);
    const then: Record<string, string> = { deputy_dean: 'DEAN', deputy_department_head: 'HOD' };
    expect(Object.fromEntries(offices.map((o) => [o.key, [o.single_holder, o.role, o.types]]))).toEqual(
      Object.fromEntries(p.offices.map((o) => [o.key, [o.singleHolder, then[o.key] ?? o.role, o.unitTypes.filter((k) => known.has(k)).sort()]])),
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

describe('[D1] the migrations since, on the same institutions', () => {
  const offices = async (t: string) =>
    Object.fromEntries(
      (await asTenant<{ key: string; role: string | null; version: number }>(t, `SELECT o.key, r.key AS role, o.version FROM office o LEFT JOIN role r ON r.id = o.role_id WHERE o.key LIKE 'dep%' OR o.key IN ('dean', 'department_head')`)).map((o) => [o.key, [o.role, o.version]]),
    );

  beforeAll(async () => {
    // EDITED renamed its Deputy Dean, and once had a Deputy Head of Department, whose appointment was cancelled.
    await asTenant(EDITED, `UPDATE office SET name = 'Sub-Dean', version = version + 1 WHERE key = 'deputy_dean'`);
    const [u] = await asTenant<{ id: string }>(EDITED, `INSERT INTO user_account (tenant_id, username, display_name, status, updated_at) VALUES ($1, 'DEP1', 'DEP1', 'ACTIVE', now()) RETURNING id::text`, [EDITED]);
    const [s] = await asTenant<{ id: string }>(
      EDITED,
      `INSERT INTO staff_profile (tenant_id, user_id, staff_number, surname, first_name, status_id, updated_at) SELECT $1, $2, 'DEP1', 'Test', 'Deputy', id, now() FROM employment_status WHERE key = 'active' RETURNING id::text`,
      [EDITED, u?.id],
    );
    await asTenant(
      EDITED,
      `INSERT INTO appointment (tenant_id, office_id, staff_id, starts_on, cancelled_at, reason, updated_at) SELECT $1, id, $2, current_date, now(), 'test', now() FROM office WHERE key = 'deputy_department_head'`,
      [EDITED, s?.id],
    );
    // ADDED's profile has no Deputy Head of Department: it added its own, and chose the role.
    await asTenant(
      ADDED,
      `INSERT INTO office (tenant_id, key, name, scope, single_holder, role_id, sort_order, updated_at) SELECT $1, 'deputy_department_head', 'Deputy Head', 'UNIT', false, id, 99, now() FROM role WHERE key = 'HOD'`,
      [ADDED],
    );
    add((name) => name > STAFF && !name.endsWith('.toml'));
    deploy();
  }, 300_000);

  it('a deputy office no one has edited or held grants no role; the heads keep theirs', async () => {
    expect(await offices(T)).toMatchObject({ deputy_dean: [null, 2], deputy_department_head: [null, 2], dean: ['DEAN', 1], department_head: ['HOD', 1], deputy_institution_head: ['MANAGEMENT_VIEWER', 1] });
    expect(await offices(ADDED)).toMatchObject({ deputy_dean: [null, 2] });
  });

  it('one the institution edited, appointed to or added stays as it has it', async () => {
    expect(await offices(EDITED)).toMatchObject({ deputy_dean: ['DEAN', 2], deputy_department_head: ['HOD', 1] });
    expect(await offices(ADDED)).toMatchObject({ deputy_department_head: ['HOD', 1] });
  });

  it('leaves “On Retirement” as the institution has it (spec 0041 Q7)', async () => {
    expect(await asTenant(T, `SELECT key, name, status_class::text FROM employment_status WHERE key IN ('on_retirement', 'pre_retirement_leave')`)).toEqual([{ key: 'on_retirement', name: 'On Retirement', status_class: 'AWAY' }]);
  });

  it('leaves row-level security forced on every table', async () => {
    const rows = await sql<{ relname: string }>(at(database), `SELECT relname FROM pg_class WHERE relname = ANY($1) AND relforcerowsecurity`, [['office', 'appointment', 'role', 'institution_profile']]);
    expect(rows).toHaveLength(4);
  });
});
