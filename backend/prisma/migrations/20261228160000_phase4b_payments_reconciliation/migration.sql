-- Phase 4B additive migration: KYC keyed HMAC duplicate detection,
-- PaymentAttempt (tied to PremiumSchedule, one open attempt via openScheduleId UNIQUE),
-- WebhookEvent idempotency table, ReconciliationRun & ReconciliationMismatch.

CREATE TYPE "PaymentAttemptStatus" AS ENUM ('CREATED', 'PENDING', 'PAID', 'FAILED', 'EXPIRED', 'CANCELLED');

-- KYC keyed HMAC for duplicate detection without storing full document numbers
ALTER TABLE "KycRecord"
  ADD COLUMN IF NOT EXISTS "documentNumberHmac" TEXT;

CREATE UNIQUE INDEX "KycRecord_documentType_documentNumberHmac_key"
  ON "KycRecord"("documentType", "documentNumberHmac");

-- Link PremiumPayment directly to PremiumSchedule
ALTER TABLE "PremiumPayment"
  ADD COLUMN IF NOT EXISTS "scheduleId" INTEGER;

CREATE INDEX "PremiumPayment_scheduleId_idx" ON "PremiumPayment"("scheduleId");
ALTER TABLE "PremiumPayment" ADD CONSTRAINT "PremiumPayment_scheduleId_fkey"
  FOREIGN KEY ("scheduleId") REFERENCES "PremiumSchedule"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- PaymentAttempt table
CREATE TABLE "PaymentAttempt" (
    "id" SERIAL NOT NULL,
    "attemptNumber" TEXT NOT NULL,
    "policyId" INTEGER NOT NULL,
    "scheduleId" INTEGER NOT NULL,
    "openScheduleId" INTEGER,
    "createdById" INTEGER,
    "gateway" TEXT NOT NULL DEFAULT 'RAZORPAY',
    "status" "PaymentAttemptStatus" NOT NULL DEFAULT 'CREATED',
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "razorpayOrderId" TEXT,
    "razorpayPaymentId" TEXT,
    "razorpaySignatureHash" TEXT,
    "receiptRef" TEXT NOT NULL,
    "failureReason" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "paidAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "paymentId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentAttempt_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PaymentAttempt_attemptNumber_key" ON "PaymentAttempt"("attemptNumber");
CREATE UNIQUE INDEX "PaymentAttempt_openScheduleId_key" ON "PaymentAttempt"("openScheduleId");
CREATE UNIQUE INDEX "PaymentAttempt_razorpayOrderId_key" ON "PaymentAttempt"("razorpayOrderId");
CREATE UNIQUE INDEX "PaymentAttempt_razorpayPaymentId_key" ON "PaymentAttempt"("razorpayPaymentId");
CREATE INDEX "PaymentAttempt_policyId_idx" ON "PaymentAttempt"("policyId");
CREATE INDEX "PaymentAttempt_scheduleId_status_idx" ON "PaymentAttempt"("scheduleId", "status");
CREATE INDEX "PaymentAttempt_status_expiresAt_idx" ON "PaymentAttempt"("status", "expiresAt");

ALTER TABLE "PaymentAttempt" ADD CONSTRAINT "PaymentAttempt_policyId_fkey"
  FOREIGN KEY ("policyId") REFERENCES "Policy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentAttempt" ADD CONSTRAINT "PaymentAttempt_scheduleId_fkey"
  FOREIGN KEY ("scheduleId") REFERENCES "PremiumSchedule"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentAttempt" ADD CONSTRAINT "PaymentAttempt_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PaymentAttempt" ADD CONSTRAINT "PaymentAttempt_paymentId_fkey"
  FOREIGN KEY ("paymentId") REFERENCES "PremiumPayment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- WebhookEvent idempotency table (stores SHA-256 hash only, never raw PII body)
CREATE TABLE "WebhookEvent" (
    "id" SERIAL NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'RAZORPAY',
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RECEIVED',
    "orderId" TEXT,
    "paymentId" TEXT,
    "note" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "WebhookEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WebhookEvent_eventId_key" ON "WebhookEvent"("eventId");
CREATE INDEX "WebhookEvent_provider_eventType_idx" ON "WebhookEvent"("provider", "eventType");
CREATE INDEX "WebhookEvent_receivedAt_idx" ON "WebhookEvent"("receivedAt");

-- ReconciliationRun & ReconciliationMismatch
CREATE TABLE "ReconciliationRun" (
    "id" SERIAL NOT NULL,
    "runDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checkedCount" INTEGER NOT NULL DEFAULT 0,
    "mismatchCount" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'OK',
    "summary" JSONB,
    "triggeredById" INTEGER,

    CONSTRAINT "ReconciliationRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ReconciliationRun_runDate_idx" ON "ReconciliationRun"("runDate");
ALTER TABLE "ReconciliationRun" ADD CONSTRAINT "ReconciliationRun_triggeredById_fkey"
  FOREIGN KEY ("triggeredById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "ReconciliationMismatch" (
    "id" SERIAL NOT NULL,
    "runId" INTEGER NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "expectedAmount" DECIMAL(12,2),
    "actualAmount" DECIMAL(12,2),
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "resolvedById" INTEGER,
    "resolvedAt" TIMESTAMP(3),
    "resolutionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReconciliationMismatch_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ReconciliationMismatch_status_idx" ON "ReconciliationMismatch"("status");
CREATE INDEX "ReconciliationMismatch_entityType_entityId_idx" ON "ReconciliationMismatch"("entityType", "entityId");
ALTER TABLE "ReconciliationMismatch" ADD CONSTRAINT "ReconciliationMismatch_runId_fkey"
  FOREIGN KEY ("runId") REFERENCES "ReconciliationRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ReconciliationMismatch" ADD CONSTRAINT "ReconciliationMismatch_resolvedById_fkey"
  FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Config key for Razorpay order TTL
INSERT INTO "SystemConfig" ("key", "value", "valueType", "description", "updatedAt")
VALUES
  ('payment.order_ttl_minutes', '30', 'number', 'Minutes before an unpaid online payment order expires', NOW())
ON CONFLICT ("key") DO NOTHING;
