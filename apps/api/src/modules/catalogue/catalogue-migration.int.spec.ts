/**
 * Spec 0047 acceptance 1: the tenant migration 20261208120000_catalogue against institutions already live, on a scratch
 * database. One institution of each type is written as the release before left it (its profile, system roles and an
 * office), with three more: one with a "Programme Coordinator" office of its own, one with no offices, one with no
 * profile. Then the migration runs, and each has exactly what a new institution of its type is given by the code.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { EVERY_ROLE_PERMISSIONS, SYSTEM_ROLE_GRANT_RULES, SYSTEM_ROLE_PERMISSIONS, SYSTEM_ROLES } from '@univarse/contracts';
import { profileContentHash } from '@univarse/db';
import { canonicalJson, catalogueProjection, staffProjection, TEMPLATES, type TemplateId } from '@univarse/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ScratchDatabase } from '../../testing/scratch-database.js';

const rootEnv = new URL('../../../../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const CATALOGUE = '20261208120000_catalogue';
const TABLES = [
  'qualification', 'qualification_level', 'entry_mode', 'course_level', 'course_tag', 'teaching_subject',
  'programme', 'programme_code', 'programme_participant', 'programme_entry_route', 'programme_option', 'programme_progression', 'programme_change',
  'accreditation_record',
];
const db = new ScratchDatabase(process.env.TENANT_POOL_01_MIGRATOR_URL ?? '');
const TYPES: readonly (readonly [TemplateId, string])[] = [['university', randomUUID()], ['polytechnic', randomUUID()], ['college-of-education', randomUUID()]];
const [OWN_OFFICE, NO_OFFICES, NO_PROFILE] = [randomUUID(), randomUUID(), randomUUID()];
const NEW_ROLE = 'PROGRAMME_COORDINATOR';
/**
 * What the code seeds a role with, less what a later migration gives: this test runs the catalogue's migration alone, and
 * spec 0048's curriculum permissions come with its own migrations (tested in curriculum-migration.int.spec.ts).
 */
const permissionsOf = (key: string) => [...new Set([...(SYSTEM_ROLE_PERMISSIONS[key] ?? []), ...EVERY_ROLE_PERMISSIONS])].filter((p) => !p.startsWith('curriculum.') && !p.startsWith('calendar.')).sort();

/** An institution as the release before left it. */
async function institution(t: string, template: TemplateId | null, office: { key: string; name: string } | null) {
  if (template) {
    const { profile } = TEMPLATES[template];
    await db.asTenant(t, `INSERT INTO institution_profile (tenant_id, template, template_version, content_hash, profile, source) VALUES ($1, $2, 3, $3, $4::jsonb, 'BACKFILL')`, [t, template, profileContentHash(canonicalJson(profile)), JSON.stringify(profile)]);
  }
  for (const [key, name] of SYSTEM_ROLES) {
    if (key === NEW_ROLE) continue;
    const r = SYSTEM_ROLE_GRANT_RULES[key] ?? { grantableAt: ['INSTITUTION'], directGrant: true, grantableUnitKinds: [] };
    await db.asTenant(
      t,
      `INSERT INTO role (tenant_id, key, name, is_system, permissions, grantable_at, direct_grant, grantable_unit_kinds, updated_at) VALUES ($1, $2, $3, true, $4, $5::"ScopeType"[], $6, $7::"UnitTypeKind"[], now())`,
      [t, key, name, permissionsOf(key).filter((p) => !p.startsWith('catalogue.')), r.grantableAt, r.directGrant, r.grantableUnitKinds],
    );
  }
  await db.asTenant(t, `INSERT INTO role (tenant_id, key, name, is_system, permissions, updated_at) VALUES ($1, 'OWN', 'Its own role', false, ARRAY['org.unit.view'], now())`, [t]);
  if (office) await db.asTenant(t, `INSERT INTO office (tenant_id, key, name, scope, single_holder, sort_order, updated_at) VALUES ($1, $2, $3, 'UNIT', false, 0, now())`, [t, office.key, office.name]);
}

