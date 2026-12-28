const { rateLimit } = require("express-rate-limit");
const { getEnv } = require("../config/env");
const { PostgresRateLimitStore } = require("./pgRateLimitStore");

function shouldUsePgStore() {
  return process.env.NODE_ENV !== "test" || process.env.ENABLE_PG_RATE_LIMIT_TEST === "true";
}

function buildRateLimitOptions(prefix, windowMs, max, message, { forceEnableInTest = false } = {}) {
  const opts = {
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      code: "RATE_LIMITED",
      message,
    },
    skip: () => process.env.NODE_ENV === "test" && !forceEnableInTest && process.env.ENABLE_PG_RATE_LIMIT_TEST !== "true",
  };
  if (shouldUsePgStore()) {
    opts.store = new PostgresRateLimitStore({ prefix, windowMs });
  }
  return opts;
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
      "Too many requests. Please slow down and try again shortly."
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

  return rateLimit(
    buildRateLimitOptions(
      "auth",
      env.RATE_LIMIT_WINDOW_MS,
      options.max || env.AUTH_RATE_LIMIT_MAX,
      "Too many authentication attempts. Please try again later.",
      options
    )
  );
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
      "Too many sensitive action requests. Please try again shortly."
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
      options
    )
  );
}

function createWebhookLimiter() {
  return rateLimit(
    buildRateLimitOptions(
      "webhook",
      60 * 1000,
      120,
      "Too many webhook requests. Please retry shortly."
    )
  );
}

module.exports = {
  createApiLimiter,
  createAuthLimiter,
  createSensitiveActionLimiter,
  createPublicQuoteLimiter,
  createWebhookLimiter,
};
