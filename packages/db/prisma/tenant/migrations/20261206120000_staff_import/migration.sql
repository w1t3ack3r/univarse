-- Spec 0044 PR B (Q23–Q26): the staff importer on spec 0043's engine. Expand only: new nullable columns, their grants,
-- and the import guard taking one more step. The previous release's code never reads or writes any of it.
--
-- import_job:
--   batches, batches_done: a batched commit's plan (Q24): how many batches, and how many are written;
--   held: what holds the commit back (Q23): values not yet mapped, and name splits not yet confirmed (counts only);
--   value_summary: each distinct value of a mapped catalogue field, its rows and what it resolves to (the bridge's list);
--   tally: what a batched commit has created so far, by kind (Q26: staff, accounts, appointments), for its audit.
-- import_row:
--   batch, done_at: the batch a row's group is written in, and when it was (Q24's done mark, written with the batch);
--   proposal: what the person must confirm for this row (Q23: a name split UniVarse isn't sure of);
--   confirmed: what they confirmed. A row is confirmed when the two are equal, so a new mapping that changes the
--     proposal asks again.
ALTER TABLE "import_job"
  ADD COLUMN "batches" INTEGER,
  ADD COLUMN "batches_done" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "held" JSONB,
  ADD COLUMN "value_summary" JSONB,
  ADD COLUMN "tally" JSONB,
  ADD CONSTRAINT "import_job_batches_check" CHECK ("batches" IS NULL OR ("batches" >= 0 AND "batches_done" >= 0 AND "batches_done" <= "batches"));

ALTER TABLE "import_row"
  ADD COLUMN "batch" INTEGER,
  ADD COLUMN "done_at" TIMESTAMPTZ(3),
  ADD COLUMN "proposal" JSONB,
  ADD COLUMN "confirmed" JSONB;

CREATE INDEX "import_row_tenant_id_import_id_batch_idx" ON "import_row"("tenant_id", "import_id", "batch");

-- Q25: a batched commit may be cancelled while it runs; it stops before its next batch, the batches written staying.
CREATE OR REPLACE FUNCTION public.guard_import_job_update() RETURNS trigger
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
    OR (OLD.state = 'READING' AND NEW.state IN ('MAPPING', 'VALIDATING', 'FAILED', 'CANCELLED', 'EXPIRED'))
    OR (OLD.state = 'MAPPING' AND NEW.state IN ('VALIDATING', 'CANCELLED', 'EXPIRED'))
    OR (OLD.state = 'VALIDATING' AND NEW.state IN ('PREVIEW_READY', 'MAPPING', 'FAILED', 'CANCELLED', 'EXPIRED'))
    OR (OLD.state = 'PREVIEW_READY' AND NEW.state IN ('VALIDATING', 'COMMITTING', 'CANCELLED', 'EXPIRED'))
    OR (OLD.state = 'COMMITTING' AND NEW.state IN ('DONE', 'PREVIEW_READY', 'FAILED', 'CANCELLED'))
  ) OR (NEW.state = OLD.state AND OLD.state IN ('DONE', 'FAILED', 'CANCELLED', 'EXPIRED') AND (
       NEW.rows IS DISTINCT FROM OLD.rows OR NEW.to_create IS DISTINCT FROM OLD.to_create OR NEW.existing IS DISTINCT FROM OLD.existing
       OR NEW.skipped IS DISTINCT FROM OLD.skipped OR NEW.errors IS DISTINCT FROM OLD.errors OR NEW.created_count IS DISTINCT FROM OLD.created_count
       OR NEW.committed_at IS DISTINCT FROM OLD.committed_at OR NEW.committed_by IS DISTINCT FROM OLD.committed_by
       OR NEW.takes_effect IS DISTINCT FROM OLD.takes_effect OR NEW.ended_at IS DISTINCT FROM OLD.ended_at
       OR NEW.batches_done IS DISTINCT FROM OLD.batches_done)) THEN
    RAISE EXCEPTION 'an import''s steps only go forward (spec 0043)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- A row's done mark is written once, with its batch; its cells still never change.
CREATE FUNCTION public.guard_import_row_done() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.done_at IS NOT NULL AND (NEW.done_at IS DISTINCT FROM OLD.done_at OR NEW.batch IS DISTINCT FROM OLD.batch OR NEW.created_ids IS DISTINCT FROM OLD.created_ids) THEN
    RAISE EXCEPTION 'a row written by an import stays written (spec 0044 Q24)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER import_row_guard_done BEFORE UPDATE ON public.import_row
  FOR EACH ROW EXECUTE FUNCTION public.guard_import_row_done();

GRANT UPDATE ("batches", "batches_done", "held", "value_summary", "tally") ON import_job TO univarse_app;
GRANT UPDATE ("batch", "done_at", "proposal", "confirmed") ON import_row TO univarse_app;
