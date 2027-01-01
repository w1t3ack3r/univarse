/**
 * Spec 0051 Q8 (T54): the sandbox's catalogue covers the tenant database exactly. Every tenant table is copied, made or
 * left out with a reason, and every column of a copied one has a rule. A new table or column fails here until someone
 * decides which it is.
 */
import { existsSync } from 'node:fs';
import { createTenantShardClient, type TenantShardClient } from '@univarse/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COPIED_TABLES, LEFT_TABLES, MADE_TABLES, RECORD_TABLES, type ColumnRule } from './sandbox-catalogue.js';

const rootEnv = new URL('../../../../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const ALL = [...COPIED_TABLES, ...RECORD_TABLES];
const isLeft = (r: ColumnRule) => typeof r === 'object' && 'left' in r;
const pointsAt = (r: ColumnRule) => (typeof r === 'object' && 'points' in r ? r.points : null);

let shard: TenantShardClient;
let columns: Map<string, Map<string, string>>;
let references: { table: string; column: string; to: string }[];

beforeAll(async () => {
  shard = createTenantShardClient(process.env.TENANT_POOL_01_MIGRATOR_URL!);
  const rows = await shard.$queryRaw<{ t: string; c: string; type: string }[]>`
    SELECT c.table_name AS t, c.column_name AS c, c.data_type AS type FROM information_schema.columns c
    JOIN information_schema.tables x ON x.table_schema = c.table_schema AND x.table_name = c.table_name AND x.table_type = 'BASE TABLE'
    WHERE c.table_schema = 'public' AND EXISTS (SELECT 1 FROM information_schema.columns k WHERE k.table_schema = 'public' AND k.table_name = c.table_name AND k.column_name = 'tenant_id')`;
  columns = new Map();
  for (const r of rows) columns.set(r.t, (columns.get(r.t) ?? new Map<string, string>()).set(r.c, r.type));
  references = await shard.$queryRaw<{ table: string; column: string; to: string }[]>`
    SELECT c.conrelid::regclass::text AS "table", a.attname AS "column", c.confrelid::regclass::text AS "to"
    FROM pg_constraint c JOIN LATERAL unnest(c.conkey) k(n) ON true JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n
    WHERE c.contype = 'f' AND cardinality(c.conkey) = 2 AND a.attname NOT IN ('tenant_id', 'id', 'code') AND c.connamespace = 'public'::regnamespace`;
});
afterAll(() => shard.$disconnect());

describe('[Q8] the sandbox’s catalogue', () => {
  it('names every tenant table once: copied, made in the sandbox, or left out with a reason', () => {
    const named = [...ALL.map((t) => t.table), ...Object.keys(MADE_TABLES), ...Object.keys(LEFT_TABLES)];
    expect(new Set(named).size).toBe(named.length);
    expect([...named].sort()).toEqual([...columns.keys()].sort());
  });

  it('has a rule for every column of a copied table', () => {
    for (const t of ALL) expect([t.table, Object.keys(t.columns).sort()]).toEqual([t.table, [...(columns.get(t.table)?.keys() ?? [])].sort()]);
  });

  it('leaves out every note, reason and description, every key, and who did what and when', () => {
    const personal = /note|reason|description|comment|reference|conditions$|_by$|_by_id$|_key$|email|phone|edition|traceparent|locked_at|_enc$|secret|hash|token/;
    /** Named like one of those, and not one: a list entry's own key, a stage's holder, a setting's scope. */
    const fine = new Set(['approval_stage.holder_key', 'setting.scope_key', 'curriculum_entry.group_key', 'academic_period.type_key', 'calendar_window.type_key']);
    for (const t of ALL) {
      for (const [column, rule] of Object.entries(t.columns)) {
        if (!personal.test(column) || fine.has(`${t.table}.${column}`)) continue;
        expect([`${t.table}.${column}`, isLeft(rule) || (typeof rule === 'object' && 'made' in rule)]).toEqual([`${t.table}.${column}`, true]);
      }
    }
  });

  it('copies no moment: a timestamp is made or left out, but for a window’s own opening and closing', () => {
    for (const t of ALL) {
      for (const [column, rule] of Object.entries(t.columns)) {
        if (columns.get(t.table)?.get(column) !== 'timestamp with time zone' || t.table === 'calendar_window') continue;
        expect([`${t.table}.${column}`, rule === 'same']).toEqual([`${t.table}.${column}`, false]);
      }
    }
  });

  it('points every link of a copied row at the sandbox’s own row, never at the institution’s', () => {
    for (const r of references) {
      const rule = ALL.find((t) => t.table === r.table)?.columns[r.column];
      // A link by name (a semester's type) leads to the sandbox's own row of that name already.
      if (rule === undefined || columns.get(r.table)?.get(r.column) !== 'uuid') continue;
      const to = pointsAt(rule);
      if (to !== null) expect([r.table, r.column, to]).toEqual([r.table, r.column, r.to]);
      else expect([r.table, r.column, isLeft(rule) || (typeof rule === 'object' && 'made' in rule)]).toEqual([r.table, r.column, true]);
    }
    // No identifier goes across as it is, whether or not the database checks where it leads.
    for (const t of ALL) for (const [column, rule] of Object.entries(t.columns)) if (/^uuid$/.test(columns.get(t.table)?.get(column) ?? '')) expect([t.table, column, rule === 'same' || rule === 'same-json']).toEqual([t.table, column, false]);
  });

  it('writes each table after every table it points at', () => {
    for (const list of [COPIED_TABLES, ALL]) {
      const seen = new Set<string>();
      for (const t of list) {
        for (const rule of Object.values(t.columns)) {
          const to = pointsAt(rule);
          if (to !== null && to !== t.table) expect([t.table, to, seen.has(to)]).toEqual([t.table, to, true]);
        }
        seen.add(t.table);
      }
    }
  });
});
