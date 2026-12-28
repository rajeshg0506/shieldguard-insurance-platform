-- Phase 4A additive migration: quotes, KYC, proposal declarations & nominees,
-- policy proposalId link (for two-person proposal approval -> policy issuance),
-- policy nominees, and PremiumSchedule (grace, lapse, revival, reminders).

-- Extend enums
ALTER TYPE "PolicyStatus" ADD VALUE IF NOT EXISTS 'PENDING_PAYMENT';
ALTER TYPE "PolicyStatus" ADD VALUE IF NOT EXISTS 'LAPSED';

ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'POLICY_LAPSED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'POLICY_REVIVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'KYC_UPDATED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PAYMENT_REMINDER';

-- New enums
CREATE TYPE "KycStatus" AS ENUM ('PENDING', 'SUBMITTED', 'VERIFIED', 'REJECTED');
CREATE TYPE "ScheduleStatus" AS ENUM ('UPCOMING', 'DUE', 'GRACE', 'PAID', 'LAPSED');
CREATE TYPE "QuoteStatus" AS ENUM ('ACTIVE', 'EXPIRED', 'CONVERTED');

-- Additive columns on PolicyPlan
ALTER TABLE "PolicyPlan"
  ADD COLUMN IF NOT EXISTS "gstConfigKey" TEXT;

