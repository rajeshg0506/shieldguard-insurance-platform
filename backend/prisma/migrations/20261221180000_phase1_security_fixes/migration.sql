-- Phase 1 additive security migration:
-- 1. User.passwordVersion for JWT session revocation
-- 2. PremiumPayment.billingPeriod + partial unique index to block duplicate open payments per period

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "passwordVersion" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "PremiumPayment"
  ADD COLUMN IF NOT EXISTS "billingPeriod" TEXT;

CREATE INDEX IF NOT EXISTS "PremiumPayment_policyId_billingPeriod_idx"
  ON "PremiumPayment"("policyId", "billingPeriod");

CREATE UNIQUE INDEX IF NOT EXISTS "PremiumPayment_policyId_billingPeriod_open_key"
  ON "PremiumPayment"("policyId", "billingPeriod")
  WHERE "billingPeriod" IS NOT NULL AND "paymentStatus" IN ('PENDING', 'OVERDUE');
