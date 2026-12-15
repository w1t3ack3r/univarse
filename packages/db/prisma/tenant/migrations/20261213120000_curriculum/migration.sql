-- Spec 0048 (P2-S5 PR A): curricula, Academics' (ADR-041). A programme's curriculum for a cohort and the ones after it, its
-- courses by level and period, elective groups, prerequisite rules and requirements. The database holds Q5 and Q6 itself: a
-- version moves only between the states the spec lists, and its contents change only while it's a draft or returned.
-- Expand only: new tables and new types, nothing existing changed. The seeded roles gain two permissions.
-- Wrapped in one transaction (spec 0039 Q-A3): Prisma doesn't roll a failed PostgreSQL migration back by itself.
BEGIN;

-- CreateEnum
CREATE TYPE "CurriculumStatus" AS ENUM ('DRAFT', 'IN_REVIEW', 'RETURNED', 'REJECTED', 'APPROVED', 'PUBLISHED');

-- CreateEnum
CREATE TYPE "CurriculumEntryKind" AS ENUM ('COMPULSORY', 'REQUIRED', 'ELECTIVE');

-- CreateEnum
CREATE TYPE "CurriculumRuleKind" AS ENUM ('PREREQUISITE', 'COREQUISITE');

-- CreateEnum
CREATE TYPE "CurriculumRequirementKind" AS ENUM ('SIWES', 'TEACHING_PRACTICE', 'PROJECT', 'PRACTICAL');

-- CreateEnum
CREATE TYPE "CurriculumDurationUnit" AS ENUM ('WEEKS', 'MONTHS');

-- CreateTable
CREATE TABLE "curriculum_version" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "programme_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "cohort" TEXT NOT NULL,
    "edition" TEXT,
    "notes" TEXT,
    "copied_from_id" UUID,
    "status" "CurriculumStatus" NOT NULL DEFAULT 'DRAFT',
    "submitted_at" TIMESTAMPTZ(3),
    "published_at" TIMESTAMPTZ(3),
    "created_by_id" UUID NOT NULL,
    "creation_key" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "curriculum_version_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "curriculum_group" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "level" INTEGER NOT NULL,
    "semester" INTEGER,
    "period_type" TEXT,
    "min_courses" INTEGER,
    "max_courses" INTEGER,
    "min_units" INTEGER,
    "max_units" INTEGER,
    "option_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "sort_order" INTEGER NOT NULL,

    CONSTRAINT "curriculum_group_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "curriculum_entry" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "level" INTEGER NOT NULL,
    "semester" INTEGER,
    "period_type" TEXT,
    "kind" "CurriculumEntryKind" NOT NULL,
    "group_key" TEXT,
    "option_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "sort_order" INTEGER NOT NULL,
    "published_code" TEXT,
    "published_title" TEXT,
    "published_units" INTEGER,

    CONSTRAINT "curriculum_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "curriculum_rule" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "kind" "CurriculumRuleKind" NOT NULL,
    "condition" JSONB NOT NULL,

    CONSTRAINT "curriculum_rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "curriculum_requirement" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "kind" "CurriculumRequirementKind" NOT NULL,
    "level" INTEGER NOT NULL,
    "semester" INTEGER,
    "period_type" TEXT,
    "duration_amount" INTEGER,
    "duration_per" "CurriculumDurationUnit",
    "course_id" UUID,
    "conditions" TEXT,
    "sort_order" INTEGER NOT NULL,

    CONSTRAINT "curriculum_requirement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "curriculum_version_tenant_id_programme_id_status_idx" ON "curriculum_version"("tenant_id", "programme_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "curriculum_version_tenant_id_id_key" ON "curriculum_version"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "curriculum_version_tenant_id_programme_id_label_key" ON "curriculum_version"("tenant_id", "programme_id", "label");

-- CreateIndex
CREATE UNIQUE INDEX "curriculum_version_tenant_id_creation_key_key" ON "curriculum_version"("tenant_id", "creation_key");

