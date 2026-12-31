const { z } = require("zod");

const WEAK_JWT_SECRET_VALUES = new Set([
  "secret",
  "jwt_secret",
  "jwt-secret",
  "changeme",
  "change-me",
  "password",
  "default",
  "development",
  "dev-secret",
  "supersecret",
  "mysecretkey",
  "your-secret-key",
  "insurance-secret",
  "shieldguard-secret",
]);

const WEAK_JWT_SECRET_SUBSTRINGS = [
  "replace-with",
  "change-this",
  "changeme",
  "your-secret",
  "your_secret",
  "example-secret",
  "dummy-secret",
  "placeholder",
  "super-secret-key",
];

function isWeakJwtSecret(secret) {
  const normalized = String(secret || "").trim().toLowerCase();
  if (WEAK_JWT_SECRET_VALUES.has(normalized)) return true;
  if (WEAK_JWT_SECRET_SUBSTRINGS.some((s) => normalized.includes(s))) return true;
  if (new Set(secret).size < 6) return true;
  return false;
}

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  JWT_SECRET: z.string().min(1, "JWT_SECRET is required"),
  JWT_EXPIRES_IN: z.string().min(1).default("15m"),
  BCRYPT_SALT_ROUNDS: z.coerce.number().int().min(4).max(14).default(12),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  PUBLIC_BASE_URL: z.string().url().default("http://localhost:5173"),
  ALLOW_INDEXING: z
    .enum(["true", "false"])
    .optional()
    .default("false")
    .transform((v) => v === "true"),
  SESSION_COOKIE_SECURE: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
  MAX_UPLOAD_SIZE_MB: z.coerce.number().positive().max(25).default(5),
  PRIVATE_UPLOAD_DIR: z.string().optional().default(""),
  MALWARE_SCAN_ENABLED: z
    .enum(["true", "false"])
    .optional()
    .default("false")
    .transform((v) => v === "true"),
  MALWARE_SCAN_COMMAND: z.string().optional().default("clamscan"),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
  API_AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(1200),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(100),
  AUTH_LOGIN_PAIR_MAX: z.coerce.number().int().positive().default(10),
  MFA_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  PUBLIC_QUOTE_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  KYC_HMAC_KEY: z.string().optional().default(""),
  DATA_ENCRYPTION_KEY: z.string().optional().default(""),
  DATA_ENCRYPTION_KEYS: z.string().optional().default(""),
  DATA_ENCRYPTION_ACTIVE_VERSION: z.string().optional().default(""),
  RAZORPAY_KEY_ID: z.string().optional().default(""),
  RAZORPAY_KEY_SECRET: z.string().optional().default(""),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional().default(""),
});

let cachedEnv = null;

function getEnv() {
  if (cachedEnv) return cachedEnv;

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  if (parsed.data.NODE_ENV !== "test") {
    if (parsed.data.JWT_SECRET.length < 32) {
      throw new Error(
        "Invalid environment configuration: JWT_SECRET must be at least 32 characters"
      );
    }
    if (isWeakJwtSecret(parsed.data.JWT_SECRET)) {
      throw new Error(
        "Invalid environment configuration: JWT_SECRET is too weak or uses a known placeholder value"
      );
    }
    if (parsed.data.BCRYPT_SALT_ROUNDS < 12) {
      throw new Error(
        "Invalid environment configuration: BCRYPT_SALT_ROUNDS must be at least 12 outside test mode"
      );
    }
    if (!parsed.data.KYC_HMAC_KEY || parsed.data.KYC_HMAC_KEY.length < 32) {
      throw new Error(
        "Invalid environment configuration: KYC_HMAC_KEY must be at least 32 characters outside test mode"
      );
    }
    if (isWeakJwtSecret(parsed.data.KYC_HMAC_KEY)) {
      throw new Error(
        "Invalid environment configuration: KYC_HMAC_KEY is too weak or uses a known placeholder value"
      );
    }
    if (parsed.data.NODE_ENV === "production") {
      const hasSingle = parsed.data.DATA_ENCRYPTION_KEY && parsed.data.DATA_ENCRYPTION_KEY.length >= 32;
      const hasMulti = parsed.data.DATA_ENCRYPTION_KEYS && parsed.data.DATA_ENCRYPTION_KEYS.includes(":");
      if (!hasSingle && !hasMulti) {
        throw new Error(
          "Invalid environment configuration: DATA_ENCRYPTION_KEY or DATA_ENCRYPTION_KEYS is required in production"
        );
      }
      if (hasSingle && isWeakJwtSecret(parsed.data.DATA_ENCRYPTION_KEY)) {
        throw new Error(
          "Invalid environment configuration: DATA_ENCRYPTION_KEY is too weak or uses a known placeholder value"
        );
      }
    }
  }

  const corsOrigins = parsed.data.CORS_ORIGIN.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  // Refuse to start with wildcard CORS while credentials (cookies) are enabled.
  if (corsOrigins.includes("*")) {
    throw new Error(
      "Invalid environment configuration: CORS_ORIGIN must not contain '*' when credentials are enabled"
    );
  }

  cachedEnv = {
    ...parsed.data,
    corsOrigins,
    publicBaseUrl: parsed.data.PUBLIC_BASE_URL.replace(/\/+$/, ""),
    allowIndexing: Boolean(parsed.data.ALLOW_INDEXING),
    cookieSecure:
      parsed.data.SESSION_COOKIE_SECURE !== undefined
        ? parsed.data.SESSION_COOKIE_SECURE
        : parsed.data.NODE_ENV === "production",
    maxUploadBytes: Math.round(parsed.data.MAX_UPLOAD_SIZE_MB * 1024 * 1024),
  };

  return cachedEnv;
}

function resetEnvCache() {
  cachedEnv = null;
}

module.exports = {
  getEnv,
  resetEnvCache,
  isWeakJwtSecret,
  envSchema,
};
