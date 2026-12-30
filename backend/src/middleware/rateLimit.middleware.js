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

function createApiLimiter() {
  const env = (() => {
    try {
      return getEnv();
    } catch {
      return { RATE_LIMIT_WINDOW_MS: 15 * 60 * 1000, RATE_LIMIT_MAX: 300 };
    }
  })();

  return rateLimit(
    buildRateLimitOptions(
      "api",
      env.RATE_LIMIT_WINDOW_MS,
      env.RATE_LIMIT_MAX,
      "Too many requests. Please slow down and try again shortly.",
      { failClosed: false }
    )
  );
}

function createAuthLimiter(options = {}) {
  const env = (() => {
    try {
      return getEnv();
    } catch {
      return { RATE_LIMIT_WINDOW_MS: 15 * 60 * 1000, AUTH_RATE_LIMIT_MAX: 20 };
    }
  })();

  const limiter = rateLimit(
    buildRateLimitOptions(
      options.prefix || "auth",
      env.RATE_LIMIT_WINDOW_MS,
      options.max || env.AUTH_RATE_LIMIT_MAX,
      "Too many authentication attempts. Please try again later.",
      { ...options, failClosed: false }
    )
  );
  return limiter;
}

// Dedicated fail-closed limiter for login, password reset, and MFA endpoints.
function createFailClosedAuthLimiter(options = {}) {
  const env = (() => {
    try {
      return getEnv();
    } catch {
      return { RATE_LIMIT_WINDOW_MS: 15 * 60 * 1000, AUTH_RATE_LIMIT_MAX: 20 };
    }
  })();

  const limiter = rateLimit(
    buildRateLimitOptions(
      options.prefix || "auth-strict",
      env.RATE_LIMIT_WINDOW_MS,
      options.max || env.AUTH_RATE_LIMIT_MAX,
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
  createFailClosedAuthLimiter,
  wrapFailClosed,
  createSensitiveActionLimiter,
  createPublicQuoteLimiter,
  createInvitationMfaLimiter,
  createWebhookLimiter,
};
