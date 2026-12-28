const prisma = require("../config/prisma");
const { BadRequestError, ForbiddenError, NotFoundError } = require("../utils/errors");
const { assertCustomerAccess } = require("../utils/access");
const { generateReference } = require("../utils/generators");
const {
  divideMinorUnitsRoundHalfUp,
  formatMinorUnits,
  multiplyBpsRoundHalfUp,
  toMinorUnits,
  toNumber,
} = require("../utils/money");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { recordAudit } = require("./audit.service");
const { getConfigNumber } = require("./config.service");

// Server-defined add-on catalog (rates are basis points of scaled base annual premium).
// Clients only pass add-on codes — NEVER prices.
const ADD_ON_CATALOG = Object.freeze({
  CRITICAL_ILLNESS: { label: "Critical Illness Rider", rateBps: 1500, types: ["Health", "Life"] },
  ACCIDENTAL_RIDER: { label: "Accidental Disability Rider", rateBps: 800, types: ["Health", "Life", "Auto"] },
  MATERNITY_COVER: { label: "Maternity & Newborn Cover", rateBps: 1200, types: ["Health"] },
  ZERO_DEPRECIATION: { label: "Zero Depreciation Cover", rateBps: 1800, types: ["Auto"] },
  ROADSIDE_ASSIST: { label: "24x7 Roadside Assistance", rateBps: 400, types: ["Auto"] },
  CONTENTS_SHIELD: { label: "Home Contents Shield", rateBps: 1000, types: ["Home"] },
  FLIGHT_DELAY_PLUS: { label: "Flight Delay & Baggage Plus", rateBps: 900, types: ["Travel"] },
});

// Product -> SystemConfig GST key mapping. Never defaults globally to 18%!
// Individual Health & Life are 0% exempt since 22 Sep 2025 (editable by ADMIN in SystemConfig).
const POLICY_TYPE_GST_KEY = Object.freeze({
  health: "gst.health_individual_bps",
  life: "gst.life_individual_bps",
  auto: "gst.auto_bps",
  home: "gst.home_bps",
  travel: "gst.travel_bps",
});

function resolveGstConfigKey(plan) {
  if (plan?.gstConfigKey) return plan.gstConfigKey;
  const normalized = String(plan?.policyType || "").trim().toLowerCase();
  const key = POLICY_TYPE_GST_KEY[normalized];
  if (!key) {
    throw new BadRequestError(
      `No GST configuration key mapped for policy type '${plan?.policyType}'. Configure gstConfigKey on the plan.`
    );
  }
  return key;
}

async function getGstRateBpsForPlan(plan, client = prisma) {
  const key = resolveGstConfigKey(plan);
  const raw = await getConfigNumber(key, null, client);
  if (raw === null || raw === undefined || !Number.isFinite(raw) || raw < 0 || raw > 2800) {
    throw new BadRequestError(`Invalid or missing GST rate configuration for '${key}'`);
  }
  return { key, gstRateBps: Math.round(raw) };
}

function getAgeFactorBps(age) {
  if (age < 26) return 11500;
  if (age >= 60) return 15500;
  if (age >= 45) return 12500;
  return 10000;
}

function getCycleMultiplierBps(billingCycle) {
  if (billingCycle === "MONTHLY") return 10400;
  if (billingCycle === "QUARTERLY") return 10200;
  return 10000;
}

function computeInstallmentCount(billingCycle, durationMonths) {
  if (billingCycle === "MONTHLY") return durationMonths;
  if (billingCycle === "QUARTERLY") return Math.max(1, Math.ceil(durationMonths / 3));
  return Math.max(1, Math.ceil(durationMonths / 12));
}

