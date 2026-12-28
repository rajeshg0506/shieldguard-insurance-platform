const crypto = require("crypto");
const { ForbiddenError } = require("../utils/errors");
const { CSRF_COOKIE_NAME, parseCookies } = require("../utils/cookies");

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function hashesMatch(a, b) {
  if (!a || !b) return false;
  const bufA = Buffer.from(String(a), "utf8");
  const bufB = Buffer.from(String(b), "utf8");
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

// Double-submit CSRF guard enforced on state-changing requests authenticated via cookies.
// Requests authenticated strictly via explicit Authorization: Bearer header are exempt.
function requireCsrfIfCookieAuth(req, _res, next) {
  if (SAFE_METHODS.has(req.method)) return next();

  const authHeader = req.headers.authorization || "";
  if (authHeader.startsWith("Bearer ")) {
    return next();
  }

  const cookies = parseCookies(req.headers.cookie);
  const cookieCsrf = cookies[CSRF_COOKIE_NAME];
  const headerCsrf = req.get("x-csrf-token") || "";
  const usesAuthCookie = Boolean(cookies.sg_access || cookies.sg_refresh);

  if (!usesAuthCookie) {
    return next();
  }

  if (!cookieCsrf || !headerCsrf || !hashesMatch(cookieCsrf, headerCsrf)) {
    return next(
      new ForbiddenError("Invalid or missing CSRF token", "CSRF_TOKEN_INVALID")
    );
  }
  return next();
}

module.exports = {
  requireCsrfIfCookieAuth,
};
