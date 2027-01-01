-- Spec 0051 Q22 (P2-S8 PR A): what the console's import monitor shows beside the counts: how many batches a commit is
-- in and how many are written, the fixed code an import failed with, and when the import itself last changed
-- (`updated_at` is when it was last copied). Still never a row, a value or the file's name. Expand only.

-- AlterTable
ALTER TABLE "platform_tenant_import" ADD COLUMN "batches" INTEGER,
ADD COLUMN "batches_done" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN "failure" TEXT;

-- The copies already held: an ended import last changed when it ended. An open one's true time isn't held here, so its
-- last copy stands in until the worker copies it again.
UPDATE "platform_tenant_import" SET "changed_at" = COALESCE("ended_at", "updated_at");

-- Only a failed import carries a code, and only an import's own fixed codes have this shape: not a sentence, not a path.
ALTER TABLE "platform_tenant_import" ADD CONSTRAINT "platform_tenant_import_failure_check" CHECK ("failure" IS NULL OR ("state" = 'FAILED' AND "failure" ~ '^import\.(file\.)?[a-z0-9_]{1,40}$'));
ALTER TABLE "platform_tenant_import" ADD CONSTRAINT "platform_tenant_import_batches_check" CHECK ("batches_done" >= 0);

-- The list, newest first; and what needs attention, read by the inbox every minute for each signed-in staff member.
CREATE INDEX "platform_tenant_import_created_at_id_idx" ON "platform_tenant_import"("created_at", "id");
CREATE INDEX "platform_tenant_import_state_changed_at_idx" ON "platform_tenant_import"("state", "changed_at");
