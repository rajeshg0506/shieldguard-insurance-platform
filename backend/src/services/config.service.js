const prisma = require("../config/prisma");
const { BadRequestError, NotFoundError } = require("../utils/errors");
const { recordAudit } = require("./audit.service");

const DEFAULT_CONFIGS = {
  "claims.single_approval_limit_inr": "50000",
  "policy.grace_days_monthly": "15",
  "policy.grace_days_other": "30",
  "policy.freelook_days_life_health": "30",
  "agent.commission_rate_bps": "1000",
  "auth.lockout_threshold": "5",
  "auth.lockout_minutes": "15",
  "auth.access_token_ttl": "15m",
  "auth.refresh_session_days": "7",
  "gst.health_individual_bps": "0",
  "gst.life_individual_bps": "0",
  "gst.auto_bps": "1800",
  "gst.home_bps": "1800",
  "gst.travel_bps": "1800",
};

async function getConfigValue(key, client = prisma) {
  if (client?.systemConfig && typeof client.systemConfig.findUnique === "function") {
    const row = await client.systemConfig.findUnique({ where: { key } });
    if (row) return row.value;
  }
  return DEFAULT_CONFIGS[key] ?? null;
}

async function getConfigNumber(key, fallback, client = prisma) {
  const raw = await getConfigValue(key, client);
  if (raw === null || raw === undefined) return fallback;
  const num = Number(raw);
  return Number.isFinite(num) ? num : fallback;
}

async function listConfigs() {
  return prisma.systemConfig.findMany({
    orderBy: { key: "asc" },
    include: {
      updatedBy: { select: { id: true, name: true, email: true } },
    },
  });
}

async function updateConfig(actor, key, value, context = {}) {
  const existing = await prisma.systemConfig.findUnique({ where: { key } });
  if (!existing) {
    throw new NotFoundError(`Configuration key '${key}' not found`);
  }

  const strValue = String(value).trim();
  if (existing.valueType === "number") {
    const num = Number(strValue);
    if (!Number.isFinite(num) || num < 0) {
      throw new BadRequestError(`Configuration '${key}' must be a non-negative number`);
    }
    if (key.endsWith("_bps") && num > 10000) {
      throw new BadRequestError(`Basis-point rate '${key}' cannot exceed 10000 (100%)`);
    }
  } else if (existing.valueType === "boolean") {
    if (strValue !== "true" && strValue !== "false") {
      throw new BadRequestError(`Configuration '${key}' must be 'true' or 'false'`);
    }
  } else if (!strValue) {
    throw new BadRequestError(`Configuration '${key}' cannot be empty`);
  }

  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.systemConfig.update({
      where: { key },
      data: { value: strValue, updatedById: actor.id },
      include: { updatedBy: { select: { id: true, name: true, email: true } } },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "CONFIG_UPDATED",
        entityType: "SystemConfig",
        metadata: { key, previousValue: existing.value, nextValue: strValue },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return row;
  });

  return updated;
}

module.exports = {
  DEFAULT_CONFIGS,
  getConfigValue,
  getConfigNumber,
  listConfigs,
  updateConfig,
};
