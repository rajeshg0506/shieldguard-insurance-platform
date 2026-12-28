const jwt = require("jsonwebtoken");
const prisma = require("../config/prisma");
const jwtConfig = require("../config/jwt");
const { UnauthorizedError } = require("./errors");

function issueAccessToken(user) {
  if (!user || !Number.isInteger(user.id) || user.id <= 0) {
    throw new Error("Cannot issue token without a valid user id");
  }
  const passwordVersion = user.passwordVersion;
  if (!Number.isInteger(passwordVersion) || passwordVersion < 1) {
    throw new Error("Cannot issue token without a valid passwordVersion");
  }

  return jwt.sign(
    {
      sub: String(user.id),
      role: user.role,
      email: user.email,
      pv: passwordVersion,
    },
    jwtConfig.secret,
    { expiresIn: jwtConfig.expiresIn }
  );
}

function verifyAccessToken(token) {
  let decoded;
  try {
    decoded = jwt.verify(token, jwtConfig.secret);
  } catch (err) {
    if (err.name === "TokenExpiredError") {
      throw new UnauthorizedError("Authentication token has expired", "TOKEN_EXPIRED");
    }
    throw new UnauthorizedError("Invalid authentication token", "INVALID_TOKEN");
  }

  // Tokens issued before passwordVersion was introduced lack `pv` and must be rejected.
  if (
    typeof decoded?.pv !== "number" ||
    !Number.isInteger(decoded.pv) ||
    decoded.pv < 1
  ) {
    throw new UnauthorizedError(
      "Session is no longer valid. Please sign in again.",
      "TOKEN_REVOKED"
    );
  }

  const userId = Number(decoded?.sub);
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new UnauthorizedError("Invalid token subject", "INVALID_TOKEN");
  }

  return {
    userId,
    role: decoded.role,
    email: decoded.email,
    passwordVersion: decoded.pv,
  };
}

async function bumpPasswordVersion(userId, client = prisma) {
  return client.user.update({
    where: { id: userId },
    data: { passwordVersion: { increment: 1 } },
    select: { id: true, passwordVersion: true },
  });
}

module.exports = {
  issueAccessToken,
  verifyAccessToken,
  bumpPasswordVersion,
};
