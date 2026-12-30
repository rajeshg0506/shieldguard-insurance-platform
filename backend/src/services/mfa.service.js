const prisma = require("../config/prisma");
const crypto = require("crypto");
const { BadRequestError, UnauthorizedError } = require("../utils/errors");
const { encryptSecret, decryptSecret } = require("../utils/encryption");
const {
  generateTotpSecret,
  verifyTotpCode,
  buildOtpAuthUri,
  generateRecoveryCodes,
  computeRecoveryCodePrefix,
  hashRecoveryCode,
  verifyRecoveryCodeHash,
} = require("../utils/totp");
const { recordAudit } = require("./audit.service");
const { getConfigNumber } = require("./config.service");
const { sendAccountLockedNotice, sendMfaEnrolledNotice, sendMfaRecoveryUsedNotice } = require("../utils/mailer");

const DUMMY_RECOVERY_HASH = hashRecoveryCode("DUMMY-CODE-0000");

function computeMfaLockoutMinutes(failedAttempts, threshold, baseMinutes) {
  if (failedAttempts < threshold) return 0;
  const exponent = Math.min(6, failedAttempts - threshold);
  return Math.min(24 * 60, baseMinutes * 2 ** exponent);
}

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
  const hashedCodes = recoveryCodes.map((c) => ({
    userId,
    codePrefix: computeRecoveryCodePrefix(c),
    codeHash: hashRecoveryCode(c),
  }));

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

  await sendMfaEnrolledNotice({ to: user.email });
  // Recovery codes are returned ONCE in plaintext and never stored unhashed.
  return { user: updated, recoveryCodes };
}

