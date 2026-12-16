-- Spec 0048 (P2-S5 PR B): the approval chain, submissions, decisions and regulators' decisions. The database holds T48 itself:
-- nobody decides a stage of a submission they made, nobody decides two stages of one, a decision is for the stage that's
-- waiting, and nothing decided is ever changed. Live institutions get their chain from their profile (spec 0041) and the
-- seeded roles four permissions. Expand only.
-- Wrapped in one transaction (spec 0039 Q-A3): Prisma doesn't roll a failed PostgreSQL migration back by itself.
BEGIN;

-- CreateEnum
CREATE TYPE "ApprovalHolderKind" AS ENUM ('OFFICE', 'BODY');

-- CreateEnum
CREATE TYPE "CurriculumSubmissionStatus" AS ENUM ('OPEN', 'APPROVED', 'RETURNED', 'REJECTED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "CurriculumDecisionKind" AS ENUM ('APPROVED', 'RETURNED', 'REJECTED');

-- CreateEnum
CREATE TYPE "CurriculumRegulatorOutcome" AS ENUM ('APPROVED', 'APPROVED_WITH_CONDITIONS', 'NOT_APPROVED');

-- CreateTable
CREATE TABLE "approval_chain" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "approval_chain_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_stage" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "chain_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "holder_kind" "ApprovalHolderKind" NOT NULL,
    "holder_key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,

    CONSTRAINT "approval_stage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "curriculum_submission" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "submitted_by_id" UUID NOT NULL,
    "submitted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stages" JSONB NOT NULL,
    "stage" INTEGER NOT NULL DEFAULT 0,
    "status" "CurriculumSubmissionStatus" NOT NULL DEFAULT 'OPEN',
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "curriculum_submission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "curriculum_decision" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "submission_id" UUID NOT NULL,
    "stage" INTEGER NOT NULL,
    "kind" "CurriculumDecisionKind" NOT NULL,
    "decided_by_id" UUID NOT NULL,
    "decided_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "comment" TEXT,
    "body_decided_on" DATE,
    "body_reference" TEXT,

    CONSTRAINT "curriculum_decision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "curriculum_regulator_decision" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "regulator" TEXT NOT NULL,
    "outcome" "CurriculumRegulatorOutcome" NOT NULL,
    "decided_on" DATE NOT NULL,
    "reference" TEXT,
    "conditions" TEXT,
    "recorded_by_id" UUID NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "curriculum_regulator_decision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "approval_chain_tenant_id_id_key" ON "approval_chain"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_chain_tenant_id_key_key" ON "approval_chain"("tenant_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "approval_stage_tenant_id_id_key" ON "approval_stage"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_stage_tenant_id_chain_id_position_key" ON "approval_stage"("tenant_id", "chain_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "curriculum_submission_tenant_id_id_key" ON "curriculum_submission"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "curriculum_submission_tenant_id_version_id_number_key" ON "curriculum_submission"("tenant_id", "version_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "curriculum_decision_tenant_id_id_key" ON "curriculum_decision"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "curriculum_decision_tenant_id_submission_id_stage_key" ON "curriculum_decision"("tenant_id", "submission_id", "stage");

-- CreateIndex
CREATE UNIQUE INDEX "curriculum_decision_tenant_id_submission_id_decided_by_id_key" ON "curriculum_decision"("tenant_id", "submission_id", "decided_by_id");

-- CreateIndex
CREATE INDEX "curriculum_regulator_decision_tenant_id_version_id_idx" ON "curriculum_regulator_decision"("tenant_id", "version_id");

-- CreateIndex
CREATE UNIQUE INDEX "curriculum_regulator_decision_tenant_id_id_key" ON "curriculum_regulator_decision"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "approval_stage" ADD CONSTRAINT "approval_stage_tenant_id_chain_id_fkey" FOREIGN KEY ("tenant_id", "chain_id") REFERENCES "approval_chain"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "curriculum_submission" ADD CONSTRAINT "curriculum_submission_tenant_id_version_id_fkey" FOREIGN KEY ("tenant_id", "version_id") REFERENCES "curriculum_version"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "curriculum_decision" ADD CONSTRAINT "curriculum_decision_tenant_id_submission_id_fkey" FOREIGN KEY ("tenant_id", "submission_id") REFERENCES "curriculum_submission"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "curriculum_regulator_decision" ADD CONSTRAINT "curriculum_regulator_decision_tenant_id_version_id_fkey" FOREIGN KEY ("tenant_id", "version_id") REFERENCES "curriculum_version"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

ALTER TABLE "approval_chain" ADD CONSTRAINT "approval_chain_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{0,39}$');
ALTER TABLE "approval_stage" ADD CONSTRAINT "approval_stage_check" CHECK ("position" BETWEEN 0 AND 7 AND "holder_key" ~ '^[a-z][a-z0-9_]{0,59}$');
CREATE UNIQUE INDEX "approval_stage_one_holder_key" ON "approval_stage" ("tenant_id", "chain_id", "holder_kind", "holder_key");

ALTER TABLE "curriculum_submission"
  ADD CONSTRAINT "curriculum_submission_check" CHECK (
    "number" >= 1 AND "stage" >= 0 AND jsonb_typeof("stages") = 'array' AND jsonb_array_length("stages") BETWEEN 1 AND 8
    AND "stage" < jsonb_array_length("stages") AND (("status" = 'OPEN') = ("closed_at" IS NULL))
  );
-- Q5: one submission of a version waits at a time.
CREATE UNIQUE INDEX "curriculum_submission_one_open_key" ON "curriculum_submission" ("tenant_id", "version_id") WHERE "status" = 'OPEN';

ALTER TABLE "curriculum_decision"
  ADD CONSTRAINT "curriculum_decision_check" CHECK (
    "stage" >= 0
    AND ("comment" IS NULL OR char_length("comment") BETWEEN 1 AND 2000)
    -- Q18: a return or a rejection says why.
    AND ("kind" = 'APPROVED' OR "comment" IS NOT NULL)
    AND ("body_reference" IS NULL OR char_length("body_reference") BETWEEN 1 AND 120)
  );

ALTER TABLE "curriculum_regulator_decision"
  ADD CONSTRAINT "curriculum_regulator_decision_check" CHECK (
    "regulator" ~ '^[a-z][a-z0-9_]{0,19}$'
    AND ("reference" IS NULL OR char_length("reference") BETWEEN 1 AND 120)
    AND ("conditions" IS NULL OR char_length("conditions") BETWEEN 1 AND 2000)
    AND ("outcome" = 'APPROVED_WITH_CONDITIONS') = ("conditions" IS NOT NULL)
  );

-- Q16 to Q18: a submission starts at the first stage, open, of a version in review. What was submitted never changes; it
-- moves on one stage at a time, and closes once.
CREATE FUNCTION univarse_curriculum_submission_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'OPEN' OR NEW."stage" <> 0 OR NOT EXISTS (
      SELECT 1 FROM "curriculum_version" v WHERE v."tenant_id" = NEW."tenant_id" AND v."id" = NEW."version_id" AND v."status" = 'IN_REVIEW') THEN
      RAISE EXCEPTION 'curriculum_submission %: starts open, at the first stage, of a version in review', NEW."id" USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW."version_id", NEW."number", NEW."submitted_by_id", NEW."submitted_at", NEW."stages") IS DISTINCT FROM (OLD."version_id", OLD."number", OLD."submitted_by_id", OLD."submitted_at", OLD."stages") THEN
    RAISE EXCEPTION 'curriculum_submission %: what was submitted never changes', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" <> 'OPEN' THEN
    RAISE EXCEPTION 'curriculum_submission %: it closed once', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."stage" <> OLD."stage" AND (NEW."stage" <> OLD."stage" + 1 OR NEW."status" <> 'OPEN') THEN
    RAISE EXCEPTION 'curriculum_submission %: it moves on one stage at a time', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "curriculum_submission_guard" BEFORE UPDATE ON "curriculum_submission" FOR EACH ROW EXECUTE FUNCTION univarse_curriculum_submission_guard();
-- After the insert, so row-level security refuses another institution's row first (a BEFORE trigger runs ahead of it).
CREATE TRIGGER "curriculum_submission_made" AFTER INSERT ON "curriculum_submission" FOR EACH ROW EXECUTE FUNCTION univarse_curriculum_submission_guard();

-- Q17, T48: a decision is for the stage that's waiting, of an open submission, never by the person who submitted it. One
-- stage per person is the unique index on (submission, decided_by).
CREATE FUNCTION univarse_curriculum_decision_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
BEGIN
  SELECT x."status", x."stage", x."submitted_by_id" INTO s FROM "curriculum_submission" x WHERE x."tenant_id" = NEW."tenant_id" AND x."id" = NEW."submission_id";
  IF s."status" IS DISTINCT FROM 'OPEN' OR s."stage" <> NEW."stage" THEN
    RAISE EXCEPTION 'curriculum_decision %: only the stage that''s waiting, of an open submission, is decided', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."decided_by_id" = s."submitted_by_id" THEN
    RAISE EXCEPTION 'curriculum_decision %: nobody decides a stage of a submission they made', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "curriculum_decision_made" AFTER INSERT ON "curriculum_decision" FOR EACH ROW EXECUTE FUNCTION univarse_curriculum_decision_guard();

-- PR A's version guard checked a new version before row-level security could refuse another institution's row. Its insert
-- check now runs after the insert, as the decisions' does (the same function; an AFTER trigger's raise still refuses).
-- migration-approved: the trigger dropped is created again at once, in this migration's transaction, by the same function
DROP TRIGGER "curriculum_version_guard" ON "curriculum_version";
CREATE TRIGGER "curriculum_version_guard" BEFORE UPDATE OR DELETE ON "curriculum_version" FOR EACH ROW EXECUTE FUNCTION univarse_curriculum_version_guard();
CREATE TRIGGER "curriculum_version_made" AFTER INSERT ON "curriculum_version" FOR EACH ROW EXECUTE FUNCTION univarse_curriculum_version_guard();

-- Tenant isolation: forced RLS, as every tenant table (docs/07 §3).
SELECT univarse_enable_tenant_rls(t::regclass) FROM unnest(ARRAY[
  'approval_chain', 'approval_stage', 'curriculum_submission', 'curriculum_decision', 'curriculum_regulator_decision'
]) AS t;

-- What the app may do. Decisions and regulators' decisions are append-only; a submission changes only its stage and status;
-- a chain only its version, its stages being replaced. Nothing is truncated (the purge runs as the tables' owner).
REVOKE UPDATE, DELETE, TRUNCATE ON curriculum_decision, curriculum_regulator_decision FROM univarse_app;
REVOKE UPDATE, DELETE, TRUNCATE ON curriculum_submission FROM univarse_app;
GRANT UPDATE ("stage", "status", "closed_at") ON curriculum_submission TO univarse_app;
REVOKE UPDATE, DELETE, TRUNCATE ON approval_chain FROM univarse_app;
GRANT UPDATE ("updated_at", "version") ON approval_chain TO univarse_app;
REVOKE UPDATE, TRUNCATE ON approval_stage FROM univarse_app;

-- ─── Institutions already live. FORCE RLS binds the owner too, so it's lifted for these statements and restored below in
-- the same transaction (as the staff, catalogue and curriculum migrations did).
ALTER TABLE "institution_profile" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "approval_chain" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "approval_stage" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role" NO FORCE ROW LEVEL SECURITY;

-- Q16: each institution's chain from its latest profile (spec 0041), a conditional stage off. One without a profile gets
-- none, and can't submit until the Registry sets one.
WITH latest AS (
  SELECT DISTINCT ON (p."tenant_id") p."tenant_id", p."profile" FROM "institution_profile" p ORDER BY p."tenant_id", p."assigned_at" DESC
), made AS (
  INSERT INTO "approval_chain" ("tenant_id", "key", "updated_at")
  SELECT l."tenant_id", 'curriculum', CURRENT_TIMESTAMP FROM latest l
  WHERE jsonb_typeof(l."profile" -> 'approvalChains' -> 'curriculum') = 'array'
    AND NOT EXISTS (SELECT 1 FROM "approval_chain" c WHERE c."tenant_id" = l."tenant_id" AND c."key" = 'curriculum')
  RETURNING "id", "tenant_id"
)
INSERT INTO "approval_stage" ("tenant_id", "chain_id", "position", "holder_kind", "holder_key", "enabled")
SELECT m."tenant_id", m."id", (s."ord" - 1)::int,
       (CASE WHEN s."stage" -> 'holder' ? 'office' THEN 'OFFICE' ELSE 'BODY' END)::"ApprovalHolderKind",
       coalesce(s."stage" -> 'holder' ->> 'office', s."stage" -> 'holder' ->> 'function'),
       (s."stage" ->> 'requirement') = 'mandatory'
FROM made m
JOIN latest l ON l."tenant_id" = m."tenant_id"
CROSS JOIN LATERAL jsonb_array_elements(l."profile" -> 'approvalChains' -> 'curriculum') WITH ORDINALITY AS s("stage", "ord");

-- Q21, Q23: deciding, publishing, the regulator and the chain, for the seeded system roles (packages/contracts'
-- SYSTEM_ROLE_PERMISSIONS says the same).
UPDATE "role" r
SET "permissions" = r."permissions" || ARRAY(SELECT p FROM unnest(g.add) AS p WHERE NOT (p = ANY (r."permissions"))), "updated_at" = CURRENT_TIMESTAMP
FROM (VALUES
  ('INSTITUTION_ADMIN', ARRAY['curriculum.chain.manage']::text[]),
  ('REGISTRAR', ARRAY['curriculum.version.decide', 'curriculum.version.publish', 'curriculum.regulator.record', 'curriculum.chain.manage']::text[]),
  ('DEAN', ARRAY['curriculum.version.decide']::text[]),
  ('HOD', ARRAY['curriculum.version.decide']::text[])
) AS g(key, add)
WHERE r."key" = g.key AND r."is_system" AND NOT (g.add <@ r."permissions");

ALTER TABLE "role" FORCE ROW LEVEL SECURITY;
ALTER TABLE "approval_stage" FORCE ROW LEVEL SECURITY;
ALTER TABLE "approval_chain" FORCE ROW LEVEL SECURITY;
ALTER TABLE "institution_profile" FORCE ROW LEVEL SECURITY;

COMMIT;
