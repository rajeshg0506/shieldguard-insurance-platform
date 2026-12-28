const crypto = require("crypto");
const { issueAccessToken } = require("../../src/utils/session");

// Creates a real PostgreSQL Session row and returns a strictly bound access token (sid + typ="access").
// Used by integration tests so auth.middleware.js NEVER needs a test backdoor or optional sid.
async function issueSessionToken(prisma, user, opts = {}) {
  const mfaVerified = opts.mfa !== undefined ? Boolean(opts.mfa) : user.role !== "CUSTOMER";
  if (user.role !== "CUSTOMER" && mfaVerified && !user.totpEnabled && opts.enableMfaForTest !== false) {
    await prisma.user.update({
      where: { id: user.id },
      data: { totpEnabled: true },
      select: { id: true },
    });
  }
  const session = await prisma.session.create({
    data: {
      familyId: crypto.randomUUID(),
      userId: user.id,
      refreshTokenHash: crypto.randomBytes(32).toString("hex"),
      csrfTokenHash: crypto.randomBytes(32).toString("hex"),
      mfaVerified,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    },
    select: { id: true },
  });
  return issueAccessToken(user, {
    ...opts,
    sessionId: session.id,
    mfa: mfaVerified,
  });
}

module.exports = { issueSessionToken };
