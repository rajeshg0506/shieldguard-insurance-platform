-- CreateEnum
CREATE TYPE "BillingCycle" AS ENUM ('MONTHLY', 'QUARTERLY', 'ANNUAL');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CARD', 'BANK_TRANSFER', 'UPI', 'CASH', 'CHECK');

-- CreateEnum
CREATE TYPE "DocumentCategory" AS ENUM ('KYC', 'POLICY', 'CLAIM', 'PAYMENT', 'OTHER');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM (
  'POLICY_CREATED',
  'POLICY_RENEWED',
  'POLICY_EXPIRING',
  'POLICY_CANCELLED',
  'CLAIM_SUBMITTED',
  'CLAIM_UPDATED',
  'PAYMENT_RECEIVED',
  'PAYMENT_OVERDUE',
  'SYSTEM'
);

-- AlterEnum
ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'UNDER_REVIEW';

-- AlterTable: User
ALTER TABLE "User"
  ALTER COLUMN "role" SET DEFAULT 'CUSTOMER',
  ADD COLUMN IF NOT EXISTS "isActive" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "lastLoginAt" TIMESTAMP(3);

-- AlterTable: Customer
ALTER TABLE "Customer"
  ADD COLUMN IF NOT EXISTS "agentId" INTEGER,
  ADD COLUMN IF NOT EXISTS "emergencyContact" TEXT,
  ADD COLUMN IF NOT EXISTS "nationalId" TEXT;

-- CreateTable: PolicyPlan
CREATE TABLE "PolicyPlan" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "policyType" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "baseAnnualRate" DECIMAL(12,2) NOT NULL,
    "minCoverage" DECIMAL(12,2) NOT NULL,
    "maxCoverage" DECIMAL(12,2) NOT NULL,
    "defaultDeductible" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "durationMonths" INTEGER NOT NULL DEFAULT 12,
    "features" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PolicyPlan_pkey" PRIMARY KEY ("id")
);

-- AlterTable: Policy
ALTER TABLE "Policy"
  ALTER COLUMN "premiumAmount" TYPE DECIMAL(12,2) USING ROUND("premiumAmount"::numeric, 2),
  ALTER COLUMN "status" SET DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS "planId" INTEGER,
  ADD COLUMN IF NOT EXISTS "renewedFromId" INTEGER,
  ADD COLUMN IF NOT EXISTS "coverageAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "deductible" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "billingCycle" "BillingCycle" NOT NULL DEFAULT 'ANNUAL',
  ADD COLUMN IF NOT EXISTS "notes" TEXT,
  ADD COLUMN IF NOT EXISTS "cancellationReason" TEXT,
  ADD COLUMN IF NOT EXISTS "cancelledAt" TIMESTAMP(3);

-- AlterTable: Claim (with safe backfill for existing rows)
ALTER TABLE "Claim"
  ALTER COLUMN "claimAmount" TYPE DECIMAL(12,2) USING ROUND("claimAmount"::numeric, 2),
  ALTER COLUMN "status" SET DEFAULT 'PENDING',
  ADD COLUMN IF NOT EXISTS "claimNumber" TEXT,
  ADD COLUMN IF NOT EXISTS "approvedAmount" DECIMAL(12,2),
  ADD COLUMN IF NOT EXISTS "incidentDate" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reviewNotes" TEXT,
  ADD COLUMN IF NOT EXISTS "reviewedById" INTEGER,
  ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3);

UPDATE "Claim" SET "claimNumber" = 'CLM-LEGACY-' || "id" WHERE "claimNumber" IS NULL;
ALTER TABLE "Claim" ALTER COLUMN "claimNumber" SET NOT NULL;

-- AlterTable: PremiumPayment (with safe backfill for existing rows)
ALTER TABLE "PremiumPayment"
  ALTER COLUMN "amount" TYPE DECIMAL(12,2) USING ROUND("amount"::numeric, 2),
  ALTER COLUMN "paymentStatus" SET DEFAULT 'PENDING',
  ADD COLUMN IF NOT EXISTS "receiptNumber" TEXT,
  ADD COLUMN IF NOT EXISTS "dueDate" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "paymentMethod" "PaymentMethod" NOT NULL DEFAULT 'BANK_TRANSFER',
  ADD COLUMN IF NOT EXISTS "transactionRef" TEXT,
  ADD COLUMN IF NOT EXISTS "notes" TEXT;