function computePricingExact(plan, input, gstInfo) {
  const minCovUnits = toMinorUnits(plan.minCoverage);
  const maxCovUnits = toMinorUnits(plan.maxCoverage);
  const baseAnnualUnits = toMinorUnits(plan.baseAnnualRate);
  const defaultDedUnits = toMinorUnits(plan.defaultDeductible);

  const covUnits = toMinorUnits(input.coverageAmount);
  if (covUnits < minCovUnits || covUnits > maxCovUnits) {
    throw new BadRequestError(
      `Coverage amount for ${plan.name} must be between ${formatMinorUnits(minCovUnits)} and ${formatMinorUnits(maxCovUnits)}`
    );
  }

  const dedUnits =
    input.deductible !== undefined && input.deductible !== null
      ? toMinorUnits(input.deductible)
      : defaultDedUnits;
  if (dedUnits < 0n || dedUnits >= covUnits) {
    throw new BadRequestError("Deductible must be non-negative and less than coverage amount");
  }

  // Coverage scaling factor in bps: 6500 + 3500 * (cov / minCov), computed in integer BigInt.
  const denom = minCovUnits > 0n ? minCovUnits : 100n;
  const scaledRatioBps = divideMinorUnitsRoundHalfUp(covUnits * 3500n, denom);
  const coverageFactorBps = 6500n + scaledRatioBps;

  // Scaled base annual premium = baseAnnual * coverageFactorBps / 10000 * ageFactorBps / 10000.
  const ageFactorBps = getAgeFactorBps(input.age);
  const afterCoverageUnits = divideMinorUnitsRoundHalfUp(baseAnnualUnits * coverageFactorBps, 10000);
  const scaledBaseAnnualUnits = multiplyBpsRoundHalfUp(afterCoverageUnits, ageFactorBps);

  // Add-ons strictly from server catalog.
  const requestedCodes = Array.isArray(input.addOnCodes) ? [...new Set(input.addOnCodes)] : [];
  const addOnDetails = [];
  let addOnsAnnualUnits = 0n;
  for (const code of requestedCodes) {
    const def = ADD_ON_CATALOG[code];
    if (!def) {
      throw new BadRequestError(`Unknown add-on code '${code}'`);
    }
    if (!def.types.includes(plan.policyType)) {
      throw new BadRequestError(`Add-on '${code}' is not available for ${plan.policyType} plans`);
    }
    const feeUnits = multiplyBpsRoundHalfUp(scaledBaseAnnualUnits, def.rateBps);
    addOnsAnnualUnits += feeUnits;
    addOnDetails.push({ code, label: def.label, rateBps: def.rateBps, annualAmount: formatMinorUnits(feeUnits) });
  }

  // Deductible discount (capped at 2000 bps = 20%).
  const deductibleRatioBps = covUnits > 0n ? divideMinorUnitsRoundHalfUp(dedUnits * 10000n, covUnits) : 0n;
  const cappedRatioBps = deductibleRatioBps > 2000n ? 2000n : deductibleRatioBps;
  const discountRateBps = (cappedRatioBps * 12n) / 10n > 2000n ? 2000n : (cappedRatioBps * 12n) / 10n;
  const grossAnnualBeforeDiscount = scaledBaseAnnualUnits + addOnsAnnualUnits;
  const deductibleDiscountUnits = divideMinorUnitsRoundHalfUp(grossAnnualBeforeDiscount * discountRateBps, 10000);

  // Optional NCB discount (server-validated, max 5000 bps = 50% — 4C will auto-derive from claim-free renewals).
  const ncbBps = Math.max(0, Math.min(5000, Math.round(Number(input.noClaimBonusBps || 0))));
  const afterDedDiscount = grossAnnualBeforeDiscount - deductibleDiscountUnits;
  const ncbDiscountUnits = multiplyBpsRoundHalfUp(afterDedDiscount, ncbBps);

  // Payment-frequency admin multiplier.
  const cycleMultiplierBps = getCycleMultiplierBps(input.billingCycle);
  const netAnnualBeforeCycle = afterDedDiscount - ncbDiscountUnits;
  const taxableAnnualUnits = multiplyBpsRoundHalfUp(netAnnualBeforeCycle, cycleMultiplierBps);

  // GST calculated in exact BigInt minor units using configured per-product GST bps.
  const gstRateBps = gstInfo.gstRateBps;
  const gstAnnualUnits = multiplyBpsRoundHalfUp(taxableAnnualUnits, gstRateBps);
  const annualTotalUnits = taxableAnnualUnits + gstAnnualUnits;

  // Prorate over durationMonths.
  const durationMonths = input.durationMonths || 12;
  const termBaseUnits = divideMinorUnitsRoundHalfUp(scaledBaseAnnualUnits * BigInt(durationMonths), 12);
  const termAddOnsUnits = divideMinorUnitsRoundHalfUp(addOnsAnnualUnits * BigInt(durationMonths), 12);
  const termDiscountUnits = divideMinorUnitsRoundHalfUp(deductibleDiscountUnits * BigInt(durationMonths), 12);
  const termNcbUnits = divideMinorUnitsRoundHalfUp(ncbDiscountUnits * BigInt(durationMonths), 12);
  const termTaxableUnits = divideMinorUnitsRoundHalfUp(taxableAnnualUnits * BigInt(durationMonths), 12);
  const termGstUnits = multiplyBpsRoundHalfUp(termTaxableUnits, gstRateBps);
  const totalTermUnits = termTaxableUnits + termGstUnits;

  const installments = computeInstallmentCount(input.billingCycle, durationMonths);
  const perInstallmentUnits = divideMinorUnitsRoundHalfUp(totalTermUnits, installments);

  return {
    plan: {
      id: plan.id,
      code: plan.code,
      name: plan.name,
      policyType: plan.policyType,
      description: plan.description,
      baseAnnualRate: toNumber(plan.baseAnnualRate),
      minCoverage: toNumber(plan.minCoverage),
      maxCoverage: toNumber(plan.maxCoverage),
      defaultDeductible: toNumber(plan.defaultDeductible),
      durationMonths: plan.durationMonths,
      features: plan.features,
      isActive: plan.isActive,
    },
    currency: "INR",
    inputs: {
      coverageAmount: toNumber(formatMinorUnits(covUnits)),
      deductible: toNumber(formatMinorUnits(dedUnits)),
      age: input.age,
      billingCycle: input.billingCycle,
      durationMonths,
      addOnCodes: requestedCodes,
      noClaimBonusBps: ncbBps,
    },
    factors: {
      coverageFactor: Number(coverageFactorBps) / 10000,
      ageFactor: ageFactorBps / 10000,
      deductibleDiscountRate: Number(discountRateBps) / 10000,
      noClaimBonusRate: ncbBps / 10000,
      cycleMultiplier: cycleMultiplierBps / 10000,
    },
    gst: {
      configKey: gstInfo.key,
      rateBps: gstRateBps,
      ratePercent: gstRateBps / 100,
      exempt: gstRateBps === 0,
    },
    addOns: addOnDetails,
    // Term totals (all exact decimal strings converted cleanly to JS numbers for JSON display)
    basePremium: toNumber(formatMinorUnits(termBaseUnits)),
    addOnsTotal: toNumber(formatMinorUnits(termAddOnsUnits)),
    discountTotal: toNumber(formatMinorUnits(termDiscountUnits)),
    ncbDiscount: toNumber(formatMinorUnits(termNcbUnits)),
    taxableAmount: toNumber(formatMinorUnits(termTaxableUnits)),
    gstAmount: toNumber(formatMinorUnits(termGstUnits)),
    annualPremium: toNumber(formatMinorUnits(annualTotalUnits)),
    totalTermPremium: toNumber(formatMinorUnits(totalTermUnits)),
    installments,
    perInstallmentAmount: toNumber(formatMinorUnits(perInstallmentUnits)),
    // Exact string mirror for immutable DB storage
    exact: {
      basePremium: formatMinorUnits(termBaseUnits),
      addOnsTotal: formatMinorUnits(termAddOnsUnits),
      discountTotal: formatMinorUnits(termDiscountUnits),
      ncbDiscount: formatMinorUnits(termNcbUnits),
      taxableAmount: formatMinorUnits(termTaxableUnits),
      gstAmount: formatMinorUnits(termGstUnits),
      annualPremium: formatMinorUnits(annualTotalUnits),
      totalTermPremium: formatMinorUnits(totalTermUnits),
      perInstallmentAmount: formatMinorUnits(perInstallmentUnits),
    },
  };
}

