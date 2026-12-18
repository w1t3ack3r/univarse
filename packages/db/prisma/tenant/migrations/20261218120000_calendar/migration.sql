-- Spec 0049 (P2-S6 PR A): the academic calendar, Core's. Sessions and their periods are days; windows open and close at
-- instants, judged on the server's clock in Africa/Lagos (docs/04 §13, T44). The database holds what the domain checks and
-- can hold itself: one active session and one active semester (in it), sessions that don't overlap, periods and windows
-- inside their session, a session's name fixed once it's scheduled, and the change history append-only.
-- Expand only: new tables and new types, nothing existing changed. Institutions already live get their period and window
-- types from their profile; the seeded roles gain calendar.view (every role) and calendar.manage (the Registrar).
-- Wrapped in one transaction (spec 0039 Q-A3): Prisma doesn't roll a failed PostgreSQL migration back by itself.
BEGIN;
-- CreateEnum
CREATE TYPE "AcademicSessionStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'ACTIVE', 'COMPLETED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "AcademicPeriodStatus" AS ENUM ('SCHEDULED', 'ACTIVE', 'COMPLETED');

-- CreateEnum
CREATE TYPE "CalendarChangeKind" AS ENUM ('CREATED', 'CHANGED', 'CLOSED', 'DELETED', 'OVERRIDE_SET', 'OVERRIDE_REMOVED');

