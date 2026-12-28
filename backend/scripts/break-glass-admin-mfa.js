require("dotenv").config();
const prisma = require("../src/config/prisma");
const { disconnectDatabase } = require("../src/config/database");

async function main() {
  if (require.main !== module) {
    throw new Error("Break-glass script may only be executed directly from the server shell");
  }
  if (process.env.CONFIRM_BREAK_GLASS !== "YES") {
    throw new Error("Refusing to run break-glass reset. Set CONFIRM_BREAK_GLASS=YES explicitly.");
  }
  if (!process.stdin.isTTY && process.env.ALLOW_NON_TTY_BREAK_GLASS !== "YES") {
    throw new Error("Interactive server shell (TTY) is required for break-glass execution");
  }

  const email = (process.argv[2] || "").trim().toLowerCase();
  if (!email) {
    throw new Error("Usage: CONFIRM_BREAK_GLASS=YES node scripts/break-glass-admin-mfa.js <admin-email>");
  }

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, role: true, isActive: true },
  });
  if (!user || !user.isActive) {
    throw new Error("Active administrator account not found");
  }
  if (user.role !== "ADMIN") {
    throw new Error("Break-glass script is strictly restricted to active ADMIN accounts");
  }

  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.mfaRecoveryCode.deleteMany({ where: { userId: user.id } });
    await tx.session.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: now, revokeReason: "ADMIN_BREAK_GLASS_MFA_RESET" },
    });
    await tx.user.update({
      where: { id: user.id },
      data: {
        totpEnabled: false,
        totpSecretEnc: null,
        totpEnabledAt: null,
        totpLastStep: null,
        failedLoginAttempts: 0,
        lockoutUntil: null,
        passwordVersion: { increment: 1 },
      },
      select: { id: true },
    });
    // Zero PII in audit record (no email, name, or secret).
    await tx.auditLog.create({
      data: {
        actorId: user.id,
        action: "ADMIN_BREAK_GLASS_MFA_RESET",
        entityType: "User",
        entityId: user.id,
        metadata: { reason: "CLI_BREAK_GLASS", recoveryCodesCleared: true },
      },
      select: { id: true },
    });
  });

  // Print no email, secret, or token.
  console.log(`Break-glass MFA reset completed for User #${user.id}. All sessions revoked; fresh MFA enrollment required on next login.`);
}

main()
  .catch((err) => {
    console.error("BREAK-GLASS FAILED:", err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDatabase();
  });
