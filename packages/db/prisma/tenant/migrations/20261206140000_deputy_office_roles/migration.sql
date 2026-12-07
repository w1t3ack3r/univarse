-- Spec 0044 D1 (the owner, 2026-12-06): a Deputy Dean and a Deputy Head of Department grant no role by default. They
-- act for the head through an acting cover, an appointment to the head's own office (Q12). packages/domain's
-- OFFICE_DEFAULTS says the same for new institutions.
--
-- For institutions already live, only an office still exactly as it was projected, that no one has ever held:
--   * its key is in the institution's profile, so it was projected, not added by the institution;
--   * "version" = 1: never edited (every edit raises it), and still granting the role it was projected with;
--   * no appointment, past, current or future: so no grant exists, no one's access changes, and no one is to be told.
-- Any other is the institution's own: changing it in Staff settings ends and starts its holders' grants, with the audit
-- and the emails (Q13, Q28), none of which a migration can do.
-- The migrator owns the tables; FORCE is lifted for the fix, as the staff migration did, and put back below.
ALTER TABLE "office" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "appointment" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "institution_profile" NO FORCE ROW LEVEL SECURITY;

DO $$
DECLARE
  changed int;
  kept int;
BEGIN
  UPDATE "office" o SET "role_id" = NULL, "version" = o."version" + 1, "updated_at" = CURRENT_TIMESTAMP
  FROM "role" r
  WHERE r."tenant_id" = o."tenant_id" AND r."id" = o."role_id" AND r."is_system"
    AND ((o."key" = 'deputy_dean' AND r."key" = 'DEAN') OR (o."key" = 'deputy_department_head' AND r."key" = 'HOD'))
    AND o."version" = 1
    AND EXISTS (SELECT 1 FROM "institution_profile" p WHERE p."tenant_id" = o."tenant_id" AND p."profile"->'offices' @> jsonb_build_array(jsonb_build_object('key', o."key")))
    AND NOT EXISTS (SELECT 1 FROM "appointment" a WHERE a."tenant_id" = o."tenant_id" AND a."office_id" = o."id");
  GET DIAGNOSTICS changed = ROW_COUNT;
  SELECT count(*) INTO kept FROM "office" WHERE "key" IN ('deputy_dean', 'deputy_department_head') AND "role_id" IS NOT NULL;
  RAISE NOTICE 'spec 0044 D1: % deputy office(s) no longer grant a role; % kept as their institution has them', changed, kept;
END $$;

ALTER TABLE "institution_profile" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role" FORCE ROW LEVEL SECURITY;
ALTER TABLE "appointment" FORCE ROW LEVEL SECURITY;
ALTER TABLE "office" FORCE ROW LEVEL SECURITY;
