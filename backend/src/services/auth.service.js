const bcrypt = require("bcrypt");
const crypto = require("crypto");
const prisma = require("../config/prisma");
const { getEnv } = require("../config/env");
const {
  AppError,
  BadRequestError,
  NotFoundError,
  UnauthorizedError,
} = require("../utils/errors");
const {
  issueAccessToken,
  issueMfaChallengeToken,
  bumpPasswordVersion,
} = require("../utils/session");
const { MAX_PASSWORD_BYTES } = require("../validators/auth.validator");
const { checkPasswordStrength } = require("../utils/passwordPolicy");
const { recordAudit } = require("./audit.service");
const { createNotification } = require("./notification.service");
const { getConfigNumber } = require("./config.service");
const { createSession, revokeAllUserSessions, hashOpaqueToken, generateOpaqueToken } = require("./session.service");
const { sendEmailVerification, sendPasswordReset, sendAccountLockedNotice } = require("../utils/mailer");

const GENERIC_LOGIN_ERROR = "Invalid email or password";
const GENERIC_LOCKED_ERROR =
  "Account temporarily locked due to repeated failed attempts. Please try again later.";
const GENERIC_REGISTER_MESSAGE =
  "If this email can be registered, you can now sign in.";
const GENERIC_EMAIL_SENT_MESSAGE =
  "If an account exists for this email, instructions have been sent.";

const MINUTE_MS = 60 * 1000;
const MAX_LOCKOUT_MINUTES = 24 * 60;

let cachedDummyHash = null;
let cachedDummyRounds = null;

async function getDummyPasswordHash(saltRounds) {
  if (cachedDummyHash && cachedDummyRounds === saltRounds) {
    return cachedDummyHash;
  }
  const randomSecret = crypto.randomBytes(24).toString("hex");
  cachedDummyHash = await bcrypt.hash(randomSecret, saltRounds);
  cachedDummyRounds = saltRounds;
  return cachedDummyHash;
}

function assertPasswordByteLimit(password) {
  if (Buffer.byteLength(String(password || ""), "utf8") > MAX_PASSWORD_BYTES) {
    throw new BadRequestError(`Password must not exceed ${MAX_PASSWORD_BYTES} bytes in UTF-8`);
  }
}

function signToken(user, options) {
  return issueAccessToken(user, options);
}

function sanitizeUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
    emailVerified: Boolean(user.emailVerified),
    totpEnabled: Boolean(user.totpEnabled),
    mustResetPassword: Boolean(user.mustResetPassword),
    mfaRequired: user.role !== "CUSTOMER",
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt,
    customer: user.customer
      ? {
          id: user.customer.id,
          agentId: user.customer.agentId,
          phone: user.customer.phone,
          dob: user.customer.dob,
          address: user.customer.address,
          emergencyContact: user.customer.emergencyContact,
          nationalId: user.customer.nationalIdMasked || null,
          bankAccountMasked: user.customer.bankAccountMasked || null,
        }
      : null,
  };
}

function computeLockoutMinutes(nextAttempts, threshold, baseMinutes) {
  if (nextAttempts < threshold) return 0;
  const exponent = Math.min(8, nextAttempts - threshold);
  return Math.min(MAX_LOCKOUT_MINUTES, baseMinutes * 2 ** exponent);
}

