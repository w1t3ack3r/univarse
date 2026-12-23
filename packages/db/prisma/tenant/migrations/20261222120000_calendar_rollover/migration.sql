-- Spec 0049 (P2-S6 PR B): the session rollover, Core's. A run moves the institution from its active session to the next
-- through registered operations, in order, each in its own transaction (Q15, Q19). The database holds what makes it safe
-- (T50): one open run per institution, a run's moves forward only, what it was planned for fixed, and an operation done
-- never changed or redone.
-- Expand only: new tables and types, nothing existing changed. The seeded Registrar role gains calendar.rollover.run.
-- Wrapped in one transaction (spec 0039 Q-A3): Prisma doesn't roll a failed PostgreSQL migration back by itself.
BEGIN;

-- CreateEnum
CREATE TYPE "RolloverStatus" AS ENUM ('DRY_RUN', 'CONFIRMED', 'RUNNING', 'AWAITING_ACTIVATION', 'DONE', 'PARTIAL', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RolloverOperationStatus" AS ENUM ('PENDING', 'DONE', 'FAILED');

-- CreateTable
CREATE TABLE "rollover_run" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "source_session_id" UUID,
    "target_name" TEXT NOT NULL,
    "target_session_id" UUID,
    "status" "RolloverStatus" NOT NULL DEFAULT 'DRY_RUN',
    "plan" JSONB NOT NULL,
    "plan_digest" TEXT NOT NULL,
    "creation_key" UUID,
    "started_by_id" UUID NOT NULL,
    "confirm_key" UUID,
    "confirmed_by_id" UUID,
    "confirmed_at" TIMESTAMPTZ(3),
    "runner_id" UUID,
    "activation_by_id" UUID,
    "activation_at" TIMESTAMPTZ(3),
    "activation_digest" TEXT,
    "ended_at" TIMESTAMPTZ(3),
    "failure" TEXT,
    "failed_operation" TEXT,
    "lease_token" UUID,
    "lease_until" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "rollover_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rollover_operation" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "key" TEXT NOT NULL,
    "status" "RolloverOperationStatus" NOT NULL DEFAULT 'PENDING',
    "result" JSONB,
    "failure" TEXT,
    "done_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "rollover_operation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "rollover_run_tenant_id_id_key" ON "rollover_run"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "rollover_run_tenant_id_creation_key_key" ON "rollover_run"("tenant_id", "creation_key");

-- CreateIndex
CREATE UNIQUE INDEX "rollover_run_tenant_id_confirm_key_key" ON "rollover_run"("tenant_id", "confirm_key");

-- CreateIndex
CREATE INDEX "rollover_run_tenant_id_status_idx" ON "rollover_run"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "rollover_operation_tenant_id_id_key" ON "rollover_operation"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "rollover_operation_tenant_id_run_id_key_key" ON "rollover_operation"("tenant_id", "run_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "rollover_operation_tenant_id_run_id_position_key" ON "rollover_operation"("tenant_id", "run_id", "position");

-- AddForeignKey
ALTER TABLE "rollover_run" ADD CONSTRAINT "rollover_run_tenant_id_source_session_id_fkey" FOREIGN KEY ("tenant_id", "source_session_id") REFERENCES "academic_session"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "rollover_run" ADD CONSTRAINT "rollover_run_tenant_id_target_session_id_fkey" FOREIGN KEY ("tenant_id", "target_session_id") REFERENCES "academic_session"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "rollover_operation" ADD CONSTRAINT "rollover_operation_tenant_id_run_id_fkey" FOREIGN KEY ("tenant_id", "run_id") REFERENCES "rollover_run"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ─── What the domain checks (packages/domain/src/calendar/rollover.ts), held by the database too.
ALTER TABLE "rollover_run"
  ADD CONSTRAINT "rollover_run_target_check" CHECK ("target_name" ~ '^[0-9]{4}/[0-9]{4}$' AND substr("target_name", 6, 4)::int = substr("target_name", 1, 4)::int + 1),
  ADD CONSTRAINT "rollover_run_digest_check" CHECK ("plan_digest" ~ '^[0-9a-f]{64}$' AND ("activation_digest" IS NULL OR "activation_digest" ~ '^[0-9a-f]{64}$')),
  ADD CONSTRAINT "rollover_run_failure_check" CHECK (("failure" IS NULL OR "failure" ~ '^[a-z][a-z0-9_.]{2,80}$') AND ("failed_operation" IS NULL OR "failed_operation" ~ '^[a-z][a-z0-9_]{1,40}$')),
  -- Q15: the moments match the status. Confirmed means someone confirmed it; finished means it ended.
  ADD CONSTRAINT "rollover_run_state_check" CHECK (
    (("status" IN ('DRY_RUN', 'CANCELLED')) OR ("confirmed_at" IS NOT NULL AND "confirmed_by_id" IS NOT NULL AND "runner_id" IS NOT NULL))
    AND (("status" IN ('DONE', 'FAILED', 'CANCELLED')) = ("ended_at" IS NOT NULL))
    AND (("status" IN ('PARTIAL', 'FAILED')) = ("failure" IS NOT NULL))
  );
-- T50: one open run per institution (packages/domain's ROLLOVER_OPEN): two Registrars can't both move it.
CREATE UNIQUE INDEX "rollover_run_one_open_key" ON "rollover_run" ("tenant_id") WHERE "status" IN ('CONFIRMED', 'RUNNING', 'AWAITING_ACTIVATION', 'PARTIAL');
ALTER TABLE "rollover_operation"
  ADD CONSTRAINT "rollover_operation_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,40}$' AND "position" > 0),
  ADD CONSTRAINT "rollover_operation_state_check" CHECK (
    (("status" = 'DONE') = ("done_at" IS NOT NULL)) AND (("status" = 'FAILED') = ("failure" IS NOT NULL))
    AND ("failure" IS NULL OR "failure" ~ '^[a-z][a-z0-9_.]{2,80}$')
  );

-- Q15, Q17: a run moves only forward (rolloverMayMove), and what it was planned for never changes; the tables' owner (the
-- purge, the tests' cleanup) alone deletes.
CREATE FUNCTION univarse_rollover_run_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT univarse_calendar_by_owner(TG_RELID) THEN
      RAISE EXCEPTION 'rollover_run %: a run is kept', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' AND NEW."status" <> 'DRY_RUN' THEN
    RAISE EXCEPTION 'rollover_run %: starts as a dry run', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW."tenant_id", NEW."source_session_id", NEW."target_name", NEW."plan", NEW."plan_digest", NEW."creation_key", NEW."started_by_id", NEW."created_at")
       IS DISTINCT FROM (OLD."tenant_id", OLD."source_session_id", OLD."target_name", OLD."plan", OLD."plan_digest", OLD."creation_key", OLD."started_by_id", OLD."created_at") THEN
      RAISE EXCEPTION 'rollover_run %: what it was planned for never changes', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."target_session_id" IS NOT NULL AND NEW."target_session_id" IS DISTINCT FROM OLD."target_session_id" THEN
      RAISE EXCEPTION 'rollover_run %: its target session is fixed once set', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" <> OLD."status" AND NOT ((OLD."status", NEW."status") IN (
      ('DRY_RUN', 'CONFIRMED'), ('DRY_RUN', 'CANCELLED'), ('CONFIRMED', 'RUNNING'), ('CONFIRMED', 'CANCELLED'),
      ('RUNNING', 'AWAITING_ACTIVATION'), ('RUNNING', 'DONE'), ('RUNNING', 'PARTIAL'), ('RUNNING', 'FAILED'),
      ('AWAITING_ACTIVATION', 'RUNNING'), ('AWAITING_ACTIVATION', 'CANCELLED'), ('PARTIAL', 'CONFIRMED'), ('PARTIAL', 'CANCELLED'))) THEN
      RAISE EXCEPTION 'rollover_run %: it can''t go from % to %', OLD."id", OLD."status", NEW."status" USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."status" IN ('DONE', 'FAILED', 'CANCELLED') THEN
      RAISE EXCEPTION 'rollover_run %: a finished run never changes', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "rollover_run_guard" BEFORE INSERT OR UPDATE OR DELETE ON "rollover_run" FOR EACH ROW EXECUTE FUNCTION univarse_rollover_run_guard();