-- CreateIndex
CREATE UNIQUE INDEX "curriculum_group_tenant_id_id_key" ON "curriculum_group"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "curriculum_group_tenant_id_version_id_key_key" ON "curriculum_group"("tenant_id", "version_id", "key");

-- CreateIndex
CREATE INDEX "curriculum_entry_tenant_id_course_id_idx" ON "curriculum_entry"("tenant_id", "course_id");

-- CreateIndex
CREATE UNIQUE INDEX "curriculum_entry_tenant_id_id_key" ON "curriculum_entry"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "curriculum_entry_tenant_id_version_id_course_id_key" ON "curriculum_entry"("tenant_id", "version_id", "course_id");

-- CreateIndex
CREATE UNIQUE INDEX "curriculum_rule_tenant_id_id_key" ON "curriculum_rule"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "curriculum_rule_tenant_id_version_id_kind_course_id_key" ON "curriculum_rule"("tenant_id", "version_id", "kind", "course_id");

-- CreateIndex
CREATE UNIQUE INDEX "curriculum_requirement_tenant_id_id_key" ON "curriculum_requirement"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "curriculum_version" ADD CONSTRAINT "curriculum_version_tenant_id_programme_id_fkey" FOREIGN KEY ("tenant_id", "programme_id") REFERENCES "programme"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "curriculum_group" ADD CONSTRAINT "curriculum_group_tenant_id_version_id_fkey" FOREIGN KEY ("tenant_id", "version_id") REFERENCES "curriculum_version"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "curriculum_entry" ADD CONSTRAINT "curriculum_entry_tenant_id_version_id_fkey" FOREIGN KEY ("tenant_id", "version_id") REFERENCES "curriculum_version"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "curriculum_entry" ADD CONSTRAINT "curriculum_entry_tenant_id_course_id_fkey" FOREIGN KEY ("tenant_id", "course_id") REFERENCES "course"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "curriculum_entry" ADD CONSTRAINT "curriculum_entry_tenant_id_version_id_group_key_fkey" FOREIGN KEY ("tenant_id", "version_id", "group_key") REFERENCES "curriculum_group"("tenant_id", "version_id", "key") ON DELETE NO ACTION ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "curriculum_rule" ADD CONSTRAINT "curriculum_rule_tenant_id_version_id_fkey" FOREIGN KEY ("tenant_id", "version_id") REFERENCES "curriculum_version"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "curriculum_rule" ADD CONSTRAINT "curriculum_rule_tenant_id_version_id_course_id_fkey" FOREIGN KEY ("tenant_id", "version_id", "course_id") REFERENCES "curriculum_entry"("tenant_id", "version_id", "course_id") ON DELETE NO ACTION ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "curriculum_requirement" ADD CONSTRAINT "curriculum_requirement_tenant_id_version_id_fkey" FOREIGN KEY ("tenant_id", "version_id") REFERENCES "curriculum_version"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "curriculum_requirement" ADD CONSTRAINT "curriculum_requirement_tenant_id_version_id_course_id_fkey" FOREIGN KEY ("tenant_id", "version_id", "course_id") REFERENCES "curriculum_entry"("tenant_id", "version_id", "course_id") ON DELETE NO ACTION ON UPDATE RESTRICT;

-- What the domain checks (packages/domain/src/curriculum), held by the database too.
ALTER TABLE "curriculum_version"
  ADD CONSTRAINT "curriculum_version_text_check" CHECK (
    "label" ~ '^[A-Za-z0-9][A-Za-z0-9.\-]{0,19}$'
    AND "cohort" ~ '^[0-9]{4}/[0-9]{4}$' AND substr("cohort", 6, 4)::int = substr("cohort", 1, 4)::int + 1
    AND ("edition" IS NULL OR char_length("edition") BETWEEN 1 AND 60)
    AND ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 2000)
  ),
  ADD CONSTRAINT "curriculum_version_state_check" CHECK (
    ("status" = 'DRAFT' OR "submitted_at" IS NOT NULL) AND (("status" = 'PUBLISHED') = ("published_at" IS NOT NULL))
  );
