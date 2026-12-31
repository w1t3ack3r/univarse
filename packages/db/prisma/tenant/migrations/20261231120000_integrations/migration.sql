-- Spec 0050 (P2-S7 PR B): an institution's payment connections and how its messages are signed, Core's. A connection's
-- secrets are rows of their own, encrypted under the institution's key (Q11). The database holds what it can itself: only
-- test mode until a provider's adapter ships (Q10), a secret only as ciphertext, a reply address in use only once it was
-- confirmed (Q16), and no line break in anything an email header could carry.
-- Expand only: new tables and types, nothing existing changed. The seeded roles gain settings.integration.manage (the
-- IT Admin) and settings.branding.manage (the IT Admin and the Registrar).
-- Wrapped in one transaction (spec 0039 Q-A3): Prisma doesn't roll a failed PostgreSQL migration back by itself.
BEGIN;
-- CreateEnum
CREATE TYPE "IntegrationMode" AS ENUM ('TEST', 'LIVE');

-- CreateEnum
CREATE TYPE "SmsSenderStatus" AS ENUM ('REQUESTED');

-- CreateEnum
CREATE TYPE "EmailNameStyle" AS ENUM ('SHORT', 'LEGAL');

-- CreateTable
CREATE TABLE "integration_connection" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "mode" "IntegrationMode" NOT NULL DEFAULT 'TEST',
    "public_values" JSONB NOT NULL,
    "removed_at" TIMESTAMPTZ(3),
    "updated_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "integration_connection_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "integration_connection_provider_check" CHECK ("provider" ~ '^[a-z][a-z0-9_]{1,30}$'),
    -- Q10, B2: Phase 3 lifts this with the first adapter.
    CONSTRAINT "integration_connection_test_only_check" CHECK ("mode" = 'TEST'),
    CONSTRAINT "integration_connection_public_values_check" CHECK (jsonb_typeof("public_values") = 'object'),
    -- B1: a removed connection holds nothing.
    CONSTRAINT "integration_connection_removed_check" CHECK ("removed_at" IS NULL OR "public_values" = '{}'::jsonb)
);

-- CreateTable
CREATE TABLE "integration_secret" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "field" TEXT NOT NULL,
    "value_enc" TEXT NOT NULL,
    "set_by_id" UUID NOT NULL,
    "set_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "integration_secret_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "integration_secret_field_check" CHECK ("field" ~ '^[a-z][A-Za-z0-9]{1,39}$'),
    -- B2: only ever ciphertext under the institution's key.
    CONSTRAINT "integration_secret_encrypted_check" CHECK ("value_enc" ~ '^v2:[1-9][0-9]{0,8}:[^:]+:[^:]+:[^:]+$')
);

-- CreateTable
CREATE TABLE "messaging_identity" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "sender_id" TEXT,
    "sender_status" "SmsSenderStatus",
    "sender_requested_at" TIMESTAMPTZ(3),
    "email_name" "EmailNameStyle",
    "reply_to" TEXT,
    "reply_to_confirmed_at" TIMESTAMPTZ(3),
    "pending_reply_to" TEXT,
    "pending_code_hash" BYTEA,
    "pending_expires_at" TIMESTAMPTZ(3),
    "pending_attempts" INTEGER NOT NULL DEFAULT 0,
    "updated_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "messaging_identity_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "messaging_identity_sender_check" CHECK (
      ("sender_id" IS NULL) = ("sender_status" IS NULL) AND ("sender_id" IS NULL) = ("sender_requested_at" IS NULL)
      AND ("sender_id" IS NULL OR ("sender_id" ~ '^[A-Za-z0-9]{3,11}$' AND "sender_id" ~ '[A-Za-z]'))
    ),
    -- Q16: in use means confirmed.
    CONSTRAINT "messaging_identity_reply_to_check" CHECK (("reply_to" IS NULL) = ("reply_to_confirmed_at" IS NULL) AND ("reply_to" IS NULL OR "reply_to" !~ '[[:cntrl:][:space:]]')),
    CONSTRAINT "messaging_identity_pending_check" CHECK (
      ("pending_reply_to" IS NULL) = ("pending_code_hash" IS NULL) AND ("pending_reply_to" IS NULL) = ("pending_expires_at" IS NULL)
      AND ("pending_reply_to" IS NULL OR "pending_reply_to" !~ '[[:cntrl:][:space:]]') AND "pending_attempts" >= 0
    )
);

-- CreateIndex
CREATE UNIQUE INDEX "integration_connection_tenant_id_id_key" ON "integration_connection"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "integration_connection_tenant_id_provider_mode_key" ON "integration_connection"("tenant_id", "provider", "mode");

-- CreateIndex
CREATE UNIQUE INDEX "integration_secret_tenant_id_id_key" ON "integration_secret"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "integration_secret_tenant_id_connection_id_field_key" ON "integration_secret"("tenant_id", "connection_id", "field");

-- CreateIndex
CREATE UNIQUE INDEX "messaging_identity_tenant_id_id_key" ON "messaging_identity"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "messaging_identity_tenant_id_key" ON "messaging_identity"("tenant_id");

-- AddForeignKey
ALTER TABLE "integration_secret" ADD CONSTRAINT "integration_secret_tenant_id_connection_id_fkey" FOREIGN KEY ("tenant_id", "connection_id") REFERENCES "integration_connection"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Tenant isolation: forced RLS, as every tenant table (docs/07 §3).
SELECT univarse_enable_tenant_rls(t::regclass) FROM unnest(ARRAY['integration_connection', 'integration_secret', 'messaging_identity']) AS t;

-- What the app may do. A connection and the identity are never deleted (B1); a secret is, when its connection is removed,
-- and otherwise only its value changes: it can't be moved to another connection or field.
REVOKE UPDATE, DELETE, TRUNCATE ON integration_connection, messaging_identity FROM univarse_app;
REVOKE UPDATE, TRUNCATE ON integration_secret FROM univarse_app;
GRANT UPDATE ("public_values", "removed_at", "updated_by_id", "updated_at", "version") ON integration_connection TO univarse_app;
GRANT UPDATE ("value_enc", "set_by_id", "set_at") ON integration_secret TO univarse_app;
GRANT UPDATE ("sender_id", "sender_status", "sender_requested_at", "email_name", "reply_to", "reply_to_confirmed_at", "pending_reply_to", "pending_code_hash",
  "pending_expires_at", "pending_attempts", "updated_by_id", "updated_at", "version") ON messaging_identity TO univarse_app;

-- Q14, Q23: the new permissions for institutions already live (packages/contracts' SYSTEM_ROLE_PERMISSIONS says the
-- same). FORCE RLS binds the owner too, so it's lifted for this statement and restored in the same transaction.
ALTER TABLE "role" NO FORCE ROW LEVEL SECURITY;
UPDATE "role" r
SET "permissions" = r."permissions" || ARRAY(SELECT p FROM unnest(g.add) AS p WHERE NOT (p = ANY (r."permissions"))), "updated_at" = CURRENT_TIMESTAMP
FROM (VALUES
  ('INSTITUTION_ADMIN', ARRAY['settings.integration.manage', 'settings.branding.manage']::text[]),
  ('REGISTRAR', ARRAY['settings.branding.manage']::text[])
) AS g("key", "add")
WHERE r."key" = g."key" AND r."is_system" AND NOT (g."add" <@ r."permissions");
ALTER TABLE "role" FORCE ROW LEVEL SECURITY;

COMMIT;
