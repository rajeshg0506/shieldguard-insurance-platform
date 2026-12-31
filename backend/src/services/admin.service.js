const crypto = require("crypto");
const bcrypt = require("bcrypt");
const prisma = require("../config/prisma");
const { getEnv } = require("../config/env");
const {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} = require("../utils/errors");
const { assertNotSelfApproval } = require("../auth/permissions");
const { bumpPasswordVersion } = require("../utils/session");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { MAX_PASSWORD_BYTES } = require("../validators/auth.validator");
const { recordAudit } = require("./audit.service");
const { sendStaffInvitation, sendMfaResetNotice, sendMfaEnrolledNotice, sendTempPasswordNotice, sendPasswordReset } = require("../utils/mailer");
const { encryptSecret, decryptSecret } = require("../utils/encryption");
const {
  generateTotpSecret,
  verifyTotpCode,
  buildOtpAuthUri,
  generateRecoveryCodes,
  computeRecoveryCodePrefix,
  hashRecoveryCode,
} = require("../utils/totp");

function hashInviteToken(rawToken) {
  return crypto.createHash("sha256").update(String(rawToken)).digest("hex");
}

async function listUsers(query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 25 });
  const where = {};
  if (query.role) where.role = query.role;
  if (query.isActive !== undefined) where.isActive = query.isActive;
  if (query.search) {
    where.OR = [
      { name: { contains: query.search, mode: "insensitive" } },
      { email: { contains: query.search, mode: "insensitive" } },
    ];
  }

  const [items, total] = await Promise.all([
    prisma.user.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        lockoutUntil: true,
        failedLoginAttempts: true,
        totpEnabled: true,
        lastLoginAt: true,
        createdAt: true,
      },
    }),
    prisma.user.count({ where }),
  ]);

  return buildPaginatedResponse(items, total, page, limit);
}

async function assertNotLastActiveAdmin(tx, targetUserId) {
  if (typeof tx.$queryRaw === "function") {
    await tx.$queryRaw`SELECT id FROM "User" WHERE role = 'ADMIN' AND "isActive" = true FOR UPDATE`;
  } else if (process.env.NODE_ENV !== "test") {
    throw new Error("Row locking is required when checking active ADMIN count");
  }
  const activeAdmins = await tx.user.count({
    where: { role: "ADMIN", isActive: true },
  });
  if (activeAdmins <= 1) {
    throw new BadRequestError("Cannot deactivate or demote the last active ADMIN account");
  }
  void targetUserId;
}

async function setUserStatus(actor, userId, isActive, context = {}) {
  if (actor.id === userId && !isActive) {
    throw new BadRequestError("You cannot deactivate your own admin account");
  }

  const existing = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, role: true, isActive: true },
  });
  if (!existing) {
    throw new NotFoundError("User not found");
  }

  const updated = await prisma.$transaction(async (tx) => {
    if (!isActive && existing.isActive && existing.role === "ADMIN") {
      await assertNotLastActiveAdmin(tx, userId);
    }

    const user = await tx.user.update({
      where: { id: userId },
      data: { isActive },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        lastLoginAt: true,
      },
    });
    if (!isActive && existing.isActive) {
      await bumpPasswordVersion(userId, tx);
    }

    await recordAudit(
      {
        actorId: actor.id,
        action: isActive ? "USER_ACTIVATED" : "USER_DEACTIVATED",
        entityType: "User",
        entityId: userId,
        metadata: { role: existing.role, previousIsActive: existing.isActive },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return user;
  });

  return updated;
}