-- Q4: two published versions of one programme never share a cohort.
CREATE UNIQUE INDEX "curriculum_version_one_published_key" ON "curriculum_version" ("tenant_id", "programme_id", "cohort") WHERE "status" = 'PUBLISHED';

-- Q8: a level is a position from 1, and a period is a semester (1 to 3) or a special period's type, one of the two.
ALTER TABLE "curriculum_group"
  ADD CONSTRAINT "curriculum_group_place_check" CHECK ("level" BETWEEN 1 AND 20 AND num_nonnulls("semester", "period_type") = 1 AND ("semester" IS NULL OR "semester" BETWEEN 1 AND 3) AND ("period_type" IS NULL OR "period_type" ~ '^[a-z][a-z0-9_]{0,39}$')),
  ADD CONSTRAINT "curriculum_group_text_check" CHECK (char_length("key") BETWEEN 1 AND 40 AND char_length("name") BETWEEN 1 AND 80 AND "option_ids" IS NOT NULL),
  -- Q11: at least one bound, none negative, and the least never above the most.
  ADD CONSTRAINT "curriculum_group_bounds_check" CHECK (
    num_nonnulls("min_courses", "max_courses", "min_units", "max_units") > 0
    AND coalesce("min_courses", 0) >= 0 AND coalesce("max_courses", 0) >= 0 AND coalesce("min_units", 0) >= 0 AND coalesce("max_units", 0) >= 0
    AND ("min_courses" IS NULL OR "max_courses" IS NULL OR "min_courses" <= "max_courses")
    AND ("min_units" IS NULL OR "max_units" IS NULL OR "min_units" <= "max_units")
  );
ALTER TABLE "curriculum_entry"
  ADD CONSTRAINT "curriculum_entry_place_check" CHECK ("level" BETWEEN 1 AND 20 AND num_nonnulls("semester", "period_type") = 1 AND ("semester" IS NULL OR "semester" BETWEEN 1 AND 3) AND ("period_type" IS NULL OR "period_type" ~ '^[a-z][a-z0-9_]{0,39}$')),
  -- Q9, Q11: an elective, and only an elective, is in a group.
  ADD CONSTRAINT "curriculum_entry_group_check" CHECK (("kind" = 'ELECTIVE') = ("group_key" IS NOT NULL) AND "option_ids" IS NOT NULL),
  -- Q10: kept whole when published, or not at all.
  ADD CONSTRAINT "curriculum_entry_published_check" CHECK (num_nonnulls("published_code", "published_title", "published_units") IN (0, 3));
ALTER TABLE "curriculum_rule"
  ADD CONSTRAINT "curriculum_rule_condition_check" CHECK (jsonb_typeof("condition") = 'object');
ALTER TABLE "curriculum_requirement"
  ADD CONSTRAINT "curriculum_requirement_place_check" CHECK ("level" BETWEEN 1 AND 20 AND num_nonnulls("semester", "period_type") = 1 AND ("semester" IS NULL OR "semester" BETWEEN 1 AND 3) AND ("period_type" IS NULL OR "period_type" ~ '^[a-z][a-z0-9_]{0,39}$')),
  -- Q14: a duration is a number and its unit, or neither.
  ADD CONSTRAINT "curriculum_requirement_duration_check" CHECK (num_nonnulls("duration_amount", "duration_per") IN (0, 2) AND ("duration_amount" IS NULL OR "duration_amount" BETWEEN 1 AND 104)),
  ADD CONSTRAINT "curriculum_requirement_text_check" CHECK ("conditions" IS NULL OR char_length("conditions") BETWEEN 1 AND 500);

