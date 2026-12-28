const { rateLimit } = require("express-rate-limit");
const { getEnv } = require("../config/env");

function buildRateLimitOptions(windowMs, max, message) {
  return {
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      code: "RATE_LIMITED",
      message,
    },
    skip: () => process.env.NODE_ENV === "test",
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
      env.RATE_LIMIT_WINDOW_MS,
      env.RATE_LIMIT_MAX,
      "Too many requests. Please slow down and try again shortly."
    )
  );
}

function createAuthLimiter() {
  const env = (() => {
    try {
      return getEnv();
    } catch {
      return { RATE_LIMIT_WINDOW_MS: 15 * 60 * 1000, AUTH_RATE_LIMIT_MAX: 20 };
    }
  })();

  return rateLimit(
    buildRateLimitOptions(
      env.RATE_LIMIT_WINDOW_MS,
      env.AUTH_RATE_LIMIT_MAX,
      "Too many authentication attempts. Please try again later."
    )
  );
}

function createWebhookLimiter() {
  return rateLimit(
    buildRateLimitOptions(
      60 * 1000,
      120,
      "Too many webhook requests. Please retry shortly."
    )
  );
}

module.exports = {
  createApiLimiter,
  createAuthLimiter,
  createWebhookLimiter,
};
