-- Stage C additive migration:
-- 1. User per-account MFA lockout counters + unenrolled staff grace deadline
-- 2. MfaRecoveryCode.codePrefix indexed HMAC prefix (constant-cost recovery lookup)
-- 3. MfaChallenge table (single-use jti + attempt cap)
-- 4. MfaResetRequest table (two-ADMIN MFA reset workflow)

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "mfaFailedAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "mfaLockoutUntil" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "mfaGraceExpiresAt" TIMESTAMP(3);

ALTER TABLE "MfaRecoveryCode"
  ADD COLUMN IF NOT EXISTS "codePrefix" TEXT;

CREATE INDEX IF NOT EXISTS "MfaRecoveryCode_userId_codePrefix_idx"
  ON "MfaRecoveryCode"("userId", "codePrefix");

CREATE TABLE IF NOT EXISTS "MfaChallenge" (
  "id" SERIAL NOT NULL,
  "jti" TEXT NOT NULL,
  "userId" INTEGER NOT NULL,
  "purpose" TEXT NOT NULL,
  "attemptsUsed" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "MfaChallenge_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MfaChallenge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "MfaChallenge_jti_key" ON "MfaChallenge"("jti");
CREATE INDEX IF NOT EXISTS "MfaChallenge_userId_expiresAt_idx" ON "MfaChallenge"("userId", "expiresAt");

CREATE TABLE IF NOT EXISTS "MfaResetRequest" (
  "id" SERIAL NOT NULL,
  "userId" INTEGER NOT NULL,
  "requestedById" INTEGER NOT NULL,
  "approvedById" INTEGER,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "reason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvedAt" TIMESTAMP(3),

  CONSTRAINT "MfaResetRequest_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MfaResetRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "MfaResetRequest_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "MfaResetRequest_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "MfaResetRequest_userId_status_idx" ON "MfaResetRequest"("userId", "status");