beforeAll(async () => {
  await db.create((name) => name < CATALOGUE);
  for (const [template, t] of TYPES) await institution(t, template, { key: 'dean', name: 'Dean' });
  await institution(OWN_OFFICE, 'university', { key: 'programme_coordinator', name: 'Our coordinator' });
  await institution(NO_OFFICES, 'university', null);
  await institution(NO_PROFILE, null, { key: 'dean', name: 'Dean' });
  db.deploy((name) => name === CATALOGUE);
}, 300_000);

afterAll(() => db.drop());

describe('[1] the catalogue migration on institutions already live', () => {
  it.each(TYPES)('gives a live %s the lists a new one is given, in the same order', async (template, t) => {
    const p = catalogueProjection(TEMPLATES[template].profile);
    const qualifications = await db.asTenant(
      t,
      `SELECT key, abbreviation, name, family, award, ARRAY(SELECT l.label FROM qualification_level l WHERE l.qualification_id = q.id ORDER BY l.position) AS levels, regulators, offered
       FROM qualification q ORDER BY sort_order`,
    );
    expect(qualifications).toEqual(p.qualifications);
    expect(await db.asTenant(t, 'SELECT key, name, families FROM entry_mode ORDER BY sort_order')).toEqual(p.entryModes);
    expect(await db.asTenant(t, 'SELECT key, name FROM course_level ORDER BY sort_order')).toEqual(p.courseLevels);
    expect(await db.asTenant(t, 'SELECT key, name FROM course_tag ORDER BY sort_order')).toEqual(p.courseTags);
    for (const table of ['qualification', 'entry_mode', 'course_level', 'course_tag']) {
      const orders = (await db.asTenant<{ sort_order: number }>(t, `SELECT sort_order FROM ${table} ORDER BY sort_order`)).map((r) => r.sort_order);
      expect(orders, table).toEqual(orders.map((_, i) => i));
    }
    const [first] = await db.asTenant<{ position: number }>(t, 'SELECT min(position) AS position FROM qualification_level');
    expect(first?.position).toBe(1);
  });

  it.each(TYPES)('leaves every system role of a live %s as the code seeds it, and its own role alone', async (_, t) => {
    const roles = await db.asTenant<{ key: string; name: string; permissions: string[]; grantable_at: string[]; direct_grant: boolean; kinds: string[] }>(
      t,
      'SELECT key, name, permissions, grantable_at::text[] AS grantable_at, direct_grant, grantable_unit_kinds::text[] AS kinds FROM role WHERE is_system',
    );
    expect(Object.fromEntries(roles.map((r) => [r.key, { name: r.name, permissions: [...r.permissions].sort(), at: r.grantable_at, direct: r.direct_grant, kinds: r.kinds }]))).toEqual(
      Object.fromEntries(
        SYSTEM_ROLES.map(([key, name]) => {
          const r = SYSTEM_ROLE_GRANT_RULES[key];
          return [key, { name, permissions: permissionsOf(key), at: [...(r?.grantableAt ?? ['INSTITUTION'])], direct: r?.directGrant ?? true, kinds: [...(r?.grantableUnitKinds ?? [])] }];
        }),
      ),
    );
    expect(await db.asTenant(t, `SELECT permissions FROM role WHERE key = 'OWN'`)).toEqual([{ permissions: ['org.unit.view'] }]);
  });

  const coordinator = (t: string) =>
    db.asTenant(t, `SELECT o.name, o.scope::text, o.on_programme, o.single_holder, r.key AS role, o.sort_order FROM office o LEFT JOIN role r ON r.id = o.role_id WHERE o.key = 'programme_coordinator'`);

  it.each(TYPES)('adds the Programme Coordinator office to a live %s as the code projects it', async (template, t) => {
    const { offices } = staffProjection(TEMPLATES[template].profile);
    const i = offices.findIndex((o) => o.key === 'programme_coordinator');
    const o = offices[i];
    expect(o?.onProgramme).toBe(true);
    expect(await coordinator(t)).toEqual([{ name: o?.name, scope: 'UNIT', on_programme: true, single_holder: o?.singleHolder, role: o?.role, sort_order: i }]);
    expect(await db.asTenant(t, `SELECT on_programme FROM office WHERE key = 'dean'`)).toEqual([{ on_programme: false }]);
  });

  it('keeps an office of that key the institution made itself, and adds none where there are no offices or no profile', async () => {
    expect(await coordinator(OWN_OFFICE)).toEqual([{ name: 'Our coordinator', scope: 'UNIT', on_programme: false, single_holder: false, role: null, sort_order: 0 }]);
    expect(await coordinator(NO_OFFICES)).toEqual([]);
    expect(await coordinator(NO_PROFILE)).toEqual([]);
    expect(await db.asTenant(NO_PROFILE, 'SELECT 1 FROM qualification UNION ALL SELECT 1 FROM course_tag')).toEqual([]);
  });

  it('forces row-level security on every new table, and on those it lifted it from', async () => {
    const rows = await db.sql<{ relname: string }>(`SELECT relname FROM pg_class WHERE relname = ANY($1) AND relkind = 'r' AND relrowsecurity AND relforcerowsecurity ORDER BY relname`, [[...TABLES, 'office', 'role', 'institution_profile']]);
    expect(rows.map((r) => r.relname)).toEqual([...TABLES, 'office', 'role', 'institution_profile'].sort());
  });
});

