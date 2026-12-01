-- Spec 0043 (P2-S2 PR A): the import framework. An import (`import_job`), the rows read from its file (`import_row`,
-- deleted with the retention, Q14), and the institution's saved mappings (`import_mapping`, Q6). Expand only.

-- CreateEnum
CREATE TYPE "ImportState" AS ENUM ('READING', 'MAPPING', 'VALIDATING', 'PREVIEW_READY', 'COMMITTING', 'DONE', 'FAILED', 'CANCELLED', 'EXPIRED');
CREATE TYPE "ImportRowOutcome" AS ENUM ('CREATE', 'EXISTS', 'SKIPPED', 'ERROR');

-- CreateTable
CREATE TABLE "import_job" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    -- The importer's key (`org.units`); its module defines it (Q17).
    "importer" TEXT NOT NULL,
    "file_id" UUID NOT NULL,
    -- Q9: the same file imported before shows a notice.
    "file_sha256" BYTEA NOT NULL,
    "state" "ImportState" NOT NULL DEFAULT 'READING',
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- What the reader found: each sheet's name, whether it's hidden, its rows and formulas saved without a value.
    "sheets" JSONB,
    -- The person's mapping (Q6): sheet, header row, columns, clean-ups, value maps, layout.
    "mapping" JSONB,
    -- The preview's counts (Q16 mirrors them).
    "rows" INTEGER,
    "to_create" INTEGER,
    "existing" INTEGER,
    "skipped" INTEGER,
    "errors" INTEGER,
    -- Q10: the commit's choices, and what it wrote.
    "takes_effect" DATE,
    "skip_errors" BOOLEAN,
    "commit_key" UUID,
    "committed_by" UUID,
    "committed_at" TIMESTAMPTZ(3),
    "created_count" INTEGER,
    -- A code, never a message (it may hold data, Q15).
    "failure" TEXT,
    -- Q12: why the last commit went back to the preview (a code), until the next one.
    "commit_problem" TEXT,
    -- The worker's lease (Q11), as the file scan's.
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lease_until" TIMESTAMPTZ(3),
    "lease_token" UUID,
    -- Q14: an unfinished import expires; a finished one keeps its record, and its rows and file go after the retention.
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3),
    "purge_after" TIMESTAMPTZ(3),
    "rows_purged_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "import_job_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "import_job_importer_check" CHECK ("importer" ~ '^[a-z][a-z0-9_]{1,30}(\.[a-z][a-z0-9_]{1,30})?$'),
    CONSTRAINT "import_job_counts_check" CHECK (
      COALESCE("rows", 0) >= 0 AND COALESCE("to_create", 0) >= 0 AND COALESCE("existing", 0) >= 0
      AND COALESCE("skipped", 0) >= 0 AND COALESCE("errors", 0) >= 0 AND COALESCE("created_count", 0) >= 0 AND "attempts" >= 0
    ),
    CONSTRAINT "import_job_failure_check" CHECK (("state" = 'FAILED') = ("failure" IS NOT NULL)),
    CONSTRAINT "import_job_failure_code_check" CHECK ("failure" IS NULL OR "failure" ~ '^[a-z][a-z0-9_.]{2,80}$'),
    CONSTRAINT "import_job_commit_problem_check" CHECK ("commit_problem" IS NULL OR "commit_problem" ~ '^[a-z][a-z0-9_.]{2,80}$'),
    CONSTRAINT "import_job_ended_check" CHECK (("state" IN ('DONE', 'FAILED', 'CANCELLED', 'EXPIRED')) = ("ended_at" IS NOT NULL)),
    CONSTRAINT "import_job_done_check" CHECK ("state" <> 'DONE' OR ("committed_at" IS NOT NULL AND "committed_by" IS NOT NULL AND "created_count" IS NOT NULL AND "takes_effect" IS NOT NULL))
);

CREATE TABLE "import_row" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "import_id" UUID NOT NULL,
    -- The sheet's place in the file (0-based) and the row's own number in it (1-based, as the person sees it).
    "sheet" INTEGER NOT NULL,
    "n" INTEGER NOT NULL,
    -- Every cell as the text it shows. The institution's data: never logged (Q15).
    "cells" JSONB NOT NULL,
    -- Set by the check (Q5: every row has one).
    "outcome" "ImportRowOutcome",
    -- The row's errors and warnings: codes, with the detail the person needs.
    "notes" JSONB,
    -- The row's own unit (or record) as it would be written, for the preview.
    "preview" JSONB,
    -- What the commit created for this row (Q11's resume marker for a batched importer).
    "created_ids" UUID[],

    CONSTRAINT "import_row_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "import_row_place_check" CHECK ("sheet" >= 0 AND "n" >= 1)
);

CREATE TABLE "import_mapping" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "importer" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    -- Q6: the header row it applies to, as a signature (packages/domain `headerSignature`).
    "signature" TEXT NOT NULL,
    "mapping" JSONB NOT NULL,
    "saved_by" UUID NOT NULL,
    "saved_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "import_mapping_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "import_mapping_name_check" CHECK (char_length("name") BETWEEN 1 AND 80)
);

