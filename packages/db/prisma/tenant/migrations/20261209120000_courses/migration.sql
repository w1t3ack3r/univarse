-- Spec 0047 (P2-S4 PR B): courses and their equivalences, Core's (ADR-041). A course has one code for ever, a dated history
-- and an owner; an equivalence is proposed by one person and decided by another, and the database holds that itself.
-- Expand only: new tables and new types, nothing existing changed, and no rows written. The permissions came with
-- 20261208120000_catalogue.
-- Wrapped in one transaction (spec 0039 Q-A3): Prisma doesn't roll a failed PostgreSQL migration back by itself.
BEGIN;

-- CreateEnum
CREATE TYPE "CourseStatus" AS ENUM ('ACTIVE', 'RETIRED');

-- CreateEnum
CREATE TYPE "CourseChangeKind" AS ENUM ('CREATED', 'RETITLED', 'DESCRIBED', 'UNITS_CHANGED', 'LEVEL_CHANGED', 'SEMESTER_CHANGED', 'CODE_CORRECTED', 'OWNER_CHANGED', 'TAGS_CHANGED', 'CONTACT_HOURS_CHANGED', 'RETIRED', 'REACTIVATED');

-- CreateEnum
CREATE TYPE "ContactComponent" AS ENUM ('THEORY', 'TUTORIAL', 'PRACTICAL', 'WORKSHOP', 'LABORATORY', 'STUDIO', 'FIELDWORK');

-- CreateEnum
CREATE TYPE "ContactPeriod" AS ENUM ('WEEK', 'SEMESTER');