-- Create Quote table
CREATE TABLE "Quote" (
    "id" SERIAL NOT NULL,
    "quoteNumber" TEXT NOT NULL,
    "customerId" INTEGER,
    "planId" INTEGER NOT NULL,
    "createdById" INTEGER,
    "policyType" TEXT NOT NULL,
    "coverageAmount" DECIMAL(12,2) NOT NULL,
    "deductible" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "insuredAge" INTEGER NOT NULL,
    "billingCycle" "BillingCycle" NOT NULL DEFAULT 'ANNUAL',
    "durationMonths" INTEGER NOT NULL DEFAULT 12,
    "addOns" JSONB,
    "noClaimBonusBps" INTEGER NOT NULL DEFAULT 0,
    "gstRateBps" INTEGER NOT NULL DEFAULT 0,
    "basePremium" DECIMAL(12,2) NOT NULL,
    "addOnsTotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "discountTotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "ncbDiscount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "taxableAmount" DECIMAL(12,2) NOT NULL,
    "gstAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "annualPremium" DECIMAL(12,2) NOT NULL,
    "totalTermPremium" DECIMAL(12,2) NOT NULL,
    "installments" INTEGER NOT NULL DEFAULT 1,
    "perInstallmentAmount" DECIMAL(12,2) NOT NULL,
    "breakdown" JSONB NOT NULL,
    "status" "QuoteStatus" NOT NULL DEFAULT 'ACTIVE',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Quote_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Quote_quoteNumber_key" ON "Quote"("quoteNumber");
CREATE INDEX "Quote_customerId_idx" ON "Quote"("customerId");
CREATE INDEX "Quote_status_idx" ON "Quote"("status");
CREATE INDEX "Quote_expiresAt_idx" ON "Quote"("expiresAt");

ALTER TABLE "Quote" ADD CONSTRAINT "Quote_customerId_fkey"
  FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_planId_fkey"
  FOREIGN KEY ("planId") REFERENCES "PolicyPlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Create KycRecord table
CREATE TABLE "KycRecord" (
    "id" SERIAL NOT NULL,
    "customerId" INTEGER NOT NULL,
    "documentType" TEXT NOT NULL,
    "documentNumberMasked" TEXT NOT NULL,
    "documentId" INTEGER,
    "status" "KycStatus" NOT NULL DEFAULT 'PENDING',
    "submittedById" INTEGER,
    "submittedAt" TIMESTAMP(3),
    "verifiedById" INTEGER,
    "verifiedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KycRecord_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "KycRecord_customerId_key" ON "KycRecord"("customerId");
CREATE INDEX "KycRecord_status_idx" ON "KycRecord"("status");

ALTER TABLE "KycRecord" ADD CONSTRAINT "KycRecord_customerId_fkey"
  FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "KycRecord" ADD CONSTRAINT "KycRecord_documentId_fkey"
  FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "KycRecord" ADD CONSTRAINT "KycRecord_submittedById_fkey"
  FOREIGN KEY ("submittedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "KycRecord" ADD CONSTRAINT "KycRecord_verifiedById_fkey"
  FOREIGN KEY ("verifiedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Additive columns on Proposal
ALTER TABLE "Proposal"
  ADD COLUMN IF NOT EXISTS "quoteId" INTEGER,
  ADD COLUMN IF NOT EXISTS "netPremium" DECIMAL(12,2),
  ADD COLUMN IF NOT EXISTS "gstRateBps" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "gstAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "pricingBreakdown" JSONB,
  ADD COLUMN IF NOT EXISTS "declarations" JSONB,
  ADD COLUMN IF NOT EXISTS "kycVerifiedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "Proposal_quoteId_key" ON "Proposal"("quoteId");
ALTER TABLE "Proposal" ADD CONSTRAINT "Proposal_quoteId_fkey"
  FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Create ProposalNominee table
CREATE TABLE "ProposalNominee" (
    "id" SERIAL NOT NULL,
    "proposalId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "relationship" TEXT NOT NULL,
    "dob" TIMESTAMP(3) NOT NULL,
    "sharePercent" INTEGER NOT NULL,
    "guardianName" TEXT,
    "phone" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProposalNominee_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ProposalNominee_proposalId_idx" ON "ProposalNominee"("proposalId");
ALTER TABLE "ProposalNominee" ADD CONSTRAINT "ProposalNominee_proposalId_fkey"
  FOREIGN KEY ("proposalId") REFERENCES "Proposal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Additive columns on Policy
ALTER TABLE "Policy"
  ADD COLUMN IF NOT EXISTS "proposalId" INTEGER,
  ADD COLUMN IF NOT EXISTS "netPremium" DECIMAL(12,2),
  ADD COLUMN IF NOT EXISTS "gstRateBps" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "gstAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "pricingBreakdown" JSONB,
  ADD COLUMN IF NOT EXISTS "paymentConfirmedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lapsedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "revivedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "revivalNotes" TEXT;

CREATE UNIQUE INDEX "Policy_proposalId_key" ON "Policy"("proposalId");
ALTER TABLE "Policy" ADD CONSTRAINT "Policy_proposalId_fkey"
  FOREIGN KEY ("proposalId") REFERENCES "Proposal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Create PolicyNominee table
CREATE TABLE "PolicyNominee" (
    "id" SERIAL NOT NULL,
    "policyId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "relationship" TEXT NOT NULL,
    "dob" TIMESTAMP(3) NOT NULL,
    "sharePercent" INTEGER NOT NULL,
    "guardianName" TEXT,
    "phone" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PolicyNominee_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PolicyNominee_policyId_idx" ON "PolicyNominee"("policyId");
ALTER TABLE "PolicyNominee" ADD CONSTRAINT "PolicyNominee_policyId_fkey"
  FOREIGN KEY ("policyId") REFERENCES "Policy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Create PremiumSchedule table
CREATE TABLE "PremiumSchedule" (
    "id" SERIAL NOT NULL,
    "policyId" INTEGER NOT NULL,
    "installmentNo" INTEGER NOT NULL,
    "billingPeriod" TEXT NOT NULL,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "graceUntil" TIMESTAMP(3) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "gstAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "status" "ScheduleStatus" NOT NULL DEFAULT 'UPCOMING',
    "paidPaymentId" INTEGER,
    "paidAt" TIMESTAMP(3),
    "reminderSentAt" TIMESTAMP(3),
    "lastReminderAt" TIMESTAMP(3),
    "reminderCount" INTEGER NOT NULL DEFAULT 0,
    "lapsedAt" TIMESTAMP(3),
    "revivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PremiumSchedule_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PremiumSchedule_policyId_installmentNo_key" ON "PremiumSchedule"("policyId", "installmentNo");
CREATE UNIQUE INDEX "PremiumSchedule_policyId_billingPeriod_key" ON "PremiumSchedule"("policyId", "billingPeriod");
CREATE INDEX "PremiumSchedule_status_dueDate_idx" ON "PremiumSchedule"("status", "dueDate");
CREATE INDEX "PremiumSchedule_status_graceUntil_idx" ON "PremiumSchedule"("status", "graceUntil");

ALTER TABLE "PremiumSchedule" ADD CONSTRAINT "PremiumSchedule_policyId_fkey"
  FOREIGN KEY ("policyId") REFERENCES "Policy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PremiumSchedule" ADD CONSTRAINT "PremiumSchedule_paidPaymentId_fkey"
  FOREIGN KEY ("paidPaymentId") REFERENCES "PremiumPayment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Seed new Phase 4A configurable rules safely
INSERT INTO "SystemConfig" ("key", "value", "valueType", "description", "updatedAt")
VALUES
  ('quote.expiry_days', '7', 'number', 'Days before a saved quote expires', NOW()),
  ('policy.reminder_days_before_due', '7', 'number', 'Days before installment due date to queue reminder email', NOW()),
  ('policy.revival_window_days', '180', 'number', 'Maximum days after lapse during which a policy may be revived', NOW())
ON CONFLICT ("key") DO NOTHING;
