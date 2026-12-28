/*
 * Checks whether any existing user account can still authenticate with a legacy demo password.
 * Supply the candidate password ONLY via environment variable LEGACY_DEMO_PASSWORD (never hardcoded!).
 * - DRY-RUN BY DEFAULT: compares bcrypt hashes and prints ONLY counts & matching user IDs.
 * - With --apply: replaces matching users' password hashes with random unguessable hashes,
 *   sets mustResetPassword = true, increments passwordVersion, revokes all active Session rows,
 *   and logs a zero-PII audit event.
 *
 * USAGE (run ONLY after backend/.env passes `npm run env:check`):
 *   $env:LEGACY_DEMO_PASSWORD = "<old-demo-password>"
 *   node scripts/check-legacy-demo-password.js
 *   node scripts/check-legacy-demo-password.js --apply
 */
require("dotenv").config();
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const defaultPrisma = require("../src/config/prisma");
const { disconnectDatabase } = require("../src/config/database");

async function checkLegacyDemoPasswords(
  { legacyPassword = process.env.LEGACY_DEMO_PASSWORD, apply = false } = {},
  client = defaultPrisma
) {
  if (!legacyPassword || String(legacyPassword).length === 0) {
    throw new Error("LEGACY_DEMO_PASSWORD environment variable is required");
  }

  const users = await client.user.findMany({
    orderBy: { id: "asc" },
    select: { id: true, password: true },
  });

  const matchingUserIds = [];
  for (const u of users) {
    const matched = await bcrypt.compare(String(legacyPassword), u.password);
    if (matched) matchingUserIds.push(u.id);
  }

  const resetUserIds = [];
  if (apply && matchingUserIds.length > 0) {
    const saltRounds = Math.max(12, Number(process.env.BCRYPT_SALT_ROUNDS || 12));
    const effectiveRounds = process.env.NODE_ENV === "test" ? Math.min(saltRounds, 6) : saltRounds;
    const now = new Date();

    for (const userId of matchingUserIds) {
      const lockedRandomHash = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), effectiveRounds);
      await client.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: userId },
          data: {
            password: lockedRandomHash,
            mustResetPassword: true,
            passwordVersion: { increment: 1 },
          },
          select: { id: true },
        });
        await tx.session.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: now, revokeReason: "LEGACY_PASSWORD_FORCED_RESET" },
        });
        await tx.auditLog.create({
          data: {
            action: "LEGACY_DEMO_PASSWORD_RESET_FORCED",
            entityType: "User",
            entityId: userId,
            metadata: { mustResetPassword: true },
          },
        });
      });
      resetUserIds.push(userId);
    }
  }

  return {
    dryRun: !apply,
    checkedCount: users.length,
    matchCount: matchingUserIds.length,
    matchingUserIds,
    resetUserIds,
  };
}

if (require.main === module) {
  const apply = process.argv.includes("--apply");
  checkLegacyDemoPasswords({ apply })
    .then((summary) => {
      console.log(JSON.stringify(summary, null, 2));
    })
    .catch((err) => {
      console.error("LEGACY PASSWORD CHECK FAILED:", err.message);
      process.exitCode = 1;
    })
    .finally(async () => {
      await disconnectDatabase();
    });
}

module.exports = { checkLegacyDemoPasswords };
