-- CreateEnum
CREATE TYPE "EndorsementType" AS ENUM ('ADDRESS_CHANGE', 'PHONE_CHANGE', 'EMERGENCY_CONTACT_CHANGE', 'NOMINEE_CHANGE', 'COVERAGE_CHANGE', 'ADD_ON_CHANGE', 'CORRECTION');

-- CreateEnum
CREATE TYPE "EndorsementStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "GrievanceCategory" AS ENUM ('CLAIM_DELAY', 'CLAIM_REJECTION', 'POLICY_SERVICE', 'PAYMENT_ISSUE', 'KYC_ISSUE', 'PRIVACY', 'OTHER');

-- CreateEnum
CREATE TYPE "GrievancePriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "GrievanceStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'ESCALATED', 'RESOLVED', 'CLOSED');

-- CreateEnum
CREATE TYPE "PrivacyRequestType" AS ENUM ('EXPORT', 'ERASURE');

-- CreateEnum
CREATE TYPE "PrivacyRequestStatus" AS ENUM ('PENDING', 'IN_REVIEW', 'COMPLETED', 'PARTIALLY_COMPLETED', 'REJECTED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationType" ADD VALUE 'ENDORSEMENT_UPDATED';
ALTER TYPE "NotificationType" ADD VALUE 'GRIEVANCE_UPDATED';
ALTER TYPE "NotificationType" ADD VALUE 'GRIEVANCE_ESCALATED';
ALTER TYPE "NotificationType" ADD VALUE 'PRIVACY_UPDATED';

-- AlterTable
ALTER TABLE "CancellationRequest" ADD COLUMN     "anchorBasis" TEXT NOT NULL DEFAULT 'ISSUE_DATE',
ADD COLUMN     "anchorDate" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "anonymizedAt" TIMESTAMP(3),
ADD COLUMN     "isAnonymized" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Policy" ADD COLUMN     "issuedAt" TIMESTAMP(3),
ADD COLUMN     "ncbDiscountAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "ncbPercent" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "renewalSequence" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "EndorsementRequest" (
    "id" SERIAL NOT NULL,
    "requestNumber" TEXT NOT NULL,
    "policyId" INTEGER NOT NULL,
    "createdById" INTEGER NOT NULL,
    "endorsementType" "EndorsementType" NOT NULL,
    "isFinancial" BOOLEAN NOT NULL DEFAULT false,
    "currentSnapshot" JSONB NOT NULL,
    "requestedChanges" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "premiumDelta" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "gstDelta" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "totalDelta" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "status" "EndorsementStatus" NOT NULL DEFAULT 'PENDING',
    "reviewedById" INTEGER,
    "reviewedAt" TIMESTAMP(3),
    "reviewNotes" TEXT,
    "appliedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EndorsementRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrievanceTicket" (
    "id" SERIAL NOT NULL,
    "ticketNumber" TEXT NOT NULL,
    "customerId" INTEGER NOT NULL,
    "policyId" INTEGER,
    "claimId" INTEGER,
    "createdById" INTEGER NOT NULL,
    "assignedToId" INTEGER,
    "category" "GrievanceCategory" NOT NULL,
    "priority" "GrievancePriority" NOT NULL DEFAULT 'NORMAL',
    "subject" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" "GrievanceStatus" NOT NULL DEFAULT 'OPEN',
    "slaHours" INTEGER NOT NULL,
    "slaDueAt" TIMESTAMP(3) NOT NULL,
    "escalationLevel" INTEGER NOT NULL DEFAULT 0,
    "escalatedAt" TIMESTAMP(3),
    "escalationReason" TEXT,
    "resolutionSummary" TEXT,
    "resolvedById" INTEGER,
    "resolvedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GrievanceTicket_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GrievanceMessage" (
    "id" SERIAL NOT NULL,
    "ticketId" INTEGER NOT NULL,
    "authorId" INTEGER,
    "authorRole" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "isInternal" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrievanceMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsentRecord" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "customerId" INTEGER,
    "purpose" TEXT NOT NULL,
    "policyVersion" TEXT NOT NULL,
    "granted" BOOLEAN NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "source" TEXT NOT NULL DEFAULT 'WEB_UI',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConsentRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrivacyRequest" (
    "id" SERIAL NOT NULL,
    "requestNumber" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "customerId" INTEGER,
    "requestType" "PrivacyRequestType" NOT NULL,
    "status" "PrivacyRequestStatus" NOT NULL DEFAULT 'PENDING',
    "reason" TEXT,
    "createdById" INTEGER NOT NULL,
    "reviewedById" INTEGER,
    "reviewedAt" TIMESTAMP(3),
    "reviewNotes" TEXT,
    "retainedSummary" JSONB,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PrivacyRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EndorsementRequest_requestNumber_key" ON "EndorsementRequest"("requestNumber");

-- CreateIndex
CREATE INDEX "EndorsementRequest_policyId_idx" ON "EndorsementRequest"("policyId");

-- CreateIndex
CREATE INDEX "EndorsementRequest_status_idx" ON "EndorsementRequest"("status");

-- CreateIndex
CREATE INDEX "EndorsementRequest_createdById_idx" ON "EndorsementRequest"("createdById");

-- CreateIndex
CREATE UNIQUE INDEX "GrievanceTicket_ticketNumber_key" ON "GrievanceTicket"("ticketNumber");

-- CreateIndex
CREATE INDEX "GrievanceTicket_customerId_idx" ON "GrievanceTicket"("customerId");

-- CreateIndex
CREATE INDEX "GrievanceTicket_status_slaDueAt_idx" ON "GrievanceTicket"("status", "slaDueAt");

-- CreateIndex
CREATE INDEX "GrievanceTicket_assignedToId_idx" ON "GrievanceTicket"("assignedToId");

-- CreateIndex
CREATE INDEX "GrievanceMessage_ticketId_createdAt_idx" ON "GrievanceMessage"("ticketId", "createdAt");

-- CreateIndex
CREATE INDEX "ConsentRecord_customerId_idx" ON "ConsentRecord"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "ConsentRecord_userId_purpose_policyVersion_key" ON "ConsentRecord"("userId", "purpose", "policyVersion");

-- CreateIndex
CREATE UNIQUE INDEX "PrivacyRequest_requestNumber_key" ON "PrivacyRequest"("requestNumber");

-- CreateIndex
CREATE INDEX "PrivacyRequest_userId_idx" ON "PrivacyRequest"("userId");

-- CreateIndex
CREATE INDEX "PrivacyRequest_status_idx" ON "PrivacyRequest"("status");

-- AddForeignKey
ALTER TABLE "EndorsementRequest" ADD CONSTRAINT "EndorsementRequest_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "Policy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EndorsementRequest" ADD CONSTRAINT "EndorsementRequest_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EndorsementRequest" ADD CONSTRAINT "EndorsementRequest_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrievanceTicket" ADD CONSTRAINT "GrievanceTicket_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrievanceTicket" ADD CONSTRAINT "GrievanceTicket_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "Policy"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrievanceTicket" ADD CONSTRAINT "GrievanceTicket_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrievanceTicket" ADD CONSTRAINT "GrievanceTicket_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrievanceTicket" ADD CONSTRAINT "GrievanceTicket_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrievanceTicket" ADD CONSTRAINT "GrievanceTicket_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrievanceMessage" ADD CONSTRAINT "GrievanceMessage_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "GrievanceTicket"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrievanceMessage" ADD CONSTRAINT "GrievanceMessage_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsentRecord" ADD CONSTRAINT "ConsentRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsentRecord" ADD CONSTRAINT "ConsentRecord_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrivacyRequest" ADD CONSTRAINT "PrivacyRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrivacyRequest" ADD CONSTRAINT "PrivacyRequest_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrivacyRequest" ADD CONSTRAINT "PrivacyRequest_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrivacyRequest" ADD CONSTRAINT "PrivacyRequest_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill Policy.issuedAt for existing rows (additive, preserves existing data)
UPDATE "Policy" SET "issuedAt" = "createdAt" WHERE "issuedAt" IS NULL;

-- Seed Phase 4C-2 SystemConfig keys
INSERT INTO "SystemConfig" ("key", "value", "valueType", "description", "createdAt", "updatedAt") VALUES
  ('policy.freelook_start_basis', 'ISSUE_DATE', 'enum', 'Date the free-look window counts from: ISSUE_DATE or START_DATE', NOW(), NOW()),
  ('policy.ncb_step_percent', '10', 'number', 'No-Claim Bonus increment (%) per claim-free non-life renewal', NOW(), NOW()),
  ('policy.ncb_max_percent', '50', 'number', 'Maximum cumulative No-Claim Bonus (%)', NOW(), NOW()),
  ('policy.renewal_window_days_before', '60', 'number', 'Days before policy end date when renewal becomes available', NOW(), NOW()),
  ('grievance.sla_hours', '336', 'number', 'Default grievance resolution SLA in hours (336h = 14 days IRDAI reference)', NOW(), NOW()),
  ('privacy.retention_years', '7', 'number', 'Minimum statutory retention period in years for financial/policy records', NOW(), NOW()),
  ('privacy.notice_version', '1.0', 'string', 'Active privacy notice version linked to consent records', NOW(), NOW())
ON CONFLICT ("key") DO NOTHING;