-- CreateTable
CREATE TABLE "calendar_period_type" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "calendar_period_type_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendar_window_type" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "needs_period" TEXT,
    "sort_order" INTEGER NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "calendar_window_type_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "academic_session" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "start_day" DATE NOT NULL,
    "end_day" DATE NOT NULL,
    "status" "AcademicSessionStatus" NOT NULL DEFAULT 'DRAFT',
    "scheduled_at" TIMESTAMPTZ(3),
    "activated_at" TIMESTAMPTZ(3),
    "activated_by_id" UUID,
    "completed_at" TIMESTAMPTZ(3),
    "archived_at" TIMESTAMPTZ(3),
    "created_by_id" UUID NOT NULL,
    "creation_key" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "academic_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "academic_period" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "type_key" TEXT NOT NULL,
    "number" INTEGER,
    "name" TEXT NOT NULL,
    "start_day" DATE NOT NULL,
    "end_day" DATE NOT NULL,
    "status" "AcademicPeriodStatus" NOT NULL DEFAULT 'SCHEDULED',
    "started_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "academic_period_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendar_window" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "period_id" UUID,
    "type_key" TEXT NOT NULL,
    "opens_at" TIMESTAMPTZ(3) NOT NULL,
    "closes_at" TIMESTAMPTZ(3) NOT NULL,
    "created_by_id" UUID NOT NULL,
    "creation_key" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "calendar_window_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendar_window_override" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "window_id" UUID NOT NULL,
    "unit_id" UUID,
    "programme_id" UUID,
    "opens_at" TIMESTAMPTZ(3) NOT NULL,
    "closes_at" TIMESTAMPTZ(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "calendar_window_override_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendar_window_change" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "window_id" UUID NOT NULL,
    "override_id" UUID,
    "kind" "CalendarChangeKind" NOT NULL,
    "unit_id" UUID,
    "programme_id" UUID,
    "old_opens_at" TIMESTAMPTZ(3),
    "old_closes_at" TIMESTAMPTZ(3),
    "new_opens_at" TIMESTAMPTZ(3),
    "new_closes_at" TIMESTAMPTZ(3),
    "reason" TEXT,
    "by_id" UUID NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "calendar_window_change_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "calendar_period_type_tenant_id_id_key" ON "calendar_period_type"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "calendar_period_type_tenant_id_key_key" ON "calendar_period_type"("tenant_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "calendar_window_type_tenant_id_id_key" ON "calendar_window_type"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "calendar_window_type_tenant_id_key_key" ON "calendar_window_type"("tenant_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "academic_session_tenant_id_id_key" ON "academic_session"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "academic_session_tenant_id_name_key" ON "academic_session"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "academic_session_tenant_id_creation_key_key" ON "academic_session"("tenant_id", "creation_key");

-- CreateIndex
CREATE INDEX "academic_period_tenant_id_session_id_idx" ON "academic_period"("tenant_id", "session_id");

-- CreateIndex
CREATE UNIQUE INDEX "academic_period_tenant_id_id_key" ON "academic_period"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "calendar_window_tenant_id_session_id_idx" ON "calendar_window"("tenant_id", "session_id");

-- CreateIndex
CREATE UNIQUE INDEX "calendar_window_tenant_id_id_key" ON "calendar_window"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "calendar_window_tenant_id_creation_key_key" ON "calendar_window"("tenant_id", "creation_key");

-- CreateIndex
CREATE INDEX "calendar_window_override_tenant_id_window_id_idx" ON "calendar_window_override"("tenant_id", "window_id");

-- CreateIndex
CREATE UNIQUE INDEX "calendar_window_override_tenant_id_id_key" ON "calendar_window_override"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "calendar_window_change_tenant_id_window_id_at_idx" ON "calendar_window_change"("tenant_id", "window_id", "at");

-- CreateIndex
CREATE UNIQUE INDEX "calendar_window_change_tenant_id_id_key" ON "calendar_window_change"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "calendar_window_type" ADD CONSTRAINT "calendar_window_type_tenant_id_needs_period_fkey" FOREIGN KEY ("tenant_id", "needs_period") REFERENCES "calendar_period_type"("tenant_id", "key") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "academic_period" ADD CONSTRAINT "academic_period_tenant_id_session_id_fkey" FOREIGN KEY ("tenant_id", "session_id") REFERENCES "academic_session"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "academic_period" ADD CONSTRAINT "academic_period_tenant_id_type_key_fkey" FOREIGN KEY ("tenant_id", "type_key") REFERENCES "calendar_period_type"("tenant_id", "key") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "calendar_window" ADD CONSTRAINT "calendar_window_tenant_id_session_id_fkey" FOREIGN KEY ("tenant_id", "session_id") REFERENCES "academic_session"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "calendar_window" ADD CONSTRAINT "calendar_window_tenant_id_period_id_fkey" FOREIGN KEY ("tenant_id", "period_id") REFERENCES "academic_period"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "calendar_window" ADD CONSTRAINT "calendar_window_tenant_id_type_key_fkey" FOREIGN KEY ("tenant_id", "type_key") REFERENCES "calendar_window_type"("tenant_id", "key") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "calendar_window_override" ADD CONSTRAINT "calendar_window_override_tenant_id_window_id_fkey" FOREIGN KEY ("tenant_id", "window_id") REFERENCES "calendar_window"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "calendar_window_override" ADD CONSTRAINT "calendar_window_override_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "org_unit"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "calendar_window_override" ADD CONSTRAINT "calendar_window_override_tenant_id_programme_id_fkey" FOREIGN KEY ("tenant_id", "programme_id") REFERENCES "programme"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ─── What the domain checks (packages/domain/src/calendar), held by the database too.
ALTER TABLE "calendar_period_type"
  ADD CONSTRAINT "calendar_period_type_text_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,39}$' AND char_length("name") BETWEEN 1 AND 60);
ALTER TABLE "calendar_window_type"
  ADD CONSTRAINT "calendar_window_type_text_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,39}$' AND char_length("name") BETWEEN 1 AND 60),
  -- A window may need a special period, never a semester (every session has semesters).
  ADD CONSTRAINT "calendar_window_type_needs_check" CHECK ("needs_period" IS NULL OR "needs_period" <> 'semester');
ALTER TABLE "academic_session"
  ADD CONSTRAINT "academic_session_name_check" CHECK ("name" ~ '^[0-9]{4}/[0-9]{4}$' AND substr("name", 6, 4)::int = substr("name", 1, 4)::int + 1),
  ADD CONSTRAINT "academic_session_days_check" CHECK ("end_day" > "start_day"),
  -- Q3: the moments match the status.
  ADD CONSTRAINT "academic_session_state_check" CHECK (
    (("status" = 'DRAFT') = ("scheduled_at" IS NULL))
    AND (("status" IN ('ACTIVE', 'COMPLETED', 'ARCHIVED')) = ("activated_at" IS NOT NULL))
    AND (("status" IN ('COMPLETED', 'ARCHIVED')) = ("completed_at" IS NOT NULL))
    AND (("status" = 'ARCHIVED') = ("archived_at" IS NOT NULL))
  );
-- Q3, Q6: one active session per institution.
CREATE UNIQUE INDEX "academic_session_one_active_key" ON "academic_session" ("tenant_id") WHERE "status" = 'ACTIVE';
ALTER TABLE "academic_period"
  ADD CONSTRAINT "academic_period_text_check" CHECK (char_length("name") BETWEEN 1 AND 60),
  ADD CONSTRAINT "academic_period_days_check" CHECK ("end_day" >= "start_day"),
  -- Q4: a semester has a number, 1 to 3; a special period has none. Only a semester is ever active (Q6).
  ADD CONSTRAINT "academic_period_kind_check" CHECK (
    (("type_key" = 'semester') = ("number" IS NOT NULL)) AND ("number" IS NULL OR "number" BETWEEN 1 AND 3)
    AND ("type_key" = 'semester' OR "status" = 'SCHEDULED')
    AND (("status" = 'SCHEDULED') = ("started_at" IS NULL))
  );
CREATE UNIQUE INDEX "academic_period_number_key" ON "academic_period" ("tenant_id", "session_id", "number") WHERE "number" IS NOT NULL;
-- Q6: one active semester per institution (a trigger below: in the active session).
CREATE UNIQUE INDEX "academic_period_one_active_key" ON "academic_period" ("tenant_id") WHERE "status" = 'ACTIVE';
ALTER TABLE "calendar_window"
  ADD CONSTRAINT "calendar_window_times_check" CHECK ("opens_at" < "closes_at");
-- Q9: one window of a type for a period, or for the session when it has no period.
CREATE UNIQUE INDEX "calendar_window_session_type_key" ON "calendar_window" ("tenant_id", "session_id", "type_key") WHERE "period_id" IS NULL;
CREATE UNIQUE INDEX "calendar_window_period_type_key" ON "calendar_window" ("tenant_id", "period_id", "type_key") WHERE "period_id" IS NOT NULL;
ALTER TABLE "calendar_window_override"
  ADD CONSTRAINT "calendar_window_override_scope_check" CHECK (num_nonnulls("unit_id", "programme_id") = 1),
  ADD CONSTRAINT "calendar_window_override_times_check" CHECK ("opens_at" < "closes_at"),
  ADD CONSTRAINT "calendar_window_override_reason_check" CHECK (char_length("reason") BETWEEN 1 AND 500);
-- Q11: one override per window and scope.
CREATE UNIQUE INDEX "calendar_window_override_unit_key" ON "calendar_window_override" ("tenant_id", "window_id", "unit_id") WHERE "unit_id" IS NOT NULL;
CREATE UNIQUE INDEX "calendar_window_override_programme_key" ON "calendar_window_override" ("tenant_id", "window_id", "programme_id") WHERE "programme_id" IS NOT NULL;
ALTER TABLE "calendar_window_change"
  ADD CONSTRAINT "calendar_window_change_reason_check" CHECK ("reason" IS NULL OR char_length("reason") BETWEEN 1 AND 500);

-- The tables' owner (the migrator: the purge, spec 0038 Q14, and the tests' cleanup) deletes what the app's role can't.
CREATE FUNCTION univarse_calendar_by_owner(rel oid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT current_user = pg_get_userbyid(c."relowner") FROM pg_class c WHERE c."oid" = rel
$$;
-- The last instant of a Lagos day (Q7): 23:59:59, UTC+1 all year.
CREATE FUNCTION univarse_lagos_day_closes(d date) RETURNS timestamptz LANGUAGE sql IMMUTABLE AS $$
  SELECT (d::text || ' 23:59:59+01')::timestamptz
$$;
CREATE FUNCTION univarse_lagos_day_opens(d date) RETURNS timestamptz LANGUAGE sql IMMUTABLE AS $$
  SELECT (d::text || ' 00:00:00+01')::timestamptz
$$;

-- Q3, Q6: a session moves only forward; its name is fixed once scheduled; only a draft is deleted; sessions don't overlap
-- (one institution's checks run one at a time, under an advisory lock); a session leaving ACTIVE has no active semester.
CREATE FUNCTION univarse_academic_session_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' AND NOT univarse_calendar_by_owner(TG_RELID) THEN
      RAISE EXCEPTION 'academic_session %: only a draft is deleted', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' AND NEW."status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'academic_session %: starts as a draft', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id" OR NEW."created_by_id" IS DISTINCT FROM OLD."created_by_id" OR NEW."creation_key" IS DISTINCT FROM OLD."creation_key" THEN
      RAISE EXCEPTION 'academic_session %: whose it is never changes', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."status" <> 'DRAFT' AND NEW."name" IS DISTINCT FROM OLD."name" THEN
      RAISE EXCEPTION 'academic_session %: its name is fixed once it''s scheduled', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" <> OLD."status" AND NOT ((OLD."status", NEW."status") IN (
      ('DRAFT', 'SCHEDULED'), ('SCHEDULED', 'ACTIVE'), ('ACTIVE', 'COMPLETED'), ('COMPLETED', 'ARCHIVED'))) THEN
      RAISE EXCEPTION 'academic_session %: it can''t go from % to %', OLD."id", OLD."status", NEW."status" USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."status" = 'ACTIVE' AND NEW."status" <> 'ACTIVE' AND EXISTS (
      SELECT 1 FROM "academic_period" p WHERE p."tenant_id" = OLD."tenant_id" AND p."session_id" = OLD."id" AND p."status" = 'ACTIVE') THEN
      RAISE EXCEPTION 'academic_session %: its active semester ends first', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    -- Its periods and windows stay inside it.
    IF (NEW."start_day", NEW."end_day") IS DISTINCT FROM (OLD."start_day", OLD."end_day") AND (
      EXISTS (SELECT 1 FROM "academic_period" p WHERE p."tenant_id" = NEW."tenant_id" AND p."session_id" = NEW."id" AND (p."start_day" < NEW."start_day" OR p."end_day" > NEW."end_day"))
      OR EXISTS (SELECT 1 FROM "calendar_window" w WHERE w."tenant_id" = NEW."tenant_id" AND w."session_id" = NEW."id"
                 AND (w."opens_at" < univarse_lagos_day_opens(NEW."start_day") OR w."closes_at" > univarse_lagos_day_closes(NEW."end_day")))) THEN
      RAISE EXCEPTION 'academic_session %: its periods and windows fall inside its days', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('academic_session:' || NEW."tenant_id"::text));
  IF EXISTS (SELECT 1 FROM "academic_session" s WHERE s."tenant_id" = NEW."tenant_id" AND s."id" <> NEW."id"
             AND s."start_day" <= NEW."end_day" AND NEW."start_day" <= s."end_day") THEN
    RAISE EXCEPTION 'academic_session %: it overlaps another session', NEW."id" USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "academic_session_guard" BEFORE INSERT OR UPDATE OR DELETE ON "academic_session" FOR EACH ROW EXECUTE FUNCTION univarse_academic_session_guard();