describe('the rules the database holds itself', () => {
  const T = TYPES[0]?.[1] ?? '';
  const ids = { owner: '', qualification: '', unused: '', programme: '', record: '' };
  const one = async (text: string, values: unknown[] = []) => (await db.asTenant<{ id: string }>(T, text, values))[0]?.id ?? '';

  beforeAll(async () => {
    const type = await one(`INSERT INTO org_unit_type (tenant_id, key, name, kind, sort_order, updated_at) VALUES ($1, 'department', 'Department', 'ACADEMIC', 0, now()) RETURNING id::text`, [T]);
    const [root, id] = [randomUUID(), randomUUID()];
    await db.asTenant(T, `INSERT INTO org_unit (id, tenant_id, name, path, updated_at) VALUES ($1::uuid, $2, 'Root', '/' || $1::text || '/', now())`, [root, T]);
    ids.owner = await one(
      `INSERT INTO org_unit (id, tenant_id, name, type_id, parent_id, path, updated_at) VALUES ($1::uuid, $2, 'Test', $3, $4::uuid, '/' || $4::text || '/' || $1::text || '/', now()) RETURNING id::text`,
      [id, T, type, root],
    );
    ids.qualification = await one(`SELECT id::text FROM qualification ORDER BY sort_order LIMIT 1`);
    ids.unused = await one(`SELECT id::text FROM qualification ORDER BY sort_order DESC LIMIT 1`);
    ids.programme = await one(
      `WITH p AS (INSERT INTO programme (tenant_id, name, qualification_id, study_mode, owner_id, normal_semesters, min_semesters, max_semesters, updated_at)
       VALUES ($1, 'Test', $2, 'FULL_TIME', $3, 8, 8, 12, now()) RETURNING id) SELECT id::text FROM p`,
      [T, ids.qualification, ids.owner],
    );
    await db.asTenant(T, `INSERT INTO programme_code (tenant_id, code, programme_id) VALUES ($1, 'TST', $2)`, [T, ids.programme]);
    await db.asTenant(T, `UPDATE programme SET code = 'TST' WHERE id = $1`, [ids.programme]);
    ids.record = await one(`INSERT INTO accreditation_record (tenant_id, programme_id, regulator, decision, decided_on, valid_from) VALUES ($1, $2, 'nuc', 'FULL', '2026-01-01', '2026-01-01') RETURNING id::text`, [T, ids.programme]);
  });

  /** Refused by the rule it names, not by something else in the statement. */
  const refused = (by: RegExp, text: string, values: unknown[] = []) => expect(db.asTenant(T, text, values), text).rejects.toThrow(by);
  const another = (name: string, mode: string, min: number): [string, unknown[]] => [
    `INSERT INTO programme (tenant_id, name, qualification_id, study_mode, owner_id, normal_semesters, min_semesters, max_semesters, updated_at) VALUES ($1, $2, $3, $4::"StudyMode", $5, 8, $6, 12, now())`,
    [T, name, ids.qualification, mode, ids.owner, min],
  ];

  it('[Q3] a used qualification keeps its family and award; an unused one may change', async () => {
    await refused(/never change once used/, `UPDATE qualification SET family = 'nd' WHERE id = $1`, [ids.qualification]);
    await refused(/key/, `UPDATE qualification SET key = 'other' WHERE id = $1`, [ids.qualification]);
    await db.asTenant(T, `UPDATE qualification SET family = family, name = name || ' x' WHERE id = $1`, [ids.qualification]);
    await db.asTenant(T, `UPDATE qualification SET family = 'nsq' WHERE id = $1`, [ids.unused]);
  });

  it('[Q5, Q8] one open programme of a qualification, name (whatever its case) and study mode, with durations in order', async () => {
    await refused(/programme_one_open_key/, ...another('TEST', 'FULL_TIME', 8));
    await refused(/programme_\w*_check/, ...another('Other', 'FULL_TIME', 9));
    await db.asTenant(T, ...another('TEST', 'PART_TIME', 8));
  });

  it('[Q6] a code must be reserved; a locked one is never released, cleared or unlocked', async () => {
    await refused(/foreign key constraint/, `UPDATE programme SET code = 'NEW' WHERE id = $1`, [ids.programme]);
    await refused(/never changed/, `UPDATE programme_code SET code = 'NEW' WHERE programme_id = $1`, [ids.programme]);
    await db.asTenant(T, `UPDATE programme SET code_locked_at = now() WHERE id = $1`, [ids.programme]);
    await refused(/never cleared/, `UPDATE programme SET code_locked_at = NULL WHERE id = $1`, [ids.programme]);
    await refused(/keeps a code/, `UPDATE programme SET code = NULL WHERE id = $1`, [ids.programme]);
    await refused(/stays reserved/, `DELETE FROM programme_code WHERE programme_id = $1`, [ids.programme]);
  });

  it('[Q14] an accreditation record changes only by its voiding, once', async () => {
    await refused(/only its voiding/, `UPDATE accreditation_record SET decision = 'DENIED' WHERE id = $1`, [ids.record]);
    await refused(/accreditation_record_\w*_check/, `UPDATE accreditation_record SET voided_at = now() WHERE id = $1`, [ids.record]);
    await db.asTenant(T, `UPDATE accreditation_record SET voided_at = now(), void_reason = 'A mistake' WHERE id = $1`, [ids.record]);
    await refused(/voided record never changes/, `UPDATE accreditation_record SET voided_at = NULL, void_reason = NULL WHERE id = $1`, [ids.record]);
  });

  it('[Q26] a programme office isn’t the institution’s, and an appointment is in a unit or on a programme, never both', async () => {
    const user = await one(`INSERT INTO user_account (tenant_id, username, display_name, status, updated_at) VALUES ($1, 'CO1', 'CO1', 'ACTIVE', now()) RETURNING id::text`, [T]);
    const status = await one(`INSERT INTO employment_status (tenant_id, key, name, status_class, sort_order, updated_at) VALUES ($1, 'active', 'Active', 'IN_SERVICE', 0, now()) RETURNING id::text`, [T]);
    const staff = await one(`INSERT INTO staff_profile (tenant_id, user_id, staff_number, surname, first_name, status_id, updated_at) VALUES ($1, $2, 'CO1', 'Test', 'Coordinator', $3, now()) RETURNING id::text`, [T, user, status]);
    const appoint = (unit: string | null): [string, unknown[]] => [
      `INSERT INTO appointment (tenant_id, office_id, staff_id, unit_id, programme_id, starts_on, reason, updated_at) SELECT $1, id, $2, $3, $4, current_date, 'test', now() FROM office WHERE key = 'programme_coordinator'`,
      [T, staff, unit, ids.programme],
    ];
    await refused(/appointment_place_check/, ...appoint(ids.owner));
    await db.asTenant(T, ...appoint(null));
    await refused(/office_on_programme_check/, `UPDATE office SET scope = 'INSTITUTION' WHERE key = 'programme_coordinator'`);
  });
});
