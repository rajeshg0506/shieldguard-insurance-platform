const jwt = require("jsonwebtoken");
const prisma = require("../config/prisma");
const jwtConfig = require("../config/jwt");
const { UnauthorizedError } = require("../utils/errors");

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

    let decoded;
    try {
      decoded = jwt.verify(token, jwtConfig.secret);
    } catch (err) {
      if (err.name === "TokenExpiredError") {
        throw new UnauthorizedError("Authentication token has expired", "TOKEN_EXPIRED");
      }
      throw new UnauthorizedError("Invalid authentication token", "INVALID_TOKEN");
    }

    const userId = Number(decoded?.sub);
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new UnauthorizedError("Invalid token subject", "INVALID_TOKEN");
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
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
