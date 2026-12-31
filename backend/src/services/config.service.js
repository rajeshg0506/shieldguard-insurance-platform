const prisma = require("../config/prisma");
const { BadRequestError, NotFoundError } = require("../utils/errors");
const { recordAudit } = require("./audit.service");

const ALLOWED_TTL_RE = /^\d+[smhd]$/;

const CONFIG_RULES = Object.freeze({
  "claims.single_approval_limit_inr": { type: "number", integer: false, min: 1000, max: 10_000_000, default: "50000" },
  "policy.grace_days_monthly": { type: "number", integer: true, min: 1, max: 90, default: "15" },
  "policy.grace_days_other": { type: "number", integer: true, min: 1, max: 180, default: "30" },
  "policy.freelook_days_life_health": { type: "number", integer: true, min: 0, max: 90, default: "30" },
  "policy.freelook_start_basis": { type: "enum", values: ["ISSUE_DATE", "START_DATE"], default: "ISSUE_DATE" },
  "policy.ncb_step_percent": { type: "number", integer: true, min: 0, max: 50, default: "10" },
  "policy.ncb_max_percent": { type: "number", integer: true, min: 0, max: 50, default: "50" },
  "policy.renewal_window_days_before": { type: "number", integer: true, min: 1, max: 180, default: "60" },
  "policy.reminder_days_before_due": { type: "number", integer: true, min: 1, max: 30, default: "7" },
  "policy.revival_window_days": { type: "number", integer: true, min: 30, max: 1825, default: "180" },
  "quote.expiry_days": { type: "number", integer: true, min: 1, max: 90, default: "7" },
  "payment.order_ttl_minutes": { type: "number", integer: true, min: 5, max: 1440, default: "30" },
  "agent.commission_rate_bps": { type: "number", integer: true, min: 0, max: 5000, default: "1000" },
  "auth.lockout_threshold": { type: "number", integer: true, min: 3, max: 20, default: "5" },
  "auth.lockout_minutes": { type: "number", integer: true, min: 1, max: 1440, default: "15" },
  "auth.access_token_ttl": { type: "ttl", minSeconds: 60, maxSeconds: 3600, default: "15m" },
  "auth.refresh_session_days": { type: "number", integer: true, min: 1, max: 90, default: "7" },
  "auth.refresh_grace_seconds": { type: "number", integer: true, min: 0, max: 60, default: "10" },
  "auth.mfa_enroll_grace_days": { type: "number", integer: true, min: 1, max: 30, default: "7" },
  "gst.health_individual_bps": { type: "number", integer: true, min: 0, max: 2800, default: "0" },
  "gst.life_individual_bps": { type: "number", integer: true, min: 0, max: 2800, default: "0" },
  "gst.auto_bps": { type: "number", integer: true, min: 0, max: 2800, default: "1800" },
  "gst.home_bps": { type: "number", integer: true, min: 0, max: 2800, default: "1800" },
  "gst.travel_bps": { type: "number", integer: true, min: 0, max: 2800, default: "1800" },
  "grievance.sla_hours": { type: "number", integer: true, min: 1, max: 720, default: "336" },
  "privacy.retention_years": { type: "number", integer: true, min: 1, max: 30, default: "7" },
  "privacy.notice_version": { type: "string", minLength: 1, maxLength: 20, default: "1.0" },
  "document.soft_delete_retention_days": { type: "number", integer: true, min: 1, max: 3650, default: "90" },
  "document.erasure_retention_days": { type: "number", integer: true, min: 1, max: 365, default: "7" },
  "webhook.unknown_order_retry_minutes": { type: "number", integer: true, min: 1, max: 1440, default: "15" },
  "policy.cancellation_prorata_refund_enabled": { type: "boolean", default: "false" },
});

const DEFAULT_CONFIGS = Object.fromEntries(
  Object.entries(CONFIG_RULES).map(([k, rule]) => [k, rule.default])
);

function parseTtlSeconds(raw) {
  if (!ALLOWED_TTL_RE.test(raw)) return null;
  const num = Number(raw.slice(0, -1));
  const unit = raw.slice(-1);
  if (!Number.isInteger(num) || num <= 0) return null;
  const mult = unit === "s" ? 1 : unit === "m" ? 60 : unit === "h" ? 3600 : 86400;
  return num * mult;
}

function validateConfigValue(key, rawValue) {
  const rule = CONFIG_RULES[key];
  if (!rule) {
    throw new NotFoundError(`Configuration key '${key}' is not recognized`);
  }
  const strValue = String(rawValue ?? "").trim();
  if (!strValue) {
    throw new BadRequestError(`Configuration '${key}' cannot be empty`);
  }

  if (rule.type === "number") {
    const num = Number(strValue);
    if (!Number.isFinite(num)) {
      throw new BadRequestError(`Configuration '${key}' must be a valid number`);
    }
    if (rule.integer && !Number.isInteger(num)) {
      throw new BadRequestError(`Configuration '${key}' must be a whole integer`);
    }
    if (num < rule.min || num > rule.max) {
      throw new BadRequestError(
        `Configuration '${key}' must be between ${rule.min} and ${rule.max}`
      );
    }
    return strValue;
  }

  if (rule.type === "ttl") {
    const seconds = parseTtlSeconds(strValue);
    if (seconds === null || seconds < rule.minSeconds || seconds > rule.maxSeconds) {
      throw new BadRequestError(
        `Configuration '${key}' must be a duration between ${rule.minSeconds}s and ${rule.maxSeconds}s (e.g. 15m)`
      );
    }
    return strValue;
  }

  if (rule.type === "boolean") {
    if (strValue !== "true" && strValue !== "false") {
      throw new BadRequestError(`Configuration '${key}' must be 'true' or 'false'`);
    }
    return strValue;
  }

  if (rule.type === "enum") {
    if (!rule.values.includes(strValue)) {
      throw new BadRequestError(
        `Configuration '${key}' must be one of: ${rule.values.join(", ")}`
      );
    }
    return strValue;
  }

  if (rule.type === "string") {
    if (rule.minLength && strValue.length < rule.minLength) {
      throw new BadRequestError(`Configuration '${key}' must be at least ${rule.minLength} character(s)`);
    }
    if (rule.maxLength && strValue.length > rule.maxLength) {
      throw new BadRequestError(`Configuration '${key}' must be at most ${rule.maxLength} characters`);
    }
    return strValue;
  }

  return strValue;
}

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
  const rows = await prisma.systemConfig.findMany({
    orderBy: { key: "asc" },
    include: {
      updatedBy: { select: { id: true, name: true, email: true } },
    },
  });
  return rows.map((row) => ({
    ...row,
    constraints: CONFIG_RULES[row.key] || null,
  }));
}

async function updateConfig(actor, key, value, context = {}) {
  const strValue = validateConfigValue(key, value);
  const existing = await prisma.systemConfig.findUnique({ where: { key } });
  if (!existing) {
    throw new NotFoundError(`Configuration key '${key}' not found`);
  }

  await prisma.$transaction(async (tx) => {
    await tx.systemConfig.update({
      where: { key },
      data: { value: strValue, updatedById: actor.id },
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
  });

  const hydrated = await prisma.systemConfig.findUnique({
    where: { key },
    include: { updatedBy: { select: { id: true, name: true, email: true } } },
  });

  return {
    ...hydrated,
    constraints: CONFIG_RULES[key] || null,
  };
}

module.exports = {
  CONFIG_RULES,
  DEFAULT_CONFIGS,
  validateConfigValue,
  getConfigValue,
  getConfigNumber,
  listConfigs,
  updateConfig,
};
