// docs/07 §4: destructive migrations carry `-- migration-approved: <reason>`.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isDestructive, statements, unapproved } from './migration-approval.js';

/** The first migrations to carry the annotation. An older one was applied before the rule, and an applied file never changes. */
const SINCE = '20261206130000';
const REASON = '-- migration-approved: unread since the release before, which both rollback releases follow\n';

const migrations = ['platform', 'tenant'].flatMap((db) => {
  const dir = new URL(`../prisma/${db}/migrations/`, import.meta.url);
  return readdirSync(dir)
    .filter((name) => existsSync(new URL(`${name}/migration.sql`, dir)))
    .map((name) => ({ db, name, sql: readFileSync(new URL(`${name}/migration.sql`, dir), 'utf8') }));
});

describe('destructive migrations are approved in the file', () => {
  const checked = migrations.filter((m) => m.name >= SINCE);

  it('every migration since the rule', () => {
    expect(checked.length).toBeGreaterThanOrEqual(4);
    expect(checked.flatMap((m) => unapproved(m.sql).map((s) => `${m.db}/${m.name}: ${s.slice(0, 120)}`))).toEqual([]);
  });

  it('and the check sees what those two drop: without their annotation they fail', () => {
    const bare = checked.filter((m) => unapproved(m.sql.replace('migration-approved:', '')).length > 0).map((m) => `${m.db}/${m.name}`);
    expect(bare).toEqual(expect.arrayContaining(['platform/20261206130000_retired_columns', 'tenant/20261206130000_org_unit_legacy_step2']));
  });
});

describe('what counts', () => {
  const destructive = [
    'DROP TABLE "a";',
    'drop type "Kind";',
    'ALTER TABLE "a" ADD COLUMN "b" int,\n  DROP COLUMN "c";',
    'ALTER TABLE "a" DROP CONSTRAINT "a_check";',
    'DROP POLICY tenant_isolation ON "a";',
    'ALTER TABLE "a" ALTER COLUMN "b" SET NOT NULL;',
    'ALTER TABLE "a" ALTER COLUMN "b" TYPE bigint;',
    'ALTER TABLE a ALTER b SET DATA TYPE bigint;',
    'ALTER TABLE "a" RENAME COLUMN "b" TO "c";',
    'ALTER TYPE "Kind" RENAME VALUE \'A\' TO \'B\';',
    'TRUNCATE "a";',
    'DO $$ BEGIN DROP TABLE a; END $$;',
    'DO $do$ BEGIN IF true THEN TRUNCATE a; END IF; END $do$;',
    "SELECT 'it''s'; DROP TABLE a;",
  ];
  it.each(destructive)('needs approval: %s', (sql) => {
    expect(unapproved(sql)).toHaveLength(1);
    expect(unapproved(REASON + sql)).toEqual([]);
  });

  const harmless = [
    'ALTER TABLE "a" ALTER COLUMN "b" DROP NOT NULL;',
    'CREATE TABLE "a" ("id" uuid NOT NULL, "type" text NOT NULL);',
    'ALTER TYPE "Kind" ADD VALUE \'DROP\';',
    '-- DROP TABLE a;\n/* DROP TABLE b; */ SELECT 1;',
    'COMMENT ON TABLE "drop" IS \'DROP TABLE a;\';',
    'CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN DROP TABLE a; END $$;',
    'CREATE TEMPORARY TABLE t ON COMMIT DROP AS SELECT 1;',
    'REVOKE UPDATE, TRUNCATE ON a FROM univarse_app;',
    'CREATE TRIGGER t BEFORE TRUNCATE ON a EXECUTE FUNCTION f();',
  ];
  it.each(harmless)('needs none: %s', (sql) => expect(unapproved(sql)).toEqual([]));

  it('a reason is more than a word, and is a comment', () => {
    expect(unapproved('-- migration-approved: ok\nDROP TABLE a;')).toHaveLength(1);
    expect(unapproved("SELECT 'migration-approved: a reason long enough to pass';\nDROP TABLE a;")).toHaveLength(1);
  });

  it('reads on after a function’s body', () => {
    expect(statements('CREATE FUNCTION f() AS $$ x; y; $$ LANGUAGE sql; DROP TABLE "b";').filter(isDestructive)).toEqual(['DROP TABLE x']);
  });
});
