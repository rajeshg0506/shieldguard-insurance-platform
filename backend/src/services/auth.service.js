const bcrypt = require("bcrypt");
const crypto = require("crypto");
const prisma = require("../config/prisma");
const { getEnv } = require("../config/env");
const {
  BadRequestError,
  NotFoundError,
  UnauthorizedError,
} = require("../utils/errors");
const { issueAccessToken, bumpPasswordVersion } = require("../utils/session");
const { MAX_PASSWORD_BYTES } = require("../validators/auth.validator");
const { recordAudit } = require("./audit.service");
const { createNotification } = require("./notification.service");

const GENERIC_LOGIN_ERROR = "Invalid email or password";
const GENERIC_REGISTER_MESSAGE =
  "If this email can be registered, your account is now ready. Please sign in to continue.";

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

function signToken(user) {
  return issueAccessToken(user);
}

function sanitizeUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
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
          nationalId: user.customer.nationalId,
        }
      : null,
  };
}

async function register(data, context = {}) {
  assertPasswordByteLimit(data.password);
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

  // Public registration always creates a CUSTOMER role to prevent privilege escalation.
  await prisma.$transaction(async (tx) => {
    const createdUser = await tx.user.create({
      data: {
        name: data.name,
        email: data.email,
        password: hashedPassword,
        role: "CUSTOMER",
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
          "Your account is ready. Explore policy plans, request an instant quote, or manage your documents.",
      },
      tx
    );

    return createdUser;
  });

  return {
    accepted: true,
    message: GENERIC_REGISTER_MESSAGE,
  };
}

async function login(data, context = {}) {
  assertPasswordByteLimit(data.password);
  const saltRounds = getEnv().BCRYPT_SALT_ROUNDS;

  const user = await prisma.user.findUnique({
    where: { email: data.email },
    include: { customer: true },
  });

  if (!user) {
    // Perform a dummy bcrypt comparison so response timing does not disclose unknown emails.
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

  const valid = await bcrypt.compare(data.password, user.password);

  if (!valid || !user.isActive) {
    await recordAudit({
      actorId: user.id,
      action: "AUTH_LOGIN_FAILED",
      entityType: "User",
      entityId: user.id,
      metadata: { reason: !user.isActive ? "ACCOUNT_INACTIVE" : "BAD_PASSWORD" },
      ipAddress: context.ipAddress,
    });
    // Return identical error message for unknown email, wrong password, and deactivated accounts.
    throw new UnauthorizedError(GENERIC_LOGIN_ERROR, "INVALID_CREDENTIALS");
  }

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { lastLoginAt: new Date() },
    include: { customer: true },
  });

  await recordAudit({
    actorId: updated.id,
    action: "AUTH_LOGIN",
    entityType: "User",
    entityId: updated.id,
    ipAddress: context.ipAddress,
  });

  const token = signToken(updated);

  return {
    token,
    user: sanitizeUser(updated),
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
          nationalId: user.customer.nationalId,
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
    select: { id: true, password: true },
  });
  if (!user) {
    throw new NotFoundError("User not found");
  }

  const valid = await bcrypt.compare(data.currentPassword, user.password);
  if (!valid) {
    throw new UnauthorizedError("Current password is incorrect", "INVALID_CREDENTIALS");
  }

  const saltRounds = getEnv().BCRYPT_SALT_ROUNDS;
  const hashedPassword = await bcrypt.hash(data.newPassword, saltRounds);

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { password: hashedPassword },
    });
    await bumpPasswordVersion(userId, tx);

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

async function logout(userId, context = {}) {
  await prisma.$transaction(async (tx) => {
    await bumpPasswordVersion(userId, tx);
    await recordAudit(
      {
        actorId: userId,
        action: "AUTH_LOGOUT",
        entityType: "User",
        entityId: userId,
        ipAddress: context.ipAddress,
      },
      tx
    );
  });
  return { message: "Logged out successfully" };
}

module.exports = {
  register,
  login,
  getMe,
  updateProfile,
  changePassword,
  logout,
  sanitizeUser,
  signToken,
  GENERIC_LOGIN_ERROR,
  GENERIC_REGISTER_MESSAGE,
};
