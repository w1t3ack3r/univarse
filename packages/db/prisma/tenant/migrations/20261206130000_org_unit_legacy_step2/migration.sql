-- Spec 0043 Q18 (spec 0042 Q16): the second step of the old org_unit columns' contract.
-- migration-approved: drops "kind", "type" and "status", unread and unwritten since Step 1 (20261130120000, release
-- 95ab35e and later). The stack's rollback releases after this deploy are 0722cf7 and 95ab35e, both Step 1's or
-- later, whose clients never load these columns (@ignore). Nothing else uses them: no index, trigger, view or policy.

-- AlterTable
ALTER TABLE "org_unit" DROP COLUMN "kind",
DROP COLUMN "status",
DROP COLUMN "type";

-- DropEnum
DROP TYPE "OrgUnitKind";

-- DropEnum
DROP TYPE "OrgUnitType";
