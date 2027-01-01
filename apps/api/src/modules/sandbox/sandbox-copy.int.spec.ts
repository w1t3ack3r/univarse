/**
 * Spec 0051 acceptance 4, 5, 8 and 9: a full institution of each type, and its sandbox, built as the console and the
 * worker build one. What's the same, what isn't there, whose the curricula and the offices are, and that neither side
 * can see the other.
 */
import { forTenant, withTenantTx } from '@univarse/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appShard, call, type Inst } from '../../testing/catalogue-harness.js';
import { digestOf, dump, fullInstitution, makeSandbox, migrator, PLANTED, sent, startSandboxTests, stopSandboxTests, type Dump, type Sandbox } from '../../testing/sandbox-harness.js';
import { COPIED_TABLES, RECORD_TABLES, type CopiedTable } from './sandbox-catalogue.js';
import { copyId } from './sandbox-copy.js';

type Row = Record<string, unknown>;
const TYPES = ['university', 'polytechnic', 'college-of-education'] as const;

interface Pair {
  inst: Inst;
  sandbox: Sandbox;
  before: Dump;
  after: Dump;
  copy: Dump;
}
const pairs = new Map<string, Pair>();
const pair = (t: string): Pair => {
  const p = pairs.get(t);
  if (!p) throw new Error(`no ${t}`);
  return p;
};
const rowsOf = (d: Dump, table: string) => d.get(table) ?? [];

beforeAll(async () => {
  await startSandboxTests('sbx-copy-');
  for (const t of TYPES) {
    const inst = await fullInstitution(t);
    const before = await dump(inst.id);
    const sandbox = await makeSandbox(inst);
    pairs.set(t, { inst, sandbox, before, after: await dump(inst.id), copy: await dump(sandbox.id) });
  }
}, 300_000);
afterAll(stopSandboxTests, 180_000);

/** What a person would call a row, so a link can be compared by where it leads and not by its id. */
function names(d: Dump): (id: unknown) => unknown {
  const by = new Map<string, string>();
  for (const [table, rows] of d) {
    for (const r of rows) {
      const said = table === 'org_unit' && r.parent_id === null ? 'the institution' : JSON.stringify([r.key, r.code, r.label, r.name, r.title, r.cohort, r.position, r.side, r.applies_from].filter((x) => x !== undefined && x !== null));
      if (typeof r.id === 'string') by.set(r.id, `${table}:${said}`);
    }
  }
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return by.get(v) ?? v;
    if (Array.isArray(v)) return v.map(walk);
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk;
}

/** Each row as what the catalogue takes of it, its links by name: the same list on both sides means the same records. */
function told(d: Dump, t: CopiedTable, rows: readonly Row[]): string[] {
  const named = names(d);
  return rows
    .map((r) => JSON.stringify(Object.entries(t.columns).flatMap(([c, rule]) => (rule === 'same' || rule === 'same-json' ? [[c, r[c]]] : typeof rule === 'object' && 'points' in rule ? [[c, named(r[c])]] : []))))
    .sort();
}