async function register(data, context = {}) {
  assertPasswordByteLimit(data.password);
  const strength = checkPasswordStrength(data.password, { email: data.email, name: data.name });
  if (!strength.ok) {
    throw new BadRequestError(strength.message);
  }
  const saltRounds = getEnv().BCRYPT_SALT_ROUNDS;

  const existing = await prisma.user.findUnique({
    where: { email: data.email },
    select: { id: true },
  });

  // Always hash to equalize response timing and never reveal whether an email already exists.
  const hashedPassword = await bcrypt.hash(data.password, saltRounds);

  if (existing) {
    await recordAudit({
      actorId: existing.id,
      action: "AUTH_REGISTER_DUPLICATE_IGNORED",
      entityType: "User",
      entityId: existing.id,
      ipAddress: context.ipAddress,
    });
    return {
      accepted: true,
      message: GENERIC_REGISTER_MESSAGE,
    };
  }

  let verifyToken = null;
  let verifyExpiresAt = null;
  await prisma.$transaction(async (tx) => {
    const createdUser = await tx.user.create({
      data: {
        name: data.name,
        email: data.email,
        password: hashedPassword,
        role: "CUSTOMER",
        emailVerified: false,
        customer: {
          create: {
            phone: data.phone,
            dob: data.dob,
            address: data.address,
            emergencyContact: data.emergencyContact || null,
          },
        },
      },
      include: { customer: true },
    });

    verifyToken = generateOpaqueToken(32);
    verifyExpiresAt = new Date(Date.now() + 24 * 60 * MINUTE_MS);
    await tx.emailVerificationToken.create({
      data: {
        userId: createdUser.id,
        tokenHash: hashOpaqueToken(verifyToken),
        expiresAt: verifyExpiresAt,
      },
      select: { id: true },
    });

    await recordAudit(
      {
        actorId: createdUser.id,
        action: "AUTH_REGISTER",
        entityType: "User",
        entityId: createdUser.id,
        metadata: { role: createdUser.role },
        ipAddress: context.ipAddress,
      },
      tx
    );

    await createNotification(
      {
        userId: createdUser.id,
        type: "SYSTEM",
        title: "Welcome to ShieldGuard Insurance",
        message:
          "Your account is ready. Please verify your email address and explore plans, quotes, and policy servicing.",
      },
      tx
    );

    return createdUser;
  });

  if (verifyToken) {
    await sendEmailVerification({
      to: data.email,
      expiresAt: verifyExpiresAt,
      verifyToken,
    });
  }

  return {
    accepted: true,
    message: GENERIC_REGISTER_MESSAGE,
  };
}

