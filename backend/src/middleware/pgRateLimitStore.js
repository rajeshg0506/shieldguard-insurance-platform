const prisma = require("../config/prisma");

// PostgreSQL-backed store compatible with express-rate-limit v8.
// Uses an atomic UPSERT so multiple app instances share exact rate limit counters.
class PostgresRateLimitStore {
  constructor({ prefix = "rl", windowMs = 15 * 60 * 1000 } = {}) {
    this.prefix = prefix;
    this.windowMs = windowMs;
    this.localKeys = false;
  }

  init(options) {
    if (options?.windowMs) {
      this.windowMs = options.windowMs;
    }
  }

  fullKey(key) {
    return `${this.prefix}:${String(key)}`;
  }

  async increment(key) {
    const dbKey = this.fullKey(key);
    const now = new Date();
    const nextReset = new Date(now.getTime() + this.windowMs);

    const rows = await prisma.$queryRaw`
      INSERT INTO "RateLimitBucket" ("key", "count", "resetAt")
      VALUES (${dbKey}, 1, ${nextReset})
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE
          WHEN "RateLimitBucket"."resetAt" <= ${now} THEN 1
          ELSE "RateLimitBucket"."count" + 1
        END,
        "resetAt" = CASE
          WHEN "RateLimitBucket"."resetAt" <= ${now} THEN ${nextReset}
          ELSE "RateLimitBucket"."resetAt"
        END
      RETURNING "count", "resetAt";
    `;
    const row = rows[0];
    return {
      totalHits: Number(row.count),
      resetTime: new Date(row.resetAt),
    };
  }

  async decrement(key) {
    const dbKey = this.fullKey(key);
    await prisma.$queryRaw`
      UPDATE "RateLimitBucket"
      SET "count" = GREATEST(0, "count" - 1)
      WHERE "key" = ${dbKey};
    `;
  }

  async resetKey(key) {
    const dbKey = this.fullKey(key);
    await prisma.rateLimitBucket.deleteMany({ where: { key: dbKey } });
  }
}

module.exports = {
  PostgresRateLimitStore,
};
