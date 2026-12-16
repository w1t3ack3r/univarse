/**
 * Spec 0048 (PR A): the tenant migration 20261213120000_curriculum against institutions already live, on a scratch database.
 * Each is written as the release before left it: its system roles without the curriculum permissions (one already holding
 * one of them), and a role of its own. Then the migration runs, and every system role has exactly what the code seeds a new
 * institution with, its own role is untouched, and `role` is back under forced row-level security.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { EVERY_ROLE_PERMISSIONS, SYSTEM_ROLE_GRANT_RULES, SYSTEM_ROLE_PERMISSIONS, SYSTEM_ROLES } from '@univarse/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ScratchDatabase } from '../../testing/scratch-database.js';

const rootEnv = new URL('../../../../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const CURRICULUM = '20261213120000_curriculum';
const db = new ScratchDatabase(process.env.TENANT_POOL_01_MIGRATOR_URL ?? '');
const [FIRST, SECOND, PARTLY] = [randomUUID(), randomUUID(), randomUUID()];
const permissionsOf = (key: string) => [...new Set([...(SYSTEM_ROLE_PERMISSIONS[key] ?? []), ...EVERY_ROLE_PERMISSIONS])].sort();

/** An institution as the release before left it; `partly` gives its HOD one of the new permissions already. */
async function institution(t: string, partly = false) {
  for (const [key, name] of SYSTEM_ROLES) {
    const r = SYSTEM_ROLE_GRANT_RULES[key] ?? { grantableAt: ['INSTITUTION'], directGrant: true, grantableUnitKinds: [] };
    const before = permissionsOf(key).filter((p) => !p.startsWith('curriculum.') || (partly && key === 'HOD' && p === 'curriculum.version.view'));
    await db.asTenant(
      t,
      `INSERT INTO role (tenant_id, key, name, is_system, permissions, grantable_at, direct_grant, grantable_unit_kinds, updated_at) VALUES ($1, $2, $3, true, $4, $5::"ScopeType"[], $6, $7::"UnitTypeKind"[], now())`,
      [t, key, name, before, r.grantableAt, r.directGrant, r.grantableUnitKinds],
    );
  }
  await db.asTenant(t, `INSERT INTO role (tenant_id, key, name, is_system, permissions, updated_at) VALUES ($1, 'OWN', 'Its own role', false, ARRAY['org.unit.view'], now())`, [t]);
}

beforeAll(async () => {
  await db.create((name) => name < CURRICULUM);
  await institution(FIRST);
  await institution(SECOND);
  await institution(PARTLY, true);
  db.deploy((name) => name === CURRICULUM);
}, 300_000);

afterAll(() => db.drop());

describe('[S5 PR A] the curriculum migration on institutions already live', () => {
  // Named, not by their ids: a test's title is how the PgBouncer comparison matches its two runs (random ids never match).
  it.each([
    ['first', FIRST],
    ['second', SECOND],
    ['partly given one already', PARTLY],
  ])('gives every system role what the code seeds, once, and leaves the institution’s own role alone (%s institution)', async (_name, t) => {
    const roles = await db.asTenant<{ key: string; permissions: string[] }>(t, 'SELECT key, permissions FROM role WHERE is_system');
    expect(Object.fromEntries(roles.map((r) => [r.key, [...r.permissions].sort()]))).toEqual(Object.fromEntries(SYSTEM_ROLES.map(([key]) => [key, permissionsOf(key)])));
    for (const r of roles) expect(new Set(r.permissions).size, r.key).toBe(r.permissions.length);
    expect(await db.asTenant(t, `SELECT permissions FROM role WHERE key = 'OWN'`)).toEqual([{ permissions: ['org.unit.view'] }]);
  });

  it('puts `role` back under forced row-level security', async () => {
    expect(await db.asTenant(FIRST, `SELECT relforcerowsecurity AS forced FROM pg_class WHERE relname = 'role'`)).toEqual([{ forced: true }]);
  });
});
