const prisma = require("../config/prisma");
const { BadRequestError, UnauthorizedError } = require("../utils/errors");
const { encryptSecret, decryptSecret } = require("../utils/encryption");
const {
  generateTotpSecret,
  verifyTotpCode,
  buildOtpAuthUri,
  generateRecoveryCodes,
  hashRecoveryCode,
  verifyRecoveryCodeHash,
} = require("../utils/totp");
const { recordAudit } = require("./audit.service");

async function startEnrollment(userId, context = {}) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, role: true, isActive: true, totpEnabled: true },
  });
  if (!user || !user.isActive) {
    throw new UnauthorizedError("Account is inactive");
  }
  if (user.totpEnabled) {
    throw new BadRequestError("TOTP MFA is already enabled on this account");
  }

  const secret = generateTotpSecret(20);
  const encrypted = encryptSecret(secret, "v1");

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { totpSecretEnc: encrypted, totpLastStep: null },
      select: { id: true },
    });
    await recordAudit(
      {
        actorId: userId,
        action: "MFA_ENROLLMENT_STARTED",
        entityType: "User",
        entityId: userId,
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  return {
    secret,
    otpAuthUri: buildOtpAuthUri({ secret, email: user.email }),
  };
}

async function confirmEnrollment(userId, code, context = {}) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, role: true, isActive: true, totpSecretEnc: true, totpEnabled: true, totpLastStep: true },
  });
  if (!user || !user.isActive) {
    throw new UnauthorizedError("Account is inactive");
  }
  if (!user.totpSecretEnc) {
    throw new BadRequestError("Start MFA enrollment first");
  }

  const secret = decryptSecret(user.totpSecretEnc);
  const check = verifyTotpCode(secret, code, { lastStep: user.totpLastStep });
  if (!check.valid) {
    await recordAudit({
      actorId: userId,
      action: "MFA_ENROLLMENT_FAILED",
      entityType: "User",
      entityId: userId,
      ipAddress: context.ipAddress,
    });
    throw new UnauthorizedError("Invalid verification code. Check your authenticator clock.", "INVALID_MFA_CODE");
  }

  const recoveryCodes = generateRecoveryCodes(10);
  const hashedCodes = recoveryCodes.map((c) => ({ userId, codeHash: hashRecoveryCode(c) }));

  const updated = await prisma.$transaction(async (tx) => {
    await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
    await tx.mfaRecoveryCode.createMany({ data: hashedCodes });
    const u = await tx.user.update({
      where: { id: userId },
      data: {
        totpEnabled: true,
        totpEnabledAt: new Date(),
        totpLastStep: check.step,
        failedLoginAttempts: 0,
        lockoutUntil: null,
      },
      include: { customer: true },
    });
    await recordAudit(
      {
        actorId: userId,
        action: "MFA_ENROLLED",
        entityType: "User",
        entityId: userId,
        metadata: { recoveryCodesIssued: recoveryCodes.length },
        ipAddress: context.ipAddress,
      },
      tx
    );
    return u;
  });

  // Recovery codes are returned ONCE in plaintext and never stored unhashed.
  return { user: updated, recoveryCodes };
}

async function verifyTotpOrRecovery(userId, code, context = {}) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { customer: true },
  });
  if (!user || !user.isActive || !user.totpEnabled || !user.totpSecretEnc) {
    throw new UnauthorizedError("MFA is not configured on this account", "MFA_NOT_CONFIGURED");
  }

  const cleaned = String(code || "").trim();
  const isSixDigit = /^\d{6}$/.test(cleaned.replace(/\s+/g, ""));

  if (isSixDigit) {
    const secret = decryptSecret(user.totpSecretEnc);
    const check = verifyTotpCode(secret, cleaned, { lastStep: user.totpLastStep });
    if (check.valid) {
      await prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: userId },
          data: { totpLastStep: check.step, lastLoginAt: new Date(), failedLoginAttempts: 0, lockoutUntil: null },
          select: { id: true },
        });
        await recordAudit(
          {
            actorId: userId,
            action: "MFA_VERIFIED",
            entityType: "User",
            entityId: userId,
            metadata: { method: "TOTP" },
            ipAddress: context.ipAddress,
          },
          tx
        );
      });
      return { user, usedRecoveryCode: false };
    }
  } else {
    // Attempt single-use recovery code match.
    const unusedCodes = await prisma.mfaRecoveryCode.findMany({
      where: { userId, usedAt: null },
      select: { id: true, codeHash: true },
    });
    for (const rc of unusedCodes) {
      if (verifyRecoveryCodeHash(cleaned, rc.codeHash)) {
        const claimed = await prisma.$transaction(async (tx) => {
          const upd = await tx.mfaRecoveryCode.updateMany({
            where: { id: rc.id, usedAt: null },
            data: { usedAt: new Date() },
          });
          if (upd.count !== 1) return false;
          await tx.user.update({
            where: { id: userId },
            data: { lastLoginAt: new Date(), failedLoginAttempts: 0, lockoutUntil: null },
            select: { id: true },
          });
          await recordAudit(
            {
              actorId: userId,
              action: "MFA_RECOVERY_CODE_USED",
              entityType: "User",
              entityId: userId,
              ipAddress: context.ipAddress,
            },
            tx
          );
          return true;
        });
        if (claimed) {
          return { user, usedRecoveryCode: true };
        }
      }
    }
  }

  await recordAudit({
    actorId: userId,
    action: "MFA_VERIFY_FAILED",
    entityType: "User",
    entityId: userId,
    ipAddress: context.ipAddress,
  });
  throw new UnauthorizedError("Invalid MFA or recovery code", "INVALID_MFA_CODE");
}

async function regenerateRecoveryCodes(userId, context = {}) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, totpEnabled: true },
  });
  if (!user?.totpEnabled) {
    throw new BadRequestError("Enable TOTP MFA before generating recovery codes");
  }

  const recoveryCodes = generateRecoveryCodes(10);
  const hashedCodes = recoveryCodes.map((c) => ({ userId, codeHash: hashRecoveryCode(c) }));
  await prisma.$transaction(async (tx) => {
    await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
    await tx.mfaRecoveryCode.createMany({ data: hashedCodes });
    await recordAudit(
      {
        actorId: userId,
        action: "MFA_RECOVERY_CODES_REGENERATED",
        entityType: "User",
        entityId: userId,
        ipAddress: context.ipAddress,
      },
      tx
    );
  });
  return { recoveryCodes };
}

async function getMfaStatus(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { totpEnabled: true, totpEnabledAt: true, role: true },
  });
  const remainingRecoveryCodes = await prisma.mfaRecoveryCode.count({
    where: { userId, usedAt: null },
  });
  return {
    totpEnabled: Boolean(user?.totpEnabled),
    totpEnabledAt: user?.totpEnabledAt || null,
    requiredForRole: user?.role !== "CUSTOMER",
    remainingRecoveryCodes,
  };
}

module.exports = {
  startEnrollment,
  confirmEnrollment,
  verifyTotpOrRecovery,
  regenerateRecoveryCodes,
  getMfaStatus,
};