-- The tables' owner (the migrator: the purge, spec 0038 Q14, and the tests' cleanup) deletes what the app's role can't.
CREATE FUNCTION univarse_curriculum_by_owner(rel oid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT current_user = pg_get_userbyid(c."relowner") FROM pg_class c WHERE c."oid" = rel
$$;

-- Q5, Q6, T40: a version starts as a draft and moves only as the spec lists. Once submitted, its terms stay; once published,
-- nothing about it changes. A version never submitted can be deleted, and no other.
CREATE FUNCTION univarse_curriculum_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' OR NEW."submitted_at" IS NOT NULL OR NEW."published_at" IS NOT NULL THEN
      RAISE EXCEPTION 'curriculum_version %: starts as a draft', NEW."id" USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF (OLD."status" <> 'DRAFT' OR OLD."submitted_at" IS NOT NULL) AND NOT univarse_curriculum_by_owner(TG_RELID) THEN
      RAISE EXCEPTION 'curriculum_version %: only a draft that was never submitted is deleted', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" = 'PUBLISHED' THEN
    RAISE EXCEPTION 'curriculum_version %: a published curriculum never changes', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW."programme_id", NEW."copied_from_id", NEW."created_by_id", NEW."creation_key", NEW."created_at")
     IS DISTINCT FROM (OLD."programme_id", OLD."copied_from_id", OLD."created_by_id", OLD."creation_key", OLD."created_at") THEN
    RAISE EXCEPTION 'curriculum_version %: whose it is and where it came from never change', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" NOT IN ('DRAFT', 'RETURNED') AND (NEW."label", NEW."cohort", NEW."edition", NEW."notes") IS DISTINCT FROM (OLD."label", OLD."cohort", OLD."edition", OLD."notes") THEN
    RAISE EXCEPTION 'curriculum_version %: its terms change only while it''s a draft or returned', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" <> OLD."status" AND NOT ((OLD."status", NEW."status") IN (
    ('DRAFT', 'IN_REVIEW'), ('RETURNED', 'IN_REVIEW'),
    ('IN_REVIEW', 'DRAFT'), ('IN_REVIEW', 'RETURNED'), ('IN_REVIEW', 'REJECTED'), ('IN_REVIEW', 'APPROVED'),
    ('APPROVED', 'PUBLISHED'))) THEN
    RAISE EXCEPTION 'curriculum_version %: it can''t go from % to %', OLD."id", OLD."status", NEW."status" USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."submitted_at" IS NOT NULL AND NEW."submitted_at" IS DISTINCT FROM OLD."submitted_at" THEN
    RAISE EXCEPTION 'curriculum_version %: its first submission stays', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "curriculum_version_guard" BEFORE INSERT OR UPDATE OR DELETE ON "curriculum_version" FOR EACH ROW EXECUTE FUNCTION univarse_curriculum_version_guard();

-- Q6, T40: a version's contents change only while it's a draft or returned. Publishing writes each entry's course as it was
-- (Q10), once, while the version is approved. A version being deleted takes its contents with it (its own guard decided).
CREATE FUNCTION univarse_curriculum_contents_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  row_tenant uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD."tenant_id" ELSE NEW."tenant_id" END;
  row_version uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD."version_id" ELSE NEW."version_id" END;
  v_status "CurriculumStatus";
BEGIN
  IF TG_OP = 'DELETE' AND univarse_curriculum_by_owner(TG_RELID) THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."tenant_id", NEW."version_id") IS DISTINCT FROM (OLD."tenant_id", OLD."version_id") THEN
    RAISE EXCEPTION '%: a row stays in its version', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  SELECT v."status" INTO v_status FROM "curriculum_version" v WHERE v."tenant_id" = row_tenant AND v."id" = row_version;
  -- No version this institution can see: row-level security refuses another institution's row, and the foreign key a version
  -- that doesn't exist (a BEFORE trigger runs ahead of both, so it mustn't answer for them). A cascade from a deleted version
  -- passes too: its own guard decided.
  IF v_status IS NULL THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF v_status IN ('DRAFT', 'RETURNED') THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  -- Read through jsonb: the function serves four tables, and only an entry has these columns.
  IF v_status = 'APPROVED' AND TG_TABLE_NAME = 'curriculum_entry' AND TG_OP = 'UPDATE' THEN
    IF to_jsonb(OLD) ->> 'published_code' IS NULL
       AND to_jsonb(NEW) - ARRAY['published_code', 'published_title', 'published_units'] = to_jsonb(OLD) - ARRAY['published_code', 'published_title', 'published_units'] THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION '%: a curriculum''s contents change only while it''s a draft or returned', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END $$;
