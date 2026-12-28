-- Replace partial open-only unique index with a Prisma-managed UNIQUE constraint on (policyId, billingPeriod).
-- PostgreSQL treats NULLs as distinct, so legacy rows with billingPeriod IS NULL remain unaffected,
-- while any duplicate billingPeriod across PENDING, OVERDUE, and PAID is blocked at the database level
-- and tracked natively by Prisma so future migrations will never drop it.

DROP INDEX IF EXISTS "PremiumPayment_policyId_billingPeriod_open_key";
DROP INDEX IF EXISTS "PremiumPayment_policyId_billingPeriod_idx";

CREATE UNIQUE INDEX IF NOT EXISTS "PremiumPayment_policyId_billingPeriod_key"
  ON "PremiumPayment"("policyId", "billingPeriod");
