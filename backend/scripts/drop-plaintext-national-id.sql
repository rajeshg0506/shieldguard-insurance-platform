-- Manual post-verification migration script (DO NOT place in prisma/migrations/ until
-- `node scripts/encrypt-customer-pii.js --backup-file ...` has run and been verified!).
--
-- Pre-check (MUST return 0 before running):
--   SELECT count(*) FROM "Customer" WHERE "nationalId" IS NOT NULL;
--
-- Once verified, create a dedicated Prisma migration containing:
ALTER TABLE "Customer" DROP COLUMN IF EXISTS "nationalId";