CREATE TRIGGER "curriculum_group_guard" BEFORE INSERT OR UPDATE OR DELETE ON "curriculum_group" FOR EACH ROW EXECUTE FUNCTION univarse_curriculum_contents_guard();
CREATE TRIGGER "curriculum_entry_guard" BEFORE INSERT OR UPDATE OR DELETE ON "curriculum_entry" FOR EACH ROW EXECUTE FUNCTION univarse_curriculum_contents_guard();
CREATE TRIGGER "curriculum_rule_guard" BEFORE INSERT OR UPDATE OR DELETE ON "curriculum_rule" FOR EACH ROW EXECUTE FUNCTION univarse_curriculum_contents_guard();
CREATE TRIGGER "curriculum_requirement_guard" BEFORE INSERT OR UPDATE OR DELETE ON "curriculum_requirement" FOR EACH ROW EXECUTE FUNCTION univarse_curriculum_contents_guard();

-- Tenant isolation: forced RLS, as every tenant table (docs/07 §3).
SELECT univarse_enable_tenant_rls(t::regclass) FROM unnest(ARRAY[
  'curriculum_version', 'curriculum_group', 'curriculum_entry', 'curriculum_rule', 'curriculum_requirement'
]) AS t;

-- What the app may do. Contents are replaced (deleted and written again), never updated; a version's terms and state, and an
-- entry's course as published (Q10), are the only columns it changes. The triggers above decide which rows; nothing is
-- truncated (the purge runs as the tables' owner).
REVOKE UPDATE, TRUNCATE ON curriculum_version, curriculum_group, curriculum_entry, curriculum_rule, curriculum_requirement FROM univarse_app;
GRANT UPDATE ("label", "cohort", "edition", "notes", "status", "submitted_at", "published_at", "updated_at", "version") ON curriculum_version TO univarse_app;
GRANT UPDATE ("published_code", "published_title", "published_units") ON curriculum_entry TO univarse_app;

-- Q21, Q23: reading and preparing, for the seeded system roles (packages/contracts' SYSTEM_ROLE_PERMISSIONS says the same).
-- Deciding, publishing and the chain come with PR B. FORCE RLS binds the owner too, so it's lifted for this statement and
-- restored below in the same transaction (as the staff and catalogue migrations did).
ALTER TABLE "role" NO FORCE ROW LEVEL SECURITY;
UPDATE "role" r
SET "permissions" = r."permissions" || ARRAY(SELECT p FROM unnest(g.add) AS p WHERE NOT (p = ANY (r."permissions"))), "updated_at" = CURRENT_TIMESTAMP
FROM (VALUES
  ('INSTITUTION_ADMIN', ARRAY['curriculum.version.view']::text[]),
  ('REGISTRAR', ARRAY['curriculum.version.view']::text[]),
  ('DEAN', ARRAY['curriculum.version.view', 'curriculum.version.prepare']::text[]),
  ('HOD', ARRAY['curriculum.version.view', 'curriculum.version.prepare']::text[]),
  ('PROGRAMME_COORDINATOR', ARRAY['curriculum.version.view', 'curriculum.version.prepare']::text[]),
  ('LECTURER', ARRAY['curriculum.version.view']::text[]),
  ('MANAGEMENT_VIEWER', ARRAY['curriculum.version.view']::text[])
) AS g(key, add)
WHERE r."key" = g.key AND r."is_system" AND NOT (g.add <@ r."permissions");
ALTER TABLE "role" FORCE ROW LEVEL SECURITY;

COMMIT;