-- CreateEnum
CREATE TYPE "EquivalenceStatus" AS ENUM ('PROPOSED', 'APPROVED', 'REJECTED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "EquivalenceSide" AS ENUM ('PASSED', 'COUNTS_AS');

-- CreateEnum
CREATE TYPE "EquivalenceDecisionKind" AS ENUM ('APPROVAL', 'END');

-- CreateTable
CREATE TABLE "course" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "credit_units" INTEGER NOT NULL,
    "level_id" UUID,
    "usual_semester" INTEGER,
    "owner_id" UUID NOT NULL,
    "status" "CourseStatus" NOT NULL DEFAULT 'ACTIVE',
    "code_locked_at" TIMESTAMPTZ(3),
    "creation_key" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "course_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "course_tag_link" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "tag_id" UUID NOT NULL,

    CONSTRAINT "course_tag_link_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "course_contact_hours" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "component" "ContactComponent" NOT NULL,
    "hours" DECIMAL(5,1) NOT NULL,
    "per" "ContactPeriod" NOT NULL,

    CONSTRAINT "course_contact_hours_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "course_change" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "course_id" UUID NOT NULL,
    "kinds" "CourseChangeKind"[],
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "credit_units" INTEGER NOT NULL,
    "level_id" UUID,
    "usual_semester" INTEGER,
    "owner_id" UUID NOT NULL,
    "status" "CourseStatus" NOT NULL,
    "parts" JSONB NOT NULL,
    "effective_from" DATE NOT NULL,
    "actor_id" UUID,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "course_change_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "course_equivalence" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "status" "EquivalenceStatus" NOT NULL DEFAULT 'PROPOSED',
    "one_way" BOOLEAN NOT NULL,
    "applies_from" TEXT NOT NULL,
    "ends_from" TEXT,
    "creation_key" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "course_equivalence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "course_equivalence_course" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "equivalence_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "side" "EquivalenceSide" NOT NULL,

    CONSTRAINT "course_equivalence_course_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "course_equivalence_programme" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "equivalence_id" UUID NOT NULL,
    "programme_id" UUID NOT NULL,

    CONSTRAINT "course_equivalence_programme_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "course_equivalence_decision" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "equivalence_id" UUID NOT NULL,
    "kind" "EquivalenceDecisionKind" NOT NULL,
    "status" "EquivalenceStatus" NOT NULL DEFAULT 'PROPOSED',
    "ends_from" TEXT,
    "reason" TEXT NOT NULL,
    "proposed_by_id" UUID NOT NULL,
    "proposed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "body" TEXT,
    "decided_on" DATE,
    "reference" TEXT,
    "rejection_reason" TEXT,

    CONSTRAINT "course_equivalence_decision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "course_tenant_id_owner_id_idx" ON "course"("tenant_id", "owner_id");

-- CreateIndex
CREATE INDEX "course_tenant_id_level_id_idx" ON "course"("tenant_id", "level_id");

-- CreateIndex
CREATE UNIQUE INDEX "course_tenant_id_id_key" ON "course"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "course_tenant_id_code_key" ON "course"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "course_tenant_id_creation_key_key" ON "course"("tenant_id", "creation_key");

-- CreateIndex
CREATE INDEX "course_tag_link_tenant_id_tag_id_idx" ON "course_tag_link"("tenant_id", "tag_id");

-- CreateIndex
CREATE UNIQUE INDEX "course_tag_link_tenant_id_id_key" ON "course_tag_link"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "course_tag_link_tenant_id_course_id_tag_id_key" ON "course_tag_link"("tenant_id", "course_id", "tag_id");

-- CreateIndex
CREATE UNIQUE INDEX "course_contact_hours_tenant_id_id_key" ON "course_contact_hours"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "course_contact_hours_tenant_id_course_id_component_key" ON "course_contact_hours"("tenant_id", "course_id", "component");

-- CreateIndex
CREATE INDEX "course_change_tenant_id_course_id_effective_from_seq_idx" ON "course_change"("tenant_id", "course_id", "effective_from", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "course_change_tenant_id_id_key" ON "course_change"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "course_equivalence_tenant_id_id_key" ON "course_equivalence"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "course_equivalence_tenant_id_creation_key_key" ON "course_equivalence"("tenant_id", "creation_key");

-- CreateIndex
CREATE INDEX "course_equivalence_course_tenant_id_course_id_idx" ON "course_equivalence_course"("tenant_id", "course_id");

-- CreateIndex
CREATE UNIQUE INDEX "course_equivalence_course_tenant_id_id_key" ON "course_equivalence_course"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "course_equivalence_course_tenant_id_equivalence_id_course_i_key" ON "course_equivalence_course"("tenant_id", "equivalence_id", "course_id");

-- CreateIndex
CREATE INDEX "course_equivalence_programme_tenant_id_programme_id_idx" ON "course_equivalence_programme"("tenant_id", "programme_id");

-- CreateIndex
CREATE UNIQUE INDEX "course_equivalence_programme_tenant_id_id_key" ON "course_equivalence_programme"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "course_equivalence_programme_tenant_id_equivalence_id_progr_key" ON "course_equivalence_programme"("tenant_id", "equivalence_id", "programme_id");

-- CreateIndex
CREATE INDEX "course_equivalence_decision_tenant_id_equivalence_id_propos_idx" ON "course_equivalence_decision"("tenant_id", "equivalence_id", "proposed_at");

-- CreateIndex
CREATE UNIQUE INDEX "course_equivalence_decision_tenant_id_id_key" ON "course_equivalence_decision"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "course" ADD CONSTRAINT "course_tenant_id_level_id_fkey" FOREIGN KEY ("tenant_id", "level_id") REFERENCES "course_level"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course" ADD CONSTRAINT "course_tenant_id_owner_id_fkey" FOREIGN KEY ("tenant_id", "owner_id") REFERENCES "org_unit"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_tag_link" ADD CONSTRAINT "course_tag_link_tenant_id_course_id_fkey" FOREIGN KEY ("tenant_id", "course_id") REFERENCES "course"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_tag_link" ADD CONSTRAINT "course_tag_link_tenant_id_tag_id_fkey" FOREIGN KEY ("tenant_id", "tag_id") REFERENCES "course_tag"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_contact_hours" ADD CONSTRAINT "course_contact_hours_tenant_id_course_id_fkey" FOREIGN KEY ("tenant_id", "course_id") REFERENCES "course"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_change" ADD CONSTRAINT "course_change_tenant_id_course_id_fkey" FOREIGN KEY ("tenant_id", "course_id") REFERENCES "course"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_equivalence_course" ADD CONSTRAINT "course_equivalence_course_tenant_id_equivalence_id_fkey" FOREIGN KEY ("tenant_id", "equivalence_id") REFERENCES "course_equivalence"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_equivalence_course" ADD CONSTRAINT "course_equivalence_course_tenant_id_course_id_fkey" FOREIGN KEY ("tenant_id", "course_id") REFERENCES "course"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_equivalence_programme" ADD CONSTRAINT "course_equivalence_programme_tenant_id_equivalence_id_fkey" FOREIGN KEY ("tenant_id", "equivalence_id") REFERENCES "course_equivalence"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_equivalence_programme" ADD CONSTRAINT "course_equivalence_programme_tenant_id_programme_id_fkey" FOREIGN KEY ("tenant_id", "programme_id") REFERENCES "programme"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_equivalence_decision" ADD CONSTRAINT "course_equivalence_decision_tenant_id_equivalence_id_fkey" FOREIGN KEY ("tenant_id", "equivalence_id") REFERENCES "course_equivalence"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;


-- ─── The rules the database holds itself.

-- Q15: the code in its one form (how many letters and digits is the API's rule), so the unique index can't be got round by
-- another way of writing it.
ALTER TABLE "course" ADD CONSTRAINT "course_code_check" CHECK ("code" ~ '^[A-Z]+ [0-9]+[A-Z]?$' AND char_length("code") <= 20),
  ADD CONSTRAINT "course_text_check" CHECK (
    "title" = btrim("title") AND char_length("title") BETWEEN 1 AND 200 AND ("description" IS NULL OR char_length("description") BETWEEN 1 AND 4000)
  ),
  ADD CONSTRAINT "course_credit_units_check" CHECK ("credit_units" BETWEEN 0 AND 60),
  ADD CONSTRAINT "course_usual_semester_check" CHECK ("usual_semester" IS NULL OR "usual_semester" BETWEEN 1 AND 3);
ALTER TABLE "course_contact_hours" ADD CONSTRAINT "course_contact_hours_check" CHECK ("hours" > 0);
ALTER TABLE "course_change" ADD CONSTRAINT "course_change_kinds_check" CHECK (cardinality("kinds") > 0),
  ADD CONSTRAINT "course_change_reason_check" CHECK ("reason" IS NULL OR char_length("reason") BETWEEN 1 AND 500);

-- Q21: a session is two years in a row, so sessions compare as text.
ALTER TABLE "course_equivalence" ADD CONSTRAINT "course_equivalence_session_check" CHECK (
    CASE WHEN "applies_from" ~ '^[0-9]{4}/[0-9]{4}$' THEN right("applies_from", 4)::int = left("applies_from", 4)::int + 1 ELSE false END
  ),
  ADD CONSTRAINT "course_equivalence_end_check" CHECK ("ends_from" IS NULL OR ("status" = 'APPROVED' AND "ends_from" >= "applies_from"));

-- Q20: one proposes and another decides; an approval says which body decided and when; only the proposer withdraws.
ALTER TABLE "course_equivalence_decision" ADD CONSTRAINT "course_equivalence_decision_session_check" CHECK (
    CASE
      WHEN "kind" <> 'END' THEN "ends_from" IS NULL
      WHEN "ends_from" IS NOT NULL AND "ends_from" ~ '^[0-9]{4}/[0-9]{4}$' THEN right("ends_from", 4)::int = left("ends_from", 4)::int + 1
      ELSE false
    END
  ),
  ADD CONSTRAINT "course_equivalence_decision_status_check" CHECK (
    CASE "status"
      WHEN 'PROPOSED' THEN num_nonnulls("decided_by_id", "decided_at", "body", "decided_on", "reference", "rejection_reason") = 0
      WHEN 'APPROVED' THEN num_nulls("decided_by_id", "decided_at", "body", "decided_on") = 0 AND "decided_by_id" <> "proposed_by_id" AND "rejection_reason" IS NULL
      WHEN 'REJECTED' THEN num_nulls("decided_by_id", "decided_at", "rejection_reason") = 0 AND "decided_by_id" <> "proposed_by_id" AND num_nonnulls("body", "decided_on", "reference") = 0
      WHEN 'WITHDRAWN' THEN num_nulls("decided_by_id", "decided_at") = 0 AND "decided_by_id" = "proposed_by_id" AND num_nonnulls("body", "decided_on", "reference", "rejection_reason") = 0
    END
  ),
  ADD CONSTRAINT "course_equivalence_decision_text_check" CHECK (
    char_length("reason") BETWEEN 1 AND 500 AND ("rejection_reason" IS NULL OR char_length("rejection_reason") BETWEEN 1 AND 500)
    AND ("body" IS NULL OR char_length("body") BETWEEN 1 AND 120) AND ("reference" IS NULL OR char_length("reference") BETWEEN 1 AND 120)
  );

-- One approval is asked for, one thing waits at a time, and it's ended once.
CREATE UNIQUE INDEX "course_equivalence_decision_one_approval_key" ON "course_equivalence_decision" ("tenant_id", "equivalence_id") WHERE "kind" = 'APPROVAL';
CREATE UNIQUE INDEX "course_equivalence_decision_one_open_key" ON "course_equivalence_decision" ("tenant_id", "equivalence_id") WHERE "status" = 'PROPOSED';
CREATE UNIQUE INDEX "course_equivalence_decision_one_end_key" ON "course_equivalence_decision" ("tenant_id", "equivalence_id") WHERE "kind" = 'END' AND "status" = 'APPROVED';

-- Q15: once locked, neither the lock nor the code changes.
CREATE FUNCTION univarse_course_lock_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."code_locked_at" IS NOT NULL AND (NEW."code_locked_at" IS DISTINCT FROM OLD."code_locked_at" OR NEW."code" <> OLD."code") THEN
    RAISE EXCEPTION 'course %: a locked code never changes', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "course_lock_guard" BEFORE UPDATE ON "course" FOR EACH ROW EXECUTE FUNCTION univarse_course_lock_guard();

-- Q20: an equivalence starts as a proposal. Its terms never change, its status only as its decision says, and its end only
-- as an approved end says.
CREATE FUNCTION univarse_course_equivalence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PROPOSED' THEN
      RAISE EXCEPTION 'course_equivalence %: starts as a proposal', NEW."id" USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF to_jsonb(NEW) - ARRAY['status', 'ends_from', 'updated_at', 'version'] IS DISTINCT FROM to_jsonb(OLD) - ARRAY['status', 'ends_from', 'updated_at', 'version'] THEN
    RAISE EXCEPTION 'course_equivalence %: its terms never change', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" <> OLD."status" AND (OLD."status" <> 'PROPOSED' OR NOT EXISTS (
    SELECT 1 FROM "course_equivalence_decision" d
    WHERE d."tenant_id" = OLD."tenant_id" AND d."equivalence_id" = OLD."id" AND d."kind" = 'APPROVAL' AND d."status" = NEW."status")) THEN
    RAISE EXCEPTION 'course_equivalence %: its status is what was decided, once', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."ends_from" IS DISTINCT FROM OLD."ends_from" AND (OLD."ends_from" IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM "course_equivalence_decision" d
    WHERE d."tenant_id" = OLD."tenant_id" AND d."equivalence_id" = OLD."id" AND d."kind" = 'END' AND d."status" = 'APPROVED' AND d."ends_from" = NEW."ends_from")) THEN
    RAISE EXCEPTION 'course_equivalence %: it ends once, as was decided', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "course_equivalence_guard" BEFORE INSERT OR UPDATE ON "course_equivalence" FOR EACH ROW EXECUTE FUNCTION univarse_course_equivalence_guard();