-- Q4, Q6: a period stays in its session and inside its days; semesters don't overlap; an active semester is in the active
-- session; a period that started never goes back to scheduled.
CREATE FUNCTION univarse_academic_period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'SCHEDULED' AND NOT univarse_calendar_by_owner(TG_RELID) THEN
      RAISE EXCEPTION 'academic_period %: a period that started is kept', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND ((NEW."tenant_id", NEW."session_id", NEW."type_key", NEW."number") IS DISTINCT FROM (OLD."tenant_id", OLD."session_id", OLD."type_key", OLD."number")
     OR (OLD."status" <> 'SCHEDULED' AND NEW."status" = 'SCHEDULED') OR (OLD."status" = 'COMPLETED' AND NEW."status" <> 'COMPLETED')) THEN
    RAISE EXCEPTION 'academic_period %: its session, kind and number are fixed, and it only moves forward', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  SELECT x."start_day", x."end_day", x."status" INTO s FROM "academic_session" x WHERE x."tenant_id" = NEW."tenant_id" AND x."id" = NEW."session_id";
  -- No session this institution can see: RLS and the foreign key answer (a BEFORE trigger runs ahead of both).
  IF s IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW."start_day" < s."start_day" OR NEW."end_day" > s."end_day" THEN
    RAISE EXCEPTION 'academic_period %: it falls inside its session', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" = 'ACTIVE' AND s."status" <> 'ACTIVE' THEN
    RAISE EXCEPTION 'academic_period %: the active semester is in the active session', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."type_key" = 'semester' AND EXISTS (
    SELECT 1 FROM "academic_period" p WHERE p."tenant_id" = NEW."tenant_id" AND p."session_id" = NEW."session_id" AND p."id" <> NEW."id"
      AND p."type_key" = 'semester' AND p."start_day" <= NEW."end_day" AND NEW."start_day" <= p."end_day") THEN
    RAISE EXCEPTION 'academic_period %: semesters don''t overlap', NEW."id" USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "academic_period_guard" BEFORE INSERT OR UPDATE OR DELETE ON "academic_period" FOR EACH ROW EXECUTE FUNCTION univarse_academic_period_guard();

