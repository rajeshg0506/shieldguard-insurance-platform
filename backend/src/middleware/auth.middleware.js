const prisma = require("../config/prisma");
const { UnauthorizedError } = require("../utils/errors");
const { verifyAccessToken } = require("../utils/session");

async function authenticate(req, _res, next) {
  try {
    const authHeader = req.headers.authorization || "";
    if (!authHeader.startsWith("Bearer ")) {
      throw new UnauthorizedError("Missing or malformed authorization header");
    }

    const token = authHeader.slice(7).trim();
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
