-- Spec 0051 (P2-S8 PR B, ADR-044): a training sandbox is a tenant of its own kind. Its kind and its institution are set
-- when it's created and never change, for every role (Q2, T55); an institution has one open at a time, at
-- `<slug>-training`, `-training2`… (Q3); one person may purge it, and only it (Q19). Expand only.
-- migration-approved: the three checks dropped are created again at once, in this migration's transaction, each allowing
-- everything it did before and the sandbox's steps and code beside it, so the release before keeps working.
BEGIN;

CREATE TYPE "TenantKind" AS ENUM ('INSTITUTION', 'SANDBOX');
ALTER TABLE "tenant" ADD COLUMN "kind" "TenantKind" NOT NULL DEFAULT 'INSTITUTION';
ALTER TABLE "tenant" ADD COLUMN "sandbox_of" UUID;
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_sandbox_of_check" CHECK (("kind" = 'SANDBOX') = ("sandbox_of" IS NOT NULL));
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_sandbox_of_fkey" FOREIGN KEY ("sandbox_of") REFERENCES "tenant"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
CREATE INDEX "tenant_sandbox_of_idx" ON "tenant"("sandbox_of");
-- Q3: one open sandbox per institution. A closed one (archived, then purged) leaves room for the next.
CREATE UNIQUE INDEX "tenant_open_sandbox_key" ON "tenant"("sandbox_of") WHERE "status" NOT IN ('ARCHIVED', 'PURGED');

-- Q2, Q3. For every role, the migrator included: nothing ever turns an institution into a sandbox, or the other way.
CREATE FUNCTION public.guard_tenant_kind() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  i record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.kind IS DISTINCT FROM OLD.kind OR NEW.sandbox_of IS DISTINCT FROM OLD.sandbox_of THEN
      RAISE EXCEPTION 'tenant_kind_fixed: an institution''s kind never changes (spec 0051 Q2)' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.kind = 'INSTITUTION'::public."TenantKind" THEN
    IF NEW.slug ~ '-training[0-9]*$' THEN
      RAISE EXCEPTION 'tenant_slug_training: the address is kept for training sandboxes (spec 0051 Q3)' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT t.kind, t.slug INTO i FROM public.tenant t WHERE t.id = NEW.sandbox_of;
  IF NOT FOUND THEN
    RETURN NEW; -- tenant_sandbox_of_check or its foreign key refuses it
  END IF;
  IF i.kind <> 'INSTITUTION'::public."TenantKind" OR NEW.slug !~ ('^' || i.slug || '-training[0-9]*$') THEN
    RAISE EXCEPTION 'tenant_sandbox_invalid: a sandbox is an institution''s, at its own training address (spec 0051 Q3)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tenant_guard_kind BEFORE INSERT OR UPDATE ON public.tenant FOR EACH ROW EXECUTE FUNCTION public.guard_tenant_kind();
-- As the placement trigger: it fires even under session_replication_role = replica.
ALTER TABLE public.tenant ENABLE ALWAYS TRIGGER tenant_guard_kind;

-- What a sandbox adds to its tenant row: how many rows the copy wrote, and its closing. Counts and dates only.
CREATE TABLE "tenant_sandbox" (
    "tenant_id" UUID NOT NULL,
    -- Rows copied and made up, per tenant table, as the worker reported them.
    "copied" JSONB,
    "copied_at" TIMESTAMPTZ(3),
    -- Who closed it; null when it closed with its institution (Q17).
    "closed_by" UUID,
    "closed_at" TIMESTAMPTZ(3),
    "sessions_ended_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_sandbox_pkey" PRIMARY KEY ("tenant_id"),
    CONSTRAINT "tenant_sandbox_copied_check" CHECK (("copied" IS NULL) = ("copied_at" IS NULL)),
    CONSTRAINT "tenant_sandbox_closed_check" CHECK (
      ("closed_by" IS NULL OR "closed_at" IS NOT NULL) AND ("sessions_ended_at" IS NULL OR "closed_at" IS NOT NULL)
    )
);
ALTER TABLE "tenant_sandbox" ADD CONSTRAINT "tenant_sandbox_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "tenant_sandbox" ADD CONSTRAINT "tenant_sandbox_closed_by_fkey" FOREIGN KEY ("closed_by") REFERENCES "platform_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Each fact is written once.
CREATE FUNCTION public.guard_tenant_sandbox_update() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (OLD.copied_at IS NOT NULL AND (NEW.copied_at IS DISTINCT FROM OLD.copied_at OR NEW.copied IS DISTINCT FROM OLD.copied))
     OR (OLD.closed_at IS NOT NULL AND (NEW.closed_at IS DISTINCT FROM OLD.closed_at OR NEW.closed_by IS DISTINCT FROM OLD.closed_by))
     OR (OLD.sessions_ended_at IS NOT NULL AND NEW.sessions_ended_at IS DISTINCT FROM OLD.sessions_ended_at) THEN
    RAISE EXCEPTION 'a sandbox''s facts are recorded once (spec 0051)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tenant_sandbox_guard_update BEFORE UPDATE ON public.tenant_sandbox
  FOR EACH ROW EXECUTE FUNCTION public.guard_tenant_sandbox_update();

