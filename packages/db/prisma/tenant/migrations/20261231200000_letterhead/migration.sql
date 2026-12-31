-- Spec 0050 (P2-S7 PR C, Q18): the letterhead, Core's. One draft at a time; publishing gives it the next number, and copies
-- in what else it shows: the registered name, the colour, the logo and the template (C5). From then the database refuses
-- any change to it (C7), so a document keeps the version it was issued with. Expand only: a new table and type.
BEGIN;
-- CreateEnum
CREATE TYPE "LetterheadStatus" AS ENUM ('DRAFT', 'PUBLISHED');

-- CreateTable
CREATE TABLE "letterhead_version" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "status" "LetterheadStatus" NOT NULL DEFAULT 'DRAFT',
    "number" INTEGER,
    "motto" TEXT,
    "address" TEXT[] NOT NULL,
    "phones" TEXT[] NOT NULL,
    "email" TEXT,
    "website" TEXT,
    "registered_name" TEXT,
    "colour" TEXT,
    "logo" BYTEA,
    "logo_mime" TEXT,
    "logo_sha256" TEXT,
    "template" INTEGER,
    "updated_by_id" UUID NOT NULL,
    "published_by_id" UUID,
    "published_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "letterhead_version_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "letterhead_version_contents_check" CHECK (
      ("motto" IS NULL OR char_length("motto") BETWEEN 1 AND 120) AND cardinality("address") <= 4 AND cardinality("phones") <= 3
      AND ("email" IS NULL OR char_length("email") <= 254) AND ("website" IS NULL OR char_length("website") <= 100)
      AND concat_ws('', "motto", array_to_string("address", ''), array_to_string("phones", ''), "email", "website") !~ '[[:cntrl:]]'
    ),
    -- A draft holds only its words; a published version holds everything it shows.
    CONSTRAINT "letterhead_version_status_check" CHECK (
      CASE "status"
        WHEN 'DRAFT' THEN num_nonnulls("number", "registered_name", "colour", "logo", "logo_mime", "logo_sha256", "template", "published_by_id", "published_at") = 0
        ELSE num_nulls("number", "registered_name", "template", "published_by_id", "published_at") = 0 AND "number" > 0 AND "template" > 0 AND cardinality("address") > 0
      END
    ),
    CONSTRAINT "letterhead_version_colour_check" CHECK ("colour" IS NULL OR "colour" ~ '^#[0-9A-F]{6}$'),
    -- The same limits as the institution's logo it's copied from (spec 0033 Q9), and the hash is the bytes' own.
    CONSTRAINT "letterhead_version_logo_check" CHECK (
      num_nonnulls("logo", "logo_mime", "logo_sha256") = 0
      OR (num_nulls("logo", "logo_mime", "logo_sha256") = 0 AND "logo_mime" IN ('image/png', 'image/webp') AND octet_length("logo") <= 262144
        AND "logo_sha256" = encode(sha256("logo"), 'hex'))
    )
);

-- CreateIndex
CREATE UNIQUE INDEX "letterhead_version_tenant_id_id_key" ON "letterhead_version"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "letterhead_version_tenant_id_number_key" ON "letterhead_version"("tenant_id", "number");

-- C7: one draft at a time.
CREATE UNIQUE INDEX "letterhead_version_one_draft_key" ON "letterhead_version" ("tenant_id") WHERE "status" = 'DRAFT';

-- Tenant isolation: forced RLS, as every tenant table (docs/07 §3).
SELECT univarse_enable_tenant_rls('letterhead_version'::regclass);

-- Q18, C7: a published version never changes, whoever asks. Only the table's owner deletes one: the purge (spec 0038 Q14)
-- and the tests' cleanup. A number is the next one, with no gaps.
CREATE FUNCTION univarse_letterhead_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  latest INTEGER;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" = 'PUBLISHED' AND NOT univarse_curriculum_by_owner(TG_RELID) THEN
      RAISE EXCEPTION 'letterhead_version %: a published letterhead is never deleted', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."status" = 'PUBLISHED' THEN
    RAISE EXCEPTION 'letterhead_version %: a published letterhead never changes', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" = 'PUBLISHED' THEN
    SELECT coalesce(max(v."number"), 0) INTO latest FROM "letterhead_version" v WHERE v."tenant_id" = NEW."tenant_id";
    IF NEW."number" IS DISTINCT FROM latest + 1 THEN
      -- Two publishing at once: the second sees the first's number only once it's committed.
      RAISE EXCEPTION 'letterhead_version %: the next number is %', NEW."id", latest + 1 USING ERRCODE = 'unique_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "letterhead_version_guard" BEFORE INSERT OR UPDATE OR DELETE ON "letterhead_version" FOR EACH ROW EXECUTE FUNCTION univarse_letterhead_guard();

-- What the app may do: add, and change a draft until it's published. Whose it is and when it was made never change.
REVOKE UPDATE, DELETE, TRUNCATE ON letterhead_version FROM univarse_app;
GRANT UPDATE ("status", "number", "motto", "address", "phones", "email", "website", "registered_name", "colour", "logo", "logo_mime", "logo_sha256", "template",
  "updated_by_id", "published_by_id", "published_at", "updated_at", "version") ON letterhead_version TO univarse_app;

COMMIT;