describe.each(TYPES)('[acceptance 4] %s: what the sandbox has', (type) => {
  it('matches the institution table by table, with new ids', () => {
    const p = pair(type);
    const empty: string[] = [];
    for (const t of COPIED_TABLES) {
      const only = (r: Row) => (t.table === 'org_unit' ? r.parent_id !== null : t.table === 'role' ? r.is_system === false : t.table === 'setting' ? r.key !== 'retired.setting' : true);
      const [from, to] = [rowsOf(p.before, t.table).filter(only), rowsOf(p.copy, t.table).filter(only)];
      if (from.length === 0) empty.push(t.table);
      expect([t.table, told(p.copy, t, to)]).toEqual([t.table, told(p.before, t, from)]);
      const theirs = new Set(from.map((r) => r.id));
      expect(to.filter((r) => theirs.has(r.id))).toEqual([]);
    }
    // Nothing matched by being empty on both sides.
    expect(empty).toEqual([]);
  });

  it('has the newest published curriculum, the approved equivalences, and this session and the next, as they stand', () => {
    const p = pair(type);
    const chosen = (d: Dump, mine: boolean) => {
      const versions = rowsOf(d, 'curriculum_version').filter((v) => mine || v.cohort === '2024/2025');
      const byStart = rowsOf(d, 'academic_session').sort((a, b) => String(a.start_day).localeCompare(String(b.start_day)));
      const sessions = mine ? byStart : byStart.filter((s) => s.status !== 'COMPLETED').slice(0, 2);
      const equivalences = rowsOf(d, 'course_equivalence').filter((e) => mine || e.status === 'APPROVED');
      const keep = new Set([...versions, ...sessions, ...equivalences].map((r) => r.id));
      return (t: CopiedTable) => rowsOf(d, t.table).filter((r) => keep.has(r.id) || keep.has(r.version_id ?? r.session_id ?? r.equivalence_id));
    };
    const [from, to] = [chosen(p.before, false), chosen(p.copy, true)];
    for (const t of RECORD_TABLES) {
      expect([t.table, from(t).length]).not.toEqual([t.table, 0]);
      expect([t.table, told(p.copy, t, to(t))]).toEqual([t.table, told(p.before, t, from(t))]);
    }
    expect(rowsOf(p.copy, 'curriculum_version').map((v) => v.status)).toEqual(['PUBLISHED']);
    expect(rowsOf(p.copy, 'curriculum_entry').every((e) => e.published_code !== null)).toBe(true);
    expect(rowsOf(p.copy, 'course_equivalence').every((e) => e.status === 'APPROVED')).toBe(true);
    const states = (d: Dump, t: string, skip: string) => rowsOf(d, t).filter((r) => r.status !== skip).map((r) => String(r.status)).sort();
    expect(states(p.copy, 'academic_session', '')).toEqual(['ACTIVE', 'SCHEDULED']);
    expect(rowsOf(p.copy, 'academic_period').map((r) => String(r.status)).sort()).toEqual(['ACTIVE', 'COMPLETED', 'SCHEDULED', 'SCHEDULED']);
  });

  it('leaves the institution exactly as it was', () => {
    const p = pair(type);
    expect(digestOf(p.after)).toBe(digestOf(p.before));
  });
});

describe.each(TYPES)('[acceptance 4, 5] %s: what the sandbox never has', (type) => {
  it('no name, address, note or secret of the institution, in any table, its emails or the platform’s own rows', async () => {
    const p = pair(type);
    // The search finds them where they are, so finding none in the copy says something.
    const where = [...p.before].filter(([, rows]) => JSON.stringify(rows).includes(PLANTED)).map(([t]) => t);
    expect(where.length).toBeGreaterThanOrEqual(15);
    for (const [table, rows] of p.copy) {
      const text = JSON.stringify(rows);
      expect([table, text.includes(PLANTED), text.includes('PlantedUni'), text.includes('2348012345678')]).toEqual([table, false, false, false]);
    }
    const t = await migrator.tenant.findUniqueOrThrow({ where: { id: p.sandbox.id }, include: { sandbox: true, onboarding: true, branding: true, domains: true, products: true, provisioningJob: true } });
    expect(JSON.stringify(t, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))).not.toContain(PLANTED);
  });

  it('no id of the institution’s: nothing in it can be traced to a real record', () => {
    const p = pair(type);
    const ids = new Set([p.inst.id, ...[...p.before.values()].flatMap((rows) => rows.map((r) => String(r.id)))]);
    for (const [table, rows] of p.copy) {
      const found = [...JSON.stringify(rows).matchAll(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g)].map((m) => m[0]).filter((id) => ids.has(id));
      expect([table, found]).toEqual([table, []]);
    }
  });

  it('neither side reads the other: each sees only its own rows, as the application’s own role', async () => {
    const p = pair(type);
    const course = String(rowsOf(p.before, 'course')[0]?.id);
    const copied = copyId(p.sandbox.id, course);
    expect(await forTenant(appShard, p.sandbox.id).course.findUnique({ where: { id: course } })).toBeNull();
    expect(await forTenant(appShard, p.inst.id).course.findUnique({ where: { id: copied } })).toBeNull();
    expect(await forTenant(appShard, p.sandbox.id).course.findUnique({ where: { id: copied }, select: { id: true } })).toEqual({ id: copied });
    const changed = await withTenantTx(appShard, p.sandbox.id, (tx) => tx.$executeRaw`UPDATE course SET title = 'Changed' WHERE id = ${course}::uuid`);
    expect(changed).toBe(0);
  });
});