-- Q19: an operation done is never redone or changed; its run, key and place are fixed.
CREATE FUNCTION univarse_rollover_operation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT univarse_calendar_by_owner(TG_RELID) THEN
      RAISE EXCEPTION 'rollover_operation %: an operation is kept', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' AND NEW."status" <> 'PENDING' THEN
    RAISE EXCEPTION 'rollover_operation %: starts pending', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW."tenant_id", NEW."run_id", NEW."position", NEW."key", NEW."created_at") IS DISTINCT FROM (OLD."tenant_id", OLD."run_id", OLD."position", OLD."key", OLD."created_at") THEN
      RAISE EXCEPTION 'rollover_operation %: its run, key and place are fixed', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."status" = 'DONE' THEN
      RAISE EXCEPTION 'rollover_operation %: an operation done is never redone', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "rollover_operation_guard" BEFORE INSERT OR UPDATE OR DELETE ON "rollover_operation" FOR EACH ROW EXECUTE FUNCTION univarse_rollover_operation_guard();

-- Tenant isolation: forced RLS, as every tenant table (docs/07 §3).
SELECT univarse_enable_tenant_rls(t::regclass) FROM unnest(ARRAY['rollover_run', 'rollover_operation']) AS t;

-- What the app may do: the columns the rollover's use cases and its runner change; no deletion, no truncation.
REVOKE UPDATE, DELETE, TRUNCATE ON rollover_run, rollover_operation FROM univarse_app;
GRANT UPDATE ("target_session_id", "status", "confirm_key", "confirmed_by_id", "confirmed_at", "runner_id", "activation_by_id", "activation_at", "activation_digest", "ended_at", "failure", "failed_operation", "lease_token", "lease_until", "attempts", "updated_at", "version") ON rollover_run TO univarse_app;
GRANT UPDATE ("status", "result", "failure", "done_at", "updated_at") ON rollover_operation TO univarse_app;

-- ─── Institutions already live. FORCE RLS binds the owner too, so it's lifted for this statement and restored below in
-- the same transaction (as the calendar migration did).
ALTER TABLE "role" NO FORCE ROW LEVEL SECURITY;

-- Q20: the rollover is the Registrar's (packages/contracts' SYSTEM_ROLE_PERMISSIONS says the same).
UPDATE "role" r
SET "permissions" = r."permissions" || ARRAY['calendar.rollover.run']::text[], "updated_at" = CURRENT_TIMESTAMP
WHERE r."is_system" AND r."key" = 'REGISTRAR' AND NOT ('calendar.rollover.run' = ANY (r."permissions"));

ALTER TABLE "role" FORCE ROW LEVEL SECURITY;

COMMIT;