async function login(data, context = {}) {
  assertPasswordByteLimit(data.password);
  const saltRounds = getEnv().BCRYPT_SALT_ROUNDS;
  const now = new Date();

  const user = await prisma.user.findUnique({
    where: { email: data.email },
    include: { customer: true },
  });

  if (!user) {
    const dummyHash = await getDummyPasswordHash(saltRounds);
    await bcrypt.compare(data.password, dummyHash);
    await recordAudit({
      actorId: null,
      action: "AUTH_LOGIN_FAILED",
      entityType: "User",
      metadata: { reason: "UNKNOWN_EMAIL" },
      ipAddress: context.ipAddress,
    });
    throw new UnauthorizedError(GENERIC_LOGIN_ERROR, "INVALID_CREDENTIALS");
  }

  // G1: Atomically lock User row, check lockout, and RESERVE 1 failure slot BEFORE bcrypt.compare
  // so 30 parallel wrong passwords can evaluate at most `threshold` real hashes.
  const [threshold, baseMinutes] = await Promise.all([
    getConfigNumber("auth.lockout_threshold", 5),
    getConfigNumber("auth.lockout_minutes", 15),
  ]);

  let reserved;
  if (typeof prisma.$transaction === "function") {
    reserved = await prisma.$transaction(async (tx) => {
      if (typeof tx.$queryRaw === "function") {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${user.id} FOR UPDATE`;
      } else if (process.env.NODE_ENV !== "test") {
        throw new Error("Row locking is required for login lockout checks");
      }
      const fresh = await tx.user.findUnique({
        where: { id: user.id },
        include: { customer: true },
      });
      if (!fresh) return { missing: true };
      if (fresh.lockoutUntil && new Date(fresh.lockoutUntil) > now) {
        await recordAudit(
          {
            actorId: fresh.id,
            action: "AUTH_LOGIN_LOCKED",
            entityType: "User",
            entityId: fresh.id,
            ipAddress: context.ipAddress,
          },
          tx
        );
        return { locked: true, fresh };
      }
      if (!fresh.isActive) {
        return { locked: false, inactive: true, fresh };
      }
      const nextAttempts = (fresh.failedLoginAttempts || 0) + 1;
      const lockMinutes = computeLockoutMinutes(nextAttempts, threshold, baseMinutes);
      const lockoutUntil = lockMinutes > 0 ? new Date(now.getTime() + lockMinutes * MINUTE_MS) : null;
      await tx.user.update({
        where: { id: fresh.id },
        data: { failedLoginAttempts: nextAttempts, lockoutUntil },
        select: { id: true },
      });
      return { locked: false, inactive: false, fresh, nextAttempts, lockMinutes, lockoutUntil };
    });
  } else {
    reserved = { locked: false, inactive: !user.isActive, fresh: user, nextAttempts: (user.failedLoginAttempts || 0) + 1, lockMinutes: 0, lockoutUntil: null };
  }

  if (reserved.missing || reserved.locked) {
    const dummyHash = await getDummyPasswordHash(saltRounds);
    await bcrypt.compare(data.password, dummyHash);
    // Return IDENTICAL status/code/message as unknown email & wrong password (no enumeration).
    throw new UnauthorizedError(GENERIC_LOGIN_ERROR, "INVALID_CREDENTIALS");
  }

  const freshUser = reserved.fresh;
  const valid = await bcrypt.compare(data.password, freshUser.password);
  const tempExpired = Boolean(
    freshUser.mustResetPassword && freshUser.tempPasswordExpiresAt && new Date(freshUser.tempPasswordExpiresAt) <= now
  );

  if (!valid || reserved.inactive || tempExpired) {
    if (!valid && !reserved.inactive) {
      await recordAudit({
        actorId: freshUser.id,
        action: reserved.lockMinutes > 0 ? "AUTH_ACCOUNT_LOCKED" : "AUTH_LOGIN_FAILED",
        entityType: "User",
        entityId: freshUser.id,
        metadata: { reason: "BAD_PASSWORD", failedAttempts: reserved.nextAttempts, lockMinutes: reserved.lockMinutes },
        ipAddress: context.ipAddress,
      });
      if (reserved.lockoutUntil) {
        await sendAccountLockedNotice({ to: freshUser.email, unlockAt: reserved.lockoutUntil });
      }
    } else {
      await recordAudit({
        actorId: freshUser.id,
        action: "AUTH_LOGIN_FAILED",
        entityType: "User",
        entityId: freshUser.id,
        metadata: { reason: tempExpired ? "TEMP_PASSWORD_EXPIRED" : "ACCOUNT_INACTIVE" },
        ipAddress: context.ipAddress,
      });
    }
    throw new UnauthorizedError(GENERIC_LOGIN_ERROR, "INVALID_CREDENTIALS");
  }

  // Clear ONLY password-step failure counter on valid password (NEVER reset mfaFailedAttempts/mfaLockoutUntil — G5).
  await prisma.user.update({
    where: { id: freshUser.id },
    data: { failedLoginAttempts: 0, lockoutUntil: null },
    select: { id: true },
  });

  // Mandatory TOTP MFA for every non-customer role.
  if (user.role !== "CUSTOMER") {
    if (!user.totpEnabled) {
      // C3: Check unenrolled staff grace deadline (auto-disable after grace window).
      const graceDays = await getConfigNumber("auth.mfa_enroll_grace_days", 7);
      let graceUntil = user.mfaGraceExpiresAt ? new Date(user.mfaGraceExpiresAt) : null;
      if (!graceUntil) {
        graceUntil = new Date(now.getTime() + graceDays * 24 * 60 * 60 * 1000);
        await prisma.user.update({
          where: { id: user.id },
          data: { mfaGraceExpiresAt: graceUntil },
          select: { id: true },
        });
      }
      if (now > graceUntil) {
        await recordAudit({
          actorId: user.id,
          action: "MFA_GRACE_EXPIRED_LOGIN_BLOCKED",
          entityType: "User",
          entityId: user.id,
          ipAddress: context.ipAddress,
        });
        throw new UnauthorizedError(
          "Staff MFA enrollment grace period expired. Contact two Administrators for recovery.",
          "MFA_ENROLLMENT_EXPIRED"
        );
      }

      const jti = crypto.randomUUID();
      const challengeToken = issueMfaChallengeToken(user, "MFA_ENROLL", jti);
      await prisma.mfaChallenge.create({
        data: {
          jti,
          userId: user.id,
          purpose: "MFA_ENROLL",
          maxAttempts: 5,
          expiresAt: new Date(now.getTime() + 5 * 60 * 1000),
        },
      });
      const restrictedSessionBundle = await createSession(user, {
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        mfaVerified: false,
        scope: "MFA_ENROLL_ONLY",
      });
      await recordAudit({
        actorId: user.id,
        action: "MFA_ENROLLMENT_CHALLENGED",
        entityType: "User",
        entityId: user.id,
        metadata: { restrictedSessionId: restrictedSessionBundle.session.id },
        ipAddress: context.ipAddress,
      });
      return {
        mfaEnrollmentRequired: true,
        mfaRequired: false,
        challengeToken,
        sessionBundle: restrictedSessionBundle,
        user: sanitizeUser(user),
      };
    }

    const jti = crypto.randomUUID();
    const challengeToken = issueMfaChallengeToken(user, "MFA_VERIFY", jti);
    await prisma.mfaChallenge.create({
      data: {
        jti,
        userId: user.id,
        purpose: "MFA_VERIFY",
        maxAttempts: 5,
        expiresAt: new Date(now.getTime() + 5 * 60 * 1000),
      },
    });
    await recordAudit({
      actorId: user.id,
      action: "MFA_CHALLENGE_ISSUED",
      entityType: "User",
      entityId: user.id,
      ipAddress: context.ipAddress,
    });
    return {
      mfaRequired: true,
      mfaEnrollmentRequired: false,
      challengeToken,
      user: sanitizeUser(user),
    };
  }

  // Customer login: clear lockout, create rotated Session family + cookies.
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { lastLoginAt: now, failedLoginAttempts: 0, lockoutUntil: null },
    include: { customer: true },
  });

  const sessionBundle = await createSession(updated, {
    ipAddress: context.ipAddress,
    userAgent: context.userAgent,
    mfaVerified: false,
  });

  await recordAudit({
    actorId: updated.id,
    action: "AUTH_LOGIN",
    entityType: "User",
    entityId: updated.id,
    metadata: { sessionId: sessionBundle.session.id },
    ipAddress: context.ipAddress,
  });

  return {
    mfaRequired: false,
    mfaEnrollmentRequired: false,
    user: sanitizeUser(updated),
    sessionBundle,
  };
}

async function getMe(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      customer: {
        include: {
          agent: {
            select: { id: true, name: true, email: true },
          },
        },
      },
    },
  });

  if (!user) {
    throw new NotFoundError("User not found");
  }

  return {
    ...sanitizeUser(user),
    customer: user.customer
      ? {
          id: user.customer.id,
          agentId: user.customer.agentId,
          agent: user.customer.agent || null,
          phone: user.customer.phone,
          dob: user.customer.dob,
          address: user.customer.address,
          emergencyContact: user.customer.emergencyContact,
          nationalId: user.customer.nationalIdMasked || null,
          bankAccountMasked: user.customer.bankAccountMasked || null,
        }
      : null,
  };
}

async function updateProfile(userId, data, context = {}) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { customer: true },
  });
  if (!user) {
    throw new NotFoundError("User not found");
  }

  const updated = await prisma.$transaction(async (tx) => {
    if (data.name) {
      await tx.user.update({
        where: { id: userId },
        data: { name: data.name },
      });
    }

    if (
      user.customer &&
      (data.phone !== undefined ||
        data.address !== undefined ||
        data.emergencyContact !== undefined)
    ) {
      await tx.customer.update({
        where: { id: user.customer.id },
        data: {
          phone: data.phone,
          address: data.address,
          emergencyContact: data.emergencyContact,
        },
      });
    }

    await recordAudit(
      {
        actorId: userId,
        action: "AUTH_PROFILE_UPDATED",
        entityType: "User",
        entityId: userId,
        metadata: { fields: Object.keys(data) },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return tx.user.findUnique({
      where: { id: userId },
      include: { customer: true },
    });
  });

  return sanitizeUser(updated);
}

async function changePassword(userId, data, context = {}) {
  assertPasswordByteLimit(data.currentPassword);
  assertPasswordByteLimit(data.newPassword);

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true, password: true },
  });
  if (!user) {
    throw new NotFoundError("User not found");
  }

  const valid = await bcrypt.compare(data.currentPassword, user.password);
  if (!valid) {
    throw new UnauthorizedError("Current password is incorrect", "INVALID_CREDENTIALS");
  }

  const strength = checkPasswordStrength(data.newPassword, { email: user.email, name: user.name });
  if (!strength.ok) {
    throw new BadRequestError(strength.message);
  }

  const saltRounds = getEnv().BCRYPT_SALT_ROUNDS;
  const hashedPassword = await bcrypt.hash(data.newPassword, saltRounds);

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { password: hashedPassword, mustResetPassword: false, tempPasswordExpiresAt: null, failedLoginAttempts: 0, lockoutUntil: null },
    });
    await revokeAllUserSessions(userId, "PASSWORD_CHANGED", context, tx);

    await recordAudit(
      {
        actorId: userId,
        action: "AUTH_PASSWORD_CHANGED",
        entityType: "User",
        entityId: userId,
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  return { message: "Password updated successfully. Please sign in again." };
}

async function logout(userId, sessionId = null, context = {}) {
  await prisma.$transaction(async (tx) => {
    if (sessionId) {
      await tx.session.updateMany({
        where: { id: sessionId, userId, revokedAt: null },
        data: { revokedAt: new Date(), revokeReason: "LOGOUT" },
      });
    } else {
      await revokeAllUserSessions(userId, "LOGOUT", context, tx);
    }
    await recordAudit(
      {
        actorId: userId,
        action: "AUTH_LOGOUT",
        entityType: "User",
        entityId: userId,
        metadata: { sessionId },
        ipAddress: context.ipAddress,
      },
      tx
    );
  });
  return { message: "Logged out successfully" };
}

async function logoutAll(userId, context = {}) {
  const revokedCount = await revokeAllUserSessions(userId, "LOGOUT_ALL", context);
  return { message: "All sessions have been revoked. Please sign in again.", revokedCount };
}

async function requestEmailVerification(email, actorUserId = null, context = {}) {
  const user = actorUserId
    ? await prisma.user.findUnique({ where: { id: actorUserId }, select: { id: true, email: true, emailVerified: true } })
    : email
      ? await prisma.user.findUnique({ where: { email }, select: { id: true, email: true, emailVerified: true } })
      : null;

  if (!user || user.emailVerified) {
    return { message: GENERIC_EMAIL_SENT_MESSAGE };
  }

  const rawToken = generateOpaqueToken(32);
  const expiresAt = new Date(Date.now() + 24 * 60 * MINUTE_MS);
  await prisma.$transaction(async (tx) => {
    await tx.emailVerificationToken.create({
      data: {
        userId: user.id,
        tokenHash: hashOpaqueToken(rawToken),
        expiresAt,
      },
      select: { id: true },
    });
    await recordAudit(
      {
        actorId: user.id,
        action: "EMAIL_VERIFY_REQUESTED",
        entityType: "User",
        entityId: user.id,
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  await sendEmailVerification({ to: user.email, expiresAt, verifyToken: rawToken });
  return { message: GENERIC_EMAIL_SENT_MESSAGE };
}

async function confirmEmailVerification(rawToken, context = {}) {
  const tokenHash = hashOpaqueToken(rawToken);
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const rec = await tx.emailVerificationToken.findUnique({ where: { tokenHash } });
    if (!rec || rec.usedAt || rec.expiresAt <= now) {
      throw new BadRequestError("Verification token is invalid or expired", "INVALID_VERIFY_TOKEN");
    }
    const claimed = await tx.emailVerificationToken.updateMany({
      where: { id: rec.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) {
      throw new BadRequestError("Verification token has already been used", "INVALID_VERIFY_TOKEN");
    }
    await tx.user.update({
      where: { id: rec.userId },
      data: { emailVerified: true, emailVerifiedAt: now },
      select: { id: true },
    });
    await recordAudit(
      {
        actorId: rec.userId,
        action: "EMAIL_VERIFIED",
        entityType: "User",
        entityId: rec.userId,
        ipAddress: context.ipAddress,
      },
      tx
    );
  });
  return { message: "Email address verified successfully." };
}

async function requestPasswordReset(email, context = {}) {
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, isActive: true },
  });
  if (!user || !user.isActive) {
    return { message: GENERIC_EMAIL_SENT_MESSAGE };
  }

  const rawToken = generateOpaqueToken(32);
  const expiresAt = new Date(Date.now() + 30 * MINUTE_MS);
  await prisma.$transaction(async (tx) => {
    await tx.passwordResetToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    await tx.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash: hashOpaqueToken(rawToken),
        expiresAt,
      },
      select: { id: true },
    });
    await recordAudit(
      {
        actorId: user.id,
        action: "PASSWORD_RESET_REQUESTED",
        entityType: "User",
        entityId: user.id,
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  await sendPasswordReset({ to: user.email, expiresAt, resetToken: rawToken });
  return { message: GENERIC_EMAIL_SENT_MESSAGE };
}

async function confirmPasswordReset(data, context = {}) {
  assertPasswordByteLimit(data.newPassword);
  const tokenHash = hashOpaqueToken(data.token);
  const now = new Date();
  const saltRounds = getEnv().BCRYPT_SALT_ROUNDS;

  await prisma.$transaction(async (tx) => {
    const rec = await tx.passwordResetToken.findUnique({
      where: { tokenHash },
      include: { user: { select: { id: true, email: true, name: true } } },
    });
    if (!rec || rec.usedAt || rec.expiresAt <= now) {
      throw new BadRequestError("Password reset token is invalid or expired", "INVALID_RESET_TOKEN");
    }
    const strength = checkPasswordStrength(data.newPassword, { email: rec.user.email, name: rec.user.name });
    if (!strength.ok) {
      throw new BadRequestError(strength.message);
    }

    const claimed = await tx.passwordResetToken.updateMany({
      where: { id: rec.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) {
      throw new BadRequestError("Password reset token has already been used", "INVALID_RESET_TOKEN");
    }

    const hashedPassword = await bcrypt.hash(data.newPassword, saltRounds);
    await tx.user.update({
      where: { id: rec.userId },
      data: { password: hashedPassword, mustResetPassword: false, tempPasswordExpiresAt: null, failedLoginAttempts: 0, lockoutUntil: null },
      select: { id: true },
    });
    await revokeAllUserSessions(rec.userId, "PASSWORD_RESET", context, tx);
    await recordAudit(
      {
        actorId: rec.userId,
        action: "PASSWORD_RESET_COMPLETED",
        entityType: "User",
        entityId: rec.userId,
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  return { message: "Password has been reset. You can now sign in with your new password." };
}

module.exports = {
  register,
  login,
  getMe,
  updateProfile,
  changePassword,
  logout,
  logoutAll,
  requestEmailVerification,
  confirmEmailVerification,
  requestPasswordReset,
  confirmPasswordReset,
  sanitizeUser,
  signToken,
  computeLockoutMinutes,
  GENERIC_LOGIN_ERROR,
  GENERIC_LOCKED_ERROR,
  GENERIC_REGISTER_MESSAGE,
  GENERIC_EMAIL_SENT_MESSAGE,
};