function serializeQuote(quote) {
  if (!quote) return quote;
  return {
    ...quote,
    coverageAmount: toNumber(quote.coverageAmount),
    deductible: toNumber(quote.deductible),
    basePremium: toNumber(quote.basePremium),
    addOnsTotal: toNumber(quote.addOnsTotal),
    discountTotal: toNumber(quote.discountTotal),
    ncbDiscount: toNumber(quote.ncbDiscount),
    taxableAmount: toNumber(quote.taxableAmount),
    gstAmount: toNumber(quote.gstAmount),
    annualPremium: toNumber(quote.annualPremium),
    totalTermPremium: toNumber(quote.totalTermPremium),
    perInstallmentAmount: toNumber(quote.perInstallmentAmount),
    isExpired: quote.status === "ACTIVE" && new Date(quote.expiresAt) <= new Date(),
  };
}

const QUOTE_INCLUDE = {
  plan: { select: { id: true, code: true, name: true, policyType: true } },
  customer: { include: { user: { select: { id: true, name: true, email: true } } } },
};

async function listAddOns(policyType) {
  return Object.entries(ADD_ON_CATALOG)
    .filter(([, def]) => !policyType || def.types.includes(policyType))
    .map(([code, def]) => ({ code, label: def.label, rateBps: def.rateBps, types: def.types }));
}

