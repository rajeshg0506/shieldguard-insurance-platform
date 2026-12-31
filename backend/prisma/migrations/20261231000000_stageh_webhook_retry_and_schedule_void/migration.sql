-- Stage H: VOID status for unpaid schedule rows on cancellation (H4) & bounded retry tracking for unknown webhook orders (H1)
ALTER TYPE "ScheduleStatus" ADD VALUE IF NOT EXISTS 'VOID';

CREATE TABLE IF NOT EXISTS "WebhookRetryState" (
  "id" SERIAL NOT NULL,
  "orderId" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "attempts" INTEGER NOT NULL DEFAULT 1,
  "status" TEXT NOT NULL DEFAULT 'RETRYING',
  CONSTRAINT "WebhookRetryState_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "WebhookRetryState_orderId_key" ON "WebhookRetryState"("orderId");
