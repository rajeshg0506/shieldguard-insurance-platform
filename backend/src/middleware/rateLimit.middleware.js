const crypto = require("crypto");
const { rateLimit, ipKeyGenerator } = require("express-rate-limit");
const { getEnv } = require("../config/env");
const { PostgresRateLimitStore } = require("./pgRateLimitStore");
const logger = require("../utils/logger");

function shouldUsePgStore() {
  return process.env.NODE_ENV !== "test" || process.env.ENABLE_PG_RATE_LIMIT_TEST === "true";
}

function buildRateLimitOptions(prefix, windowMs, max, message, { forceEnableInTest = false, failClosed = false } = {}) {
  const opts = {
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    passOnStoreError: !failClosed,
    message: {
      success: false,
      code: "RATE_LIMITED",
      message,
    },
    skip: () =>
      process.env.NODE_ENV === "test" &&
      !forceEnableInTest &&
      process.env.ENABLE_PG_RATE_LIMIT_TEST !== "true",
  };
  if (shouldUsePgStore()) {
    opts.store = new PostgresRateLimitStore({ prefix, windowMs });
  }
  return opts;
}

// Wrap a limiter so any store outage on critical auth routes (login, reset, MFA) fails CLOSED (503).
function wrapFailClosed(limiter, label) {
  return (req, res, next) => {
    limiter(req, res, (err) => {
      if (err) {
        logger.error("Rate limit store unavailable (fail-closed)", {
          label,
          errorMessage: err.message,
        });
        return res.status(503).json({
          success: false,
          code: "RATE_LIMIT_UNAVAILABLE",
          message: "Service temporarily unavailable. Please retry shortly.",
        });
      }
      return next();
    });
  };
}

function getRateEnv() {
  try {
    return getEnv();
  } catch {
    return {
      RATE_LIMIT_WINDOW_MS: 15 * 60 * 1000,
      RATE_LIMIT_MAX: 300,
      API_AUTH_RATE_LIMIT_MAX: 1200,
      AUTH_RATE_LIMIT_MAX: 100,
      AUTH_LOGIN_PAIR_MAX: 10,
      MFA_RATE_LIMIT_MAX: 20,
      PUBLIC_QUOTE_RATE_LIMIT_MAX: 20,
    };
  }
}

function tryExtractBearerUserId(req) {
  const jwt = require("jsonwebtoken");
  const { parseCookies, ACCESS_COOKIE_NAME } = require("../utils/cookies");
  let token = "";
  const auth = req.headers?.authorization || "";
  if (typeof auth === "string" && auth.startsWith("Bearer ")) {
    token = auth.slice(7).trim();
  } else if (req.headers?.cookie) {
    token = parseCookies(req.headers.cookie)[ACCESS_COOKIE_NAME] || "";
  }
  if (!token) return null;
  try {
    const secret = getEnv().JWT_SECRET;
    const decoded = jwt.verify(token, secret, { algorithms: ["HS256"] });
    if (decoded?.typ === "access" && decoded?.sub) return String(decoded.sub);
    return null;
  } catch {
    // Unverified/expired tokens always fall back to IP bucket — never trust forged claims.
    return null;
  }
}

// I1 & I2: Single global API bucket keyed by userId for authenticated traffic (higher ceiling)
// and IP for anonymous traffic. Skips routes with their own dedicated stricter limiter to prevent
// ERR_ERL_DOUBLE_COUNT and ensure each request counts once per bucket.
function createApiLimiter() {
  const env = getRateEnv();
  const opts = buildRateLimitOptions(
    "api",
    env.RATE_LIMIT_WINDOW_MS,
    (req) => (tryExtractBearerUserId(req) ? env.API_AUTH_RATE_LIMIT_MAX : env.RATE_LIMIT_MAX),
    "Too many requests. Please slow down and try again shortly.",
    { failClosed: false }
  );
  const baseSkip = opts.skip;
  opts.skip = (req, res) => {
    if (baseSkip(req, res)) return true;
    const p = req.originalUrl ? req.originalUrl.split("?")[0] : req.path || "";
    if (p.startsWith("/api/auth/")) return true;
    if (p === "/api/public/quote" || p.startsWith("/api/public/quote/")) return true;
    if (p.startsWith("/api/webhooks/")) return true;
    return false;
  };
  opts.keyGenerator = (req) => {
    const uid = tryExtractBearerUserId(req);
    if (uid) return `user:${uid}`;
    return `ip:${ipKeyGenerator(req.ip || "unknown")}`;
  };
  return rateLimit(opts);
}