async function calculateAndSaveQuote(actor, input, context = {}) {
  const plan = await prisma.policyPlan.findUnique({ where: { id: input.planId } });
  if (!plan || !plan.isActive) {
    throw new NotFoundError("Policy plan not found or inactive");
  }

  let customerId = null;
  if (actor.role === "CUSTOMER") {
    customerId = actor.customerId || null;
  } else if (input.customerId) {
    const customer = await prisma.customer.findUnique({
      where: { id: input.customerId },
      select: { id: true, userId: true, agentId: true },
    });
    if (!customer) throw new NotFoundError("Customer not found");
    assertCustomerAccess(actor, customer);
    customerId = customer.id;
  }

  const gstInfo = await getGstRateBpsForPlan(plan);
  const pricing = computePricingExact(plan, input, gstInfo);
  const expiryDays = await getConfigNumber("quote.expiry_days", 7);
  const expiresAt = new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000);

  const quoteId = await prisma.$transaction(async (tx) => {
    const created = await tx.quote.create({
      data: {
        quoteNumber: generateReference("QTE"),
        customerId,
        planId: plan.id,
        createdById: actor.id,
        policyType: plan.policyType,
        coverageAmount: formatMinorUnits(toMinorUnits(input.coverageAmount)),
        deductible: formatMinorUnits(toMinorUnits(pricing.inputs.deductible)),
        insuredAge: input.age,
        billingCycle: input.billingCycle,
        durationMonths: input.durationMonths,
        addOns: pricing.addOns,
        noClaimBonusBps: pricing.inputs.noClaimBonusBps,
        gstRateBps: pricing.gst.rateBps,
        basePremium: pricing.exact.basePremium,
        addOnsTotal: pricing.exact.addOnsTotal,
        discountTotal: pricing.exact.discountTotal,
        ncbDiscount: pricing.exact.ncbDiscount,
        taxableAmount: pricing.exact.taxableAmount,
        gstAmount: pricing.exact.gstAmount,
        annualPremium: pricing.exact.annualPremium,
        totalTermPremium: pricing.exact.totalTermPremium,
        installments: pricing.installments,
        perInstallmentAmount: pricing.exact.perInstallmentAmount,
        breakdown: {
          currency: "INR",
          factors: pricing.factors,
          gst: pricing.gst,
          addOns: pricing.addOns,
          amounts: pricing.exact,
        },
        status: "ACTIVE",
        expiresAt,
      },
      select: { id: true, quoteNumber: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "QUOTE_CREATED",
        entityType: "Quote",
        entityId: created.id,
        metadata: {
          quoteNumber: created.quoteNumber,
          planCode: plan.code,
          gstRateBps: pricing.gst.rateBps,
          totalTermPremium: pricing.exact.totalTermPremium,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return created.id;
  });

  const hydrated = await prisma.quote.findUnique({ where: { id: quoteId }, include: QUOTE_INCLUDE });
  return serializeQuote(hydrated);
}

async function listQuotes(user, query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = {};
  if (user.role === "CUSTOMER") {
    where.OR = [{ customer: { userId: user.id } }, { createdById: user.id }];
  } else if (user.role === "AGENT") {
    where.customer = { agentId: user.id };
  }
  if (query.status) where.status = query.status;

  const [rows, total] = await Promise.all([
    prisma.quote.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: QUOTE_INCLUDE,
    }),
    prisma.quote.count({ where }),
  ]);

  return buildPaginatedResponse(rows.map(serializeQuote), total, page, limit);
}

async function getQuoteById(user, id) {
  const quote = await prisma.quote.findUnique({ where: { id }, include: QUOTE_INCLUDE });
  if (!quote) throw new NotFoundError("Quote not found");
  if (user.role === "CUSTOMER") {
    if (quote.customer?.userId !== user.id && quote.createdById !== user.id) {
      throw new ForbiddenError("You do not have access to this quote");
    }
  } else if (user.role === "AGENT") {
    if (!quote.customer || quote.customer.agentId !== user.id) {
      throw new ForbiddenError("You can only view quotes for your assigned customers");
    }
  }
  return serializeQuote(quote);
}

module.exports = {
  ADD_ON_CATALOG,
  POLICY_TYPE_GST_KEY,
  resolveGstConfigKey,
  getGstRateBpsForPlan,
  computePricingExact,
  computeInstallmentCount,
  listAddOns,
  calculateAndSaveQuote,
  listQuotes,
  getQuoteById,
  serializeQuote,
};