UPDATE "PremiumPayment" SET "receiptNumber" = 'RCP-LEGACY-' || "id" WHERE "receiptNumber" IS NULL;
ALTER TABLE "PremiumPayment" ALTER COLUMN "receiptNumber" SET NOT NULL;

-- AlterTable: Document (with safe backfill for existing rows)
ALTER TABLE "Document"
  ADD COLUMN IF NOT EXISTS "policyId" INTEGER,
  ADD COLUMN IF NOT EXISTS "claimId" INTEGER,
  ADD COLUMN IF NOT EXISTS "uploadedById" INTEGER,
  ADD COLUMN IF NOT EXISTS "storedName" TEXT,
  ADD COLUMN IF NOT EXISTS "mimeType" TEXT NOT NULL DEFAULT 'application/octet-stream',
  ADD COLUMN IF NOT EXISTS "fileSize" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "category" "DocumentCategory" NOT NULL DEFAULT 'OTHER';

UPDATE "Document" SET "storedName" = 'legacy-' || "id" || '-' || "fileName" WHERE "storedName" IS NULL;
ALTER TABLE "Document" ALTER COLUMN "storedName" SET NOT NULL;

-- CreateTable: Notification
CREATE TABLE "Notification" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "type" "NotificationType" NOT NULL DEFAULT 'SYSTEM',
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "entityType" TEXT,
    "entityId" INTEGER,
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable: AuditLog
CREATE TABLE "AuditLog" (
    "id" SERIAL NOT NULL,
    "actorId" INTEGER,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" INTEGER,
    "metadata" JSONB,
    "ipAddress" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "User_role_idx" ON "User"("role");
CREATE INDEX "Customer_agentId_idx" ON "Customer"("agentId");
CREATE UNIQUE INDEX "PolicyPlan_code_key" ON "PolicyPlan"("code");
CREATE INDEX "PolicyPlan_policyType_isActive_idx" ON "PolicyPlan"("policyType", "isActive");
CREATE INDEX "Policy_customerId_idx" ON "Policy"("customerId");
CREATE INDEX "Policy_status_idx" ON "Policy"("status");
CREATE INDEX "Policy_endDate_idx" ON "Policy"("endDate");
CREATE INDEX "Policy_policyType_idx" ON "Policy"("policyType");
CREATE UNIQUE INDEX "Claim_claimNumber_key" ON "Claim"("claimNumber");
CREATE INDEX "Claim_policyId_idx" ON "Claim"("policyId");
CREATE INDEX "Claim_status_idx" ON "Claim"("status");
CREATE INDEX "Claim_submissionDate_idx" ON "Claim"("submissionDate");
CREATE UNIQUE INDEX "PremiumPayment_receiptNumber_key" ON "PremiumPayment"("receiptNumber");
CREATE INDEX "PremiumPayment_policyId_idx" ON "PremiumPayment"("policyId");
CREATE INDEX "PremiumPayment_paymentStatus_idx" ON "PremiumPayment"("paymentStatus");
CREATE INDEX "PremiumPayment_dueDate_idx" ON "PremiumPayment"("dueDate");
CREATE INDEX "PremiumPayment_paymentDate_idx" ON "PremiumPayment"("paymentDate");
CREATE UNIQUE INDEX "Document_storedName_key" ON "Document"("storedName");
CREATE INDEX "Document_customerId_idx" ON "Document"("customerId");
CREATE INDEX "Document_policyId_idx" ON "Document"("policyId");
CREATE INDEX "Document_claimId_idx" ON "Document"("claimId");
CREATE INDEX "Notification_userId_isRead_idx" ON "Notification"("userId", "isRead");
CREATE INDEX "Notification_createdAt_idx" ON "Notification"("createdAt");
CREATE INDEX "AuditLog_entityType_entityId_idx" ON "AuditLog"("entityType", "entityId");
CREATE INDEX "AuditLog_actorId_idx" ON "AuditLog"("actorId");
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Policy" ADD CONSTRAINT "Policy_planId_fkey" FOREIGN KEY ("planId") REFERENCES "PolicyPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Policy" ADD CONSTRAINT "Policy_renewedFromId_fkey" FOREIGN KEY ("renewedFromId") REFERENCES "Policy"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Document" ADD CONSTRAINT "Document_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "Policy"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Document" ADD CONSTRAINT "Document_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Document" ADD CONSTRAINT "Document_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
