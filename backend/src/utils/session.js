const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const prisma = require("../config/prisma");
const jwtConfig = require("../config/jwt");
const { UnauthorizedError } = require("./errors");

function issueAccessToken(user, options = {}) {
  if (!user || !Number.isInteger(user.id) || user.id <= 0) {
    throw new Error("Cannot issue token without a valid user id");
  }
  const passwordVersion = user.passwordVersion;
  if (!Number.isInteger(passwordVersion) || passwordVersion < 1) {
    throw new Error("Cannot issue token without a valid passwordVersion");
  }

  const payload = {
    sub: String(user.id),
    role: user.role,
    email: user.email,
    pv: passwordVersion,
    typ: "access",
  };
  if (options.sessionId) {
    payload.sid = options.sessionId;
  }
  if (options.mfa !== undefined) {
    payload.mfa = Boolean(options.mfa);
  }
  if (options.scope) {
    payload.scp = options.scope;
  }

  return jwt.sign(payload, jwtConfig.secret, {
    expiresIn: options.expiresIn || jwtConfig.expiresIn,
  });
}

function issueMfaChallengeToken(user, purpose, jti = crypto.randomUUID()) {
  if (purpose !== "MFA_VERIFY" && purpose !== "MFA_ENROLL") {
    throw new Error("Invalid MFA challenge purpose");
  }
  return jwt.sign(
    {
      sub: String(user.id),
      role: user.role,
      pv: user.passwordVersion,
      typ: "mfa_challenge",
      purpose,
      jti,
    },
    jwtConfig.secret,
    { expiresIn: "5m" }
  );
}

function verifyMfaChallengeToken(token, expectedPurpose = null) {
  let decoded;
  try {
    decoded = jwt.verify(token, jwtConfig.secret);
  } catch (err) {
    if (err.name === "TokenExpiredError") {
      throw new UnauthorizedError("MFA challenge expired. Please sign in again.", "MFA_CHALLENGE_EXPIRED");
    }
    throw new UnauthorizedError("Invalid MFA challenge token", "INVALID_MFA_CHALLENGE");
  }
  if (decoded?.typ !== "mfa_challenge") {
    throw new UnauthorizedError("Invalid MFA challenge token", "INVALID_MFA_CHALLENGE");
  }
  if (expectedPurpose && decoded.purpose !== expectedPurpose) {
    throw new UnauthorizedError("MFA challenge purpose mismatch", "INVALID_MFA_CHALLENGE");
  }
  const userId = Number(decoded.sub);
  if (!Number.isInteger(userId) || userId <= 0 || !Number.isInteger(decoded.pv) || decoded.pv < 1) {
    throw new UnauthorizedError("Invalid MFA challenge token", "INVALID_MFA_CHALLENGE");
  }
  return {
    userId,
    role: decoded.role,
    passwordVersion: decoded.pv,
    purpose: decoded.purpose,
    jti: typeof decoded.jti === "string" ? decoded.jti : null,
  };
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

  // Challenge tokens must never authorize API endpoints.
  if (decoded?.typ === "mfa_challenge") {
    throw new UnauthorizedError("Complete MFA verification to continue", "MFA_REQUIRED");
  }
  // C5: Require explicit typ === "access".
  if (decoded?.typ !== "access") {
    throw new UnauthorizedError("Invalid authentication token type", "INVALID_TOKEN");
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
    sessionId: typeof decoded.sid === "string" ? decoded.sid : null,
    mfaVerified: Boolean(decoded.mfa),
    scope: typeof decoded.scp === "string" ? decoded.scp : null,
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
  issueMfaChallengeToken,
  verifyMfaChallengeToken,
  verifyAccessToken,
  bumpPasswordVersion,
};
