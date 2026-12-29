const crypto = require("crypto");
const prisma = require("../config/prisma");
const { ConflictError, NotFoundError, UnauthorizedError } = require("../utils/errors");
const { issueAccessToken, bumpPasswordVersion } = require("../utils/session");
const { getConfigNumber } = require("./config.service");
const { recordAudit } = require("./audit.service");

const DAY_MS = 24 * 60 * 60 * 1000;

function hashOpaqueToken(raw) {
  return crypto.createHash("sha256").update(String(raw)).digest("hex");
}

function generateOpaqueToken(bytes = 48) {
  return crypto.randomBytes(bytes).toString("hex");
}

async function createSession(user, { ipAddress = null, userAgent = null, mfaVerified = false, scope = null, familyId = null } = {}, client = prisma) {
  const refreshDays = await getConfigNumber("auth.refresh_session_days", 7, client);
  const refreshToken = generateOpaqueToken(48);
  const csrfToken = generateOpaqueToken(32);
  const refreshTokenHash = hashOpaqueToken(refreshToken);
  const csrfTokenHash = hashOpaqueToken(csrfToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + refreshDays * DAY_MS);

  const session = await client.session.create({
    data: {
      familyId: familyId || crypto.randomUUID(),
      userId: user.id,
      refreshTokenHash,
      csrfTokenHash,
      mfaVerified: Boolean(mfaVerified),
      userAgent: userAgent ? String(userAgent).slice(0, 300) : null,
      ipAddress: ipAddress ? String(ipAddress).slice(0, 80) : null,
      expiresAt,
      lastUsedAt: now,
    },
    select: {
      id: true,
      familyId: true,
      expiresAt: true,
    },
  });

  const accessToken = issueAccessToken(user, {
    sessionId: session.id,
    mfa: Boolean(mfaVerified),
    scope,
  });

  return {
    session,
    accessToken,
    refreshToken,
    csrfToken,
    refreshMaxAgeMs: refreshDays * DAY_MS,
  };
}

async function rotateRefreshSession(rawRefreshToken, { ipAddress = null, userAgent = null } = {}) {
  if (!rawRefreshToken) {
    throw new UnauthorizedError("Refresh token missing", "INVALID_REFRESH_TOKEN");
  }

  const tokenHash = hashOpaqueToken(rawRefreshToken);
  const existing = await prisma.session.findUnique({
    where: { refreshTokenHash: tokenHash },
    include: {
      user: {
        include: { customer: true },
      },
    },
  });

  if (!existing) {
    throw new UnauthorizedError("Invalid refresh session", "INVALID_REFRESH_TOKEN");
  }

  const now = new Date();

  // C4: Grace window for simultaneous tab refresh vs true replay reuse detection.
  if (existing.revokedAt !== null) {
    const graceSeconds = await getConfigNumber("auth.refresh_grace_seconds", 10);
    const elapsedMs = now.getTime() - new Date(existing.revokedAt).getTime();
    if (
      existing.revokeReason === "ROTATED" &&
      existing.replacedBySessionId &&
      elapsedMs >= 0 &&
      elapsedMs <= graceSeconds * 1000
    ) {
      throw new ConflictError(
        "Session was just refreshed by another tab. Retry with the newest cookie.",
        "REFRESH_RACE_RETRY"
      );
    }

    await prisma.$transaction(async (tx) => {
      await tx.session.updateMany({
        where: { familyId: existing.familyId, revokedAt: null },
        data: { revokedAt: now, revokeReason: "REUSE_DETECTED" },
      });
      await recordAudit(
        {
          actorId: existing.userId,
          action: "SESSION_REUSE_DETECTED",
          entityType: "Session",
          metadata: { familyId: existing.familyId, replayedSessionId: existing.id },
          ipAddress,
        },
        tx
      );
    });
    throw new UnauthorizedError(
      "Refresh token reuse detected. All sessions in this login family have been revoked.",
      "TOKEN_REUSE_DETECTED"
    );
  }

  if (existing.expiresAt <= now) {
    await prisma.session.update({
      where: { id: existing.id },
      data: { revokedAt: now, revokeReason: "EXPIRED" },
      select: { id: true },
    });
    throw new UnauthorizedError("Session expired. Please sign in again.", "SESSION_EXPIRED");
  }

  if (!existing.user || !existing.user.isActive) {
    await prisma.session.update({
      where: { id: existing.id },
      data: { revokedAt: now, revokeReason: "ACCOUNT_INACTIVE" },
      select: { id: true },
    });
    throw new UnauthorizedError("Account is inactive", "ACCOUNT_INACTIVE");
  }

  const graceSeconds = await getConfigNumber("auth.refresh_grace_seconds", 10);

  const rotated = await prisma.$transaction(async (tx) => {
    // Atomic single-use rotation claim; prevents concurrent double-refresh race.
    const claimed = await tx.session.updateMany({
      where: { id: existing.id, revokedAt: null },
      data: { revokedAt: now, revokeReason: "ROTATED" },
    });
    if (claimed.count !== 1) {
      const latest = await tx.session.findUnique({
        where: { id: existing.id },
        select: { revokedAt: true, revokeReason: true },
      });
      const elapsedMs = latest?.revokedAt ? now.getTime() - new Date(latest.revokedAt).getTime() : Infinity;
      if (latest?.revokeReason === "ROTATED" && elapsedMs >= -1000 && elapsedMs <= graceSeconds * 1000) {
        return { raceRetry: true };
      }
      await tx.session.updateMany({
        where: { familyId: existing.familyId, revokedAt: null },
        data: { revokedAt: now, revokeReason: "REUSE_DETECTED" },
      });
      await recordAudit(
        {
          actorId: existing.userId,
          action: "SESSION_REUSE_DETECTED",
          entityType: "Session",
          metadata: { familyId: existing.familyId, raceSessionId: existing.id },
          ipAddress,
        },
        tx
      );
      return null;
    }

    const next = await createSession(
      existing.user,
      {
        ipAddress,
        userAgent,
        mfaVerified: existing.mfaVerified,
        familyId: existing.familyId,
      },
      tx
    );

    await tx.session.update({
      where: { id: existing.id },
      data: { replacedBySessionId: next.session.id },
      select: { id: true },
    });

    await recordAudit(
      {
        actorId: existing.userId,
        action: "SESSION_ROTATED",
        entityType: "Session",
        metadata: { familyId: existing.familyId, previousSessionId: existing.id, nextSessionId: next.session.id },
        ipAddress,
      },
      tx
    );

    return next;
  });

  if (!rotated) {
    throw new UnauthorizedError(
      "Refresh token reuse detected. All sessions in this login family have been revoked.",
      "TOKEN_REUSE_DETECTED"
    );
  }
  if (rotated.raceRetry) {
    throw new ConflictError(
      "Session was just refreshed by another tab. Retry with the newest cookie.",
      "REFRESH_RACE_RETRY"
    );
  }

  return { ...rotated, user: existing.user };
}

