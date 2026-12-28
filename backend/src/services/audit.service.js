const prisma = require("../config/prisma");
const logger = require("../utils/logger");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");

// Audit metadata must NEVER store personal data or secrets.
const BLOCKED_METADATA_KEYS = new Set([
  "email",
  "phone",
  "address",
  "name",
  "fullname",
  "dob",
  "emergencycontact",
  "nationalid",
  "nationalidenc",
  "pan",
  "aadhaar",
  "bankaccount",
  "bankaccountenc",
  "bankifsc",
  "bankaccountholder",
  "password",
  "passwordhash",
  "token",
  "refreshtoken",
  "invitetoken",
  "resettoken",
  "challengetoken",
  "secret",
  "totpsecret",
  "recoverycode",
  "recoverycodes",
]);

function sanitizeAuditMetadata(value) {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAuditMetadata(item)).filter((v) => v !== undefined);
  }
  if (typeof value === "object" && !(value instanceof Date)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (BLOCKED_METADATA_KEYS.has(k.toLowerCase())) {
        continue;
      }
      const cleaned = sanitizeAuditMetadata(v);
      if (cleaned !== undefined) {
        out[k] = cleaned;
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return value;
}

async function recordAudit(
  { actorId = null, action, entityType, entityId = null, metadata = null, ipAddress = null },
  client = prisma
) {
  try {
    const safeMetadata = sanitizeAuditMetadata(metadata);
    await client.auditLog.create({
      data: {
        actorId,
        action,
        entityType,
        entityId,
        metadata: safeMetadata,
        ipAddress: ipAddress || null,
      },
    });
  } catch (err) {
    logger.warn("Failed to record audit log", {
      action,
      entityType,
      entityId,
      error: err.message,
    });
  }
}

async function listAuditLogs(query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 25 });
  const where = {};

  if (query.entityType) {
    where.entityType = String(query.entityType).trim();
  }
  if (query.entityId !== undefined && query.entityId !== "") {
    const entityId = Number(query.entityId);
    if (Number.isInteger(entityId) && entityId > 0) {
      where.entityId = entityId;
    }
  }
  if (query.actorId !== undefined && query.actorId !== "") {
    const actorId = Number(query.actorId);
    if (Number.isInteger(actorId) && actorId > 0) {
      where.actorId = actorId;
    }
  }
  if (query.action) {
    where.action = { contains: query.action, mode: "insensitive" };
  }
  if (query.search) {
    where.OR = [
      { action: { contains: query.search, mode: "insensitive" } },
      { entityType: { contains: query.search, mode: "insensitive" } },
      { actor: { name: { contains: query.search, mode: "insensitive" } } },
      { actor: { email: { contains: query.search, mode: "insensitive" } } },
    ];
  }

  const [items, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: {
        actor: {
          select: { id: true, name: true, email: true, role: true },
        },
      },
    }),
    prisma.auditLog.count({ where }),
  ]);

  return buildPaginatedResponse(items, total, page, limit);
}

module.exports = {
  recordAudit,
  listAuditLogs,
  sanitizeAuditMetadata,
};