-- Q19, Q20: its courses and programmes are written before anyone is asked to decide, and never after.
CREATE FUNCTION univarse_course_equivalence_terms_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' OR EXISTS (SELECT 1 FROM "course_equivalence_decision" d WHERE d."tenant_id" = NEW."tenant_id" AND d."equivalence_id" = NEW."equivalence_id") THEN
    RAISE EXCEPTION 'course_equivalence %: its terms never change', NEW."equivalence_id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "course_equivalence_course_guard" BEFORE INSERT OR UPDATE ON "course_equivalence_course" FOR EACH ROW EXECUTE FUNCTION univarse_course_equivalence_terms_guard();
CREATE TRIGGER "course_equivalence_programme_guard" BEFORE INSERT OR UPDATE ON "course_equivalence_programme" FOR EACH ROW EXECUTE FUNCTION univarse_course_equivalence_terms_guard();

-- Q19, Q20: a decision starts open, on an equivalence of a shape there can be (never several to several), and is made once.
-- An end is asked for only of one that's approved and not ended.
CREATE FUNCTION univarse_course_equivalence_decision_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  e record;
  passed int;
  counts_as int;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."status" <> 'PROPOSED' THEN
      RAISE EXCEPTION 'course_equivalence_decision %: a decision is made once', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    IF to_jsonb(NEW) - ARRAY['status', 'decided_by_id', 'decided_at', 'body', 'decided_on', 'reference', 'rejection_reason']
       IS DISTINCT FROM to_jsonb(OLD) - ARRAY['status', 'decided_by_id', 'decided_at', 'body', 'decided_on', 'reference', 'rejection_reason'] THEN
      RAISE EXCEPTION 'course_equivalence_decision %: what was proposed never changes', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."status" <> 'PROPOSED' THEN
    RAISE EXCEPTION 'course_equivalence_decision %: starts as a proposal', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  SELECT q."status", q."ends_from", q."applies_from" INTO e FROM "course_equivalence" q WHERE q."tenant_id" = NEW."tenant_id" AND q."id" = NEW."equivalence_id" FOR UPDATE;
  IF NEW."kind" = 'END' THEN
    IF e."status" IS DISTINCT FROM 'APPROVED' OR e."ends_from" IS NOT NULL OR NEW."ends_from" < e."applies_from" THEN
      RAISE EXCEPTION 'course_equivalence %: only an approved one that hasn''t been ended is ended, from a session it applies in', NEW."equivalence_id" USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT count(*) FILTER (WHERE c."side" = 'PASSED'), count(*) FILTER (WHERE c."side" = 'COUNTS_AS') INTO passed, counts_as
  FROM "course_equivalence_course" c WHERE c."tenant_id" = NEW."tenant_id" AND c."equivalence_id" = NEW."equivalence_id";
  IF least(passed, counts_as) <> 1 THEN
    RAISE EXCEPTION 'course_equivalence %: one side is a single course', NEW."equivalence_id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "course_equivalence_decision_guard" BEFORE UPDATE ON "course_equivalence_decision" FOR EACH ROW EXECUTE FUNCTION univarse_course_equivalence_decision_guard();
