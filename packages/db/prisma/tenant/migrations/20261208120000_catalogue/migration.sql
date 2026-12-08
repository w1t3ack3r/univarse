-- Spec 0047 (P2-S4 PR A): the catalogue, Core's (ADR-041). The institution's academic lists (its qualifications projected
-- from its profile snapshot; entry modes, course levels and course tags seeded by qualification family, Q4), programmes
-- with their owners, entry routes, options, links and history, and accreditation records. `office` and `appointment`
-- learn the programme (Q26), and institutions already live get the Programme Coordinator's role and office.
-- Expand only: new tables, two new columns with safe defaults, and no new value in an existing enum: a programme office is
-- stored with the scope UNIT and no unit types, so an earlier release lists it and refuses to appoint to it.
-- Wrapped in one transaction (spec 0039 Q-A3): Prisma doesn't roll a failed PostgreSQL migration back by itself.
BEGIN;

-- CreateEnum
CREATE TYPE "StudyMode" AS ENUM ('FULL_TIME', 'PART_TIME', 'SANDWICH', 'DISTANCE');

-- CreateEnum
CREATE TYPE "ProgrammeStatus" AS ENUM ('PLANNED', 'ACTIVE', 'PHASING_OUT', 'CLOSED');

-- CreateEnum
CREATE TYPE "ProgrammeChangeKind" AS ENUM ('CREATED', 'RENAMED', 'DESCRIBED', 'AWARD_CORRECTED', 'DURATIONS_CHANGED', 'GRADUATION_UNITS_CHANGED', 'FIRST_SESSION_CHANGED', 'CODE_CORRECTED', 'CODE_CHANGED', 'OWNER_CHANGED', 'PARTICIPANTS_CHANGED', 'ENTRY_ROUTES_CHANGED', 'OPTIONS_CHANGED', 'PROGRESSIONS_CHANGED', 'ACTIVATED', 'PHASED_OUT', 'CLOSED', 'REOPENED');

-- CreateEnum
CREATE TYPE "AccreditationDecision" AS ENUM ('APPROVED_TO_RUN', 'FULL', 'INTERIM', 'DENIED', 'WITHDRAWN');

-- AlterTable
ALTER TABLE "office" ADD COLUMN     "on_programme" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "appointment" ADD COLUMN     "programme_id" UUID;

