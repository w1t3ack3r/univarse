/**
 * Spec 0049 (PR A): the tenant migration 20261218120000_calendar against institutions already live, on a scratch database.
 * Each is written as the release before left it: its system roles without the calendar permissions (one already holding
 * one of them), a role of its own, and (for two) its profile. Then the migration runs: an institution with a profile has
 * that profile's period and window types (a window type's needed period kept), one without has none, every system role has
 * exactly what the code seeds a new institution with, its own role is untouched, and the tables are under forced RLS.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { EVERY_ROLE_PERMISSIONS, SYSTEM_ROLE_GRANT_RULES, SYSTEM_ROLE_PERMISSIONS, SYSTEM_ROLES } from '@univarse/contracts';
import { profileContentHash } from '@univarse/db';
import { calendarProjection, canonicalJson, TEMPLATES, type TemplateId } from '@univarse/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ScratchDatabase } from '../../testing/scratch-database.js';

const rootEnv = new URL('../../../../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const CALENDAR = '20261218120000_calendar';
const db = new ScratchDatabase(process.env.TENANT_POOL_01_MIGRATOR_URL ?? '');
const [UNIVERSITY, POLYTECHNIC, NONE] = [randomUUID(), randomUUID(), randomUUID()];
const permissionsOf = (key: string) => [...new Set([...(SYSTEM_ROLE_PERMISSIONS[key] ?? []), ...EVERY_ROLE_PERMISSIONS])].sort();
const TABLES = ['calendar_period_type', 'calendar_window_type', 'academic_session', 'academic_period', 'calendar_window', 'calendar_window_override', 'calendar_window_change'];

/** An institution as the release before left it; `partly` gives its Registrar calendar.view already. */
async function institution(t: string, template: TemplateId | null, partly = false) {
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
    const before = permissionsOf(key).filter((p) => !p.startsWith('calendar.') || (partly && key === 'REGISTRAR' && p === 'calendar.view'));
    await db.asTenant(
      t,
      `INSERT INTO role (tenant_id, key, name, is_system, permissions, grantable_at, direct_grant, grantable_unit_kinds, updated_at) VALUES ($1, $2, $3, true, $4, $5::"ScopeType"[], $6, $7::"UnitTypeKind"[], now())`,
      [t, key, name, before, r.grantableAt, r.directGrant, r.grantableUnitKinds],
    );
  }
  await db.asTenant(t, `INSERT INTO role (tenant_id, key, name, is_system, permissions, updated_at) VALUES ($1, 'OWN', 'Its own role', false, ARRAY['org.unit.view'], now())`, [t]);
}

beforeAll(async () => {
  await db.create((name) => name < CALENDAR);
  await institution(UNIVERSITY, 'university');
  await institution(POLYTECHNIC, 'polytechnic', true);
  await institution(NONE, null);
  db.deploy((name) => name >= CALENDAR);
}, 300_000);

afterAll(() => db.drop());

describe('[S6 PR A] the calendar migration on institutions already live', () => {
  it.each([
    ['a university', UNIVERSITY, 'university'],
    ['a polytechnic', POLYTECHNIC, 'polytechnic'],
  ] as const)('%s gets its profile’s period and window types, in order', async (_, t, template) => {
    const want = calendarProjection(TEMPLATES[template].profile);
    const periods = await db.asTenant(t, 'SELECT key, name FROM calendar_period_type ORDER BY sort_order');
    const windows = await db.asTenant(t, 'SELECT key, name, needs_period AS "needsPeriod" FROM calendar_window_type ORDER BY sort_order');
    expect(periods).toEqual(want.periodTypes);
    expect(windows).toEqual(want.windowTypes);
  });

  it('a polytechnic’s SIWES windows need its SIWES period', async () => {
    const rows = await db.asTenant(POLYTECHNIC, `SELECT key FROM calendar_window_type WHERE needs_period = 'siwes' ORDER BY key`);
    expect(rows).toEqual([{ key: 'siwes_application' }, { key: 'siwes_assessment' }]);
  });

  it('an institution without a profile gets no types', async () => {
    expect(await db.asTenant(NONE, 'SELECT count(*)::int AS n FROM calendar_period_type')).toEqual([{ n: 0 }]);
    expect(await db.asTenant(NONE, 'SELECT count(*)::int AS n FROM calendar_window_type')).toEqual([{ n: 0 }]);
  });

  it.each([
    ['a university', UNIVERSITY],
    ['a polytechnic, its Registrar already holding calendar.view', POLYTECHNIC],
    ['one without a profile', NONE],
  ] as const)('%s: every system role holds what a new institution is seeded with, and its own role is untouched', async (_, t) => {
    const roles = await db.asTenant<{ key: string; permissions: string[]; is_system: boolean }>(t, 'SELECT key, permissions, is_system FROM role ORDER BY key');
    for (const r of roles.filter((x) => x.is_system)) expect([...r.permissions].sort(), r.key).toEqual(permissionsOf(r.key));
    expect(roles.find((r) => r.key === 'OWN')?.permissions).toEqual(['org.unit.view']);
    expect(roles.find((r) => r.key === 'REGISTRAR')?.permissions).toContain('calendar.manage');
  });

  it('the calendar tables, and the ones it lifted for the projection, are under forced row-level security', async () => {
    const forced = await db.asTenant<{ relforcerowsecurity: boolean }>(UNIVERSITY, `SELECT relname, relforcerowsecurity FROM pg_class WHERE relname = ANY($1) ORDER BY relname`, [[...TABLES, 'role', 'institution_profile']]);
    expect(forced.every((r) => r.relforcerowsecurity)).toBe(true);
    expect(forced).toHaveLength(TABLES.length + 2);
  });
});