-- Q9, T44: a window stays in its session, inside its days, with its period in the same session; one that has opened is
-- never deleted (it's closed, with its history), by the server's clock.
CREATE FUNCTION univarse_calendar_window_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."opens_at" <= now() AND NOT univarse_calendar_by_owner(TG_RELID) THEN
      RAISE EXCEPTION 'calendar_window %: a window that opened is kept', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."tenant_id", NEW."session_id", NEW."period_id", NEW."type_key", NEW."created_by_id", NEW."creation_key")
     IS DISTINCT FROM (OLD."tenant_id", OLD."session_id", OLD."period_id", OLD."type_key", OLD."created_by_id", OLD."creation_key") THEN
    RAISE EXCEPTION 'calendar_window %: only its times change', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  SELECT x."start_day", x."end_day" INTO s FROM "academic_session" x WHERE x."tenant_id" = NEW."tenant_id" AND x."id" = NEW."session_id";
  IF s IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW."opens_at" < univarse_lagos_day_opens(s."start_day") OR NEW."closes_at" > univarse_lagos_day_closes(s."end_day") THEN
    RAISE EXCEPTION 'calendar_window %: it falls inside its session', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."period_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "academic_period" p WHERE p."tenant_id" = NEW."tenant_id" AND p."id" = NEW."period_id" AND p."session_id" = NEW."session_id") THEN
    RAISE EXCEPTION 'calendar_window %: its period is in its session', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "calendar_window_guard" BEFORE INSERT OR UPDATE OR DELETE ON "calendar_window" FOR EACH ROW EXECUTE FUNCTION univarse_calendar_window_guard();

