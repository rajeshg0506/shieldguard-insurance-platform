-- Phase 3 additive migration: snapshot claim approval limit and record both approvers' amounts.

ALTER TABLE "Claim"
  ADD COLUMN IF NOT EXISTS "approvalLimitSnapshot" DECIMAL(12,2),
  ADD COLUMN IF NOT EXISTS "firstApprovedAmount" DECIMAL(12,2),
  ADD COLUMN IF NOT EXISTS "secondApprovedAmount" DECIMAL(12,2);