-- Q20 (PR C reads them): who has signed in to a sandbox, as a count and two dates. Never who.
ALTER TABLE "tenant_onboarding" ADD COLUMN "people_signed_in" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "tenant_onboarding" ADD COLUMN "admin_signed_in_at" TIMESTAMPTZ(3);
ALTER TABLE "tenant_onboarding" ADD COLUMN "other_signed_in_at" TIMESTAMPTZ(3);

-- Q4: the sandbox's three steps, and a fixed code for an institution that closed meanwhile.
ALTER TABLE "provisioning_step" DROP CONSTRAINT "provisioning_step_step_check";
ALTER TABLE "provisioning_step" ADD CONSTRAINT "provisioning_step_step_check" CHECK ("step" IN ('place', 'key', 'seed', 'template', 'copy', 'people', 'records', 'host', 'products', 'invite', 'done'));
ALTER TABLE "provisioning_job" DROP CONSTRAINT "provisioning_job_error_check";
ALTER TABLE "provisioning_job" ADD CONSTRAINT "provisioning_job_error_check" CHECK (
  ("error_step" IS NULL AND "error_code" IS NULL)
  OR ("error_step" IN ('place', 'key', 'seed', 'template', 'copy', 'people', 'records', 'host', 'products', 'invite', 'done')
      AND "error_code" IN ('no_shard', 'shard_unavailable', 'key_unavailable', 'invite_unreadable', 'state_conflict', 'database', 'unexpected', 'institution_closed'))
);
ALTER TABLE "provisioning_step" DROP CONSTRAINT "provisioning_step_error_check";
ALTER TABLE "provisioning_step" ADD CONSTRAINT "provisioning_step_error_check" CHECK (
  "error_code" IS NULL
  OR "error_code" IN ('no_shard', 'shard_unavailable', 'key_unavailable', 'invite_unreadable', 'state_conflict', 'database', 'unexpected', 'institution_closed')
);

-- Q19: a purge one person ran because it's a sandbox says so, and the database holds that it is one.
ALTER TABLE "platform_tenant_purge" ADD COLUMN "sandbox" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "platform_tenant_purge" ADD CONSTRAINT "platform_tenant_purge_sandbox_check" CHECK (NOT "sandbox" OR "solo");
CREATE FUNCTION public.guard_platform_tenant_purge_kind() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.sandbox IS DISTINCT FROM OLD.sandbox THEN
      RAISE EXCEPTION 'a purge''s authority can''t change (spec 0051 Q19)' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.sandbox AND NOT EXISTS (SELECT 1 FROM public.tenant t WHERE t.id = NEW.tenant_id AND t.kind = 'SANDBOX'::public."TenantKind") THEN
    RAISE EXCEPTION 'purge_not_a_sandbox: one person may purge only a training sandbox (spec 0051 Q19)' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.tenant t WHERE t.sandbox_of = NEW.tenant_id AND t.status <> 'PURGED'::public."TenantStatus") THEN
    RAISE EXCEPTION 'purge_sandbox_remains: its training sandbox is purged first (spec 0051 Q19)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER platform_tenant_purge_guard_kind BEFORE INSERT OR UPDATE ON public.platform_tenant_purge
  FOR EACH ROW EXECUTE FUNCTION public.guard_platform_tenant_purge_kind();

-- Privileges. The console creates a sandbox (its kind with its row, never after) and closes it; the worker records what
-- it copied, closes one with its institution, and ends its sessions.
GRANT SELECT (kind, sandbox_of), INSERT (kind, sandbox_of) ON public.tenant TO univarse_console;
REVOKE ALL ON public.tenant_sandbox FROM univarse_app_platform;
GRANT SELECT ON public.tenant_sandbox TO univarse_console, univarse_app_platform;
GRANT INSERT (tenant_id) ON public.tenant_sandbox TO univarse_console;
GRANT UPDATE (closed_by, closed_at, updated_at) ON public.tenant_sandbox TO univarse_console;
GRANT UPDATE (copied, copied_at, closed_at, sessions_ended_at, updated_at) ON public.tenant_sandbox TO univarse_app_platform;
COMMIT;
