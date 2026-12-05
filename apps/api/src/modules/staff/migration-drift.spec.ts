// Spec 0044: the tenant migration 20261204120000_staff writes, in SQL, what the code says by key for institutions
// already live: each status's class, each office's defaults, each role's scopes and the new permissions. This reads
// the migration's own text and holds it to the code, so neither changes without the other.
import { readFileSync } from 'node:fs';
import { SYSTEM_ROLE_GRANT_RULES, SYSTEM_ROLE_PERMISSIONS } from '@univarse/contracts';
import { FINAL_STATUS_KEYS, OFFICE_DEFAULTS, STATUS_CLASS_BY_KEY } from '@univarse/domain';
import { describe, expect, it } from 'vitest';

const SQL = readFileSync(new URL('../../../../../packages/db/prisma/tenant/migrations/20261204120000_staff/migration.sql', import.meta.url), 'utf8');

/** `ARRAY['a', 'b']` or `ARRAY[]::text[]` as a list. */
const list = (s: string): string[] => [...s.matchAll(/'([^']*)'/g)].map((m) => m[1] ?? '');

/** The block between `start` and the next `end`. */
function block(start: string, end: string): string {
  const from = SQL.indexOf(start);
  expect(from, start).toBeGreaterThan(-1);
  return SQL.slice(from, SQL.indexOf(end, from));
}

describe('the staff migration says what the code says', () => {
  it('each status’s class, and which is final', () => {
    const c = block('WHEN s->>\'key\' IN', 'END::"StaffStatusClass"');
    const away = list(/WHEN s->>'key' IN \(([^)]*)\) THEN 'AWAY'/.exec(c)?.[1] ?? '');
    const suspended = list(/WHEN s->>'key' = ('[^']*') THEN 'SUSPENDED'/.exec(c)?.[1] ?? '');
    const separated = list(/WHEN s->>'key' IN \(([^)]*)\) THEN 'SEPARATED'/.exec(c)?.[1] ?? '');
    const byKey = (cls: string) => Object.entries(STATUS_CLASS_BY_KEY).filter(([, v]) => v === cls).map(([k]) => k).sort();
    expect(away.sort()).toEqual(byKey('AWAY'));
    expect(suspended).toEqual(byKey('SUSPENDED'));
    expect(separated.sort()).toEqual(byKey('SEPARATED'));
    const final = /s->>'key' = '([^']*)', \(o\.ord - 1\)::int/.exec(SQL)?.[1];
    expect([final]).toEqual([...FINAL_STATUS_KEYS]);
  });

  it('each office’s defaults', () => {
    const rows = [...block('INSERT INTO "staff_office_defaults" VALUES', ';').matchAll(/\('([a-z_]+)', (true|false), (NULL|'[A-Z_]+'), (ARRAY\[[^\]]*\](?:::text\[\])?)\)/g)];
    const sql = Object.fromEntries(rows.map((m) => [m[1], { singleHolder: m[2] === 'true', role: m[3] === 'NULL' ? null : (m[3] ?? '').slice(1, -1), unitTypes: list(m[4] ?? '') }]));
    expect(sql).toEqual(Object.fromEntries(Object.entries(OFFICE_DEFAULTS).map(([k, d]) => [k, { singleHolder: d.singleHolder, role: d.role, unitTypes: [...d.unitTypes] }])));
  });

  it('each role’s scopes, and the new permissions', () => {
    const rows = [...block('UPDATE "role" r SET "grantable_at"', 'WHERE r."key" = g.key').matchAll(/\('([A-Z_]+)', (ARRAY\[[^\]]*\]), (true|false), (ARRAY\[[^\]]*\](?:::text\[\])?)\)/g)];
    const sql = Object.fromEntries(rows.map((m) => [m[1], { grantableAt: list(m[2] ?? ''), directGrant: m[3] === 'true', grantableUnitKinds: list(m[4] ?? '') }]));
    // The columns' defaults (the institution, directly, any unit kind) stand for every role the UPDATE leaves alone.
    const differs = Object.entries(SYSTEM_ROLE_GRANT_RULES).filter(([, r]) => r.grantableAt.join() !== 'INSTITUTION' || !r.directGrant || r.grantableUnitKinds.length > 0);
    expect(sql).toEqual(Object.fromEntries(differs.map(([k, r]) => [k, { grantableAt: [...r.grantableAt], directGrant: r.directGrant, grantableUnitKinds: [...r.grantableUnitKinds] }])));
    expect(SQL).toMatch(/"grantable_at" "ScopeType"\[\] DEFAULT ARRAY\['INSTITUTION'\]/);

    const perms = [...block('SET "permissions" = r."permissions"', 'WHERE r."key" = g.key').matchAll(/\('([A-Z_]+)', (ARRAY\[[^\]]*\])::text\[\]\)/g)];
    const staff = (ps: readonly string[]) => ps.filter((p) => p.startsWith('staff.') || p.startsWith('governance.'));
    const added = Object.fromEntries(perms.map((m) => [m[1], list(m[2] ?? '').sort()]));
    expect(added).toEqual(Object.fromEntries(Object.entries(SYSTEM_ROLE_PERMISSIONS).filter(([, ps]) => staff(ps).length > 0).map(([k, ps]) => [k, staff(ps).sort()])));
  });
});