async function verifyTotpOrRecovery(userId, code, context = {}) {
  const now = new Date();
  const [threshold, baseMinutes] = await Promise.all([
    getConfigNumber("auth.lockout_threshold", 5),
    getConfigNumber("auth.lockout_minutes", 15),
  ]);

  // G1: Atomically lock User (+ MfaChallenge if present), check lockout/attempts, and RESERVE 1 slot
  // BEFORE running TOTP or scrypt so 100 parallel guesses can evaluate at most `threshold` codes.
  const reserved = await prisma.$transaction(async (tx) => {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      if (context.challengeJti) {
        await tx.$queryRaw`SELECT id FROM "MfaChallenge" WHERE "jti" = ${context.challengeJti} FOR UPDATE`;
      }
    } else if (process.env.NODE_ENV !== "test") {
      throw new Error("Row locking is required for MFA verification");
    }

    const user = await tx.user.findUnique({
      where: { id: userId },
      include: { customer: true },
    });
    if (!user || !user.isActive || !user.totpEnabled || !user.totpSecretEnc) {
      throw new UnauthorizedError("MFA is not configured on this account", "MFA_NOT_CONFIGURED");
    }

    if (user.mfaLockoutUntil && new Date(user.mfaLockoutUntil) > now) {
      await recordAudit(
        {
          actorId: userId,
          action: "MFA_VERIFY_LOCKED",
          entityType: "User",
          entityId: userId,
          ipAddress: context.ipAddress,
        },
        tx
      );
      return { locked: true };
    }

    let challengeRow = null;
    if (context.challengeJti) {
      challengeRow = await tx.mfaChallenge.findUnique({ where: { jti: context.challengeJti } });
      if (
        !challengeRow ||
        challengeRow.userId !== userId ||
        challengeRow.consumedAt !== null ||
        challengeRow.expiresAt <= now ||
        challengeRow.attemptsUsed >= challengeRow.maxAttempts
      ) {
        throw new UnauthorizedError("MFA challenge is expired or exhausted. Please sign in again.", "INVALID_MFA_CHALLENGE");
      }
    }

    const nextAttempts = (user.mfaFailedAttempts || 0) + 1;
    const lockMinutes = computeMfaLockoutMinutes(nextAttempts, threshold, baseMinutes);
    const mfaLockoutUntil = lockMinutes > 0 ? new Date(now.getTime() + lockMinutes * 60 * 1000) : null;

    if (challengeRow) {
      await tx.mfaChallenge.update({
        where: { id: challengeRow.id },
        data: { attemptsUsed: { increment: 1 } },
        select: { id: true },
      });
    }
    await tx.user.update({
      where: { id: userId },
      data: { mfaFailedAttempts: nextAttempts, mfaLockoutUntil },
      select: { id: true },
    });

    return { locked: false, user, challengeRow, nextAttempts, lockMinutes, mfaLockoutUntil };
  });

  if (reserved.locked) {
    throw new UnauthorizedError("Invalid MFA or recovery code", "INVALID_MFA_CODE");
  }

  const { user, challengeRow, nextAttempts, lockMinutes, mfaLockoutUntil } = reserved;
  const cleaned = String(code || "").trim();
  const isSixDigit = /^\d{6}$/.test(cleaned.replace(/\s+/g, ""));

  if (isSixDigit) {
    const secret = decryptSecret(user.totpSecretEnc);
    const check = verifyTotpCode(secret, cleaned, { lastStep: user.totpLastStep });
    if (check.valid) {
      await prisma.$transaction(async (tx) => {
        if (typeof tx.$queryRaw === "function") {
          await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
        }
        if (challengeRow) {
          const consumed = await tx.mfaChallenge.updateMany({
            where: { id: challengeRow.id, consumedAt: null },
            data: { consumedAt: now },
          });
          if (consumed.count !== 1) {
            throw new UnauthorizedError("MFA challenge already used. Please sign in again.", "INVALID_MFA_CHALLENGE");
          }
        }
        const fresh = await tx.user.findUnique({ where: { id: userId }, select: { totpLastStep: true } });
        if (fresh?.totpLastStep !== null && fresh?.totpLastStep !== undefined && check.step <= fresh.totpLastStep) {
          throw new UnauthorizedError("Invalid MFA or recovery code", "INVALID_MFA_CODE");
        }
        await tx.user.update({
          where: { id: userId },
          data: {
            totpLastStep: check.step,
            lastLoginAt: now,
            failedLoginAttempts: 0,
            lockoutUntil: null,
            mfaFailedAttempts: 0,
            mfaLockoutUntil: null,
          },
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
    // C2: Indexed HMAC prefix lookup -> at most 1 scrypt comparison per attempt (constant cost).
    const prefix = computeRecoveryCodePrefix(cleaned);
    const candidate = await prisma.mfaRecoveryCode.findFirst({
      where: { userId, codePrefix: prefix, usedAt: null },
      select: { id: true, codeHash: true },
    });
    const matched = verifyRecoveryCodeHash(cleaned, candidate ? candidate.codeHash : DUMMY_RECOVERY_HASH);
    if (candidate && matched) {
      const claimed = await prisma.$transaction(async (tx) => {
        if (challengeRow) {
          const consumed = await tx.mfaChallenge.updateMany({
            where: { id: challengeRow.id, consumedAt: null },
            data: { consumedAt: now },
          });
          if (consumed.count !== 1) return false;
        }
        const upd = await tx.mfaRecoveryCode.updateMany({
          where: { id: candidate.id, usedAt: null },
          data: { usedAt: now },
        });
        if (upd.count !== 1) return false;
        await tx.user.update({
          where: { id: userId },
          data: {
            lastLoginAt: now,
            failedLoginAttempts: 0,
            lockoutUntil: null,
            mfaFailedAttempts: 0,
            mfaLockoutUntil: null,
          },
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
        await sendMfaRecoveryUsedNotice({ to: user.email });
        return { user, usedRecoveryCode: true };
      }
    }
  }

  // Slot was already atomically incremented under row lock; just record the failure audit & lockout email.
  await recordAudit({
    actorId: userId,
    action: lockMinutes > 0 ? "MFA_ACCOUNT_LOCKED" : "MFA_VERIFY_FAILED",
    entityType: "User",
    entityId: userId,
    metadata: { mfaFailedAttempts: nextAttempts, lockMinutes },
    ipAddress: context.ipAddress,
  });

  if (mfaLockoutUntil) {
    await sendAccountLockedNotice({ to: user.email, unlockAt: mfaLockoutUntil });
  }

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
  const hashedCodes = recoveryCodes.map((c) => ({
    userId,
    codePrefix: computeRecoveryCodePrefix(c),
    codeHash: hashRecoveryCode(c),
  }));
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