-- Q11: an override stays with its window and scope.
CREATE FUNCTION univarse_calendar_override_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."tenant_id", NEW."window_id", NEW."unit_id", NEW."programme_id", NEW."created_by_id") IS DISTINCT FROM (OLD."tenant_id", OLD."window_id", OLD."unit_id", OLD."programme_id", OLD."created_by_id") THEN
    RAISE EXCEPTION 'calendar_window_override %: only its times and reason change', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "calendar_window_override_guard" BEFORE UPDATE ON "calendar_window_override" FOR EACH ROW EXECUTE FUNCTION univarse_calendar_override_guard();

-- Q10: the history is append-only; only the tables' owner (the purge, the tests' cleanup) removes it.
CREATE FUNCTION univarse_calendar_change_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND univarse_calendar_by_owner(TG_RELID) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'calendar_window_change: the history is never changed' USING ERRCODE = 'check_violation';
END $$;
CREATE TRIGGER "calendar_window_change_guard" BEFORE UPDATE OR DELETE ON "calendar_window_change" FOR EACH ROW EXECUTE FUNCTION univarse_calendar_change_guard();

-- Tenant isolation: forced RLS, as every tenant table (docs/07 §3).
SELECT univarse_enable_tenant_rls(t::regclass) FROM unnest(ARRAY[
  'calendar_period_type', 'calendar_window_type', 'academic_session', 'academic_period', 'calendar_window', 'calendar_window_override', 'calendar_window_change'
]) AS t;

