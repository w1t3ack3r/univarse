-- Spec 0044 (P2-S3 PR A): staff. The catalogues, offices and governance bodies (projected from each institution's
-- profile snapshot, in five all-or-nothing groups), staff profiles and their dated units and field history, account
-- holds, held email changes, appointments and their changes, memberships; `role` learns where each role may be granted
-- (Q14, Q16), and `role_assignment` becomes immutable but for a write-once revocation (Q13). Expand only: new tables and
-- new columns with defaults, no new value in an existing enum column, nothing dropped.
-- Wrapped in one transaction (spec 0039 Q-A3): Prisma doesn't roll a failed PostgreSQL migration back by itself.
BEGIN;

-- CreateEnum
CREATE TYPE "StaffStatusClass" AS ENUM ('IN_SERVICE', 'AWAY', 'SUSPENDED', 'SEPARATED');

-- CreateEnum
CREATE TYPE "AccountHoldReason" AS ENUM ('EMPLOYMENT_SUSPENDED', 'EMPLOYMENT_SEPARATED', 'ADMINISTRATIVE');

-- CreateEnum
CREATE TYPE "StaffEmailChangeState" AS ENUM ('HELD', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "OfficeScope" AS ENUM ('INSTITUTION', 'UNIT');

-- CreateEnum
CREATE TYPE "AppointmentChangeKind" AS ENUM ('MADE', 'ENDED', 'EXTENDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "GovernanceBodyKind" AS ENUM ('ACADEMIC', 'ADMINISTRATIVE', 'ASSEMBLY');

-- CreateEnum
CREATE TYPE "GovernancePosition" AS ENUM ('CHAIR', 'SECRETARY', 'MEMBER');

-- AlterTable
ALTER TABLE "role" ADD COLUMN     "direct_grant" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "grantable_at" "ScopeType"[] DEFAULT ARRAY['INSTITUTION']::"ScopeType"[],
ADD COLUMN     "grantable_unit_kinds" "UnitTypeKind"[] DEFAULT ARRAY[]::"UnitTypeKind"[];

-- AlterTable
ALTER TABLE "role_assignment" ADD COLUMN     "appointment_id" UUID,
ADD COLUMN     "revoke_reason" TEXT,
ADD COLUMN     "revoked_by_id" UUID,
ADD COLUMN     "revoked_effective_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "staff_category" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "staff_category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_cadre" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "staff_cadre_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_rank" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "cadre_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "other_titles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "position" INTEGER NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "staff_rank_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_grade" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "staff_grade_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employment_type" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "employment_type_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employment_status" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status_class" "StaffStatusClass" NOT NULL,
    "is_final" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "employment_status_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_profile" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "staff_number" TEXT NOT NULL,
    "title" TEXT,
    "surname" TEXT NOT NULL,
    "first_name" TEXT NOT NULL,
    "other_names" TEXT,
    "category_id" UUID,
    "cadre_id" UUID,
    "rank_id" UUID,
    "grade_id" UUID,
    "employment_type_id" UUID,
    "status_id" UUID NOT NULL,
    "primary_unit_id" UUID,
    "last_invited_at" TIMESTAMPTZ(3),
    "creation_key" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "staff_profile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_unit" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "staff_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "is_primary" BOOLEAN NOT NULL,
    "starts_on" DATE NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "added_by_id" UUID,
    "reason" TEXT,
    "ends_on" DATE,
    "ended_recorded_at" TIMESTAMPTZ(3),
    "ended_by_id" UUID,
    "end_reason" TEXT,

    CONSTRAINT "staff_unit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_number" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "staff_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_number_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_change" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "staff_id" UUID NOT NULL,
    "field" TEXT NOT NULL,
    "before" TEXT,
    "after" TEXT,
    "effective_on" DATE NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_id" UUID,
    "reason" TEXT,

    CONSTRAINT "staff_change_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account_hold" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "reason" "AccountHoldReason" NOT NULL,
    "effective_on" DATE,
    "placed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "placed_by_id" UUID,
    "restore_to" "UserStatus" NOT NULL,
    "lifted_at" TIMESTAMPTZ(3),
    "lifted_by_id" UUID,
    "lift_reason" TEXT,

    CONSTRAINT "account_hold_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_email_change" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "staff_id" UUID NOT NULL,
    "new_email" TEXT NOT NULL,
    "state" "StaffEmailChangeState" NOT NULL DEFAULT 'HELD',
    "requested_by_id" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "staff_email_change_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "office" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "scope" "OfficeScope" NOT NULL,
    "single_holder" BOOLEAN NOT NULL,
    "role_id" UUID,
    "sort_order" INTEGER NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "office_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "office_unit_type" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "office_id" UUID NOT NULL,
    "unit_type_id" UUID NOT NULL,

    CONSTRAINT "office_unit_type_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointment" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "office_id" UUID NOT NULL,
    "staff_id" UUID NOT NULL,
    "unit_id" UUID,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE,
    "ended_at" TIMESTAMPTZ(3),
    "acting" BOOLEAN NOT NULL DEFAULT false,
    "covers_appointment_id" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "reason" TEXT NOT NULL,
    "appointed_by_id" UUID,
    "creation_key" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "appointment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointment_change" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "appointment_id" UUID NOT NULL,
    "kind" "AppointmentChangeKind" NOT NULL,
    "ends_on" DATE,
    "ended_at" TIMESTAMPTZ(3),
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_id" UUID,
    "reason" TEXT NOT NULL,

    CONSTRAINT "appointment_change_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "governance_body" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "GovernanceBodyKind" NOT NULL,
    "function" TEXT,
    "scope" "OfficeScope" NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "creation_key" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "governance_body_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "governance_membership" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "body_id" UUID NOT NULL,
    "staff_id" UUID NOT NULL,
    "unit_id" UUID,
    "position" "GovernancePosition" NOT NULL,
    "ex_officio" BOOLEAN NOT NULL DEFAULT false,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE,
    "reason" TEXT,
    "added_by_id" UUID,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_by_id" UUID,
    "ended_at" TIMESTAMPTZ(3),
    "end_reason" TEXT,
    "creation_key" UUID,

    CONSTRAINT "governance_membership_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "staff_category_tenant_id_id_key" ON "staff_category"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_category_tenant_id_key_key" ON "staff_category"("tenant_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "staff_cadre_tenant_id_id_key" ON "staff_cadre"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_cadre_tenant_id_key_key" ON "staff_cadre"("tenant_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "staff_cadre_tenant_id_id_category_id_key" ON "staff_cadre"("tenant_id", "id", "category_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_rank_tenant_id_id_key" ON "staff_rank"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_rank_tenant_id_cadre_id_key_key" ON "staff_rank"("tenant_id", "cadre_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "staff_rank_tenant_id_id_cadre_id_key" ON "staff_rank"("tenant_id", "id", "cadre_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_grade_tenant_id_id_key" ON "staff_grade"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_grade_tenant_id_key_key" ON "staff_grade"("tenant_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "employment_type_tenant_id_id_key" ON "employment_type"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "employment_type_tenant_id_key_key" ON "employment_type"("tenant_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "employment_status_tenant_id_id_key" ON "employment_status"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "employment_status_tenant_id_key_key" ON "employment_status"("tenant_id", "key");

-- CreateIndex
CREATE INDEX "staff_profile_tenant_id_surname_idx" ON "staff_profile"("tenant_id", "surname");

-- CreateIndex
CREATE INDEX "staff_profile_tenant_id_primary_unit_id_idx" ON "staff_profile"("tenant_id", "primary_unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_profile_tenant_id_id_key" ON "staff_profile"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_profile_tenant_id_user_id_key" ON "staff_profile"("tenant_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_profile_tenant_id_staff_number_key" ON "staff_profile"("tenant_id", "staff_number");

-- CreateIndex
CREATE UNIQUE INDEX "staff_profile_tenant_id_creation_key_key" ON "staff_profile"("tenant_id", "creation_key");

-- CreateIndex
CREATE INDEX "staff_unit_tenant_id_staff_id_idx" ON "staff_unit"("tenant_id", "staff_id");

-- CreateIndex
CREATE INDEX "staff_unit_tenant_id_unit_id_idx" ON "staff_unit"("tenant_id", "unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_unit_tenant_id_id_key" ON "staff_unit"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "staff_number_tenant_id_staff_id_idx" ON "staff_number"("tenant_id", "staff_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_number_tenant_id_id_key" ON "staff_number"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_number_tenant_id_number_key" ON "staff_number"("tenant_id", "number");

-- CreateIndex
CREATE INDEX "staff_change_tenant_id_staff_id_field_effective_on_seq_idx" ON "staff_change"("tenant_id", "staff_id", "field", "effective_on", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "staff_change_tenant_id_id_key" ON "staff_change"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "account_hold_tenant_id_user_id_idx" ON "account_hold"("tenant_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "account_hold_tenant_id_id_key" ON "account_hold"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "staff_email_change_tenant_id_staff_id_idx" ON "staff_email_change"("tenant_id", "staff_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_email_change_tenant_id_id_key" ON "staff_email_change"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "office_tenant_id_id_key" ON "office"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "office_tenant_id_key_key" ON "office"("tenant_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "office_unit_type_tenant_id_id_key" ON "office_unit_type"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "office_unit_type_tenant_id_office_id_unit_type_id_key" ON "office_unit_type"("tenant_id", "office_id", "unit_type_id");

-- CreateIndex
CREATE INDEX "appointment_tenant_id_office_id_unit_id_idx" ON "appointment"("tenant_id", "office_id", "unit_id");

-- CreateIndex
CREATE INDEX "appointment_tenant_id_staff_id_idx" ON "appointment"("tenant_id", "staff_id");

-- CreateIndex
CREATE UNIQUE INDEX "appointment_tenant_id_id_key" ON "appointment"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "appointment_tenant_id_creation_key_key" ON "appointment"("tenant_id", "creation_key");

-- CreateIndex
CREATE INDEX "appointment_change_tenant_id_appointment_id_seq_idx" ON "appointment_change"("tenant_id", "appointment_id", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "appointment_change_tenant_id_id_key" ON "appointment_change"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "governance_body_tenant_id_id_key" ON "governance_body"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "governance_body_tenant_id_key_key" ON "governance_body"("tenant_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "governance_body_tenant_id_creation_key_key" ON "governance_body"("tenant_id", "creation_key");

-- CreateIndex
CREATE INDEX "governance_membership_tenant_id_body_id_idx" ON "governance_membership"("tenant_id", "body_id");

-- CreateIndex
CREATE INDEX "governance_membership_tenant_id_staff_id_idx" ON "governance_membership"("tenant_id", "staff_id");

-- CreateIndex
CREATE UNIQUE INDEX "governance_membership_tenant_id_id_key" ON "governance_membership"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "governance_membership_tenant_id_creation_key_key" ON "governance_membership"("tenant_id", "creation_key");

-- CreateIndex
CREATE INDEX "role_assignment_tenant_id_appointment_id_idx" ON "role_assignment"("tenant_id", "appointment_id");

-- AddForeignKey
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_tenant_id_appointment_id_fkey" FOREIGN KEY ("tenant_id", "appointment_id") REFERENCES "appointment"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_cadre" ADD CONSTRAINT "staff_cadre_tenant_id_category_id_fkey" FOREIGN KEY ("tenant_id", "category_id") REFERENCES "staff_category"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_rank" ADD CONSTRAINT "staff_rank_tenant_id_cadre_id_fkey" FOREIGN KEY ("tenant_id", "cadre_id") REFERENCES "staff_cadre"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_profile" ADD CONSTRAINT "staff_profile_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "user_account"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_profile" ADD CONSTRAINT "staff_profile_tenant_id_category_id_fkey" FOREIGN KEY ("tenant_id", "category_id") REFERENCES "staff_category"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_profile" ADD CONSTRAINT "staff_profile_tenant_id_cadre_id_fkey" FOREIGN KEY ("tenant_id", "cadre_id") REFERENCES "staff_cadre"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_profile" ADD CONSTRAINT "staff_profile_tenant_id_rank_id_fkey" FOREIGN KEY ("tenant_id", "rank_id") REFERENCES "staff_rank"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_profile" ADD CONSTRAINT "staff_profile_tenant_id_grade_id_fkey" FOREIGN KEY ("tenant_id", "grade_id") REFERENCES "staff_grade"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_profile" ADD CONSTRAINT "staff_profile_tenant_id_employment_type_id_fkey" FOREIGN KEY ("tenant_id", "employment_type_id") REFERENCES "employment_type"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_profile" ADD CONSTRAINT "staff_profile_tenant_id_status_id_fkey" FOREIGN KEY ("tenant_id", "status_id") REFERENCES "employment_status"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_profile" ADD CONSTRAINT "staff_profile_tenant_id_primary_unit_id_fkey" FOREIGN KEY ("tenant_id", "primary_unit_id") REFERENCES "org_unit"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_unit" ADD CONSTRAINT "staff_unit_tenant_id_staff_id_fkey" FOREIGN KEY ("tenant_id", "staff_id") REFERENCES "staff_profile"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_unit" ADD CONSTRAINT "staff_unit_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "org_unit"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_number" ADD CONSTRAINT "staff_number_tenant_id_staff_id_fkey" FOREIGN KEY ("tenant_id", "staff_id") REFERENCES "staff_profile"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_change" ADD CONSTRAINT "staff_change_tenant_id_staff_id_fkey" FOREIGN KEY ("tenant_id", "staff_id") REFERENCES "staff_profile"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "account_hold" ADD CONSTRAINT "account_hold_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "user_account"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_email_change" ADD CONSTRAINT "staff_email_change_tenant_id_staff_id_fkey" FOREIGN KEY ("tenant_id", "staff_id") REFERENCES "staff_profile"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "office" ADD CONSTRAINT "office_tenant_id_role_id_fkey" FOREIGN KEY ("tenant_id", "role_id") REFERENCES "role"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "office_unit_type" ADD CONSTRAINT "office_unit_type_tenant_id_office_id_fkey" FOREIGN KEY ("tenant_id", "office_id") REFERENCES "office"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "office_unit_type" ADD CONSTRAINT "office_unit_type_tenant_id_unit_type_id_fkey" FOREIGN KEY ("tenant_id", "unit_type_id") REFERENCES "org_unit_type"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_tenant_id_office_id_fkey" FOREIGN KEY ("tenant_id", "office_id") REFERENCES "office"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_tenant_id_staff_id_fkey" FOREIGN KEY ("tenant_id", "staff_id") REFERENCES "staff_profile"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "org_unit"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_tenant_id_covers_appointment_id_fkey" FOREIGN KEY ("tenant_id", "covers_appointment_id") REFERENCES "appointment"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "appointment_change" ADD CONSTRAINT "appointment_change_tenant_id_appointment_id_fkey" FOREIGN KEY ("tenant_id", "appointment_id") REFERENCES "appointment"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "governance_membership" ADD CONSTRAINT "governance_membership_tenant_id_body_id_fkey" FOREIGN KEY ("tenant_id", "body_id") REFERENCES "governance_body"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "governance_membership" ADD CONSTRAINT "governance_membership_tenant_id_staff_id_fkey" FOREIGN KEY ("tenant_id", "staff_id") REFERENCES "staff_profile"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "governance_membership" ADD CONSTRAINT "governance_membership_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "org_unit"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ─── Shapes the database holds itself.
ALTER TABLE "staff_category" ADD CONSTRAINT "staff_category_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,39}$'),
  ADD CONSTRAINT "staff_category_name_check" CHECK ("name" = btrim("name") AND char_length("name") BETWEEN 1 AND 80);
ALTER TABLE "staff_cadre" ADD CONSTRAINT "staff_cadre_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,39}$'),
  ADD CONSTRAINT "staff_cadre_name_check" CHECK ("name" = btrim("name") AND char_length("name") BETWEEN 1 AND 80);
ALTER TABLE "staff_rank" ADD CONSTRAINT "staff_rank_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,39}$'),
  ADD CONSTRAINT "staff_rank_name_check" CHECK ("name" = btrim("name") AND char_length("name") BETWEEN 1 AND 80);
ALTER TABLE "staff_grade" ADD CONSTRAINT "staff_grade_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,39}$'),
  ADD CONSTRAINT "staff_grade_name_check" CHECK ("name" = btrim("name") AND char_length("name") BETWEEN 1 AND 80);
ALTER TABLE "employment_type" ADD CONSTRAINT "employment_type_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,39}$'),
  ADD CONSTRAINT "employment_type_name_check" CHECK ("name" = btrim("name") AND char_length("name") BETWEEN 1 AND 80);
ALTER TABLE "employment_status" ADD CONSTRAINT "employment_status_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,39}$'),
  ADD CONSTRAINT "employment_status_name_check" CHECK ("name" = btrim("name") AND char_length("name") BETWEEN 1 AND 80);
ALTER TABLE "office" ADD CONSTRAINT "office_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,39}$'),
  ADD CONSTRAINT "office_name_check" CHECK ("name" = btrim("name") AND char_length("name") BETWEEN 1 AND 80);
ALTER TABLE "governance_body" ADD CONSTRAINT "governance_body_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,39}$'),
  ADD CONSTRAINT "governance_body_name_check" CHECK ("name" = btrim("name") AND char_length("name") BETWEEN 1 AND 80);

-- Q8: the staff number is the username: 2 to 30 of A-Z, 0-9, / . -, starting with a letter or a digit.
ALTER TABLE "staff_profile" ADD CONSTRAINT "staff_profile_number_check" CHECK ("staff_number" ~ '^[A-Z0-9][A-Z0-9/.-]{1,29}$'),
  ADD CONSTRAINT "staff_profile_names_check" CHECK (
    "surname" = btrim("surname") AND char_length("surname") BETWEEN 1 AND 80
    AND "first_name" = btrim("first_name") AND char_length("first_name") BETWEEN 1 AND 80
    AND ("other_names" IS NULL OR ("other_names" = btrim("other_names") AND char_length("other_names") BETWEEN 1 AND 120))
    AND ("title" IS NULL OR ("title" = btrim("title") AND char_length("title") BETWEEN 1 AND 30))
  ),
  -- A rank sits in its cadre (Q23: the cadre may come from the rank).
  ADD CONSTRAINT "staff_profile_rank_cadre_fkey" FOREIGN KEY ("tenant_id", "rank_id", "cadre_id") REFERENCES "staff_rank"("tenant_id", "id", "cadre_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "staff_profile_cadre_category_fkey" FOREIGN KEY ("tenant_id", "cadre_id", "category_id") REFERENCES "staff_cadre"("tenant_id", "id", "category_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "staff_number" ADD CONSTRAINT "staff_number_check" CHECK ("number" ~ '^[A-Z0-9][A-Z0-9/.-]{1,29}$');

-- Q6: a row ends no earlier than it starts; an end is all four columns together; a reason is short.
ALTER TABLE "staff_unit" ADD CONSTRAINT "staff_unit_end_check" CHECK (
    ("ends_on" IS NULL) = ("ended_recorded_at" IS NULL) AND ("ends_on" IS NULL) = ("end_reason" IS NULL)
    AND ("ends_on" IS NULL OR "ends_on" >= "starts_on")
  ),
  ADD CONSTRAINT "staff_unit_reason_check" CHECK (
    ("reason" IS NULL OR char_length("reason") BETWEEN 1 AND 500) AND ("end_reason" IS NULL OR char_length("end_reason") BETWEEN 1 AND 500)
  );
-- Q6: one primary unit at a time, and one open row per unit.
CREATE UNIQUE INDEX "staff_unit_one_primary_key" ON "staff_unit"("tenant_id", "staff_id") WHERE "is_primary" AND "ends_on" IS NULL;
CREATE UNIQUE INDEX "staff_unit_one_open_key" ON "staff_unit"("tenant_id", "staff_id", "unit_id") WHERE "ends_on" IS NULL;

ALTER TABLE "staff_change" ADD CONSTRAINT "staff_change_field_check" CHECK ("field" IN (
    'title', 'surname', 'first_name', 'other_names', 'category', 'cadre', 'rank', 'grade', 'employment_type', 'status', 'staff_number'
  )),
  ADD CONSTRAINT "staff_change_reason_check" CHECK ("reason" IS NULL OR char_length("reason") BETWEEN 1 AND 500);

-- Q5: a hold restores only a status a hold may restore; its lift is all three columns together.
ALTER TABLE "account_hold" ADD CONSTRAINT "account_hold_restore_check" CHECK ("restore_to" <> 'DISABLED'),
  ADD CONSTRAINT "account_hold_lift_check" CHECK (("lifted_at" IS NULL) = ("lift_reason" IS NULL)),
  ADD CONSTRAINT "account_hold_lift_reason_check" CHECK ("lift_reason" IS NULL OR char_length("lift_reason") BETWEEN 1 AND 500);
CREATE UNIQUE INDEX "account_hold_one_open_key" ON "account_hold"("tenant_id", "user_id", "reason") WHERE "lifted_at" IS NULL;

-- Q10: one held change per person at a time.
ALTER TABLE "staff_email_change" ADD CONSTRAINT "staff_email_change_email_check" CHECK ("new_email" = lower(btrim("new_email")) AND char_length("new_email") BETWEEN 3 AND 254),
  ADD CONSTRAINT "staff_email_change_decided_check" CHECK (("state" = 'HELD') = ("decided_at" IS NULL));
CREATE UNIQUE INDEX "staff_email_change_one_held_key" ON "staff_email_change"("tenant_id", "staff_id") WHERE "state" = 'HELD';

-- Q12: an acting cover names a substantive appointment; dates in order; a reason given.
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_cover_check" CHECK ("covers_appointment_id" IS NULL OR "acting"),
  ADD CONSTRAINT "appointment_dates_check" CHECK ("ends_on" IS NULL OR "ends_on" >= "starts_on"),
  ADD CONSTRAINT "appointment_reason_check" CHECK (char_length("reason") BETWEEN 1 AND 500);
ALTER TABLE "appointment_change" ADD CONSTRAINT "appointment_change_reason_check" CHECK (char_length("reason") BETWEEN 1 AND 500);

-- A membership may end the day before it starts: one recorded ahead of time that never ran (a separation, Q5).
ALTER TABLE "governance_membership" ADD CONSTRAINT "governance_membership_dates_check" CHECK ("ends_on" IS NULL OR "ends_on" >= "starts_on" - 1),
  ADD CONSTRAINT "governance_membership_end_check" CHECK (("ended_at" IS NULL) = ("end_reason" IS NULL));

-- Q14, Q16: a role's grant rules are always there (Prisma's lists are nullable columns).
ALTER TABLE "role" ADD CONSTRAINT "role_grant_rules_check" CHECK ("grantable_at" IS NOT NULL AND "grantable_unit_kinds" IS NOT NULL);

-- Q13: a revocation takes effect no later than it's recorded (so the rollback images, which skip revoked rows, agree).
-- Tolerant of a revocation written by an earlier image (`revoked_at` alone).
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_revocation_check" CHECK (
    "revoked_effective_at" IS NULL OR ("revoked_at" IS NOT NULL AND "revoked_effective_at" <= "revoked_at")
  ),
  ADD CONSTRAINT "role_assignment_revoke_reason_check" CHECK ("revoke_reason" IS NULL OR char_length("revoke_reason") BETWEEN 1 AND 500);

-- ─── Backfill, before the new rules bind. FORCE RLS binds the owner too, so it's lifted for these statements and
-- restored below in the same transaction (as 20261127120000_org_tree did). The new tables get RLS after them.
ALTER TABLE "institution_profile" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_assignment" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "user_account" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "org_unit_type" NO FORCE ROW LEVEL SECURITY;

CREATE TEMPORARY TABLE "staff_latest_profile" ON COMMIT DROP AS
SELECT DISTINCT ON ("tenant_id") "tenant_id", "profile" FROM "institution_profile" ORDER BY "tenant_id", "template_version" DESC, "assigned_at" DESC;

-- Q2, group 1: the classification (categories, cadres and their ranks). The new tables are empty, so every institution
-- has none of each group, and each gets its profile's whole group.
INSERT INTO "staff_category" ("tenant_id", "key", "name", "sort_order", "updated_at")
SELECT l."tenant_id", c->>'key', c->>'name', (o.ord - 1)::int, CURRENT_TIMESTAMP
FROM "staff_latest_profile" l, jsonb_array_elements(l."profile"->'staff'->'categories') WITH ORDINALITY AS o(c, ord);

INSERT INTO "staff_cadre" ("tenant_id", "category_id", "key", "name", "sort_order", "updated_at")
SELECT l."tenant_id", cat."id", c->>'key', c->>'name', (o.ord - 1)::int, CURRENT_TIMESTAMP
FROM "staff_latest_profile" l
CROSS JOIN LATERAL jsonb_array_elements(l."profile"->'staff'->'cadres') WITH ORDINALITY AS o(c, ord)
JOIN "staff_category" cat ON cat."tenant_id" = l."tenant_id" AND cat."key" = c->>'category';

INSERT INTO "staff_rank" ("tenant_id", "cadre_id", "key", "name", "other_titles", "position", "updated_at")
SELECT l."tenant_id", cad."id", r->>'key', r->>'name',
       COALESCE(ARRAY(SELECT jsonb_array_elements_text(r->'alsoTitled')), ARRAY[]::text[]), (ro.ord - 1)::int, CURRENT_TIMESTAMP
FROM "staff_latest_profile" l
CROSS JOIN LATERAL jsonb_array_elements(l."profile"->'staff'->'cadres') AS c
CROSS JOIN LATERAL jsonb_array_elements(c->'ranks') WITH ORDINALITY AS ro(r, ord)
JOIN "staff_cadre" cad ON cad."tenant_id" = l."tenant_id" AND cad."key" = c->>'key';

-- Groups 2 and 3: employment types, and statuses with their classes by key (Q5; packages/domain's
-- STATUS_CLASS_BY_KEY says the same, and a status it doesn't know is in service).
INSERT INTO "employment_type" ("tenant_id", "key", "name", "sort_order", "updated_at")
SELECT l."tenant_id", t->>'key', t->>'name', (o.ord - 1)::int, CURRENT_TIMESTAMP
FROM "staff_latest_profile" l, jsonb_array_elements(l."profile"->'staff'->'employmentTypes') WITH ORDINALITY AS o(t, ord);

INSERT INTO "employment_status" ("tenant_id", "key", "name", "status_class", "is_final", "sort_order", "updated_at")
SELECT l."tenant_id", s->>'key', s->>'name',
       CASE
         WHEN s->>'key' IN ('on_leave', 'on_study_leave', 'on_sabbatical', 'on_secondment', 'on_maternity_paternity_leave', 'on_medical_leave', 'on_retirement') THEN 'AWAY'
         WHEN s->>'key' = 'on_suspension' THEN 'SUSPENDED'
         WHEN s->>'key' IN ('retired', 'resigned', 'terminated', 'deceased') THEN 'SEPARATED'
         ELSE 'IN_SERVICE'
       END::"StaffStatusClass",
       s->>'key' = 'deceased', (o.ord - 1)::int, CURRENT_TIMESTAMP
FROM "staff_latest_profile" l, jsonb_array_elements(l."profile"->'staff'->'employmentStatuses') WITH ORDINALITY AS o(s, ord);

-- Group 4: offices at the institution and in units (Q1: no programme office until S4), with their defaults by key
-- (Q11, Q15; packages/domain's OFFICE_DEFAULTS says the same).
CREATE TEMPORARY TABLE "staff_office_defaults" ("key" text PRIMARY KEY, "single_holder" boolean, "role_key" text, "unit_types" text[]) ON COMMIT DROP;
INSERT INTO "staff_office_defaults" VALUES
  ('institution_head', true, 'MANAGEMENT_VIEWER', ARRAY[]::text[]),
  ('deputy_institution_head', false, 'MANAGEMENT_VIEWER', ARRAY[]::text[]),
  ('registrar', true, 'REGISTRAR', ARRAY[]::text[]),
  ('bursar', true, 'BURSAR', ARRAY[]::text[]),
  ('librarian', true, 'LIBRARIAN', ARRAY[]::text[]),
  ('college_provost', true, 'DEAN', ARRAY['college']),
  ('dean', true, 'DEAN', ARRAY['faculty', 'school']),
  ('deputy_dean', false, 'DEAN', ARRAY['faculty', 'school']),
  ('department_head', true, 'HOD', ARRAY['department', 'academic_unit']),
  ('deputy_department_head', false, 'HOD', ARRAY['department', 'academic_unit']),
  ('examination_officer', false, NULL, ARRAY['department', 'academic_unit']),
  ('director', true, NULL, ARRAY['directorate', 'administrative_department', 'institute', 'centre']),
  ('siwes_coordinator', false, NULL, ARRAY['department', 'faculty', 'school']),
  ('teaching_practice_coordinator', false, NULL, ARRAY['department', 'faculty', 'school']);

INSERT INTO "office" ("tenant_id", "key", "name", "scope", "single_holder", "role_id", "sort_order", "updated_at")
SELECT l."tenant_id", f->>'key', f->>'name', upper(f->>'scope')::"OfficeScope", COALESCE(d."single_holder", false), r."id",
       (o.ord - 1)::int, CURRENT_TIMESTAMP
FROM "staff_latest_profile" l
CROSS JOIN LATERAL jsonb_array_elements(l."profile"->'offices') WITH ORDINALITY AS o(f, ord)
LEFT JOIN "staff_office_defaults" d ON d."key" = f->>'key'
LEFT JOIN "role" r ON r."tenant_id" = l."tenant_id" AND r."key" = d."role_key"
WHERE f->>'scope' IN ('institution', 'unit');

INSERT INTO "office_unit_type" ("tenant_id", "office_id", "unit_type_id")
SELECT o."tenant_id", o."id", t."id"
FROM "office" o
JOIN "staff_office_defaults" d ON d."key" = o."key"
CROSS JOIN LATERAL unnest(d."unit_types") AS k
JOIN "org_unit_type" t ON t."tenant_id" = o."tenant_id" AND t."key" = k
WHERE o."scope" = 'UNIT';

-- Group 5: governance bodies.
INSERT INTO "governance_body" ("tenant_id", "key", "name", "kind", "function", "scope", "sort_order", "updated_at")
SELECT l."tenant_id", b->>'key', b->>'name', upper(b->>'kind')::"GovernanceBodyKind", b->>'function',
       upper(b->>'scope')::"OfficeScope", (o.ord - 1)::int, CURRENT_TIMESTAMP
FROM "staff_latest_profile" l, jsonb_array_elements(l."profile"->'governanceBodies') WITH ORDINALITY AS o(b, ord);

-- Q14, Q16: each system role's scopes and direct-grant rules, by key (packages/contracts' SYSTEM_ROLE_GRANT_RULES).
UPDATE "role" r SET "grantable_at" = g.scopes::"ScopeType"[], "direct_grant" = g.direct, "grantable_unit_kinds" = g.kinds::"UnitTypeKind"[],
       "updated_at" = CURRENT_TIMESTAMP
FROM (VALUES
  ('DEAN', ARRAY['ORG_UNIT'], false, ARRAY[]::text[]),
  ('HOD', ARRAY['ORG_UNIT'], false, ARRAY[]::text[]),
  ('LECTURER', ARRAY['ORG_UNIT'], true, ARRAY['ACADEMIC', 'RESEARCH']),
  ('LEVEL_ADVISER', ARRAY['ORG_UNIT'], true, ARRAY['ACADEMIC', 'RESEARCH']),
  ('STUDENT_AFFAIRS_OFFICER', ARRAY['INSTITUTION', 'ORG_UNIT'], true, ARRAY[]::text[]),
  ('HOSTEL_OFFICER', ARRAY['INSTITUTION', 'ORG_UNIT'], true, ARRAY[]::text[]),
  ('CLEARANCE_OFFICER', ARRAY['INSTITUTION', 'ORG_UNIT'], true, ARRAY[]::text[])
) AS g(key, scopes, direct, kinds)
WHERE r."key" = g.key AND r."is_system";

-- Q18, Q19: the new permissions for the seeded system roles (the seed's SYSTEM_ROLE_PERMISSIONS says the same).
UPDATE "role" r
SET "permissions" = r."permissions" || ARRAY(SELECT p FROM unnest(g.add) AS p WHERE NOT (p = ANY (r."permissions"))), "updated_at" = CURRENT_TIMESTAMP
FROM (VALUES
  ('INSTITUTION_ADMIN', ARRAY['staff.profile.view', 'staff.profile.manage', 'staff.appointment.manage', 'staff.catalogue.manage', 'governance.body.manage']::text[]),
  ('REGISTRAR', ARRAY['staff.profile.view', 'staff.profile.manage', 'staff.appointment.manage', 'staff.catalogue.manage', 'governance.body.manage']::text[]),
  ('DEAN', ARRAY['staff.profile.view']::text[]),
  ('HOD', ARRAY['staff.profile.view']::text[]),
  ('MANAGEMENT_VIEWER', ARRAY['staff.profile.view']::text[])
) AS g(key, add)
WHERE r."key" = g.key AND r."is_system" AND NOT (g.add <@ r."permissions");

-- Q13: a revocation from before this release took effect when it was recorded.
UPDATE "role_assignment" SET "revoked_effective_at" = "revoked_at" WHERE "revoked_at" IS NOT NULL AND "revoked_effective_at" IS NULL;

-- Q14: grants made before this release outside their role's scopes are revoked (both times this moment, no person as
-- revoker), so the rollback images, which skip revoked grants, stop counting them too. They aren't recreated.
DO $$
DECLARE n integer;
BEGIN
  UPDATE "role_assignment" a SET "revoked_at" = CURRENT_TIMESTAMP, "revoked_effective_at" = CURRENT_TIMESTAMP, "revoke_reason" = 'scope_not_grantable'
  FROM "role" r
  WHERE r."tenant_id" = a."tenant_id" AND r."id" = a."role_id" AND a."revoked_at" IS NULL AND NOT (a."scope_type" = ANY (r."grantable_at"));
  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE 'spec 0044 Q14: % grant(s) outside their role''s scopes revoked (scope_not_grantable)', n;
END $$;

-- Q5: an account already DISABLED (nothing sets that today) is held for an administrative reason, restoring to ACTIVE if
-- it was ever activated and PENDING_ACTIVATION otherwise.
DO $$
DECLARE n integer;
BEGIN
  INSERT INTO "account_hold" ("tenant_id", "user_id", "reason", "restore_to", "lift_reason")
  SELECT u."tenant_id", u."id", 'ADMINISTRATIVE', CASE WHEN u."password_hash" IS NULL THEN 'PENDING_ACTIVATION' ELSE 'ACTIVE' END::"UserStatus", NULL
  FROM "user_account" u WHERE u."status" = 'DISABLED';
  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE 'spec 0044 Q5: % account(s) already disabled now held (ADMINISTRATIVE)', n;
END $$;

ALTER TABLE "institution_profile" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_assignment" FORCE ROW LEVEL SECURITY;
ALTER TABLE "user_account" FORCE ROW LEVEL SECURITY;
ALTER TABLE "org_unit_type" FORCE ROW LEVEL SECURITY;

-- ─── The rules the database holds itself.

-- Q2: a catalogue entry's key is made once and never changes.
CREATE FUNCTION univarse_key_never_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."key" IS DISTINCT FROM OLD."key" THEN
    RAISE EXCEPTION '%: a key never changes', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "staff_category_key" BEFORE UPDATE OF "key" ON "staff_category" FOR EACH ROW EXECUTE FUNCTION univarse_key_never_changes();
CREATE TRIGGER "staff_cadre_key" BEFORE UPDATE OF "key" ON "staff_cadre" FOR EACH ROW EXECUTE FUNCTION univarse_key_never_changes();
CREATE TRIGGER "staff_rank_key" BEFORE UPDATE OF "key" ON "staff_rank" FOR EACH ROW EXECUTE FUNCTION univarse_key_never_changes();
CREATE TRIGGER "staff_grade_key" BEFORE UPDATE OF "key" ON "staff_grade" FOR EACH ROW EXECUTE FUNCTION univarse_key_never_changes();
CREATE TRIGGER "employment_type_key" BEFORE UPDATE OF "key" ON "employment_type" FOR EACH ROW EXECUTE FUNCTION univarse_key_never_changes();
CREATE TRIGGER "employment_status_key" BEFORE UPDATE OF "key" ON "employment_status" FOR EACH ROW EXECUTE FUNCTION univarse_key_never_changes();
CREATE TRIGGER "office_key" BEFORE UPDATE OF "key" ON "office" FOR EACH ROW EXECUTE FUNCTION univarse_key_never_changes();
CREATE TRIGGER "governance_body_key" BEFORE UPDATE OF "key" ON "governance_body" FOR EACH ROW EXECUTE FUNCTION univarse_key_never_changes();

-- Q5: a status's class never changes once any profile has held it.
CREATE FUNCTION univarse_employment_status_class_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."status_class" IS DISTINCT FROM OLD."status_class"
     AND (EXISTS (SELECT 1 FROM "staff_profile" p WHERE p."tenant_id" = OLD."tenant_id" AND p."status_id" = OLD."id")
          OR EXISTS (SELECT 1 FROM "staff_change" c WHERE c."tenant_id" = OLD."tenant_id" AND c."field" = 'status'
                     AND (c."after" = OLD."id"::text OR c."before" = OLD."id"::text))) THEN
    RAISE EXCEPTION 'employment_status %: its class never changes once used', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "employment_status_class_guard" BEFORE UPDATE OF "status_class" ON "employment_status" FOR EACH ROW EXECUTE FUNCTION univarse_employment_status_class_guard();

-- Q6: a unit row never changes, but for its end, written once.
CREATE FUNCTION univarse_staff_unit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."ends_on" IS NOT NULL THEN
    RAISE EXCEPTION 'staff_unit %: an ended row never changes', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."staff_id" IS DISTINCT FROM OLD."staff_id" OR NEW."unit_id" IS DISTINCT FROM OLD."unit_id" OR NEW."is_primary" IS DISTINCT FROM OLD."is_primary"
     OR NEW."starts_on" IS DISTINCT FROM OLD."starts_on" OR NEW."recorded_at" IS DISTINCT FROM OLD."recorded_at"
     OR NEW."added_by_id" IS DISTINCT FROM OLD."added_by_id" OR NEW."reason" IS DISTINCT FROM OLD."reason"
     OR NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id" OR NEW."id" IS DISTINCT FROM OLD."id" THEN
    RAISE EXCEPTION 'staff_unit %: only its end is ever written', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "staff_unit_guard" BEFORE UPDATE ON "staff_unit" FOR EACH ROW EXECUTE FUNCTION univarse_staff_unit_guard();

-- Q5: a hold never changes, but for its lift, written once.
CREATE FUNCTION univarse_account_hold_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."lifted_at" IS NOT NULL THEN
    RAISE EXCEPTION 'account_hold %: a lifted hold never changes', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."user_id" IS DISTINCT FROM OLD."user_id" OR NEW."reason" IS DISTINCT FROM OLD."reason" OR NEW."effective_on" IS DISTINCT FROM OLD."effective_on"
     OR NEW."placed_at" IS DISTINCT FROM OLD."placed_at" OR NEW."placed_by_id" IS DISTINCT FROM OLD."placed_by_id"
     OR NEW."restore_to" IS DISTINCT FROM OLD."restore_to" OR NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id" OR NEW."id" IS DISTINCT FROM OLD."id" THEN
    RAISE EXCEPTION 'account_hold %: only its lift is ever written', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "account_hold_guard" BEFORE UPDATE ON "account_hold" FOR EACH ROW EXECUTE FUNCTION univarse_account_hold_guard();

-- Q13: a grant row never changes, but for its revocation, written once; Q14: a new row's scope is one its role allows.
CREATE FUNCTION univarse_role_assignment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- A role the session can't see (another institution's) is left to RLS's WITH CHECK and the foreign key, which run
    -- after this trigger: refused there, with their own errors.
    IF EXISTS (SELECT 1 FROM "role" r WHERE r."tenant_id" = NEW."tenant_id" AND r."id" = NEW."role_id" AND NOT (NEW."scope_type" = ANY (r."grantable_at"))) THEN
      RAISE EXCEPTION 'role_assignment: the role isn''t granted at scope %', NEW."scope_type" USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."revoked_at" IS NOT NULL THEN
    RAISE EXCEPTION 'role_assignment %: a revoked grant never changes', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."user_id" IS DISTINCT FROM OLD."user_id" OR NEW."role_id" IS DISTINCT FROM OLD."role_id"
     OR NEW."scope_type" IS DISTINCT FROM OLD."scope_type" OR NEW."scope_id" IS DISTINCT FROM OLD."scope_id"
     OR NEW."valid_from" IS DISTINCT FROM OLD."valid_from" OR NEW."valid_to" IS DISTINCT FROM OLD."valid_to"
     OR NEW."granted_by_id" IS DISTINCT FROM OLD."granted_by_id" OR NEW."reason" IS DISTINCT FROM OLD."reason"
     OR NEW."appointment_id" IS DISTINCT FROM OLD."appointment_id" OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
     OR NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id" OR NEW."id" IS DISTINCT FROM OLD."id" THEN
    RAISE EXCEPTION 'role_assignment %: only its revocation is ever written', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."revoked_at" IS NULL THEN
    RAISE EXCEPTION 'role_assignment %: a revocation records when it was recorded', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "role_assignment_guard" BEFORE INSERT OR UPDATE ON "role_assignment" FOR EACH ROW EXECUTE FUNCTION univarse_role_assignment_guard();

-- Tenant isolation: forced RLS, as every tenant table (docs/07 §3).
SELECT univarse_enable_tenant_rls(t::regclass) FROM unnest(ARRAY[
  'staff_category', 'staff_cadre', 'staff_rank', 'staff_grade', 'employment_type', 'employment_status',
  'staff_profile', 'staff_unit', 'staff_number', 'staff_change', 'account_hold', 'staff_email_change',
  'office', 'office_unit_type', 'appointment', 'appointment_change', 'governance_body', 'governance_membership'
]) AS t;

-- What the app may do. Catalogue entries, offices, bodies, profiles, appointments and memberships are archived or
-- ended, never deleted; histories are append-only; unit rows, holds and grants change only by their one end, lift or
-- revocation (the purge runs as the tables' owner and still removes them, as it does `audit_event`).
REVOKE DELETE, TRUNCATE ON staff_category, staff_cadre, staff_rank, staff_grade, employment_type, employment_status FROM univarse_app;
REVOKE DELETE, TRUNCATE ON staff_profile, staff_email_change, office, appointment, governance_body, governance_membership FROM univarse_app;
REVOKE UPDATE, TRUNCATE ON office_unit_type FROM univarse_app;
REVOKE UPDATE, DELETE, TRUNCATE ON staff_number, staff_change, appointment_change FROM univarse_app;
REVOKE UPDATE, DELETE, TRUNCATE ON staff_unit FROM univarse_app;
GRANT UPDATE ("ends_on", "ended_recorded_at", "ended_by_id", "end_reason") ON staff_unit TO univarse_app;
REVOKE UPDATE, DELETE, TRUNCATE ON account_hold FROM univarse_app;
GRANT UPDATE ("lifted_at", "lifted_by_id", "lift_reason") ON account_hold TO univarse_app;
REVOKE UPDATE, DELETE, TRUNCATE ON role_assignment FROM univarse_app;
GRANT UPDATE ("revoked_at", "revoked_effective_at", "revoked_by_id", "revoke_reason") ON role_assignment TO univarse_app;

COMMIT;