async function listUserSessions(userId, currentSessionId = null) {
  const now = new Date();
  const rows = await prisma.session.findMany({
    where: {
      userId,
      revokedAt: null,
      expiresAt: { gt: now },
    },
    orderBy: { lastUsedAt: "desc" },
    select: {
      id: true,
      familyId: true,
      mfaVerified: true,
      userAgent: true,
      ipAddress: true,
      createdAt: true,
      lastUsedAt: true,
      expiresAt: true,
    },
  });
  return rows.map((r) => ({ ...r, current: r.id === currentSessionId }));
}

async function revokeSessionById(userId, sessionId, context = {}) {
  const existing = await prisma.session.findFirst({
    where: { id: sessionId, userId },
    select: { id: true, revokedAt: true },
  });
  if (!existing) {
    throw new NotFoundError("Session not found");
  }
  if (!existing.revokedAt) {
    await prisma.$transaction(async (tx) => {
      await tx.session.update({
        where: { id: sessionId },
        data: { revokedAt: new Date(), revokeReason: "USER_REVOKED" },
        select: { id: true },
      });
      await recordAudit(
        {
          actorId: userId,
          action: "SESSION_REVOKED",
          entityType: "Session",
          metadata: { sessionId },
          ipAddress: context.ipAddress,
        },
        tx
      );
    });
  }
  return { revoked: true, id: sessionId };
}

async function revokeAllUserSessions(userId, reason = "LOGOUT_ALL", context = {}, client = prisma) {
  const now = new Date();
  const run = async (tx) => {
    const res = await tx.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now, revokeReason: reason },
    });
    await bumpPasswordVersion(userId, tx);
    await recordAudit(
      {
        actorId: userId,
        action: reason === "LOGOUT_ALL" ? "AUTH_LOGOUT_ALL" : "SESSIONS_REVOKED_ALL",
        entityType: "User",
        entityId: userId,
        metadata: { revokedCount: res.count, reason },
        ipAddress: context.ipAddress,
      },
      tx
    );
    return res.count;
  };
  return client === prisma ? prisma.$transaction(run) : run(client);
}

module.exports = {
  hashOpaqueToken,
  generateOpaqueToken,
  createSession,
  rotateRefreshSession,
  listUserSessions,
  revokeSessionById,
  revokeAllUserSessions,
};