describe.each(TYPES)('[acceptance 9] %s: the made-up staff', (type) => {
  it('fill every office and committee, and nobody real is among them', () => {
    const p = pair(type);
    const active = new Map(rowsOf(p.copy, 'org_unit').filter((u) => u.state === 'ACTIVE').map((u) => [u.id, u]));
    const typesOf = (office: unknown) => rowsOf(p.copy, 'office_unit_type').filter((x) => x.office_id === office).map((x) => x.unit_type_id);
    const appointments = rowsOf(p.copy, 'appointment');
    const programmes = rowsOf(p.copy, 'programme').filter((x) => x.status !== 'CLOSED' && active.has(x.owner_id));
    for (const o of rowsOf(p.copy, 'office').filter((x) => x.status === 'ACTIVE')) {
      const held = appointments.filter((a) => a.office_id === o.id);
      const seats = o.on_programme ? programmes.length : o.scope === 'INSTITUTION' ? 1 : [...active.values()].filter((u) => typesOf(o.id).includes(u.type_id)).length;
      expect([o.key, held.length]).toEqual([o.key, seats]);
    }
    for (const b of rowsOf(p.copy, 'governance_body').filter((x) => x.status === 'ACTIVE')) {
      const positions = rowsOf(p.copy, 'governance_membership').filter((m) => m.body_id === b.id).map((m) => m.position);
      expect([b.key, positions.includes('CHAIR'), positions.includes('SECRETARY')]).toEqual([b.key, true, true]);
    }
    const made = rowsOf(p.copy, 'staff_profile');
    expect(made.every((s) => /^TRN\d+$/.test(String(s.staff_number)))).toBe(true);
    expect(rowsOf(p.copy, 'user_account').length).toBe(made.length + 1);
  });

  it('can’t sign in and can’t be emailed: no password, never activated, an address that can’t exist', async () => {
    const p = pair(type);
    const made = rowsOf(p.copy, 'user_account').filter((u) => String(u.username).startsWith('TRN'));
    expect(made.length).toBeGreaterThan(10);
    expect(made.every((u) => u.password_hash === null && u.status === 'PENDING_ACTIVATION' && String(u.email).endsWith('@training.invalid'))).toBe(true);
    const host = `${p.sandbox.slug}.univarse.localhost`;
    const tried = await call(host, 'POST', '/api/v1/auth/login', { body: { username: String(made[0]?.username), password: 'Correct-Horse-Battery-9' } });
    expect(tried.status).toBe(401);
    expect(sent.filter((m) => m.to.endsWith('.invalid'))).toEqual([]);
  });

  it('decided each stage of the curriculum’s chain: different people, each holding that stage, none its preparer', () => {
    const p = pair(type);
    const [version] = rowsOf(p.copy, 'curriculum_version');
    const [submission] = rowsOf(p.copy, 'curriculum_submission');
    const decisions = rowsOf(p.copy, 'curriculum_decision').sort((a, b) => Number(a.stage) - Number(b.stage));
    const stages = submission?.stages as { kind: string; key: string }[];
    expect(decisions.map((d) => d.stage)).toEqual(stages.map((_, n) => n));
    const who = decisions.map((d) => d.decided_by_id);
    expect(new Set([...who, version?.created_by_id, submission?.submitted_by_id]).size).toBe(who.length + 1);
    const staffOf = new Map(rowsOf(p.copy, 'staff_profile').map((s) => [s.user_id, s.id]));
    stages.forEach((s, n) => {
      const person = staffOf.get(who[n]);
      const holds =
        s.kind === 'OFFICE'
          ? rowsOf(p.copy, 'appointment').some((a) => a.staff_id === person && rowsOf(p.copy, 'office').some((o) => o.id === a.office_id && o.key === s.key))
          : rowsOf(p.copy, 'governance_membership').some((m) => m.staff_id === person && ['CHAIR', 'SECRETARY'].includes(String(m.position)));
      expect([s.key, holds]).toEqual([s.key, true]);
    });
  });
});

describe('[Q16, Q19] what the console sees of it', () => {
  it('the sandbox keeps its institution’s type and products, its own name, and one real person', async () => {
    const p = pair('university');
    const t = await migrator.tenant.findUniqueOrThrow({ where: { id: p.sandbox.id }, include: { products: true, institution: { include: { products: true } }, sandbox: true } });
    expect([t.kind, t.status, t.type, t.ownership]).toEqual(['SANDBOX', 'ACTIVE', t.institution?.type, t.institution?.ownership]);
    expect(t.legalName).toContain('(Training)');
    const on = (x: typeof t.products) => x.filter((y) => y.enabled).map((y) => y.product).sort();
    expect(on(t.products)).toEqual([...new Set(['core', ...on(t.institution?.products ?? [])])].sort());
    expect(t.sandbox?.copied).toMatchObject({ programme: 3, course: 5, curriculum_version: 1, course_equivalence: 2, academic_session: 2, curriculum_waiting: 0, left_out: 0 });
  });
});
