-- Spec 0043 Q-B2: a file that is the importer's own template filled in is checked straight after it's read, without a
-- mapping step, so an import may go from READING to VALIDATING. The guard is otherwise unchanged (expand only: the
-- previous release's code never makes this step, and still passes).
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
