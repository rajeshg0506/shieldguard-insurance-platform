-- Step 0 hardening migration: prevent cascade deletion of financial records, documents, and customers.
-- All changes are constraint-only; no rows are modified or deleted.

ALTER TABLE "Customer" DROP CONSTRAINT IF EXISTS "Customer_userId_fkey";
ALTER TABLE "Customer"
  ADD CONSTRAINT "Customer_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Policy" DROP CONSTRAINT IF EXISTS "Policy_customerId_fkey";
ALTER TABLE "Policy"
  ADD CONSTRAINT "Policy_customerId_fkey"
  FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Claim" DROP CONSTRAINT IF EXISTS "Claim_policyId_fkey";
ALTER TABLE "Claim"
  ADD CONSTRAINT "Claim_policyId_fkey"
  FOREIGN KEY ("policyId") REFERENCES "Policy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PremiumPayment" DROP CONSTRAINT IF EXISTS "PremiumPayment_policyId_fkey";
ALTER TABLE "PremiumPayment"
  ADD CONSTRAINT "PremiumPayment_policyId_fkey"
  FOREIGN KEY ("policyId") REFERENCES "Policy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Document" DROP CONSTRAINT IF EXISTS "Document_customerId_fkey";
ALTER TABLE "Document"
  ADD CONSTRAINT "Document_customerId_fkey"
  FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
