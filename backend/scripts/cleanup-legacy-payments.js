/*
 * Safe cleanup script for legacy PENDING/OVERDUE PremiumPayment rows lacking a scheduleId.
 * - NEVER deletes payment rows: marks them VOID with reason, voidedAt, and voidedById.
 * - DRY-RUN BY DEFAULT (mutates nothing unless --apply is explicitly passed).
 * - Applying requires a verified non-empty --backup-file <path>.
 * - Prints ONLY counts and row IDs (zero PII, emails, names, or amounts).
 *
 * USAGE:
 *   node scripts/cleanup-legacy-payments.js
 *   node scripts/cleanup-legacy-payments.js --apply --backup-file ../backups/pre_cleanup.dump [--reason "Legacy unscheduled pending row"]
 */
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const defaultPrisma = require("../src/config/prisma");
const { disconnectDatabase } = require("../src/config/database");

async function cleanupLegacyPayments(
  { apply = false, backupFile = null, reason = "Legacy unscheduled pending payment voided", voidedById = null } = {},
  client = defaultPrisma
) {
  if (apply) {
    if (!backupFile) {
      throw new Error("Refusing to void legacy payments without --backup-file <path-to-verified-dump>");
    }
    const resolved = path.resolve(backupFile);
    if (!fs.existsSync(resolved) || fs.statSync(resolved).size <= 0) {
      throw new Error(`Backup file missing or empty: ${resolved}`);
    }
  }

  const rows = await client.premiumPayment.findMany({
    where: {
      scheduleId: null,
      paymentStatus: { in: ["PENDING", "OVERDUE"] },
      isOffline: false,
    },
    orderBy: { id: "asc" },
    select: { id: true },
  });

  const legacyIds = rows.map((r) => r.id);
  let voidedCount = 0;

  if (apply && legacyIds.length > 0) {
    const now = new Date();
    const res = await client.$transaction(async (tx) => {
      const upd = await tx.premiumPayment.updateMany({
        where: {
          id: { in: legacyIds },
          scheduleId: null,
          paymentStatus: { in: ["PENDING", "OVERDUE"] },
          isOffline: false,
        },
        data: {
          paymentStatus: "VOID",
          voidReason: String(reason || "Legacy unscheduled pending payment voided").slice(0, 500),
          voidedAt: now,
          voidedById: voidedById || null,
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: voidedById || null,
          action: "LEGACY_PENDING_PAYMENTS_VOIDED",
          entityType: "PremiumPayment",
          metadata: { voidedCount: upd.count, ids: legacyIds },
        },
      });
      return upd.count;
    });
    voidedCount = res;
  }

  return {
    dryRun: !apply,
    count: legacyIds.length,
    legacyIds,
    voidedCount,
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const idx = args.indexOf("--backup-file");
  const backupFile = idx !== -1 ? args[idx + 1] : null;
  const rIdx = args.indexOf("--reason");
  const reason = rIdx !== -1 ? args[rIdx + 1] : undefined;

  cleanupLegacyPayments({ apply, backupFile, reason })
    .then((summary) => {
      console.log(JSON.stringify(summary, null, 2));
    })
    .catch((err) => {
      console.error("CLEANUP FAILED:", err.message);
      process.exitCode = 1;
    })
    .finally(async () => {
      await disconnectDatabase();
    });
}

module.exports = { cleanupLegacyPayments };