-- After the insert, so row-level security refuses another institution's row first (a BEFORE trigger runs ahead of it).
CREATE TRIGGER "course_equivalence_decision_asked" AFTER INSERT ON "course_equivalence_decision" FOR EACH ROW EXECUTE FUNCTION univarse_course_equivalence_decision_guard();

-- Tenant isolation: forced RLS, as every tenant table (docs/07 §3).
SELECT univarse_enable_tenant_rls(t::regclass) FROM unnest(ARRAY[
  'course', 'course_tag_link', 'course_contact_hours', 'course_change',
  'course_equivalence', 'course_equivalence_course', 'course_equivalence_programme', 'course_equivalence_decision'
]) AS t;

-- What the app may do. A course is retired, never deleted; its tags and hours are replaced; its history is append-only; an
-- equivalence and its decision change only by being decided (the purge runs as the tables' owner and still removes them).
REVOKE DELETE, TRUNCATE ON course FROM univarse_app;
REVOKE UPDATE, TRUNCATE ON course_tag_link, course_contact_hours FROM univarse_app;
REVOKE UPDATE, DELETE, TRUNCATE ON course_change, course_equivalence, course_equivalence_course, course_equivalence_programme, course_equivalence_decision FROM univarse_app;
GRANT UPDATE ("status", "ends_from", "updated_at", "version") ON course_equivalence TO univarse_app;
GRANT UPDATE ("status", "decided_by_id", "decided_at", "body", "decided_on", "reference", "rejection_reason") ON course_equivalence_decision TO univarse_app;

COMMIT;
