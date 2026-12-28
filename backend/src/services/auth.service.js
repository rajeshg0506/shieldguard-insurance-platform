const bcrypt = require("bcrypt");
const prisma = require("../config/prisma");
const { getEnv } = require("../config/env");
const {
  ConflictError,
  NotFoundError,
  UnauthorizedError,
} = require("../utils/errors");
const { issueAccessToken, bumpPasswordVersion } = require("../utils/session");
const { recordAudit } = require("./audit.service");
const { createNotification } = require("./notification.service");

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
  const existing = await prisma.user.findUnique({
    where: { email: data.email },
    select: { id: true },
  });
  if (existing) {
    throw new ConflictError("An account with this email already exists");
  }

  const saltRounds = getEnv().BCRYPT_SALT_ROUNDS;
  const hashedPassword = await bcrypt.hash(data.password, saltRounds);

  // Public registration always creates a CUSTOMER role to prevent privilege escalation.
  const user = await prisma.$transaction(async (tx) => {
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
        metadata: { email: createdUser.email, role: createdUser.role },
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

  const token = signToken(user);

  return {
    token,
    user: sanitizeUser(user),
  };
}

async function login(data, context = {}) {
  const user = await prisma.user.findUnique({
    where: { email: data.email },
    include: { customer: true },
  });

  if (!user) {
    throw new UnauthorizedError("Invalid email or password", "INVALID_CREDENTIALS");
  }

  if (!user.isActive) {
    throw new UnauthorizedError("This account has been deactivated", "ACCOUNT_INACTIVE");
  }

  const valid = await bcrypt.compare(data.password, user.password);
  if (!valid) {
    await recordAudit({
      actorId: user.id,
      action: "AUTH_LOGIN_FAILED",
      entityType: "User",
      entityId: user.id,
      metadata: { email: data.email },
      ipAddress: context.ipAddress,
    });
    throw new UnauthorizedError("Invalid email or password", "INVALID_CREDENTIALS");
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
    metadata: { email: updated.email },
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
  await recordAudit({
    actorId: userId,
    action: "AUTH_LOGOUT",
    entityType: "User",
    entityId: userId,
    ipAddress: context.ipAddress,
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
};