-- CreateIndex
CREATE UNIQUE INDEX "import_job_tenant_id_id_key" ON "import_job"("tenant_id", "id");
CREATE INDEX "import_job_tenant_id_created_by_created_at_idx" ON "import_job"("tenant_id", "created_by", "created_at");
CREATE INDEX "import_job_tenant_id_importer_created_at_idx" ON "import_job"("tenant_id", "importer", "created_at");
CREATE INDEX "import_job_tenant_id_file_sha256_idx" ON "import_job"("tenant_id", "file_sha256");
-- Q11: one commit per importer per institution at a time, whatever races the request.
CREATE UNIQUE INDEX "import_job_one_commit_key" ON "import_job"("tenant_id", "importer") WHERE "state" = 'COMMITTING';
-- Q10: a commit's Idempotency-Key answers its replay.
CREATE UNIQUE INDEX "import_job_tenant_id_commit_key_key" ON "import_job"("tenant_id", "commit_key");
CREATE UNIQUE INDEX "import_row_tenant_id_id_key" ON "import_row"("tenant_id", "id");
CREATE UNIQUE INDEX "import_row_tenant_id_import_id_sheet_n_key" ON "import_row"("tenant_id", "import_id", "sheet", "n");
CREATE INDEX "import_row_tenant_id_import_id_outcome_idx" ON "import_row"("tenant_id", "import_id", "outcome");
CREATE UNIQUE INDEX "import_mapping_tenant_id_id_key" ON "import_mapping"("tenant_id", "id");
CREATE UNIQUE INDEX "import_mapping_tenant_id_importer_signature_key" ON "import_mapping"("tenant_id", "importer", "signature");

-- AddForeignKey: an import's rows go with it; a file in use by an import stays (the retention removes both together).
ALTER TABLE "import_row" ADD CONSTRAINT "import_row_import_fkey" FOREIGN KEY ("tenant_id", "import_id") REFERENCES "import_job"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE "import_job" ADD CONSTRAINT "import_job_file_fkey" FOREIGN KEY ("tenant_id", "file_id") REFERENCES "file_object"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Tenant isolation: forced RLS, as every tenant table (docs/07 §3).
SELECT univarse_enable_tenant_rls('import_job'::regclass);
SELECT univarse_enable_tenant_rls('import_row'::regclass);
SELECT univarse_enable_tenant_rls('import_mapping'::regclass);

-- An import's steps only go forward, except a commit that finds the data changed goes back to its preview (Q12), and a
-- preview may be checked again with a new mapping. Who made it, from which file, for which importer, never changes.
CREATE FUNCTION public.guard_import_job_update() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id OR NEW.importer IS DISTINCT FROM OLD.importer
     OR NEW.file_id IS DISTINCT FROM OLD.file_id OR NEW.file_sha256 IS DISTINCT FROM OLD.file_sha256
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'an import''s origin can''t change (spec 0043)' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT (
    NEW.state = OLD.state
    OR (OLD.state = 'READING' AND NEW.state IN ('MAPPING', 'FAILED', 'CANCELLED', 'EXPIRED'))
    OR (OLD.state = 'MAPPING' AND NEW.state IN ('VALIDATING', 'CANCELLED', 'EXPIRED'))
    OR (OLD.state = 'VALIDATING' AND NEW.state IN ('PREVIEW_READY', 'MAPPING', 'FAILED', 'CANCELLED', 'EXPIRED'))
    OR (OLD.state = 'PREVIEW_READY' AND NEW.state IN ('VALIDATING', 'COMMITTING', 'CANCELLED', 'EXPIRED'))
    OR (OLD.state = 'COMMITTING' AND NEW.state IN ('DONE', 'PREVIEW_READY', 'FAILED'))
  ) OR (NEW.state = OLD.state AND OLD.state IN ('DONE', 'FAILED', 'CANCELLED', 'EXPIRED') AND (
       NEW.rows IS DISTINCT FROM OLD.rows OR NEW.to_create IS DISTINCT FROM OLD.to_create OR NEW.existing IS DISTINCT FROM OLD.existing
       OR NEW.skipped IS DISTINCT FROM OLD.skipped OR NEW.errors IS DISTINCT FROM OLD.errors OR NEW.created_count IS DISTINCT FROM OLD.created_count
       OR NEW.committed_at IS DISTINCT FROM OLD.committed_at OR NEW.committed_by IS DISTINCT FROM OLD.committed_by
       OR NEW.takes_effect IS DISTINCT FROM OLD.takes_effect OR NEW.ended_at IS DISTINCT FROM OLD.ended_at)) THEN
    RAISE EXCEPTION 'an import''s steps only go forward (spec 0043)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER import_job_guard_update BEFORE UPDATE ON public.import_job
  FOR EACH ROW EXECUTE FUNCTION public.guard_import_job_update();

-- Privileges. An import's record is kept (Q14): never deleted by the app (a purge removes the institution). Its rows
-- are deleted with the retention; its cells never change once read. Mappings are the institution's to keep or drop.
REVOKE UPDATE, DELETE, TRUNCATE ON import_job FROM univarse_app;
GRANT UPDATE ("state", "sheets", "mapping", "rows", "to_create", "existing", "skipped", "errors", "takes_effect", "skip_errors", "commit_key",
  "committed_by", "committed_at", "created_count", "failure", "commit_problem", "attempts", "lease_until", "lease_token", "expires_at", "ended_at", "purge_after",
  "rows_purged_at", "updated_at", "version") ON import_job TO univarse_app;
REVOKE UPDATE, TRUNCATE ON import_row FROM univarse_app;
GRANT UPDATE ("outcome", "notes", "preview", "created_ids") ON import_row TO univarse_app;
REVOKE TRUNCATE ON import_mapping FROM univarse_app;