async function setUserRole(actor, userId, nextRole, context = {}) {
  if (nextRole === "CUSTOMER") {
    throw new BadRequestError("Cannot demote a staff user to CUSTOMER");
  }

  const existing = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, isActive: true },
  });
  if (!existing) {
    throw new NotFoundError("User not found");
  }
  if (existing.role === "CUSTOMER") {
    throw new BadRequestError("Customers cannot be promoted directly; use staff invitations");
  }
  if (existing.role === nextRole) {
    return prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true, role: true, isActive: true, lastLoginAt: true },
    });
  }

  const updated = await prisma.$transaction(async (tx) => {
    if (existing.role === "ADMIN" && nextRole !== "ADMIN" && existing.isActive) {
      await assertNotLastActiveAdmin(tx, userId);
    }

    const user = await tx.user.update({
      where: { id: userId },
      data: { role: nextRole },
      select: { id: true, name: true, email: true, role: true, isActive: true, lastLoginAt: true },
    });
    await bumpPasswordVersion(userId, tx);

    await recordAudit(
      {
        actorId: actor.id,
        action: "USER_ROLE_CHANGED",
        entityType: "User",
        entityId: userId,
        metadata: { previousRole: existing.role, nextRole },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return user;
  });

  return updated;
}

async function createInvitation(actor, data, context = {}) {
  if (data.role === "CUSTOMER") {
    throw new BadRequestError("Invitations are for staff roles only");
  }

  const existingUser = await prisma.user.findUnique({
    where: { email: data.email },
    select: { id: true },
  });
  if (existingUser) {
    throw new ConflictError("A user with this email already exists");
  }

  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashInviteToken(rawToken);
  const expiresAt = new Date(Date.now() + data.expiresInHours * 60 * 60 * 1000);

  const invitation = await prisma.$transaction(async (tx) => {
    // Revoke any older pending invitations for the same email.
    await tx.staffInvitation.updateMany({
      where: { email: data.email, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    const created = await tx.staffInvitation.create({
      data: {
        email: data.email,
        name: data.name,
        role: data.role,
        tokenHash,
        expiresAt,
        createdById: actor.id,
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        expiresAt: true,
        createdAt: true,
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "STAFF_INVITATION_CREATED",
        entityType: "StaffInvitation",
        entityId: created.id,
        metadata: { role: created.role, expiresAt: created.expiresAt.toISOString() },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return created;
  });

  // Hand off to pluggable mail adapter; adapter never logs the raw token.
  await sendStaffInvitation({
    to: invitation.email,
    name: invitation.name,
    role: invitation.role,
    expiresAt: invitation.expiresAt,
    inviteToken: rawToken,
  });

  // Raw token is returned ONCE on creation; only SHA-256 hash is persisted in PostgreSQL.
  return {
    invitation,
    inviteToken: rawToken,
  };
}

async function listInvitations() {
  return prisma.staffInvitation.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      expiresAt: true,
      acceptedAt: true,
      revokedAt: true,
      createdAt: true,
      createdBy: { select: { id: true, name: true, email: true } },
    },
  });
}

async function revokeInvitation(actor, id, context = {}) {
  const existing = await prisma.staffInvitation.findUnique({ where: { id } });
  if (!existing) throw new NotFoundError("Invitation not found");
  if (existing.acceptedAt) {
    throw new BadRequestError("Accepted invitations cannot be revoked");
  }
  if (existing.revokedAt) {
    return { revoked: true, id };
  }

  await prisma.$transaction(async (tx) => {
    await tx.staffInvitation.update({
      where: { id },
      data: { revokedAt: new Date() },
    });
    await recordAudit(
      {
        actorId: actor.id,
        action: "STAFF_INVITATION_REVOKED",
        entityType: "StaffInvitation",
        entityId: id,
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  return { revoked: true, id };
}

async function startInvitationMfa(token, context = {}) {
  const tokenHash = hashInviteToken(token);
  const now = new Date();
  const invite = await prisma.staffInvitation.findUnique({ where: { tokenHash } });
  if (!invite || invite.acceptedAt || invite.revokedAt || invite.expiresAt <= now) {
    throw new BadRequestError("Invitation token is invalid, expired, or already used", "INVALID_INVITATION");
  }
  const secret = generateTotpSecret(20);
  const encrypted = encryptSecret(secret, "v1");
  // G3: pending TOTP setup secret expires after 15 minutes.
  const pendingTotpSecretExpiresAt = new Date(now.getTime() + 15 * 60 * 1000);
  await prisma.staffInvitation.update({
    where: { id: invite.id },
    data: { pendingTotpSecretEnc: encrypted, pendingTotpSecretExpiresAt },
    select: { id: true },
  });
  await recordAudit({
    actorId: null,
    action: "STAFF_INVITATION_MFA_STARTED",
    entityType: "StaffInvitation",
    entityId: invite.id,
    ipAddress: context.ipAddress,
  });
  return {
    secret,
    otpAuthUri: buildOtpAuthUri({ secret, email: invite.email }),
    expiresAt: pendingTotpSecretExpiresAt,
  };
}

async function acceptInvitation(data, context = {}) {
  if (Buffer.byteLength(String(data.password || ""), "utf8") > MAX_PASSWORD_BYTES) {
    throw new BadRequestError(`Password must not exceed ${MAX_PASSWORD_BYTES} bytes in UTF-8`);
  }

  const tokenHash = hashInviteToken(data.token);
  const now = new Date();
  const invitePreview = await prisma.staffInvitation.findUnique({ where: { tokenHash } });
  if (!invitePreview || invitePreview.acceptedAt || invitePreview.revokedAt || invitePreview.expiresAt <= now) {
    throw new BadRequestError("Invitation token is invalid, expired, or already used", "INVALID_INVITATION");
  }

  // G2: MFA enrollment is MANDATORY for every non-customer invitation.
  let totpCheck = null;
  let recoveryCodes = [];
  if (invitePreview.role !== "CUSTOMER" || invitePreview.pendingTotpSecretEnc || data.totpCode) {
    if (!invitePreview.pendingTotpSecretEnc || !data.totpCode) {
      throw new BadRequestError(
        "Start MFA enrollment and supply a valid 6-digit TOTP code before accepting a staff invitation.",
        null,
        "MFA_CODE_REQUIRED"
      );
    }
    // G3: Reject expired pending TOTP setup secret (15-minute window).
    if (
      invitePreview.pendingTotpSecretExpiresAt &&
      new Date(invitePreview.pendingTotpSecretExpiresAt) <= now
    ) {
      throw new BadRequestError(
        "MFA setup window expired (15 minutes). Restart MFA setup to continue.",
        null,
        "MFA_SETUP_EXPIRED"
      );
    }
    const secret = decryptSecret(invitePreview.pendingTotpSecretEnc);
    totpCheck = verifyTotpCode(secret, data.totpCode);
    if (!totpCheck.valid) {
      throw new BadRequestError("Invalid TOTP verification code. Invitation was not consumed.", null, "INVALID_MFA_CODE");
    }
    recoveryCodes = generateRecoveryCodes(10);
  }

  const hashedPassword = await bcrypt.hash(data.password, getEnv().BCRYPT_SALT_ROUNDS);

  const user = await prisma.$transaction(async (tx) => {
    const invite = await tx.staffInvitation.findUnique({ where: { tokenHash } });
    if (!invite || invite.acceptedAt || invite.revokedAt || invite.expiresAt <= now) {
      throw new BadRequestError("Invitation token is invalid, expired, or already used", "INVALID_INVITATION");
    }

    // Atomic single-use claim prevents concurrent acceptance of the same invitation.
    const claimed = await tx.staffInvitation.updateMany({
      where: {
        id: invite.id,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      data: { acceptedAt: now },
    });
    if (claimed.count !== 1) {
      throw new ConflictError("Invitation has already been used", "INVALID_INVITATION");
    }

    const enrollNow = Boolean(totpCheck?.valid && invite.pendingTotpSecretEnc);
    const createdUser = await tx.user.create({
      data: {
        name: data.name || invite.name,
        email: invite.email,
        password: hashedPassword,
        role: invite.role,
        isActive: true,
        passwordVersion: 1,
        totpEnabled: enrollNow,
        totpSecretEnc: enrollNow ? invite.pendingTotpSecretEnc : null,
        totpEnabledAt: enrollNow ? now : null,
        totpLastStep: enrollNow ? totpCheck.step : null,
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        totpEnabled: true,
        createdAt: true,
      },
    });

    if (enrollNow && recoveryCodes.length > 0) {
      await tx.mfaRecoveryCode.createMany({
        data: recoveryCodes.map((c) => ({
          userId: createdUser.id,
          codePrefix: computeRecoveryCodePrefix(c),
          codeHash: hashRecoveryCode(c),
        })),
      });
    }

    await tx.staffInvitation.update({
      where: { id: invite.id },
      data: { acceptedUserId: createdUser.id, pendingTotpSecretEnc: null, pendingTotpSecretExpiresAt: null },
    });

    await recordAudit(
      {
        actorId: createdUser.id,
        action: "STAFF_INVITATION_ACCEPTED",
        entityType: "StaffInvitation",
        entityId: invite.id,
        metadata: { role: createdUser.role, invitedById: invite.createdById, mfaEnrolled: enrollNow },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return createdUser;
  });

  if (user.totpEnabled) {
    await sendMfaEnrolledNotice({ to: user.email });
  }
  return recoveryCodes.length > 0 ? { ...user, recoveryCodes } : user;
}

async function unlockUser(actor, userId, context = {}) {
  const existing = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, isActive: true, failedLoginAttempts: true, lockoutUntil: true },
  });
  if (!existing) {
    throw new NotFoundError("User not found");
  }
  // Staff accounts (including ADMIN) must be unlocked by a DIFFERENT active ADMIN.
  if (existing.role !== "CUSTOMER" && Number(actor.id) === Number(userId)) {
    throw new BadRequestError(
      "You cannot unlock your own staff account; another ADMIN must unlock it",
      null,
      "SELF_UNLOCK_BLOCKED"
    );
  }

  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.user.update({
      where: { id: userId },
      data: { failedLoginAttempts: 0, lockoutUntil: null, mfaFailedAttempts: 0, mfaLockoutUntil: null },
      select: { id: true, role: true, isActive: true, failedLoginAttempts: true, lockoutUntil: true, mfaFailedAttempts: true, mfaLockoutUntil: true },
    });
    await recordAudit(
      {
        actorId: actor.id,
        action: "USER_ACCOUNT_UNLOCKED",
        entityType: "User",
        entityId: userId,
        metadata: { targetRole: existing.role },
        ipAddress: context.ipAddress,
      },
      tx
    );
    return u;
  });

  return updated;
}

async function requestTempPasswordReset(actor, targetUserId, reason, context = {}) {
  if (actor.id === targetUserId) {
    throw new ForbiddenError("You cannot request a temporary password for your own account");
  }
  const target = await prisma.user.findUnique({ where: { id: targetUserId }, select: { id: true, role: true } });
  if (!target) throw new NotFoundError("User not found");

  const existing = await prisma.tempPasswordRequest.findFirst({
    where: { userId: targetUserId, status: "PENDING" },
    select: { id: true },
  });
  if (existing) {
    throw new ConflictError("A temporary password request is already pending for this user");
  }

  const reqRow = await prisma.$transaction(async (tx) => {
    const created = await tx.tempPasswordRequest.create({
      data: {
        userId: targetUserId,
        requestedById: actor.id,
        status: "PENDING",
        reason: reason || "Admin-initiated password recovery",
      },
      select: { id: true, userId: true, status: true, createdAt: true },
    });
    await recordAudit(
      {
        actorId: actor.id,
        action: "TEMP_PASSWORD_REQUESTED",
        entityType: "User",
        entityId: targetUserId,
        metadata: { requestId: created.id, targetRole: target.role },
        ipAddress: context.ipAddress,
      },
      tx
    );
    return created;
  });

  return reqRow;
}

async function approveTempPasswordReset(actor, targetUserId, context = {}) {
  const pending = await prisma.tempPasswordRequest.findFirst({
    where: { userId: targetUserId, status: "PENDING" },
    orderBy: { createdAt: "desc" },
  });
  if (!pending) {
    throw new NotFoundError("No pending temporary password request found for this user");
  }
  assertNotSelfApproval(actor.id, pending.requestedById, "a temporary password request you created");
  if (actor.id === targetUserId) {
    throw new ForbiddenError("You cannot approve a temporary password for your own account");
  }

  const now = new Date();
  const targetUser = await prisma.user.findUnique({ where: { id: targetUserId }, select: { id: true, email: true, role: true } });
  const env = getEnv();
  const mailProvider = String(process.env.MAIL_PROVIDER || env.MAIL_PROVIDER || "disabled")
    .trim()
    .toLowerCase();
  const mailEnabled = mailProvider !== "disabled" && mailProvider !== "console-safe";

  // G4 Preferred path (mail enabled): send a single-use, 30-minute reset link to the user's email;
  // NEVER reveal a password to either admin.
  if (mailEnabled) {
    const rawReset = crypto.randomBytes(32).toString("hex");
    const resetHash = crypto.createHash("sha256").update(rawReset).digest("hex");
    const expiresAt = new Date(now.getTime() + 30 * 60 * 1000);

    await prisma.$transaction(async (tx) => {
      await tx.tempPasswordRequest.update({
        where: { id: pending.id },
        data: { status: "APPROVED", deliveredVia: "EMAIL", approvedById: actor.id, approvedAt: now },
        select: { id: true },
      });
      await tx.passwordResetToken.updateMany({
        where: { userId: targetUserId, usedAt: null },
        data: { usedAt: now },
      });
      await tx.passwordResetToken.create({
        data: { userId: targetUserId, tokenHash: resetHash, expiresAt },
        select: { id: true },
      });
      await tx.session.updateMany({
        where: { userId: targetUserId, revokedAt: null },
        data: { revokedAt: now, revokeReason: "ADMIN_PASSWORD_RESET" },
      });
      await recordAudit(
        {
          actorId: actor.id,
          action: "TEMP_PASSWORD_APPROVED",
          entityType: "User",
          entityId: targetUserId,
          metadata: { requestId: pending.id, deliveredVia: "EMAIL" },
          ipAddress: context.ipAddress,
        },
        tx
      );
    });

    await sendPasswordReset({ to: targetUser.email, expiresAt, resetToken: rawReset });
    return {
      userId: targetUserId,
      requestId: pending.id,
      deliveredVia: "EMAIL",
      expiresAt,
    };
  }

  // G4 Fallback when mail is disabled: approver ONLY confirms and NEVER sees the password.
  // The password is encrypted at rest and can be claimed ONCE by the REQUESTING admin only.
  const temporaryPassword = `Sg!${crypto.randomBytes(12).toString("base64url")}9`;
  const hashed = await bcrypt.hash(temporaryPassword, env.BCRYPT_SALT_ROUNDS);
  const tempPasswordExpiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const tempPasswordEnc = encryptSecret(temporaryPassword, "v1");

  await prisma.$transaction(async (tx) => {
    await tx.tempPasswordRequest.update({
      where: { id: pending.id },
      data: {
        status: "APPROVED",
        deliveredVia: "REQUESTER_CLAIM",
        tempPasswordEnc,
        approvedById: actor.id,
        approvedAt: now,
      },
      select: { id: true },
    });
    await tx.user.update({
      where: { id: targetUserId },
      data: {
        password: hashed,
        mustResetPassword: true,
        tempPasswordExpiresAt,
        failedLoginAttempts: 0,
        lockoutUntil: null,
        passwordVersion: { increment: 1 },
      },
      select: { id: true },
    });
    await tx.session.updateMany({
      where: { userId: targetUserId, revokedAt: null },
      data: { revokedAt: now, revokeReason: "TEMP_PASSWORD_ISSUED" },
    });
    await recordAudit(
      {
        actorId: actor.id,
        action: "TEMP_PASSWORD_APPROVED",
        entityType: "User",
        entityId: targetUserId,
        metadata: { requestId: pending.id, mustResetPassword: true, deliveredVia: "REQUESTER_CLAIM" },
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  if (targetUser?.role === "CUSTOMER") {
    await sendTempPasswordNotice({ to: targetUser.email });
  }
  return {
    userId: targetUserId,
    requestId: pending.id,
    deliveredVia: "REQUESTER_CLAIM",
    mustResetPassword: true,
    expiresAt: tempPasswordExpiresAt,
  };
}

async function claimTempPassword(actor, targetUserId, context = {}) {
  const row = await prisma.tempPasswordRequest.findFirst({
    where: {
      userId: targetUserId,
      status: "APPROVED",
      deliveredVia: "REQUESTER_CLAIM",
      claimedAt: null,
    },
    orderBy: { approvedAt: "desc" },
  });
  if (!row || !row.tempPasswordEnc) {
    throw new NotFoundError("No unclaimed temporary password available for this user");
  }
  if (Number(actor.id) !== Number(row.requestedById)) {
    throw new ForbiddenError(
      "Only the requesting administrator may claim this temporary password",
      "TEMP_PASSWORD_CLAIM_FORBIDDEN"
    );
  }

  const now = new Date();
  const claimed = await prisma.$transaction(async (tx) => {
    const upd = await tx.tempPasswordRequest.updateMany({
      where: { id: row.id, claimedAt: null, requestedById: actor.id },
      data: { claimedAt: now, tempPasswordEnc: null },
    });
    if (upd.count !== 1) return false;
    await recordAudit(
      {
        actorId: actor.id,
        action: "TEMP_PASSWORD_CLAIMED",
        entityType: "User",
        entityId: targetUserId,
        metadata: { requestId: row.id },
        ipAddress: context.ipAddress,
      },
      tx
    );
    return true;
  });
  if (!claimed) {
    throw new NotFoundError("Temporary password has already been claimed");
  }

  const temporaryPassword = decryptSecret(row.tempPasswordEnc);
  const targetUser = await prisma.user.findUnique({
    where: { id: targetUserId },
    select: { tempPasswordExpiresAt: true },
  });
  return {
    userId: targetUserId,
    requestId: row.id,
    temporaryPassword,
    mustResetPassword: true,
    expiresAt: targetUser?.tempPasswordExpiresAt || null,
  };
}

async function purgeExpiredTempPasswords(now = new Date()) {
  const expiredUsers = await prisma.user.findMany({
    where: {
      mustResetPassword: true,
      tempPasswordExpiresAt: { lte: now },
    },
    select: { id: true },
  });
  if (expiredUsers.length === 0) {
    return { purgedCount: 0 };
  }
  const userIds = expiredUsers.map((u) => u.id);
  const candidates = await prisma.tempPasswordRequest.findMany({
    where: {
      userId: { in: userIds },
      deliveredVia: "REQUESTER_CLAIM",
      claimedAt: null,
      tempPasswordEnc: { not: null },
    },
    select: { id: true, userId: true },
  });

  let purgedCount = 0;
  for (const row of candidates) {
    await prisma.$transaction(async (tx) => {
      const upd = await tx.tempPasswordRequest.updateMany({
        where: { id: row.id, claimedAt: null, tempPasswordEnc: { not: null } },
        data: { tempPasswordEnc: null },
      });
      if (upd.count === 1) {
        await recordAudit(
          {
            actorId: null,
            action: "TEMP_PASSWORD_PURGED",
            entityType: "User",
            entityId: row.userId,
            metadata: { requestId: row.id, reason: "EXPIRED_UNCLAIMED" },
          },
          tx
        );
        purgedCount += 1;
      }
    });
  }
  return { purgedCount };
}

async function requestMfaReset(actor, targetUserId, reason, context = {}) {
  if (actor.id === targetUserId) {
    throw new ForbiddenError("You cannot request an MFA reset for your own account");
  }
  const target = await prisma.user.findUnique({ where: { id: targetUserId }, select: { id: true, role: true } });
  if (!target) throw new NotFoundError("User not found");

  const existing = await prisma.mfaResetRequest.findFirst({
    where: { userId: targetUserId, status: "PENDING" },
    select: { id: true },
  });
  if (existing) {
    throw new ConflictError("An MFA reset request is already pending for this user");
  }

  return prisma.$transaction(async (tx) => {
    const created = await tx.mfaResetRequest.create({
      data: {
        userId: targetUserId,
        requestedById: actor.id,
        status: "PENDING",
        reason: reason || "Admin-initiated MFA reset",
      },
      select: { id: true, userId: true, status: true, createdAt: true },
    });
    await recordAudit(
      {
        actorId: actor.id,
        action: "MFA_RESET_REQUESTED",
        entityType: "User",
        entityId: targetUserId,
        metadata: { requestId: created.id, targetRole: target.role },
        ipAddress: context.ipAddress,
      },
      tx
    );
    return created;
  });
}

async function approveMfaReset(actor, targetUserId, context = {}) {
  const pending = await prisma.mfaResetRequest.findFirst({
    where: { userId: targetUserId, status: "PENDING" },
    orderBy: { createdAt: "desc" },
  });
  if (!pending) {
    throw new NotFoundError("No pending MFA reset request found for this user");
  }
  assertNotSelfApproval(actor.id, pending.requestedById, "an MFA reset request you created");
  if (actor.id === targetUserId) {
    throw new ForbiddenError("You cannot approve an MFA reset for your own account");
  }

  const now = new Date();
  const target = await prisma.user.findUnique({ where: { id: targetUserId }, select: { id: true, email: true } });
  if (!target) throw new NotFoundError("User not found");

  await prisma.$transaction(async (tx) => {
    await tx.mfaResetRequest.update({
      where: { id: pending.id },
      data: { status: "APPROVED", approvedById: actor.id, approvedAt: now },
      select: { id: true },
    });
    await tx.mfaRecoveryCode.deleteMany({ where: { userId: targetUserId } });
    await tx.user.update({
      where: { id: targetUserId },
      data: {
        totpEnabled: false,
        totpSecretEnc: null,
        totpEnabledAt: null,
        totpLastStep: null,
        mfaFailedAttempts: 0,
        mfaLockoutUntil: null,
        mfaGraceExpiresAt: null,
        passwordVersion: { increment: 1 },
      },
      select: { id: true },
    });
    await tx.session.updateMany({
      where: { userId: targetUserId, revokedAt: null },
      data: { revokedAt: now, revokeReason: "MFA_RESET_BY_ADMINS" },
    });
    await recordAudit(
      {
        actorId: actor.id,
        action: "MFA_RESET_APPROVED",
        entityType: "User",
        entityId: targetUserId,
        metadata: { requestId: pending.id },
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  await sendMfaResetNotice({ to: target.email });
  return { userId: targetUserId, requestId: pending.id, totpEnabled: false };
}

module.exports = {
  hashInviteToken,
  listUsers,
  setUserStatus,
  setUserRole,
  unlockUser,
  requestTempPasswordReset,
  approveTempPasswordReset,
  claimTempPassword,
  purgeExpiredTempPasswords,
  requestMfaReset,
  approveMfaReset,
  createInvitation,
  listInvitations,
  revokeInvitation,
  startInvitationMfa,
  acceptInvitation,
};
