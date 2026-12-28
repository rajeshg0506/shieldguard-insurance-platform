-- Phase 2 additive migration: expanded roles, invitations, system config, proposals,
-- commissions, maker-checker fields, and dual claim approval.
-- Zero data resets or deletions.

-- Extend enums
ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'UNDERWRITER';
ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'CLAIMS_OFFICER';
ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'FINANCE';

ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'SECOND_APPROVAL_REQUIRED';

ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PROPOSAL_SUBMITTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PROPOSAL_UPDATED';

CREATE TYPE "ProposalStatus" AS ENUM ('PENDING', 'INFO_REQUESTED', 'APPROVED', 'REJECTED');

-- New table: StaffInvitation
CREATE TABLE "StaffInvitation" (
    "id" SERIAL NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" "UserRole" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdById" INTEGER NOT NULL,
    "acceptedUserId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StaffInvitation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "StaffInvitation_tokenHash_key" ON "StaffInvitation"("tokenHash");
CREATE UNIQUE INDEX "StaffInvitation_acceptedUserId_key" ON "StaffInvitation"("acceptedUserId");
CREATE INDEX "StaffInvitation_email_idx" ON "StaffInvitation"("email");
CREATE INDEX "StaffInvitation_expiresAt_idx" ON "StaffInvitation"("expiresAt");

ALTER TABLE "StaffInvitation" ADD CONSTRAINT "StaffInvitation_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StaffInvitation" ADD CONSTRAINT "StaffInvitation_acceptedUserId_fkey" FOREIGN KEY ("acceptedUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- New table: SystemConfig
CREATE TABLE "SystemConfig" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "valueType" TEXT NOT NULL DEFAULT 'string',
    "description" TEXT NOT NULL,
    "updatedById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SystemConfig_pkey" PRIMARY KEY ("key")
);

ALTER TABLE "SystemConfig" ADD CONSTRAINT "SystemConfig_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Seed configurable defaults (idempotent, review against current IRDAI & GST rules)
INSERT INTO "SystemConfig" ("key", "value", "valueType", "description", "updatedAt") VALUES
  ('claims.single_approval_limit_inr', '50000', 'number', 'Maximum claim approval amount (INR) a single CLAIMS_OFFICER may approve without a second officer', CURRENT_TIMESTAMP),
  ('policy.grace_days_monthly', '15', 'number', 'Grace period in days for monthly premium policies', CURRENT_TIMESTAMP),
  ('policy.grace_days_other', '30', 'number', 'Grace period in days for quarterly and annual premium policies', CURRENT_TIMESTAMP),
  ('policy.freelook_days_life_health', '30', 'number', 'Free-look cancellation window in days for individual life and health policies', CURRENT_TIMESTAMP),
  ('agent.commission_rate_bps', '1000', 'number', 'Default agent commission rate in basis points (1000 = 10.00%)', CURRENT_TIMESTAMP),
  ('auth.lockout_threshold', '5', 'number', 'Failed login attempts before temporary account lockout', CURRENT_TIMESTAMP),
  ('auth.lockout_minutes', '15', 'number', 'Temporary lockout duration in minutes', CURRENT_TIMESTAMP),
  ('auth.access_token_ttl', '15m', 'string', 'Access token lifetime', CURRENT_TIMESTAMP),
  ('auth.refresh_session_days', '7', 'number', 'Refresh session lifetime in days', CURRENT_TIMESTAMP),
  ('gst.health_individual_bps', '0', 'number', 'GST rate in basis points for individual Health insurance (0% exempt since 22 Sep 2025)', CURRENT_TIMESTAMP),
  ('gst.life_individual_bps', '0', 'number', 'GST rate in basis points for individual Life insurance (0% exempt since 22 Sep 2025)', CURRENT_TIMESTAMP),
  ('gst.auto_bps', '1800', 'number', 'GST rate in basis points for Auto insurance (1800 = 18.00%)', CURRENT_TIMESTAMP),
  ('gst.home_bps', '1800', 'number', 'GST rate in basis points for Home insurance (1800 = 18.00%)', CURRENT_TIMESTAMP),
  ('gst.travel_bps', '1800', 'number', 'GST rate in basis points for Travel insurance (1800 = 18.00%)', CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;

-- New table: Proposal
CREATE TABLE "Proposal" (
    "id" SERIAL NOT NULL,
    "proposalNumber" TEXT NOT NULL,
    "customerId" INTEGER NOT NULL,
    "planId" INTEGER,
    "policyType" TEXT NOT NULL,
    "requestedCoverage" DECIMAL(12,2) NOT NULL,
    "estimatedPremium" DECIMAL(12,2) NOT NULL,
    "billingCycle" "BillingCycle" NOT NULL DEFAULT 'ANNUAL',
    "notes" TEXT,
    "status" "ProposalStatus" NOT NULL DEFAULT 'PENDING',
    "createdById" INTEGER NOT NULL,
    "reviewedById" INTEGER,
    "reviewedAt" TIMESTAMP(3),
    "reviewNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Proposal_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Proposal_proposalNumber_key" ON "Proposal"("proposalNumber");
CREATE INDEX "Proposal_customerId_idx" ON "Proposal"("customerId");
CREATE INDEX "Proposal_status_idx" ON "Proposal"("status");
CREATE INDEX "Proposal_createdById_idx" ON "Proposal"("createdById");

ALTER TABLE "Proposal" ADD CONSTRAINT "Proposal_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Proposal" ADD CONSTRAINT "Proposal_planId_fkey" FOREIGN KEY ("planId") REFERENCES "PolicyPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Proposal" ADD CONSTRAINT "Proposal_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Proposal" ADD CONSTRAINT "Proposal_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable: Policy (maker-checker fields)
ALTER TABLE "Policy"
  ADD COLUMN IF NOT EXISTS "createdById" INTEGER,
  ADD COLUMN IF NOT EXISTS "approvedById" INTEGER,
  ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3);

ALTER TABLE "Policy" ADD CONSTRAINT "Policy_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Policy" ADD CONSTRAINT "Policy_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable: Claim (creator, dual-approval & payout fields)
ALTER TABLE "Claim"
  ADD COLUMN IF NOT EXISTS "createdById" INTEGER,
  ADD COLUMN IF NOT EXISTS "firstApproverId" INTEGER,
  ADD COLUMN IF NOT EXISTS "firstApprovedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "secondApproverId" INTEGER,
  ADD COLUMN IF NOT EXISTS "secondApprovedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "paidById" INTEGER,
  ADD COLUMN IF NOT EXISTS "paidAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "payoutRef" TEXT;

ALTER TABLE "Claim" ADD CONSTRAINT "Claim_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_firstApproverId_fkey" FOREIGN KEY ("firstApproverId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_secondApproverId_fkey" FOREIGN KEY ("secondApproverId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_paidById_fkey" FOREIGN KEY ("paidById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable: PremiumPayment (offline two-person verification, refund, reconciliation)
ALTER TABLE "PremiumPayment"
  ADD COLUMN IF NOT EXISTS "isOffline" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "createdById" INTEGER,
  ADD COLUMN IF NOT EXISTS "recordedById" INTEGER,
  ADD COLUMN IF NOT EXISTS "verifiedById" INTEGER,
  ADD COLUMN IF NOT EXISTS "verifiedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "proofDocumentId" INTEGER,
  ADD COLUMN IF NOT EXISTS "refundedAmount" DECIMAL(12,2),
  ADD COLUMN IF NOT EXISTS "refundRef" TEXT,
  ADD COLUMN IF NOT EXISTS "refundedById" INTEGER,
  ADD COLUMN IF NOT EXISTS "refundedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reconciledById" INTEGER,
  ADD COLUMN IF NOT EXISTS "reconciledAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "PremiumPayment_isOffline_paymentStatus_idx" ON "PremiumPayment"("isOffline", "paymentStatus");

ALTER TABLE "PremiumPayment" ADD CONSTRAINT "PremiumPayment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PremiumPayment" ADD CONSTRAINT "PremiumPayment_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PremiumPayment" ADD CONSTRAINT "PremiumPayment_verifiedById_fkey" FOREIGN KEY ("verifiedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PremiumPayment" ADD CONSTRAINT "PremiumPayment_refundedById_fkey" FOREIGN KEY ("refundedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PremiumPayment" ADD CONSTRAINT "PremiumPayment_reconciledById_fkey" FOREIGN KEY ("reconciledById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PremiumPayment" ADD CONSTRAINT "PremiumPayment_proofDocumentId_fkey" FOREIGN KEY ("proofDocumentId") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- New table: Commission
CREATE TABLE "Commission" (
    "id" SERIAL NOT NULL,
    "agentId" INTEGER NOT NULL,
    "policyId" INTEGER NOT NULL,
    "paymentId" INTEGER,
    "rateBps" INTEGER NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'EARNED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Commission_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Commission_policyId_paymentId_key" ON "Commission"("policyId", "paymentId");
CREATE INDEX "Commission_agentId_idx" ON "Commission"("agentId");

ALTER TABLE "Commission" ADD CONSTRAINT "Commission_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Commission" ADD CONSTRAINT "Commission_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "Policy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Commission" ADD CONSTRAINT "Commission_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "PremiumPayment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
