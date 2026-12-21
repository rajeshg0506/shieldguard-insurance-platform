const prisma = require("../config/prisma");
const { BadRequestError, NotFoundError } = require("../utils/errors");
const { roundMoney, toNumber } = require("../utils/money");
const { recordAudit } = require("./audit.service");

function serializePlan(plan) {
  return {
    ...plan,
    baseAnnualRate: toNumber(plan.baseAnnualRate),
    minCoverage: toNumber(plan.minCoverage),
    maxCoverage: toNumber(plan.maxCoverage),
    defaultDeductible: toNumber(plan.defaultDeductible),
  };
}

function calculateQuoteBreakdown(plan, input) {
  const minCoverage = toNumber(plan.minCoverage);
  const maxCoverage = toNumber(plan.maxCoverage);
  const baseAnnualRate = toNumber(plan.baseAnnualRate);
  const defaultDeductible = toNumber(plan.defaultDeductible);

  if (input.coverageAmount < minCoverage || input.coverageAmount > maxCoverage) {
    throw new BadRequestError(
      `Coverage amount for ${plan.name} must be between ${minCoverage} and ${maxCoverage}`
    );
  }

  const deductible =
    input.deductible !== undefined ? input.deductible : defaultDeductible;
  if (deductible >= input.coverageAmount) {
    throw new BadRequestError("Deductible must be less than coverage amount");
  }

  // Coverage scaling relative to the plan's baseline minimum coverage.
  const coverageRatio = input.coverageAmount / Math.max(minCoverage, 1);
  const coverageFactor = 0.65 + 0.35 * coverageRatio;

  // Transparent age risk factor.
  let ageFactor = 1.0;
  if (input.age < 26) ageFactor = 1.15;
  else if (input.age >= 45 && input.age < 60) ageFactor = 1.25;
  else if (input.age >= 60) ageFactor = 1.55;

  // Higher deductibles earn a modest discount (capped at 20%).
  const deductibleRatio = Math.min(deductible / input.coverageAmount, 0.2);
  const deductibleDiscount = 1 - Math.min(deductibleRatio * 1.2, 0.2);

  // Payment-frequency administrative adjustment.
  const cycleMultiplier =
    input.billingCycle === "MONTHLY" ? 1.04 : input.billingCycle === "QUARTERLY" ? 1.02 : 1.0;

  const annualPremium = roundMoney(
    baseAnnualRate * coverageFactor * ageFactor * deductibleDiscount * cycleMultiplier
  );

  const totalTermPremium = roundMoney(annualPremium * (input.durationMonths / 12));
  const installments =
    input.billingCycle === "MONTHLY"
      ? input.durationMonths
      : input.billingCycle === "QUARTERLY"
        ? Math.max(1, Math.ceil(input.durationMonths / 3))
        : Math.max(1, Math.ceil(input.durationMonths / 12));
  const perInstallmentAmount = roundMoney(totalTermPremium / installments);

  return {
    plan: serializePlan(plan),
    inputs: {
      coverageAmount: roundMoney(input.coverageAmount),
      deductible: roundMoney(deductible),
      age: input.age,
      billingCycle: input.billingCycle,
      durationMonths: input.durationMonths,
    },
    factors: {
      coverageFactor: roundMoney(coverageFactor),
      ageFactor: roundMoney(ageFactor),
      deductibleDiscount: roundMoney(deductibleDiscount),
      cycleMultiplier,
    },
    annualPremium,
    totalTermPremium,
    installments,
    perInstallmentAmount,
  };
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
  return calculateQuoteBreakdown(plan, input);
}

module.exports = {
  serializePlan,
  calculateQuoteBreakdown,
  listPlans,
  createPlan,
  updatePlan,
  calculateQuote,
};
