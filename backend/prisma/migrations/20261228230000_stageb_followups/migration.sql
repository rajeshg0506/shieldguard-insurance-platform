-- Stage B follow-ups additive migration:
-- 1. PaymentStatus VOID + voidReason/voidedAt/voidedById on PremiumPayment (never delete payment rows)
-- 2. TempPasswordRequest table for two-ADMIN temporary password resets

ALTER TYPE "PaymentStatus" ADD VALUE IF NOT EXISTS 'VOID';

ALTER TABLE "PremiumPayment"
  ADD COLUMN IF NOT EXISTS "voidReason" TEXT,
  ADD COLUMN IF NOT EXISTS "voidedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "voidedById" INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PremiumPayment_voidedById_fkey') THEN
    ALTER TABLE "PremiumPayment"
      ADD CONSTRAINT "PremiumPayment_voidedById_fkey"
      FOREIGN KEY ("voidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS "TempPasswordRequest" (
  "id" SERIAL NOT NULL,
  "userId" INTEGER NOT NULL,
  "requestedById" INTEGER NOT NULL,
  "approvedById" INTEGER,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "reason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvedAt" TIMESTAMP(3),

  CONSTRAINT "TempPasswordRequest_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TempPasswordRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TempPasswordRequest_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TempPasswordRequest_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "TempPasswordRequest_userId_status_idx" ON "TempPasswordRequest"("userId", "status");
