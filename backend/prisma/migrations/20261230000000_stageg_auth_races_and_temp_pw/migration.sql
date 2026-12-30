-- Stage G: pending invite TOTP expiry (G3) & requester-only temp password claim (G4)
ALTER TABLE "StaffInvitation"
  ADD COLUMN IF NOT EXISTS "pendingTotpSecretExpiresAt" TIMESTAMP(3);

ALTER TABLE "TempPasswordRequest"
  ADD COLUMN IF NOT EXISTS "deliveredVia" TEXT,
  ADD COLUMN IF NOT EXISTS "tempPasswordEnc" TEXT,
  ADD COLUMN IF NOT EXISTS "claimedAt" TIMESTAMP(3);
