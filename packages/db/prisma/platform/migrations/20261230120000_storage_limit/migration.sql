-- Spec 0050 Q7 (A9, A10, A13): an institution's storage limit is UniVarse's to set, not a setting of its own. Expand only:
-- the old setting's stored rows, in the tenant databases, are ignored from this release and deleted in the next.

-- AlterTable
ALTER TABLE "tenant" ADD COLUMN "storage_limit_bytes" BIGINT NOT NULL DEFAULT 1073741824;

-- 10,240 GB is the most the console sets (STORAGE_LIMIT_GB in @univarse/contracts).
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_storage_limit_bytes_check" CHECK ("storage_limit_bytes" BETWEEN 0 AND 10995116277760);

-- The console reads it and sets it.
GRANT SELECT (storage_limit_bytes), UPDATE (storage_limit_bytes) ON public.tenant TO univarse_console;

-- The institution side's role (its API, the worker, the seed) held UPDATE on the whole table, so nothing but code kept an
-- institution's own process from raising its plan. It now updates every column but the limit. A column added later isn't
-- updatable by it until a migration says so.
REVOKE UPDATE ON public.tenant FROM univarse_app_platform;
GRANT UPDATE (id, slug, legal_name, short_name, type, ownership, status, tier, shard_id, suspended_reason, offboarding_started_at,
  purged_at, purge_certificate_sha256, purge_after, template, release_ring, created_at, updated_at, version)
  ON public.tenant TO univarse_app_platform;

-- The same for products: it switches one on or off within the plan (spec 0003). Granting and revoking are the console's.
-- It keeps INSERT, which provisioning and the seed use; without DELETE it can't replace a row it can't change.
REVOKE UPDATE, DELETE ON public.tenant_product FROM univarse_app_platform;
GRANT UPDATE (enabled, updated_by, updated_at) ON public.tenant_product TO univarse_app_platform;
