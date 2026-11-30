-- Spec 0043 Q18 (spec 0042 Q16 and Q-A10): the first step of the old org_unit columns' contract.
--
-- From this release the code neither reads nor writes "kind", "type" or "status" (the schema marks them @ignore).
-- They stay, with defaults, so every row stays readable by the images a rollback could run: the P2-S1 release reads
-- them only as part of the whole row, and needs a valid value in each. A later release drops them and their enums,
-- once both of the stack's rollback releases are this one or later.
ALTER TABLE "org_unit" ALTER COLUMN "kind" SET DEFAULT 'ACADEMIC';
ALTER TABLE "org_unit" ALTER COLUMN "type" SET DEFAULT 'UNIT';
-- "status" already defaults to 'ACTIVE'.

-- Q-A10: the code's two checks were added NOT VALID, leaving rows from before untouched. The only rows they refuse are
-- old tests' leftovers in development databases, with a code from before the format (which was therefore never
-- reserved). Those rows lose that code; no unit's code is locked yet (Phase 3 issues the first identifiers), and a
-- code-only update fires neither the tree check nor a history row. On the stack this updates nothing: every
-- institution's root holds ROOT, and every later unit was written under the checks.
-- The migrator owns the tables; FORCE is lifted for the fix, as the org tree's migration did, and put back below.
ALTER TABLE "org_unit" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "org_unit_code" NO FORCE ROW LEVEL SECURITY;

UPDATE "org_unit" SET "code" = NULL
WHERE "code" IS NOT NULL AND "code" !~ '^[A-Z][A-Z0-9]{1,11}$' AND "code_locked_at" IS NULL;

-- A code in the format with no reservation of its own (none is expected: the org tree's migration reserved every one)
-- is reserved now; one another unit has already reserved can't be, and is cleared as above.
INSERT INTO "org_unit_code" ("tenant_id", "code", "unit_id")
SELECT u."tenant_id", u."code", u."id" FROM "org_unit" u
WHERE u."code" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "org_unit_code" c WHERE c."tenant_id" = u."tenant_id" AND c."unit_id" = u."id" AND c."code" = u."code")
ON CONFLICT DO NOTHING;
UPDATE "org_unit" u SET "code" = NULL
WHERE u."code" IS NOT NULL AND u."code_locked_at" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "org_unit_code" c WHERE c."tenant_id" = u."tenant_id" AND c."unit_id" = u."id" AND c."code" = u."code");

ALTER TABLE "org_unit" FORCE ROW LEVEL SECURITY;
ALTER TABLE "org_unit_code" FORCE ROW LEVEL SECURITY;

ALTER TABLE "org_unit" VALIDATE CONSTRAINT "org_unit_code_check";
ALTER TABLE "org_unit" VALIDATE CONSTRAINT "org_unit_code_reserved_fkey";
