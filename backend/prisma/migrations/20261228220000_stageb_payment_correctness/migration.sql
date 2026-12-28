-- Stage B additive migration:
-- 1. User.mustResetPassword flag (for forced reset after legacy demo password check)
-- 2. PaymentRefund table with unique gatewayRefundId (cumulative idempotent refunds)
-- 3. ReconciliationMismatch maker-checker resolution columns & metadata

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "mustResetPassword" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "PaymentRefund" (
  "id" SERIAL NOT NULL,
  "paymentId" INTEGER NOT NULL,
  "gatewayRefundId" TEXT,
  "amount" DECIMAL(12,2) NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'WEBHOOK',
  "reference" TEXT,
  "createdById" INTEGER,
  "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "PaymentRefund_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PaymentRefund_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "PremiumPayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "PaymentRefund_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "PaymentRefund_gatewayRefundId_key" ON "PaymentRefund"("gatewayRefundId");
CREATE INDEX IF NOT EXISTS "PaymentRefund_paymentId_idx" ON "PaymentRefund"("paymentId");

ALTER TABLE "ReconciliationMismatch"
  ADD COLUMN IF NOT EXISTS "proposedAction" TEXT,
  ADD COLUMN IF NOT EXISTS "proposedById" INTEGER,
  ADD COLUMN IF NOT EXISTS "proposedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "proposedNote" TEXT,
  ADD COLUMN IF NOT EXISTS "approvedById" INTEGER,
  ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "metadata" JSONB;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReconciliationMismatch_proposedById_fkey') THEN
    ALTER TABLE "ReconciliationMismatch"
      ADD CONSTRAINT "ReconciliationMismatch_proposedById_fkey"
      FOREIGN KEY ("proposedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReconciliationMismatch_approvedById_fkey') THEN
    ALTER TABLE "ReconciliationMismatch"
      ADD CONSTRAINT "ReconciliationMismatch_approvedById_fkey"
      FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END
$$;
