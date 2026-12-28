const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const prisma = require("../config/prisma");
const { ForbiddenError } = require("../utils/errors");
const { ACCESS_COOKIE_NAME, CSRF_COOKIE_NAME, parseCookies } = require("../utils/cookies");

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function hashesMatch(a, b) {
  if (!a || !b) return false;
  const bufA = Buffer.from(String(a), "utf8");
  const bufB = Buffer.from(String(b), "utf8");
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

// Double-submit CSRF guard bound to Session.csrfTokenHash (C6).
// State-changing requests authenticated via cookies must present matching sg_csrf cookie +
// X-CSRF-Token header AND SHA-256(header) must match the active session's csrfTokenHash.
// Requests authenticated strictly via explicit Authorization: Bearer header are exempt.
async function requireCsrfIfCookieAuth(req, _res, next) {
  if (SAFE_METHODS.has(req.method)) return next();

  const authHeader = req.headers.authorization || "";
  if (authHeader.startsWith("Bearer ")) {
    return next();
  }

  const cookies = parseCookies(req.headers.cookie);
  const cookieCsrf = cookies[CSRF_COOKIE_NAME];
  const headerCsrf = req.get("x-csrf-token") || "";
  const usesAuthCookie = Boolean(cookies[ACCESS_COOKIE_NAME] || cookies.sg_refresh);

  if (!usesAuthCookie) {
    return next();
  }

  if (!cookieCsrf || !headerCsrf || !hashesMatch(cookieCsrf, headerCsrf)) {
    return next(
      new ForbiddenError("Invalid or missing CSRF token", "CSRF_TOKEN_INVALID")
    );
  }

  // C6: Verify SHA-256(headerCsrf) against Session.csrfTokenHash when an access cookie carries sid.
  const rawAccess = cookies[ACCESS_COOKIE_NAME];
  if (rawAccess && prisma.session && typeof prisma.session.findUnique === "function") {
    const decoded = jwt.decode(rawAccess);
    const sid = decoded && typeof decoded.sid === "string" ? decoded.sid : null;
    if (sid) {
      try {
        const session = await prisma.session.findUnique({
          where: { id: sid },
          select: { csrfTokenHash: true, revokedAt: true },
        });
        if (!session) {
          return next(new ForbiddenError("Invalid or expired CSRF session", "CSRF_TOKEN_INVALID"));
        }
        const computedHash = crypto.createHash("sha256").update(String(headerCsrf)).digest("hex");
        if (!hashesMatch(computedHash, session.csrfTokenHash)) {
          return next(new ForbiddenError("CSRF token does not match session", "CSRF_TOKEN_INVALID"));
        }
        const isRefresh = String(req.originalUrl || "").split("?")[0].replace(/\/+$/, "") === "/api/auth/refresh";
        if (session.revokedAt !== null && !isRefresh) {
          return next(new ForbiddenError("Invalid or expired CSRF session", "CSRF_TOKEN_INVALID"));
        }
      } catch (err) {
        return next(err);
      }
    }
  }

  return next();
}

module.exports = {
  requireCsrfIfCookieAuth,
};
