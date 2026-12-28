const crypto = require("crypto");
const prisma = require("../config/prisma");
const { BadRequestError, ConflictError } = require("../utils/errors");

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

function hashRequestBody(body) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(body === undefined ? {} : body))
    .digest("hex");
}

function idempotency(scope) {
  return async (req, res, next) => {
    const rawKey = req.get("idempotency-key");
    if (!rawKey) return next();

    const key = rawKey.trim();
    if (!IDEMPOTENCY_KEY_RE.test(key)) {
      return next(
        new BadRequestError(
          "Idempotency-Key must be 8-128 characters (alphanumeric, '.', '_', ':', '-')",
          null,
          "INVALID_IDEMPOTENCY_KEY"
        )
      );
    }

    if (!req.user?.id || !prisma.idempotencyRecord || typeof prisma.idempotencyRecord.findUnique !== "function") {
      return next();
    }

    const actorId = req.user.id;
    const requestHash = hashRequestBody(req.body);
    const now = new Date();

    try {
      const existing = await prisma.idempotencyRecord.findUnique({
        where: { scope_actorId_key: { scope, actorId, key } },
      });
      if (existing && existing.expiresAt > now) {
        if (existing.requestHash !== requestHash) {
          return next(
            new ConflictError(
              "Idempotency-Key was already used with a different request payload",
              "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD"
            )
          );
        }
        res.setHeader("Idempotency-Replayed", "true");
        return res.status(existing.statusCode).json(existing.responseBody);
      }

      const originalJson = res.json.bind(res);
      res.json = (payload) => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          prisma.idempotencyRecord
            .upsert({
              where: { scope_actorId_key: { scope, actorId, key } },
              update: {
                requestHash,
                statusCode: res.statusCode,
                responseBody: payload,
                expiresAt: new Date(Date.now() + DEFAULT_TTL_MS),
              },
              create: {
                scope,
                actorId,
                key,
                requestHash,
                statusCode: res.statusCode,
                responseBody: payload,
                expiresAt: new Date(Date.now() + DEFAULT_TTL_MS),
              },
            })
            .catch(() => {});
        }
        return originalJson(payload);
      };

      return next();
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = {
  idempotency,
  hashRequestBody,
};
