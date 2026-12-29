-- Stage C follow-ups additive migration:
-- 1. User.tempPasswordExpiresAt (24h expiry for two-ADMIN temporary passwords)
-- 2. StaffInvitation.pendingTotpSecretEnc (enroll TOTP MFA during invitation acceptance)

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "tempPasswordExpiresAt" TIMESTAMP(3);

ALTER TABLE "StaffInvitation"
  ADD COLUMN IF NOT EXISTS "pendingTotpSecretEnc" TEXT;
