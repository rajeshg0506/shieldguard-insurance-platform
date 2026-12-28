const prisma = require("../config/prisma");
const { UnauthorizedError } = require("../utils/errors");
const { verifyAccessToken } = require("../utils/session");
const { ACCESS_COOKIE_NAME, parseCookies } = require("../utils/cookies");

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

    // If token is bound to a Session row, verify the session is still active & unexpired.
    if (decoded.sessionId && prisma.session && typeof prisma.session.findUnique === "function") {
      const session = await prisma.session.findUnique({
        where: { id: decoded.sessionId },
        select: { id: true, userId: true, revokedAt: true, expiresAt: true },
      });
      if (!session || session.userId !== user.id || session.revokedAt !== null || session.expiresAt <= new Date()) {
        throw new UnauthorizedError(
          "Session has been revoked or expired. Please sign in again.",
          "TOKEN_REVOKED"
        );
      }
      req.sessionId = session.id;
    } else {
      req.sessionId = null;
    }

    // If a staff account has MFA enabled, tokens must come from an MFA-verified login.
    if (user.role !== "CUSTOMER" && user.totpEnabled && !decoded.mfaVerified) {
      throw new UnauthorizedError("MFA verification required", "MFA_REQUIRED");
    }

    req.user = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      customerId: user.customer?.id || null,
    };

    next();
  } catch (error) {
    next(error);
  }
}

module.exports = {
  authenticate,
};
