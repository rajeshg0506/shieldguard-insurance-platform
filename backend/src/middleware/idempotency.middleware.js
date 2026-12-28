const crypto = require("crypto");
const prisma = require("../config/prisma");
const { BadRequestError, ConflictError } = require("../utils/errors");

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const IN_FLIGHT_POLL_ATTEMPTS = 60;
const IN_FLIGHT_POLL_MS = 50;

function hashRequestBody(body) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(body === undefined ? {} : body))
    .digest("hex");
}

function buildRouteScope(baseScope, req) {
  const routePath = req.route?.path ? `${req.baseUrl || ""}${req.route.path}` : req.originalUrl?.split("?")[0] || "";
  return `${baseScope}:${req.method}:${routePath}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Atomic, user+route-scoped idempotency middleware.
// Claims the unique (scope, actorId, key) slot BEFORE invoking the handler so two
// simultaneous requests with the same key never execute the mutation twice.
function idempotency(baseScope) {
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

    if (!req.user?.id || !prisma.idempotencyRecord || typeof prisma.idempotencyRecord.create !== "function") {
      return next();
    }

    const scope = buildRouteScope(baseScope, req);
    const actorId = req.user.id;
    const requestHash = hashRequestBody(req.body);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + DEFAULT_TTL_MS);

    try {
      // Clear expired record with same key if present.
      await prisma.idempotencyRecord.deleteMany({
        where: { scope, actorId, key, expiresAt: { lte: now } },
      });

      // Attempt atomic claim with sentinel statusCode = 0 (in-flight).
      try {
        await prisma.idempotencyRecord.create({
          data: {
            scope,
            actorId,
            key,
            requestHash,
            statusCode: 0,
            responseBody: {},
            expiresAt,
          },
          select: { id: true },
        });
      } catch (err) {
        if (err?.code !== "P2002") throw err;

        // Slot already exists: either finished earlier or currently in flight.
        for (let attempt = 0; attempt < IN_FLIGHT_POLL_ATTEMPTS; attempt += 1) {
          const existing = await prisma.idempotencyRecord.findUnique({
            where: { scope_actorId_key: { scope, actorId, key } },
          });
          if (!existing) break; // Winner failed and released lock; reject cleanly so client retries.
          if (existing.requestHash !== requestHash) {
            return next(
              new ConflictError(
                "Idempotency-Key was already used with a different request payload",
                "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD"
              )
            );
          }
          if (existing.statusCode > 0) {
            res.setHeader("Idempotency-Replayed", "true");
            return res.status(existing.statusCode).json(existing.responseBody);
          }
          await sleep(IN_FLIGHT_POLL_MS);
        }

        return next(
          new ConflictError(
            "A request with this Idempotency-Key is still in progress. Please retry shortly.",
            "IDEMPOTENCY_REQUEST_IN_PROGRESS"
          )
        );
      }

      // Winner executes the route handler; persist response on 2xx or release claim on error.
      let finalized = false;
      const originalJson = res.json.bind(res);
      res.json = (payload) => {
        if (!finalized) {
          finalized = true;
          if (res.statusCode >= 200 && res.statusCode < 300) {
            prisma.idempotencyRecord
              .update({
                where: { scope_actorId_key: { scope, actorId, key } },
                data: { statusCode: res.statusCode, responseBody: payload, expiresAt: new Date(Date.now() + DEFAULT_TTL_MS) },
                select: { id: true },
              })
              .catch(() => {})
              .finally(() => originalJson(payload));
            return res;
          }
          prisma.idempotencyRecord
            .deleteMany({ where: { scope, actorId, key, statusCode: 0 } })
            .catch(() => {})
            .finally(() => originalJson(payload));
          return res;
        }
        return originalJson(payload);
      };

      res.on("close", () => {
        if (!finalized) {
          finalized = true;
          prisma.idempotencyRecord
            .deleteMany({ where: { scope, actorId, key, statusCode: 0 } })
            .catch(() => {});
        }
      });

      return next();
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = {
  idempotency,
  hashRequestBody,
  buildRouteScope,
};