// Shared per-IP ceiling for auth endpoints (raised from 20 -> 100 for shared office/school/mobile IPs).
function createAuthLimiter(options = {}) {
  const env = getRateEnv();
  return rateLimit(
    buildRateLimitOptions(
      options.prefix || "auth-ip",
      env.RATE_LIMIT_WINDOW_MS,
      options.max || env.AUTH_RATE_LIMIT_MAX,
      "Too many authentication attempts. Please try again later.",
      { ...options, failClosed: false }
    )
  );
}

// I1: Dedicated login limiter keyed by (IP, normalized email) so one noisy user on a shared IP
// does NOT block other users on the exact same IP.
function createLoginPairLimiter(options = {}) {
  const env = getRateEnv();
  const opts = buildRateLimitOptions(
    "auth-login-pair",
    env.RATE_LIMIT_WINDOW_MS,
    options.max || env.AUTH_LOGIN_PAIR_MAX,
    "Too many login attempts for this account from your network. Please try again later.",
    { ...options, failClosed: true }
  );
  opts.keyGenerator = (req) => {
    const ipPart = ipKeyGenerator(req.ip || "unknown");
    const email = String(req.body?.email || "").trim().toLowerCase();
    const emailHash = email ? crypto.createHash("sha256").update(email).digest("hex").slice(0, 16) : "none";
    return `${ipPart}:${emailHash}`;
  };
  return wrapFailClosed(rateLimit(opts), "auth-login-pair");
}

// Dedicated fail-closed limiter for password reset and MFA endpoints.
function createFailClosedAuthLimiter(options = {}) {
  const env = getRateEnv();
  const limiter = rateLimit(
    buildRateLimitOptions(
      options.prefix || "auth-strict",
      env.RATE_LIMIT_WINDOW_MS,
      options.max || env.MFA_RATE_LIMIT_MAX,
      "Too many authentication attempts. Please try again later.",
      { ...options, failClosed: true }
    )
  );
  return wrapFailClosed(limiter, options.prefix || "auth-strict");
}

function createSensitiveActionLimiter(prefix = "sensitive", max = 30) {
  const env = (() => {
    try {
      return getEnv();
    } catch {
      return { RATE_LIMIT_WINDOW_MS: 15 * 60 * 1000 };
    }
  })();

  return rateLimit(
    buildRateLimitOptions(
      prefix,
      env.RATE_LIMIT_WINDOW_MS,
      max,
      "Too many sensitive action requests. Please try again shortly.",
      { failClosed: false }
    )
  );
}

function createPublicQuoteLimiter(options = {}) {
  const env = (() => {
    try {
      return getEnv();
    } catch {
      return { RATE_LIMIT_WINDOW_MS: 15 * 60 * 1000, PUBLIC_QUOTE_RATE_LIMIT_MAX: 20 };
    }
  })();

  return rateLimit(
    buildRateLimitOptions(
      "pub-quote",
      env.RATE_LIMIT_WINDOW_MS,
      options.max || env.PUBLIC_QUOTE_RATE_LIMIT_MAX,
      "Too many public quote requests. Please try again later.",
      { ...options, failClosed: false }
    )
  );
}

function createInvitationMfaLimiter() {
  const opts = buildRateLimitOptions(
    "invite-mfa",
    15 * 60 * 1000,
    5,
    "Too many MFA setup attempts for this invitation. Please try again later.",
    { failClosed: true }
  );
  opts.keyGenerator = (req) => {
    const ipPart = ipKeyGenerator(req.ip || "unknown");
    const rawTok = String(req.body?.token || "").trim();
    const tokHash = rawTok ? crypto.createHash("sha256").update(rawTok).digest("hex").slice(0, 16) : "missing";
    return `${ipPart}:${tokHash}`;
  };
  return wrapFailClosed(rateLimit(opts), "invite-mfa");
}

function createWebhookLimiter() {
  return rateLimit(
    buildRateLimitOptions(
      "webhook",
      60 * 1000,
      120,
      "Too many webhook requests. Please retry shortly.",
      { failClosed: false }
    )
  );
}

module.exports = {
  createApiLimiter,
  createAuthLimiter,
  createLoginPairLimiter,
  createFailClosedAuthLimiter,
  wrapFailClosed,
  createSensitiveActionLimiter,
  createPublicQuoteLimiter,
  createInvitationMfaLimiter,
  createWebhookLimiter,
};
