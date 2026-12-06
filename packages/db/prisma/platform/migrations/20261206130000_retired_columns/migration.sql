-- Spec 0043 Q18's Step 2, for the two retired platform columns (docs/07 §4): shard.is_active (spec 0039 Q-A12,
-- unused since `status`) and platform_user.totp_secret_enc (never used; spec 0028 Q2's PlatformMfaFactor holds the
-- factors).
-- migration-approved: both have been @ignore in the schema since 2026-12-01 (#214), so no client built since loads
-- them; the stack's rollback releases after this deploy (0722cf7, 95ab35e) were both built after that.

-- AlterTable
ALTER TABLE "platform_user" DROP COLUMN "totp_secret_enc";

-- AlterTable
ALTER TABLE "shard" DROP COLUMN "is_active";