-- What the app may do: the columns each table's use cases change, and no truncation (the purge runs as the owner). Types
-- are archived, never deleted; the history is only added to.
REVOKE UPDATE, DELETE, TRUNCATE ON calendar_period_type, calendar_window_type, calendar_window_change FROM univarse_app;
REVOKE UPDATE, TRUNCATE ON academic_session, academic_period, calendar_window, calendar_window_override FROM univarse_app;
GRANT UPDATE ("name", "sort_order", "status", "updated_at", "version") ON calendar_period_type TO univarse_app;
GRANT UPDATE ("name", "sort_order", "status", "updated_at", "version") ON calendar_window_type TO univarse_app;
GRANT UPDATE ("name", "start_day", "end_day", "status", "scheduled_at", "activated_at", "activated_by_id", "completed_at", "archived_at", "updated_at", "version") ON academic_session TO univarse_app;
GRANT UPDATE ("name", "start_day", "end_day", "status", "started_at", "updated_at", "version") ON academic_period TO univarse_app;
GRANT UPDATE ("opens_at", "closes_at", "updated_at", "version") ON calendar_window TO univarse_app;
GRANT UPDATE ("opens_at", "closes_at", "reason", "updated_at", "version") ON calendar_window_override TO univarse_app;

-- ─── Institutions already live. FORCE RLS binds the owner too, so it's lifted for these statements and restored below in
-- the same transaction (as the staff, catalogue and curriculum migrations did).
ALTER TABLE "institution_profile" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "calendar_period_type" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "calendar_window_type" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role" NO FORCE ROW LEVEL SECURITY;

-- Q8: each institution's period and window types from its latest profile (spec 0041). One without a profile gets none
-- here; it has semesters once the Registry adds the type, or its profile is assigned.
WITH latest AS (
  SELECT DISTINCT ON (p."tenant_id") p."tenant_id", p."profile" FROM "institution_profile" p ORDER BY p."tenant_id", p."assigned_at" DESC
)
INSERT INTO "calendar_period_type" ("tenant_id", "key", "name", "sort_order", "updated_at")
SELECT l."tenant_id", t."item" ->> 'key', t."item" ->> 'name', (t."ord" - 1)::int, CURRENT_TIMESTAMP
FROM latest l
CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(l."profile" -> 'periodTypes') = 'array' THEN l."profile" -> 'periodTypes' ELSE '[]'::jsonb END) WITH ORDINALITY AS t("item", "ord")
WHERE NOT EXISTS (SELECT 1 FROM "calendar_period_type" x WHERE x."tenant_id" = l."tenant_id");

WITH latest AS (
  SELECT DISTINCT ON (p."tenant_id") p."tenant_id", p."profile" FROM "institution_profile" p ORDER BY p."tenant_id", p."assigned_at" DESC
)
INSERT INTO "calendar_window_type" ("tenant_id", "key", "name", "needs_period", "sort_order", "updated_at")
SELECT l."tenant_id", t."item" ->> 'key', t."item" ->> 'name', t."item" ->> 'needsPeriod', (t."ord" - 1)::int, CURRENT_TIMESTAMP
FROM latest l
CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(l."profile" -> 'windowTypes') = 'array' THEN l."profile" -> 'windowTypes' ELSE '[]'::jsonb END) WITH ORDINALITY AS t("item", "ord")
WHERE NOT EXISTS (SELECT 1 FROM "calendar_window_type" x WHERE x."tenant_id" = l."tenant_id");

-- Q21: reading for every seeded role, managing for the Registrar (packages/contracts' EVERY_ROLE_PERMISSIONS and
-- SYSTEM_ROLE_PERMISSIONS say the same).
UPDATE "role" r
SET "permissions" = r."permissions" || ARRAY(SELECT p FROM unnest(g.add) AS p WHERE NOT (p = ANY (r."permissions"))), "updated_at" = CURRENT_TIMESTAMP
FROM (SELECT x."id", CASE WHEN x."key" = 'REGISTRAR' THEN ARRAY['calendar.view', 'calendar.manage']::text[] ELSE ARRAY['calendar.view']::text[] END AS add FROM "role" x WHERE x."is_system") AS g
WHERE r."id" = g."id" AND NOT (g.add <@ r."permissions");

ALTER TABLE "role" FORCE ROW LEVEL SECURITY;
ALTER TABLE "calendar_window_type" FORCE ROW LEVEL SECURITY;
ALTER TABLE "calendar_period_type" FORCE ROW LEVEL SECURITY;
ALTER TABLE "institution_profile" FORCE ROW LEVEL SECURITY;

COMMIT;
