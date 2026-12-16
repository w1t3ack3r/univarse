/**
 * Spec 0048 (PR A and PR B): the tenant migrations 20261213120000_curriculum and 20261216120000_curriculum_chain against
 * institutions already live, on a scratch database. Each is written as the release before left it: its system roles without
 * the curriculum permissions (one already holding one of them), a role of its own, and (for two) its profile. Then both
 * migrations run: every system role has exactly what the code seeds a new institution with, its own role is untouched, an
 * institution with a profile has that profile's chain and one without has none, and the tables are back under forced
 * row-level security.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { EVERY_ROLE_PERMISSIONS, SYSTEM_ROLE_GRANT_RULES, SYSTEM_ROLE_PERMISSIONS, SYSTEM_ROLES } from '@univarse/contracts';
import { profileContentHash } from '@univarse/db';
import { approvalChainProjection, canonicalJson, TEMPLATES, type TemplateId } from '@univarse/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ScratchDatabase } from '../../testing/scratch-database.js';

const rootEnv = new URL('../../../../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const CURRICULUM = '20261213120000_curriculum';
const db = new ScratchDatabase(process.env.TENANT_POOL_01_MIGRATOR_URL ?? '');
const [FIRST, SECOND, PARTLY] = [randomUUID(), randomUUID(), randomUUID()];
const permissionsOf = (key: string) => [...new Set([...(SYSTEM_ROLE_PERMISSIONS[key] ?? []), ...EVERY_ROLE_PERMISSIONS])].sort();

/** An institution as the release before left it; `partly` gives its HOD one of the new permissions already. */
async function institution(t: string, partly = false, template: TemplateId | null = null) {
  if (template) {
    const { profile } = TEMPLATES[template];
    await db.asTenant(t, `INSERT INTO institution_profile (tenant_id, template, template_version, content_hash, profile, source) VALUES ($1, $2, 3, $3, $4::jsonb, 'BACKFILL')`, [
      t,
      template,
      profileContentHash(canonicalJson(profile)),
      JSON.stringify(profile),
    ]);
  }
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
  await institution(FIRST, false, 'university');
  await institution(SECOND, false, 'polytechnic');
  await institution(PARTLY, true);
  db.deploy((name) => name >= CURRICULUM);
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

  it.each([
    ['university', FIRST],
    ['polytechnic', SECOND],
  ] as const)('gives a live institution its profile’s chain (a %s)', async (template, t) => {
    const stages = await db.asTenant<{ kind: string; key: string; enabled: boolean }>(
      t,
      `SELECT s.holder_kind::text AS kind, s.holder_key AS key, s.enabled FROM approval_stage s JOIN approval_chain c ON c.id = s.chain_id WHERE c.key = 'curriculum' ORDER BY s.position`,
    );
    expect(stages).toEqual(approvalChainProjection(TEMPLATES[template].profile).map((s) => ({ kind: s.holder.kind, key: s.holder.key, enabled: s.enabled })));
  });

  it('gives an institution without a profile no chain', async () => {
    expect(await db.asTenant(PARTLY, `SELECT count(*)::int AS n FROM approval_chain`)).toEqual([{ n: 0 }]);
  });

  it('puts the tables it lifted back under forced row-level security', async () => {
    expect(await db.asTenant(FIRST, `SELECT relname, relforcerowsecurity AS forced FROM pg_class WHERE relname IN ('role', 'approval_chain', 'approval_stage', 'institution_profile') ORDER BY relname`)).toEqual([
      { relname: 'approval_chain', forced: true },
      { relname: 'approval_stage', forced: true },
      { relname: 'institution_profile', forced: true },
      { relname: 'role', forced: true },
    ]);
  });
});
