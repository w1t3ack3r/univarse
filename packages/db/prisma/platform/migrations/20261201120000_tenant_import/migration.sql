-- Spec 0043 Q16 (P2-S2 PR A): what the platform knows of an institution's imports, for the console's import monitor
-- (spec 0025 E21, P2-S8): the importer, the state, the dates and the counts. Never a row, a value or the file's name.
-- The worker mirrors them from the institution's own `import_job`; the console reads them. Expand only.

-- CreateTable
CREATE TABLE "platform_tenant_import" (
    -- The institution's own import id.
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "importer" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3),
    "rows" INTEGER,
    "to_create" INTEGER,
    "existing" INTEGER,
    "skipped" INTEGER,
    "errors" INTEGER,
    "created_count" INTEGER,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_tenant_import_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_tenant_import_state_check" CHECK ("state" IN ('READING', 'MAPPING', 'VALIDATING', 'PREVIEW_READY', 'COMMITTING', 'DONE', 'FAILED', 'CANCELLED', 'EXPIRED')),
    CONSTRAINT "platform_tenant_import_importer_check" CHECK ("importer" ~ '^[a-z][a-z0-9_]{1,30}(\.[a-z][a-z0-9_]{1,30})?$')
);

-- CreateIndex
CREATE INDEX "platform_tenant_import_tenant_id_created_at_idx" ON "platform_tenant_import"("tenant_id", "created_at");

-- AddForeignKey
ALTER TABLE "platform_tenant_import" ADD CONSTRAINT "platform_tenant_import_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A mirror names its institution and importer for good.
CREATE FUNCTION public.guard_platform_tenant_import_update() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.importer IS DISTINCT FROM OLD.importer
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'an import''s institution can''t change (spec 0043 Q16)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER platform_tenant_import_guard_update BEFORE UPDATE ON public.platform_tenant_import
  FOR EACH ROW EXECUTE FUNCTION public.guard_platform_tenant_import_update();

-- Privileges. The worker (the tenant side's platform role) writes the mirror; the console only reads it.
REVOKE ALL ON public.platform_tenant_import FROM univarse_app_platform;
GRANT SELECT, INSERT, UPDATE ON public.platform_tenant_import TO univarse_app_platform;
GRANT SELECT ON public.platform_tenant_import TO univarse_console;
