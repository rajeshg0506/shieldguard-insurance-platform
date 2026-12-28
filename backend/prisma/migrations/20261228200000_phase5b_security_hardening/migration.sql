-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "bankAccountEnc" TEXT,
ADD COLUMN     "bankAccountHolder" TEXT,
ADD COLUMN     "bankAccountMasked" TEXT,
ADD COLUMN     "bankIfsc" TEXT,
ADD COLUMN     "nationalIdEnc" TEXT,
ADD COLUMN     "nationalIdMasked" TEXT;

-- CreateTable
CREATE TABLE "IdempotencyRecord" (
    "id" SERIAL NOT NULL,
    "scope" TEXT NOT NULL,
    "actorId" INTEGER NOT NULL,
    "key" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "statusCode" INTEGER NOT NULL,
    "responseBody" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdempotencyRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IdempotencyRecord_expiresAt_idx" ON "IdempotencyRecord"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyRecord_scope_actorId_key_key" ON "IdempotencyRecord"("scope", "actorId", "key");

-- Append-only AuditLog enforcement: blocks UPDATE and DELETE at the database level.
-- Compatible with account deactivation & privacy erasure because those operations
-- UPDATE User/Customer and INSERT into AuditLog (never deleting or altering AuditLog).
CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only: % operations are forbidden', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_log_immutable ON "AuditLog";
CREATE TRIGGER trg_audit_log_immutable
BEFORE UPDATE OR DELETE ON "AuditLog"
FOR EACH ROW
EXECUTE FUNCTION prevent_audit_log_mutation();
