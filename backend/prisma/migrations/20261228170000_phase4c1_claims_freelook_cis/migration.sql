-- Phase 4C-1 additive migration: full claim lifecycle statuses, ClaimStatusHistory,
-- ClaimDocumentRequest, deductible & duplicate-claim columns, and CancellationRequest (free-look).

ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'INTIMATED';
ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'DOCUMENTS_PENDING';
ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'ASSESSMENT';
ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'PARTIALLY_APPROVED';
ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'PAYOUT_PENDING';
ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'PAID';
ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'CLOSED';

CREATE TYPE "CancellationStatus" AS ENUM ('PENDING_REVIEW', 'APPROVED_PENDING_PAYOUT', 'REFUND_PAID', 'REJECTED');

-- Additive columns on Claim
ALTER TABLE "Claim"
  ADD COLUMN IF NOT EXISTS "deductibleApplied" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "netApprovedAmount" DECIMAL(12,2),
  ADD COLUMN IF NOT EXISTS "isPotentialDuplicate" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "duplicateOfClaimId" INTEGER,
  ADD COLUMN IF NOT EXISTS "duplicateFlags" JSONB,
  ADD COLUMN IF NOT EXISTS "closedById" INTEGER,
  ADD COLUMN IF NOT EXISTS "closedAt" TIMESTAMP(3);

CREATE INDEX "Claim_isPotentialDuplicate_idx" ON "Claim"("isPotentialDuplicate");
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_closedById_fkey"
  FOREIGN KEY ("closedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ClaimStatusHistory table
CREATE TABLE "ClaimStatusHistory" (
    "id" SERIAL NOT NULL,
    "claimId" INTEGER NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT NOT NULL,
    "changedById" INTEGER,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClaimStatusHistory_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ClaimStatusHistory_claimId_createdAt_idx" ON "ClaimStatusHistory"("claimId", "createdAt");
ALTER TABLE "ClaimStatusHistory" ADD CONSTRAINT "ClaimStatusHistory_claimId_fkey"
  FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClaimStatusHistory" ADD CONSTRAINT "ClaimStatusHistory_changedById_fkey"
  FOREIGN KEY ("changedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ClaimDocumentRequest table
CREATE TABLE "ClaimDocumentRequest" (
    "id" SERIAL NOT NULL,
    "claimId" INTEGER NOT NULL,
    "requestedById" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "documentId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fulfilledAt" TIMESTAMP(3),

    CONSTRAINT "ClaimDocumentRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ClaimDocumentRequest_claimId_status_idx" ON "ClaimDocumentRequest"("claimId", "status");
ALTER TABLE "ClaimDocumentRequest" ADD CONSTRAINT "ClaimDocumentRequest_claimId_fkey"
  FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClaimDocumentRequest" ADD CONSTRAINT "ClaimDocumentRequest_requestedById_fkey"
  FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClaimDocumentRequest" ADD CONSTRAINT "ClaimDocumentRequest_documentId_fkey"
  FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CancellationRequest table (free-look cancellation with FINANCE payout)
CREATE TABLE "CancellationRequest" (
    "id" SERIAL NOT NULL,
    "requestNumber" TEXT NOT NULL,
    "policyId" INTEGER NOT NULL,
    "requestedById" INTEGER NOT NULL,
    "cancellationType" TEXT NOT NULL DEFAULT 'FREE_LOOK',
    "reason" TEXT NOT NULL,
    "eligibleUntil" TIMESTAMP(3) NOT NULL,
    "policyPremiumPaid" DECIMAL(12,2) NOT NULL,
    "refundAmount" DECIMAL(12,2) NOT NULL,
    "status" "CancellationStatus" NOT NULL DEFAULT 'PENDING_REVIEW',
    "reviewedById" INTEGER,
    "reviewedAt" TIMESTAMP(3),
    "reviewNotes" TEXT,
    "payoutById" INTEGER,
    "payoutAt" TIMESTAMP(3),
    "payoutRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CancellationRequest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CancellationRequest_requestNumber_key" ON "CancellationRequest"("requestNumber");
CREATE INDEX "CancellationRequest_policyId_idx" ON "CancellationRequest"("policyId");
CREATE INDEX "CancellationRequest_status_idx" ON "CancellationRequest"("status");

ALTER TABLE "CancellationRequest" ADD CONSTRAINT "CancellationRequest_policyId_fkey"
  FOREIGN KEY ("policyId") REFERENCES "Policy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CancellationRequest" ADD CONSTRAINT "CancellationRequest_requestedById_fkey"
  FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CancellationRequest" ADD CONSTRAINT "CancellationRequest_reviewedById_fkey"
  FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CancellationRequest" ADD CONSTRAINT "CancellationRequest_payoutById_fkey"
  FOREIGN KEY ("payoutById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
