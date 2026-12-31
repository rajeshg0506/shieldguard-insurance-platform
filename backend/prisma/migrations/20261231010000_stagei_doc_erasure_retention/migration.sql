-- Stage I3: separate short retention tracking for privacy-erasure soft-deleted documents
ALTER TABLE "Document"
  ADD COLUMN IF NOT EXISTS "deletedReason" TEXT;

CREATE INDEX IF NOT EXISTS "Document_deletedReason_idx" ON "Document"("deletedReason");