-- CreateTable
CREATE TABLE "qualification" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "abbreviation" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "family" TEXT NOT NULL,
    "award" TEXT NOT NULL,
    "regulators" TEXT[],
    "offered" BOOLEAN NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "qualification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qualification_level" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "qualification_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "label" TEXT NOT NULL,

    CONSTRAINT "qualification_level_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entry_mode" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "families" TEXT[],
    "sort_order" INTEGER NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "entry_mode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "course_level" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "course_level_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "course_tag" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "course_tag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "teaching_subject" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT,
    "unit_id" UUID NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "teaching_subject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "programme" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "code" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "qualification_id" UUID NOT NULL,
    "study_mode" "StudyMode" NOT NULL,
    "owner_id" UUID NOT NULL,
    "normal_semesters" INTEGER NOT NULL,
    "min_semesters" INTEGER NOT NULL,
    "max_semesters" INTEGER NOT NULL,
    "graduation_units" INTEGER,
    "first_session" TEXT,
    "status" "ProgrammeStatus" NOT NULL DEFAULT 'PLANNED',
    "code_locked_at" TIMESTAMPTZ(3),
    "creation_key" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "programme_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "programme_code" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "programme_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "programme_code_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "programme_participant" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "programme_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,

    CONSTRAINT "programme_participant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "programme_entry_route" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "programme_id" UUID NOT NULL,
    "entry_mode_id" UUID NOT NULL,
    "entry_level" INTEGER NOT NULL,
    "duration_semesters" INTEGER NOT NULL,

    CONSTRAINT "programme_entry_route_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "programme_option" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "programme_id" UUID NOT NULL,
    "name" TEXT,
    "code" TEXT,
    "first_subject_id" UUID,
    "second_subject_id" UUID,
    "double_major" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "programme_option_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "programme_progression" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "from_programme_id" UUID NOT NULL,
    "to_programme_id" UUID NOT NULL,
    "conditions" TEXT,

    CONSTRAINT "programme_progression_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "programme_change" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "programme_id" UUID NOT NULL,
    "kinds" "ProgrammeChangeKind"[],
    "code" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "qualification_id" UUID NOT NULL,
    "study_mode" "StudyMode" NOT NULL,
    "owner_id" UUID NOT NULL,
    "normal_semesters" INTEGER NOT NULL,
    "min_semesters" INTEGER NOT NULL,
    "max_semesters" INTEGER NOT NULL,
    "graduation_units" INTEGER,
    "first_session" TEXT,
    "status" "ProgrammeStatus" NOT NULL,
    "parts" JSONB NOT NULL,
    "effective_from" DATE NOT NULL,
    "actor_id" UUID,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "programme_change_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accreditation_record" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "programme_id" UUID,
    "regulator" TEXT NOT NULL,
    "decision" "AccreditationDecision" NOT NULL,
    "decided_on" DATE NOT NULL,
    "reference" TEXT,
    "valid_from" DATE,
    "valid_to" DATE,
    "review_on" DATE,
    "conditions" TEXT,
    "creation_key" UUID,
    "recorded_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMPTZ(3),
    "voided_by_id" UUID,
    "void_reason" TEXT,

    CONSTRAINT "accreditation_record_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "qualification_tenant_id_id_key" ON "qualification"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "qualification_tenant_id_key_key" ON "qualification"("tenant_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "qualification_level_tenant_id_id_key" ON "qualification_level"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "qualification_level_tenant_id_qualification_id_position_key" ON "qualification_level"("tenant_id", "qualification_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "qualification_level_tenant_id_qualification_id_label_key" ON "qualification_level"("tenant_id", "qualification_id", "label");

-- CreateIndex
CREATE UNIQUE INDEX "entry_mode_tenant_id_id_key" ON "entry_mode"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "entry_mode_tenant_id_key_key" ON "entry_mode"("tenant_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "course_level_tenant_id_id_key" ON "course_level"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "course_level_tenant_id_key_key" ON "course_level"("tenant_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "course_tag_tenant_id_id_key" ON "course_tag"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "course_tag_tenant_id_key_key" ON "course_tag"("tenant_id", "key");

-- CreateIndex
CREATE INDEX "teaching_subject_tenant_id_unit_id_idx" ON "teaching_subject"("tenant_id", "unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "teaching_subject_tenant_id_id_key" ON "teaching_subject"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "teaching_subject_tenant_id_key_key" ON "teaching_subject"("tenant_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "teaching_subject_tenant_id_code_key" ON "teaching_subject"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "programme_tenant_id_owner_id_idx" ON "programme"("tenant_id", "owner_id");

-- CreateIndex
CREATE INDEX "programme_tenant_id_qualification_id_idx" ON "programme"("tenant_id", "qualification_id");

-- CreateIndex
CREATE UNIQUE INDEX "programme_tenant_id_id_key" ON "programme"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "programme_tenant_id_code_key" ON "programme"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "programme_tenant_id_creation_key_key" ON "programme"("tenant_id", "creation_key");

-- CreateIndex
CREATE UNIQUE INDEX "programme_code_tenant_id_id_key" ON "programme_code"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "programme_code_tenant_id_code_key" ON "programme_code"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "programme_code_tenant_id_programme_id_code_key" ON "programme_code"("tenant_id", "programme_id", "code");

-- CreateIndex
CREATE INDEX "programme_participant_tenant_id_unit_id_idx" ON "programme_participant"("tenant_id", "unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "programme_participant_tenant_id_id_key" ON "programme_participant"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "programme_participant_tenant_id_programme_id_unit_id_key" ON "programme_participant"("tenant_id", "programme_id", "unit_id");

-- CreateIndex
CREATE INDEX "programme_entry_route_tenant_id_entry_mode_id_idx" ON "programme_entry_route"("tenant_id", "entry_mode_id");

-- CreateIndex
CREATE UNIQUE INDEX "programme_entry_route_tenant_id_id_key" ON "programme_entry_route"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "programme_entry_route_tenant_id_programme_id_entry_mode_id__key" ON "programme_entry_route"("tenant_id", "programme_id", "entry_mode_id", "entry_level");

-- CreateIndex
CREATE INDEX "programme_option_tenant_id_programme_id_idx" ON "programme_option"("tenant_id", "programme_id");

-- CreateIndex
CREATE INDEX "programme_option_tenant_id_first_subject_id_idx" ON "programme_option"("tenant_id", "first_subject_id");

-- CreateIndex
CREATE INDEX "programme_option_tenant_id_second_subject_id_idx" ON "programme_option"("tenant_id", "second_subject_id");

-- CreateIndex
CREATE UNIQUE INDEX "programme_option_tenant_id_id_key" ON "programme_option"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "programme_progression_tenant_id_to_programme_id_idx" ON "programme_progression"("tenant_id", "to_programme_id");

-- CreateIndex
CREATE UNIQUE INDEX "programme_progression_tenant_id_id_key" ON "programme_progression"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "programme_progression_tenant_id_from_programme_id_to_progra_key" ON "programme_progression"("tenant_id", "from_programme_id", "to_programme_id");

-- CreateIndex
CREATE INDEX "programme_change_tenant_id_programme_id_effective_from_seq_idx" ON "programme_change"("tenant_id", "programme_id", "effective_from", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "programme_change_tenant_id_id_key" ON "programme_change"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "accreditation_record_tenant_id_programme_id_regulator_idx" ON "accreditation_record"("tenant_id", "programme_id", "regulator");

-- CreateIndex
CREATE UNIQUE INDEX "accreditation_record_tenant_id_id_key" ON "accreditation_record"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "accreditation_record_tenant_id_creation_key_key" ON "accreditation_record"("tenant_id", "creation_key");

-- CreateIndex
CREATE INDEX "appointment_tenant_id_programme_id_idx" ON "appointment"("tenant_id", "programme_id");

-- AddForeignKey
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_tenant_id_programme_id_fkey" FOREIGN KEY ("tenant_id", "programme_id") REFERENCES "programme"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "qualification_level" ADD CONSTRAINT "qualification_level_tenant_id_qualification_id_fkey" FOREIGN KEY ("tenant_id", "qualification_id") REFERENCES "qualification"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "teaching_subject" ADD CONSTRAINT "teaching_subject_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "org_unit"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "programme" ADD CONSTRAINT "programme_tenant_id_qualification_id_fkey" FOREIGN KEY ("tenant_id", "qualification_id") REFERENCES "qualification"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "programme" ADD CONSTRAINT "programme_tenant_id_owner_id_fkey" FOREIGN KEY ("tenant_id", "owner_id") REFERENCES "org_unit"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "programme_code" ADD CONSTRAINT "programme_code_tenant_id_programme_id_fkey" FOREIGN KEY ("tenant_id", "programme_id") REFERENCES "programme"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "programme_participant" ADD CONSTRAINT "programme_participant_tenant_id_programme_id_fkey" FOREIGN KEY ("tenant_id", "programme_id") REFERENCES "programme"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "programme_participant" ADD CONSTRAINT "programme_participant_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "org_unit"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "programme_entry_route" ADD CONSTRAINT "programme_entry_route_tenant_id_programme_id_fkey" FOREIGN KEY ("tenant_id", "programme_id") REFERENCES "programme"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "programme_entry_route" ADD CONSTRAINT "programme_entry_route_tenant_id_entry_mode_id_fkey" FOREIGN KEY ("tenant_id", "entry_mode_id") REFERENCES "entry_mode"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "programme_option" ADD CONSTRAINT "programme_option_tenant_id_programme_id_fkey" FOREIGN KEY ("tenant_id", "programme_id") REFERENCES "programme"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "programme_option" ADD CONSTRAINT "programme_option_tenant_id_first_subject_id_fkey" FOREIGN KEY ("tenant_id", "first_subject_id") REFERENCES "teaching_subject"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "programme_option" ADD CONSTRAINT "programme_option_tenant_id_second_subject_id_fkey" FOREIGN KEY ("tenant_id", "second_subject_id") REFERENCES "teaching_subject"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "programme_progression" ADD CONSTRAINT "programme_progression_tenant_id_from_programme_id_fkey" FOREIGN KEY ("tenant_id", "from_programme_id") REFERENCES "programme"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "programme_progression" ADD CONSTRAINT "programme_progression_tenant_id_to_programme_id_fkey" FOREIGN KEY ("tenant_id", "to_programme_id") REFERENCES "programme"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "programme_change" ADD CONSTRAINT "programme_change_tenant_id_programme_id_fkey" FOREIGN KEY ("tenant_id", "programme_id") REFERENCES "programme"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accreditation_record" ADD CONSTRAINT "accreditation_record_tenant_id_programme_id_fkey" FOREIGN KEY ("tenant_id", "programme_id") REFERENCES "programme"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ─── Shapes the database holds itself.

-- The families, awards and regulators are the profiles' keys (packages/domain). Text, not an enum: a family added later
-- must not break an earlier release that reads the row.
ALTER TABLE "qualification" ADD CONSTRAINT "qualification_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,39}$'),
  ADD CONSTRAINT "qualification_names_check" CHECK (
    "name" = btrim("name") AND char_length("name") BETWEEN 1 AND 120
    AND "abbreviation" = btrim("abbreviation") AND char_length("abbreviation") BETWEEN 1 AND 20
  ),
  ADD CONSTRAINT "qualification_family_check" CHECK ("family" IN (
    'bachelor', 'postgraduate_diploma', 'master', 'doctorate', 'diploma', 'certificate', 'nd', 'hnd', 'nid', 'professional_diploma', 'nce', 'pgde', 'nsq'
  )),
  ADD CONSTRAINT "qualification_award_check" CHECK ("award" IN ('degree', 'diploma', 'certificate')),
  ADD CONSTRAINT "qualification_regulators_check" CHECK (cardinality("regulators") > 0 AND "regulators" <@ ARRAY['nuc', 'nbte', 'ncce']);
CREATE UNIQUE INDEX "qualification_name_key" ON "qualification"("tenant_id", lower("name"));
CREATE UNIQUE INDEX "qualification_abbreviation_key" ON "qualification"("tenant_id", lower("abbreviation"));
ALTER TABLE "qualification_level" ADD CONSTRAINT "qualification_level_position_check" CHECK ("position" BETWEEN 1 AND 12),
  ADD CONSTRAINT "qualification_level_label_check" CHECK ("label" = btrim("label") AND char_length("label") BETWEEN 1 AND 40);

-- Q4: HND Admission stays the HND's, and Direct Entry never takes one, whoever edits them.
ALTER TABLE "entry_mode" ADD CONSTRAINT "entry_mode_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,39}$'),
  ADD CONSTRAINT "entry_mode_name_check" CHECK ("name" = btrim("name") AND char_length("name") BETWEEN 1 AND 80),
  ADD CONSTRAINT "entry_mode_families_check" CHECK (cardinality("families") > 0 AND "families" <@ ARRAY[
    'bachelor', 'postgraduate_diploma', 'master', 'doctorate', 'diploma', 'certificate', 'nd', 'hnd', 'nid', 'professional_diploma', 'nce', 'pgde', 'nsq'
  ]),
  ADD CONSTRAINT "entry_mode_hnd_check" CHECK (("key" <> 'hnd_admission' OR "families" = ARRAY['hnd']) AND ("key" <> 'direct_entry' OR NOT ('hnd' = ANY ("families"))));
CREATE UNIQUE INDEX "entry_mode_name_key" ON "entry_mode"("tenant_id", lower("name"));

ALTER TABLE "course_level" ADD CONSTRAINT "course_level_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,39}$'),
  ADD CONSTRAINT "course_level_name_check" CHECK ("name" = btrim("name") AND char_length("name") BETWEEN 1 AND 80);
CREATE UNIQUE INDEX "course_level_name_key" ON "course_level"("tenant_id", lower("name"));
ALTER TABLE "course_tag" ADD CONSTRAINT "course_tag_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,39}$'),
  ADD CONSTRAINT "course_tag_name_check" CHECK ("name" = btrim("name") AND char_length("name") BETWEEN 1 AND 80);
CREATE UNIQUE INDEX "course_tag_name_key" ON "course_tag"("tenant_id", lower("name"));
ALTER TABLE "teaching_subject" ADD CONSTRAINT "teaching_subject_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,39}$'),
  ADD CONSTRAINT "teaching_subject_name_check" CHECK ("name" = btrim("name") AND char_length("name") BETWEEN 1 AND 80),
  ADD CONSTRAINT "teaching_subject_code_check" CHECK ("code" IS NULL OR "code" ~ '^[A-Z][A-Z0-9]{1,11}$');
CREATE UNIQUE INDEX "teaching_subject_name_key" ON "teaching_subject"("tenant_id", lower("name"));

-- Q6, Q8, Q21. The length is checked beside the pattern, which says where a hyphen may go.
ALTER TABLE "programme" ADD CONSTRAINT "programme_code_check" CHECK ("code" IS NULL OR (char_length("code") BETWEEN 2 AND 20 AND "code" ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$')),
  ADD CONSTRAINT "programme_text_check" CHECK (
    "name" = btrim("name") AND char_length("name") BETWEEN 1 AND 160
    AND ("description" IS NULL OR char_length("description") BETWEEN 1 AND 2000)
  ),
  ADD CONSTRAINT "programme_durations_check" CHECK (
    "min_semesters" >= 1 AND "min_semesters" <= "normal_semesters" AND "normal_semesters" <= "max_semesters" AND "max_semesters" <= 30
  ),
  ADD CONSTRAINT "programme_graduation_units_check" CHECK ("graduation_units" IS NULL OR "graduation_units" BETWEEN 1 AND 999),
  ADD CONSTRAINT "programme_first_session_check" CHECK (
    "first_session" IS NULL
    OR CASE WHEN "first_session" ~ '^[0-9]{4}/[0-9]{4}$' THEN split_part("first_session", '/', 2)::int = split_part("first_session", '/', 1)::int + 1 ELSE false END
  ),
  -- Q10: an active programme has its code.
  ADD CONSTRAINT "programme_active_code_check" CHECK ("status" <> 'ACTIVE' OR "code" IS NOT NULL);
-- Q5: two programmes that aren't closed never share an award, a name and a study mode.
CREATE UNIQUE INDEX "programme_one_open_key" ON "programme"("tenant_id", "qualification_id", lower("name"), "study_mode") WHERE "status" <> 'CLOSED';

-- Q6: a programme's code is always one of its own reservations (checked at commit: the two rows name each other).
ALTER TABLE "programme_code" ADD CONSTRAINT "programme_code_code_check" CHECK (char_length("code") BETWEEN 2 AND 20 AND "code" ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$');
ALTER TABLE "programme" ADD CONSTRAINT "programme_code_reserved_fkey" FOREIGN KEY ("tenant_id", "id", "code") REFERENCES "programme_code"("tenant_id", "programme_id", "code") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "programme_entry_route" ADD CONSTRAINT "programme_entry_route_check" CHECK ("entry_level" BETWEEN 1 AND 12 AND "duration_semesters" BETWEEN 1 AND 30);

-- Q12: a name, or a combination: a first subject with a different second, or as a double major.
ALTER TABLE "programme_option" ADD CONSTRAINT "programme_option_shape_check" CHECK (
    CASE
      WHEN "name" IS NOT NULL THEN "first_subject_id" IS NULL AND "second_subject_id" IS NULL AND NOT "double_major"
      ELSE "first_subject_id" IS NOT NULL AND "double_major" = ("second_subject_id" IS NULL) AND "first_subject_id" IS DISTINCT FROM "second_subject_id"
    END
  ),
  ADD CONSTRAINT "programme_option_text_check" CHECK (
    ("name" IS NULL OR ("name" = btrim("name") AND char_length("name") BETWEEN 1 AND 120))
    AND ("code" IS NULL OR "code" ~ '^[A-Z0-9]{1,12}$')
  );
CREATE UNIQUE INDEX "programme_option_name_key" ON "programme_option"("tenant_id", "programme_id", lower("name")) WHERE "name" IS NOT NULL;
CREATE UNIQUE INDEX "programme_option_combination_key" ON "programme_option"("tenant_id", "programme_id", "first_subject_id", "second_subject_id") WHERE "second_subject_id" IS NOT NULL;
CREATE UNIQUE INDEX "programme_option_double_major_key" ON "programme_option"("tenant_id", "programme_id", "first_subject_id") WHERE "double_major";

ALTER TABLE "programme_progression" ADD CONSTRAINT "programme_progression_check" CHECK (
  "from_programme_id" <> "to_programme_id" AND ("conditions" IS NULL OR char_length("conditions") BETWEEN 1 AND 2000)
);
ALTER TABLE "programme_change" ADD CONSTRAINT "programme_change_kinds_check" CHECK (cardinality("kinds") > 0),
  ADD CONSTRAINT "programme_change_reason_check" CHECK ("reason" IS NULL OR char_length("reason") BETWEEN 1 AND 500);

-- Q14: dates in order, an end only for a favourable decision, and a voiding that's all three columns together.
ALTER TABLE "accreditation_record" ADD CONSTRAINT "accreditation_record_regulator_check" CHECK ("regulator" IN ('nuc', 'nbte', 'ncce')),
  ADD CONSTRAINT "accreditation_record_dates_check" CHECK (
    ("valid_to" IS NULL OR ("valid_to" >= COALESCE("valid_from", "decided_on") AND "decision" IN ('APPROVED_TO_RUN', 'FULL', 'INTERIM')))
    AND ("review_on" IS NULL OR "review_on" >= "decided_on")
  ),
  ADD CONSTRAINT "accreditation_record_text_check" CHECK (
    ("reference" IS NULL OR char_length("reference") BETWEEN 1 AND 120) AND ("conditions" IS NULL OR char_length("conditions") BETWEEN 1 AND 2000)
  ),
  ADD CONSTRAINT "accreditation_record_void_check" CHECK (
    ("voided_at" IS NULL) = ("void_reason" IS NULL) AND ("voided_at" IS NOT NULL OR "voided_by_id" IS NULL)
    AND ("void_reason" IS NULL OR char_length("void_reason") BETWEEN 1 AND 500)
  );

-- Q26: a programme office keeps the scope UNIT, and an appointment is in a unit or on a programme, never both.
ALTER TABLE "office" ADD CONSTRAINT "office_on_programme_check" CHECK (NOT "on_programme" OR "scope" = 'UNIT');
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_place_check" CHECK ("unit_id" IS NULL OR "programme_id" IS NULL);

-- ─── Institutions already live. FORCE RLS binds the owner too, so it's lifted for these statements and restored below in
-- the same transaction (as the staff migration did). The new tables get RLS after them.
ALTER TABLE "institution_profile" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "office" NO FORCE ROW LEVEL SECURITY;

CREATE TEMPORARY TABLE "catalogue_latest_profile" ON COMMIT DROP AS
SELECT DISTINCT ON ("tenant_id") "tenant_id", "profile" FROM "institution_profile" ORDER BY "tenant_id", "template_version" DESC, "assigned_at" DESC;

-- Q3: the profile's qualifications, with their labels in order. packages/domain's `catalogueProjection` says the same for
-- a new institution, and an integration test holds the two together.
INSERT INTO "qualification" ("tenant_id", "key", "abbreviation", "name", "family", "award", "regulators", "offered", "sort_order", "updated_at")
SELECT l."tenant_id", q->>'key', q->>'abbreviation', q->>'name', q->>'family', q->>'award',
       ARRAY(SELECT jsonb_array_elements_text(q->'regulators')), (q->>'offered')::boolean, (o.ord - 1)::int, CURRENT_TIMESTAMP
FROM "catalogue_latest_profile" l, jsonb_array_elements(l."profile"->'qualifications') WITH ORDINALITY AS o(q, ord);

INSERT INTO "qualification_level" ("tenant_id", "qualification_id", "position", "label")
SELECT l."tenant_id", x."id", lv.ord::int, lv.label
FROM "catalogue_latest_profile" l
CROSS JOIN LATERAL jsonb_array_elements(l."profile"->'qualifications') AS q
CROSS JOIN LATERAL jsonb_array_elements_text(q->'levels') WITH ORDINALITY AS lv(label, ord)
JOIN "qualification" x ON x."tenant_id" = l."tenant_id" AND x."key" = q->>'key';

-- Q4: the entry modes that apply to a family the institution has (offered or not), each with all its families.
CREATE TEMPORARY TABLE "catalogue_entry_modes" ("ord" int, "key" text, "name" text, "families" text[]) ON COMMIT DROP;
INSERT INTO "catalogue_entry_modes" VALUES
  (0, 'utme', 'UTME', ARRAY['bachelor', 'nd', 'nce']),
  (1, 'direct_entry', 'Direct Entry', ARRAY['bachelor']),
  (2, 'hnd_admission', 'HND Admission', ARRAY['hnd']),
  (3, 'transfer', 'Transfer', ARRAY['bachelor', 'nd', 'hnd', 'nce']),
  (4, 'postgraduate', 'Postgraduate Admission', ARRAY['postgraduate_diploma', 'master', 'doctorate', 'pgde']),
  (5, 'direct_application', 'Direct Application', ARRAY['diploma', 'certificate', 'professional_diploma', 'nid', 'nsq']);

INSERT INTO "entry_mode" ("tenant_id", "key", "name", "families", "sort_order", "updated_at")
SELECT f."tenant_id", m."key", m."name", m."families", (row_number() OVER (PARTITION BY f."tenant_id" ORDER BY m."ord") - 1)::int, CURRENT_TIMESTAMP
FROM (SELECT "tenant_id", array_agg(DISTINCT "family") AS families FROM "qualification" GROUP BY "tenant_id") f
JOIN "catalogue_entry_modes" m ON m."families" && f.families;

-- Q4: course levels, from the labels of undergraduate, ND, HND, NID and NCE qualifications in their order, then the
-- postgraduate ones [VERIFY]. A label two qualifications share is one level.
INSERT INTO "course_level" ("tenant_id", "key", "name", "sort_order", "updated_at")
SELECT c."tenant_id", c."key", c."name", (row_number() OVER (PARTITION BY c."tenant_id" ORDER BY c.q_ord, c.l_ord) - 1)::int, CURRENT_TIMESTAMP
FROM (
  SELECT DISTINCT ON (s."tenant_id", s."key") s.*
  FROM (
    SELECT n."tenant_id", left('level_' || btrim(regexp_replace(lower(n."name"), '[^a-z0-9]+', '_', 'g'), '_'), 40) AS "key", n."name", n.q_ord, n.l_ord
    FROM (
      SELECT q."tenant_id", lv."label" AS "name", q."sort_order" AS q_ord, lv."position" AS l_ord
      FROM "qualification" q JOIN "qualification_level" lv ON lv."tenant_id" = q."tenant_id" AND lv."qualification_id" = q."id"
      WHERE q."family" IN ('bachelor', 'nd', 'hnd', 'nid', 'nce')
      UNION ALL
      SELECT DISTINCT q."tenant_id", p."name", 1000000, p."ord"
      FROM "qualification" q
      JOIN (VALUES (0, '700 Level', ARRAY['postgraduate_diploma', 'pgde']), (1, '800 Level', ARRAY['master']), (2, '900 Level', ARRAY['doctorate'])) AS p("ord", "name", "families")
        ON q."family" = ANY (p."families")
    ) n
  ) s
  ORDER BY s."tenant_id", s."key", s.q_ord, s.l_ord
) c;

-- Q16: what kind of course it is, never core or elective.
INSERT INTO "course_tag" ("tenant_id", "key", "name", "sort_order", "updated_at")
SELECT l."tenant_id", t."key", t."name", t."ord", CURRENT_TIMESTAMP
FROM "catalogue_latest_profile" l
CROSS JOIN (VALUES
  (0, 'general_studies', 'General Studies'),
  (1, 'entrepreneurship', 'Entrepreneurship'),
  (2, 'foundation', 'Foundation'),
  (3, 'professional', 'Professional'),
  (4, 'practical', 'Practical'),
  (5, 'workshop', 'Workshop'),
  (6, 'laboratory', 'Laboratory'),
  (7, 'project', 'Project'),
  (8, 'seminar', 'Seminar'),
  (9, 'industrial_training', 'Industrial Training (SIWES)'),
  (10, 'teaching_practice', 'Teaching Practice')
) AS t("ord", "key", "name");

-- Q23, Q25: the new permissions for the seeded system roles (packages/contracts' SYSTEM_ROLE_PERMISSIONS says the same).
UPDATE "role" r
SET "permissions" = r."permissions" || ARRAY(SELECT p FROM unnest(g.add) AS p WHERE NOT (p = ANY (r."permissions"))), "updated_at" = CURRENT_TIMESTAMP
FROM (VALUES
  ('INSTITUTION_ADMIN', ARRAY['catalogue.programme.view', 'catalogue.programme.manage', 'catalogue.accreditation.view', 'catalogue.accreditation.manage', 'catalogue.course.view', 'catalogue.course.manage', 'catalogue.equivalence.propose', 'catalogue.settings.manage']::text[]),
  ('REGISTRAR', ARRAY['catalogue.programme.view', 'catalogue.programme.manage', 'catalogue.accreditation.view', 'catalogue.accreditation.manage', 'catalogue.course.view', 'catalogue.course.manage', 'catalogue.equivalence.propose', 'catalogue.equivalence.approve', 'catalogue.settings.manage']::text[]),
  ('DEAN', ARRAY['catalogue.programme.view', 'catalogue.course.view', 'catalogue.accreditation.view', 'catalogue.equivalence.propose']::text[]),
  ('HOD', ARRAY['catalogue.programme.view', 'catalogue.course.view', 'catalogue.accreditation.view', 'catalogue.equivalence.propose']::text[]),
  ('MANAGEMENT_VIEWER', ARRAY['catalogue.programme.view', 'catalogue.course.view', 'catalogue.accreditation.view']::text[]),
  ('LECTURER', ARRAY['catalogue.programme.view', 'catalogue.course.view']::text[])
) AS g(key, add)
WHERE r."key" = g.key AND r."is_system" AND NOT (g.add <@ r."permissions");

-- Q25, Q26: the Programme Coordinator's role, granted only on a programme and only through its office.
INSERT INTO "role" ("tenant_id", "key", "name", "is_system", "permissions", "grantable_at", "direct_grant", "grantable_unit_kinds", "updated_at")
SELECT DISTINCT r."tenant_id", 'PROGRAMME_COORDINATOR', 'Programme Coordinator', true,
       ARRAY['catalogue.programme.view', 'catalogue.course.view', 'catalogue.accreditation.view', 'files.file.upload', 'files.file.read', 'files.file.delete'],
       ARRAY['PROGRAMME']::"ScopeType"[], false, ARRAY[]::"UnitTypeKind"[], CURRENT_TIMESTAMP
FROM "role" r WHERE r."is_system"
ON CONFLICT ("tenant_id", "key") DO NOTHING;

-- Q26: the office, for an institution that has its offices and none of that key (one without any gets the whole group
-- when its profile is assigned). One that already has an office of that key keeps it, and is counted.
DO $$
DECLARE
  added int;
  kept int;
BEGIN
  SELECT count(*) INTO kept FROM "office" WHERE "key" = 'programme_coordinator';
  INSERT INTO "office" ("tenant_id", "key", "name", "scope", "on_programme", "single_holder", "role_id", "sort_order", "updated_at")
  SELECT l."tenant_id", f->>'key', f->>'name', 'UNIT', true, true, r."id", (o.ord - 1)::int, CURRENT_TIMESTAMP
  FROM "catalogue_latest_profile" l
  CROSS JOIN LATERAL jsonb_array_elements(l."profile"->'offices') WITH ORDINALITY AS o(f, ord)
  LEFT JOIN "role" r ON r."tenant_id" = l."tenant_id" AND r."key" = 'PROGRAMME_COORDINATOR' AND 'PROGRAMME' = ANY (r."grantable_at")
  WHERE f->>'key' = 'programme_coordinator' AND f->>'scope' = 'programme'
    AND EXISTS (SELECT 1 FROM "office" x WHERE x."tenant_id" = l."tenant_id")
  ON CONFLICT ("tenant_id", "key") DO NOTHING;
  GET DIAGNOSTICS added = ROW_COUNT;
  RAISE NOTICE 'spec 0047 Q26: the Programme Coordinator office added to % institution(s); % already had an office of that key, kept as it is', added, kept;
END $$;

ALTER TABLE "office" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role" FORCE ROW LEVEL SECURITY;
ALTER TABLE "institution_profile" FORCE ROW LEVEL SECURITY;

-- ─── The rules the database holds itself.

CREATE TRIGGER "qualification_key" BEFORE UPDATE OF "key" ON "qualification" FOR EACH ROW EXECUTE FUNCTION univarse_key_never_changes();
CREATE TRIGGER "entry_mode_key" BEFORE UPDATE OF "key" ON "entry_mode" FOR EACH ROW EXECUTE FUNCTION univarse_key_never_changes();
CREATE TRIGGER "course_level_key" BEFORE UPDATE OF "key" ON "course_level" FOR EACH ROW EXECUTE FUNCTION univarse_key_never_changes();
CREATE TRIGGER "course_tag_key" BEFORE UPDATE OF "key" ON "course_tag" FOR EACH ROW EXECUTE FUNCTION univarse_key_never_changes();
CREATE TRIGGER "teaching_subject_key" BEFORE UPDATE OF "key" ON "teaching_subject" FOR EACH ROW EXECUTE FUNCTION univarse_key_never_changes();

-- Q3: rules read the family, so it and the award never change once any programme has used the qualification.
CREATE FUNCTION univarse_qualification_family_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."family" IS DISTINCT FROM OLD."family" OR NEW."award" IS DISTINCT FROM OLD."award")
     AND (EXISTS (SELECT 1 FROM "programme" p WHERE p."tenant_id" = OLD."tenant_id" AND p."qualification_id" = OLD."id")
          OR EXISTS (SELECT 1 FROM "programme_change" c WHERE c."tenant_id" = OLD."tenant_id" AND c."qualification_id" = OLD."id")) THEN
    RAISE EXCEPTION 'qualification %: its family and award never change once used', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "qualification_family_guard" BEFORE UPDATE OF "family", "award" ON "qualification" FOR EACH ROW EXECUTE FUNCTION univarse_qualification_family_guard();

-- Q6: a lock is never cleared, a locked programme keeps a code, and its codes stay reserved for ever (spec 0042 Q9).
CREATE FUNCTION univarse_programme_lock_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."code_locked_at" IS NOT NULL AND NEW."code_locked_at" IS DISTINCT FROM OLD."code_locked_at" THEN
    RAISE EXCEPTION 'programme %: a code lock is never cleared or changed', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."code_locked_at" IS NOT NULL AND NEW."code" IS NULL THEN
    RAISE EXCEPTION 'programme %: a locked programme keeps a code', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "programme_lock_guard" BEFORE UPDATE ON "programme" FOR EACH ROW EXECUTE FUNCTION univarse_programme_lock_guard();

CREATE FUNCTION univarse_programme_code_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'programme_code %: a reservation is never changed', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM "programme" p WHERE p."tenant_id" = OLD."tenant_id" AND p."id" = OLD."programme_id" AND p."code_locked_at" IS NOT NULL) THEN
    RAISE EXCEPTION 'programme_code %: a locked programme''s code stays reserved', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER "programme_code_guard" BEFORE UPDATE OR DELETE ON "programme_code" FOR EACH ROW EXECUTE FUNCTION univarse_programme_code_guard();

-- Q14: a record never changes, but for its voiding, written once.
CREATE FUNCTION univarse_accreditation_record_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."voided_at" IS NOT NULL THEN
    RAISE EXCEPTION 'accreditation_record %: a voided record never changes', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF to_jsonb(NEW) - ARRAY['voided_at', 'voided_by_id', 'void_reason'] IS DISTINCT FROM to_jsonb(OLD) - ARRAY['voided_at', 'voided_by_id', 'void_reason'] THEN
    RAISE EXCEPTION 'accreditation_record %: only its voiding is ever written', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "accreditation_record_guard" BEFORE UPDATE ON "accreditation_record" FOR EACH ROW EXECUTE FUNCTION univarse_accreditation_record_guard();

-- Tenant isolation: forced RLS, as every tenant table (docs/07 §3).
SELECT univarse_enable_tenant_rls(t::regclass) FROM unnest(ARRAY[
  'qualification', 'qualification_level', 'entry_mode', 'course_level', 'course_tag', 'teaching_subject',
  'programme', 'programme_code', 'programme_participant', 'programme_entry_route', 'programme_option', 'programme_progression', 'programme_change',
  'accreditation_record'
]) AS t;

-- What the app may do. List entries, programmes and options are archived or closed, never deleted; a qualification's
-- labels, participants, routes and links are replaced; a reservation is added or released; the history is append-only;
-- an accreditation record changes only by its voiding (the purge runs as the tables' owner and still removes them).
REVOKE DELETE, TRUNCATE ON qualification, entry_mode, course_level, course_tag, teaching_subject, programme, programme_option FROM univarse_app;
REVOKE UPDATE, TRUNCATE ON qualification_level, programme_code, programme_participant, programme_entry_route, programme_progression FROM univarse_app;
REVOKE UPDATE, DELETE, TRUNCATE ON programme_change, accreditation_record FROM univarse_app;
GRANT UPDATE ("voided_at", "voided_by_id", "void_reason") ON accreditation_record TO univarse_app;

COMMIT;
