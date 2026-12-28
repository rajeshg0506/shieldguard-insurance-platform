const prisma = require("../config/prisma");
const { ForbiddenError, UnauthorizedError } = require("../utils/errors");
const { verifyAccessToken } = require("../utils/session");
const { ACCESS_COOKIE_NAME, parseCookies } = require("../utils/cookies");

const ENROLL_ONLY_ALLOWED_PATHS = new Set([
  "/api/auth/mfa/enroll/start",
  "/api/auth/mfa/enroll/confirm",
  "/api/auth/logout",
  "/api/auth/logout-all",
]);

const PASSWORD_RESET_ALLOWED_PATHS = new Set([
  "/api/auth/change-password",
  "/api/auth/me",
  "/api/auth/logout",
  "/api/auth/logout-all",
]);

function normalizePath(req) {
  return String(req.originalUrl || req.url || "").split("?")[0].replace(/\/+$/, "") || "/";
}

async function authenticate(req, _res, next) {
  try {
    let token = null;
    const authHeader = req.headers.authorization || "";
    if (authHeader.startsWith("Bearer ")) {
      token = authHeader.slice(7).trim();
    } else {
      const cookies = parseCookies(req.headers.cookie);
      if (cookies[ACCESS_COOKIE_NAME]) {
        token = cookies[ACCESS_COOKIE_NAME];
      }
    }

    if (!token) {
      throw new UnauthorizedError("Authentication token is required");
    }

    const decoded = verifyAccessToken(token);

    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        passwordVersion: true,
        totpEnabled: true,
        mustResetPassword: true,
        customer: {
          select: {
            id: true,
            agentId: true,
          },
        },
      },
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedError("Account is inactive or no longer exists", "ACCOUNT_INACTIVE");
    }

    if (decoded.passwordVersion !== user.passwordVersion) {
      throw new UnauthorizedError(
        "Session has been revoked. Please sign in again.",
        "TOKEN_REVOKED"
      );
    }

    // C5: Require session id (sid) on every access token; never skip session check or MFA enrollment restriction.
    if (!decoded.sessionId) {
      throw new UnauthorizedError(
        "Session identifier missing from access token. Please sign in again.",
        "SESSION_REQUIRED"
      );
    }

    if (prisma.session && typeof prisma.session.findUnique === "function") {
      const session = await prisma.session.findUnique({
        where: { id: decoded.sessionId },
        select: { id: true, userId: true, revokedAt: true, expiresAt: true, mfaVerified: true },
      });
      if (!session || session.userId !== user.id || session.revokedAt !== null || session.expiresAt <= new Date()) {
        throw new UnauthorizedError(
          "Session has been revoked or expired. Please sign in again.",
          "TOKEN_REVOKED"
        );
      }
      req.sessionId = session.id;
    } else {
      req.sessionId = decoded.sessionId;
    }

    // Restricted enrollment-only session for staff without MFA enrolled:
    // ONLY MFA enrollment endpoints and logout are permitted; every other route returns 403.
    const isRestrictedEnrollSession =
      decoded.scope === "MFA_ENROLL_ONLY" ||
      (decoded.sessionId !== null && user.role !== "CUSTOMER" && !user.totpEnabled);

    if (isRestrictedEnrollSession) {
      const reqPath = normalizePath(req);
      if (!ENROLL_ONLY_ALLOWED_PATHS.has(reqPath)) {
        throw new ForbiddenError(
          "MFA enrollment is required before accessing this resource",
          "MFA_ENROLLMENT_REQUIRED"
        );
      }
      req.isMfaEnrollOnly = true;
    } else if (user.role !== "CUSTOMER" && user.totpEnabled && !decoded.mfaVerified) {
      throw new UnauthorizedError("MFA verification required", "MFA_REQUIRED");
    }

    if (user.mustResetPassword) {
      const reqPath = normalizePath(req);
      if (!PASSWORD_RESET_ALLOWED_PATHS.has(reqPath)) {
        throw new ForbiddenError(
          "You must change your password before accessing this resource.",
          "PASSWORD_RESET_REQUIRED"
        );
      }
    }

    req.user = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      mustResetPassword: Boolean(user.mustResetPassword),
      customerId: user.customer?.id || null,
    };

    next();
  } catch (error) {
    next(error);
  }
}

module.exports = {
  authenticate,
  ENROLL_ONLY_ALLOWED_PATHS,
};
