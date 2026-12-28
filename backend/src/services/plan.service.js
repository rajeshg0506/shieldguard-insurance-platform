const prisma = require("../config/prisma");
const { BadRequestError, NotFoundError } = require("../utils/errors");
const { toNumber } = require("../utils/money");
const { recordAudit } = require("./audit.service");
const { computePricingExact, getGstRateBpsForPlan, resolveGstConfigKey } = require("./pricing.service");

function serializePlan(plan) {
  return {
    ...plan,
    baseAnnualRate: toNumber(plan.baseAnnualRate),
    minCoverage: toNumber(plan.minCoverage),
    maxCoverage: toNumber(plan.maxCoverage),
    defaultDeductible: toNumber(plan.defaultDeductible),
  };
}

function calculateQuoteBreakdown(plan, input, gstInfo = null) {
  const effectiveGst = gstInfo || {
    key: resolveGstConfigKey(plan),
    gstRateBps: 0,
  };
  return computePricingExact(plan, input, effectiveGst);
}

async function listPlans(query = {}, user = null) {
  const where = {};
  const canSeeInactive = user?.role === "ADMIN" && query.includeInactive;
  if (!canSeeInactive) {
    where.isActive = true;
  }
  if (query.policyType) {
    where.policyType = { equals: query.policyType, mode: "insensitive" };
  }

  const plans = await prisma.policyPlan.findMany({
    where,
    orderBy: [{ policyType: "asc" }, { baseAnnualRate: "asc" }],
  });

  return plans.map(serializePlan);
}

async function createPlan(data, actor, context = {}) {
  const plan = await prisma.policyPlan.create({
    data: {
      code: data.code,
      name: data.name,
      policyType: data.policyType,
      description: data.description,
      baseAnnualRate: data.baseAnnualRate,
      minCoverage: data.minCoverage,
      maxCoverage: data.maxCoverage,
      defaultDeductible: data.defaultDeductible,
      durationMonths: data.durationMonths,
      features: data.features,
      isActive: data.isActive,
    },
  });

  await recordAudit({
    actorId: actor.id,
    action: "PLAN_CREATED",
    entityType: "PolicyPlan",
    entityId: plan.id,
    metadata: { code: plan.code, name: plan.name },
    ipAddress: context.ipAddress,
  });

  return serializePlan(plan);
}

async function updatePlan(id, data, actor, context = {}) {
  const existing = await prisma.policyPlan.findUnique({ where: { id } });
  if (!existing) {
    throw new NotFoundError("Policy plan not found");
  }

  const nextMin =
    data.minCoverage !== undefined ? data.minCoverage : toNumber(existing.minCoverage);
  const nextMax =
    data.maxCoverage !== undefined ? data.maxCoverage : toNumber(existing.maxCoverage);
  if (nextMax < nextMin) {
    throw new BadRequestError("Max coverage must be greater than or equal to min coverage");
  }

  const plan = await prisma.policyPlan.update({
    where: { id },
    data,
  });

  await recordAudit({
    actorId: actor.id,
    action: "PLAN_UPDATED",
    entityType: "PolicyPlan",
    entityId: plan.id,
    metadata: { fields: Object.keys(data) },
    ipAddress: context.ipAddress,
  });

  return serializePlan(plan);
}

async function calculateQuote(input) {
  const plan = await prisma.policyPlan.findUnique({ where: { id: input.planId } });
  if (!plan || !plan.isActive) {
    throw new NotFoundError("Policy plan not found or inactive");
  }
  const gstInfo = await getGstRateBpsForPlan(plan);
  return calculateQuoteBreakdown(plan, input, gstInfo);
}

module.exports = {
  serializePlan,
  calculateQuoteBreakdown,
  listPlans,
  createPlan,
  updatePlan,
  calculateQuote,
};
