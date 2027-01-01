-- Spec 0051 A2 (P2-S8 PR A): the import's own version, so the copy can tell an import that moved from one the worker only
-- picked up again (both touch the import's `updated_at`). Null until the worker next copies it. Expand only.

-- AlterTable
ALTER TABLE "platform_tenant_import" ADD COLUMN "version" INTEGER;
