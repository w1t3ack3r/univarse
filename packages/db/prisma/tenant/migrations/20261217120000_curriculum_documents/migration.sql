-- Spec 0048 PR D2a (B1, Q18, Q20): the documents on a stage's decision (a Faculty Board's minutes, a memo) and on a
-- regulator's decision. Each row links one scanned file to one decision, for ever: the table is append-only, a file is
-- linked once, and the files module keeps a linked file from being deleted. Expand only: a new table.

BEGIN;

CREATE TABLE "curriculum_document" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "decision_id" UUID,
    "regulator_decision_id" UUID,
    "file_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "curriculum_document_pkey" PRIMARY KEY ("id"),
    -- One parent: a stage's decision or a regulator's, never both, never neither.
    CONSTRAINT "curriculum_document_one_parent" CHECK (num_nonnulls("decision_id", "regulator_decision_id") = 1),
    CONSTRAINT "curriculum_document_position" CHECK ("position" BETWEEN 0 AND 4)
);

CREATE UNIQUE INDEX "curriculum_document_tenant_id_id_key" ON "curriculum_document"("tenant_id", "id");
CREATE UNIQUE INDEX "curriculum_document_tenant_id_file_id_key" ON "curriculum_document"("tenant_id", "file_id");
CREATE INDEX "curriculum_document_tenant_id_version_id_idx" ON "curriculum_document"("tenant_id", "version_id");
CREATE INDEX "curriculum_document_tenant_id_decision_id_idx" ON "curriculum_document"("tenant_id", "decision_id");
CREATE INDEX "curriculum_document_tenant_id_regulator_decision_id_idx" ON "curriculum_document"("tenant_id", "regulator_decision_id");

-- The parents, each within the institution (a null parent isn't checked: MATCH SIMPLE). A file is never removed from
-- under its link; the purge removes the links first.
ALTER TABLE "curriculum_document" ADD CONSTRAINT "curriculum_document_tenant_id_version_id_fkey" FOREIGN KEY ("tenant_id", "version_id") REFERENCES "curriculum_version"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE "curriculum_document" ADD CONSTRAINT "curriculum_document_tenant_id_decision_id_fkey" FOREIGN KEY ("tenant_id", "decision_id") REFERENCES "curriculum_decision"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE "curriculum_document" ADD CONSTRAINT "curriculum_document_tenant_id_regulator_decision_id_fkey" FOREIGN KEY ("tenant_id", "regulator_decision_id") REFERENCES "curriculum_regulator_decision"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE "curriculum_document" ADD CONSTRAINT "curriculum_document_tenant_id_file_id_fkey" FOREIGN KEY ("tenant_id", "file_id") REFERENCES "file_object"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- A document is its decision's version's: the parent's version is the row's.
CREATE FUNCTION univarse_curriculum_document_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_version UUID;
BEGIN
  IF NEW."decision_id" IS NOT NULL THEN
    SELECT s."version_id" INTO parent_version
    FROM "curriculum_decision" d JOIN "curriculum_submission" s ON s."tenant_id" = d."tenant_id" AND s."id" = d."submission_id"
    WHERE d."tenant_id" = NEW."tenant_id" AND d."id" = NEW."decision_id";
  ELSE
    SELECT r."version_id" INTO parent_version FROM "curriculum_regulator_decision" r
    WHERE r."tenant_id" = NEW."tenant_id" AND r."id" = NEW."regulator_decision_id";
  END IF;
  IF parent_version IS DISTINCT FROM NEW."version_id" THEN
    RAISE EXCEPTION 'a curriculum document belongs to its decision''s version' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "curriculum_document_made" AFTER INSERT ON "curriculum_document" FOR EACH ROW EXECUTE FUNCTION univarse_curriculum_document_guard();

-- Tenant isolation: forced RLS, as every tenant table (docs/07 §3).
SELECT univarse_enable_tenant_rls('curriculum_document'::regclass);

-- Append-only for the app (the purge runs as the tables' owner).
REVOKE UPDATE, DELETE, TRUNCATE ON curriculum_document FROM univarse_app;

COMMIT;
