-- Pre-Stage E check #3: document retention, legal hold & purge tracking
ALTER TABLE "Document"
  ADD COLUMN IF NOT EXISTS "legalHold" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "legalHoldReason" TEXT,
  ADD COLUMN IF NOT EXISTS "purgedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "Document_legalHold_idx" ON "Document"("legalHold");
CREATE INDEX IF NOT EXISTS "Document_purgedAt_idx" ON "Document"("purgedAt");

-- Stage E1: maker-checker queue for policy cancellation (outside free-look) and cover/premium/term changes
CREATE TABLE IF NOT EXISTS "PolicyChangeRequest" (
  "id" SERIAL NOT NULL,
  "policyId" INTEGER NOT NULL,
  "changeType" TEXT NOT NULL,
  "proposedValues" JSONB NOT NULL,
  "reason" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "requestedById" INTEGER NOT NULL,
  "reviewedById" INTEGER,
  "reviewNotes" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "appliedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PolicyChangeRequest_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PolicyChangeRequest_policyId_fkey') THEN
    ALTER TABLE "PolicyChangeRequest"
      ADD CONSTRAINT "PolicyChangeRequest_policyId_fkey"
      FOREIGN KEY ("policyId") REFERENCES "Policy"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PolicyChangeRequest_requestedById_fkey') THEN
    ALTER TABLE "PolicyChangeRequest"
      ADD CONSTRAINT "PolicyChangeRequest_requestedById_fkey"
      FOREIGN KEY ("requestedById") REFERENCES "User"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PolicyChangeRequest_reviewedById_fkey') THEN
    ALTER TABLE "PolicyChangeRequest"
      ADD CONSTRAINT "PolicyChangeRequest_reviewedById_fkey"
      FOREIGN KEY ("reviewedById") REFERENCES "User"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "PolicyChangeRequest_policyId_status_idx" ON "PolicyChangeRequest"("policyId", "status");
CREATE INDEX IF NOT EXISTS "PolicyChangeRequest_status_idx" ON "PolicyChangeRequest"("status");
CREATE INDEX IF NOT EXISTS "PolicyChangeRequest_requestedById_idx" ON "PolicyChangeRequest"("requestedById");
