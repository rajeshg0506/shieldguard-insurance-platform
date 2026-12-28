require("dotenv").config();
const prisma = require("../config/prisma");
const { disconnectDatabase } = require("../config/database");

async function main() {
  if (process.env.CONFIRM_BREAK_GLASS !== "YES") {
    throw new Error("Refusing to run break-glass reset. Set CONFIRM_BREAK_GLASS=YES explicitly.");
  }
  const email = (process.argv[2] || "").trim().toLowerCase();
  if (!email) {
    throw new Error("Usage: CONFIRM_BREAK_GLASS=YES node scripts/break-glass-admin-mfa.js <admin-email>");
  }

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, role: true, isActive: true },
  });
  if (!user || !user.isActive) {
    throw new Error("Active user not found for provided email");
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
    });
    await tx.auditLog.create({
      data: {
        actorId: user.id,
        action: "ADMIN_BREAK_GLASS_MFA_RESET",
        entityType: "User",
        entityId: user.id,
        metadata: { reason: "CLI break-glass executed; fresh MFA enrollment required on next login" },
      },
    });
  });

  console.log(`Break-glass MFA reset completed for ${user.email}. All sessions revoked; re-enroll MFA at next login.`);
}

main()
  .catch((err) => {
    console.error("BREAK-GLASS FAILED:", err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDatabase();
  });
