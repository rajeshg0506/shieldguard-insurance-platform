const prisma = require("../config/prisma");
const { BadRequestError, ConflictError, ForbiddenError, NotFoundError } = require("../utils/errors");
const { assertCustomerAccess, canTransitionPolicy } = require("../utils/access");
const { assertNotSelfApproval, hasPermission } = require("../auth/permissions");
const { generatePolicyNumber, generateReference } = require("../utils/generators");
const { formatMinorUnits, toMinorUnits, toNumber } = require("../utils/money");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { lockPolicyRow, lockProposalRow } = require("../utils/lock");
const { recordAudit } = require("./audit.service");
const { createNotification } = require("./notification.service");
const { getConfigNumber, getConfigValue } = require("./config.service");
const { generatePremiumSchedulesForPolicy } = require("./schedule.service");
const { computePricingExact, getGstRateBpsForPlan } = require("./pricing.service");
const { divideMinorUnitsRoundHalfUp, multiplyBpsRoundHalfUp } = require("../utils/money");

const DAY_MS = 24 * 60 * 60 * 1000;

const POLICY_INCLUDE = {
  customer: {
    include: { user: { select: { id: true, name: true, email: true } } },
  },
  plan: { select: { id: true, code: true, name: true, policyType: true } },
  proposal: {
    select: {
      id: true,
      proposalNumber: true,
      createdById: true,
      reviewedById: true,
      reviewedAt: true,
    },
  },
  createdBy: { select: { id: true, name: true, role: true } },
  approvedBy: { select: { id: true, name: true, role: true } },
};

function serializePolicy(policy) {
  if (!policy) return policy;
  const isPastTerm = policy.endDate ? new Date(policy.endDate) < new Date() : false;
  return {
    ...policy,
    isPastTerm,
    premiumAmount: toNumber(policy.premiumAmount),
    netPremium:
      policy.netPremium !== null && policy.netPremium !== undefined
        ? toNumber(policy.netPremium)
        : null,
    gstAmount: toNumber(policy.gstAmount || 0),
    coverageAmount: toNumber(policy.coverageAmount),
    deductible: toNumber(policy.deductible),
    plan: policy.plan
      ? {
          id: policy.plan.id,
          code: policy.plan.code,
          name: policy.plan.name,
          policyType: policy.plan.policyType,
        }
      : null,
  };
}

function addMonths(date, months) {
  const d = new Date(date);
  const originalDay = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(originalDay, lastDay));
  return d;
}

async function syncExpiredPolicies() {
  const now = new Date();
  await prisma.policy.updateMany({
    where: {
      status: "ACTIVE",
      endDate: { lt: now },
    },
    data: { status: "EXPIRED" },
  });
}

function buildPolicyWhere(user, query = {}) {
  const where = {};

  if (user.role === "CUSTOMER") {
    where.customer = { userId: user.id };
  } else if (user.role === "AGENT") {
    where.customer = { agentId: user.id };
  }

  if (query.customerId) {
    where.customerId = Number(query.customerId);
  }
  if (query.status) {
    where.status = query.status;
  }
  if (query.policyType) {
    where.policyType = { equals: query.policyType, mode: "insensitive" };
  }
  if (query.expiringDays) {
    const now = new Date();
    const cutoff = new Date(now.getTime() + Number(query.expiringDays) * 24 * 60 * 60 * 1000);
    where.status = "ACTIVE";
    where.endDate = { gte: now, lte: cutoff };
  }
  if (query.search) {
    where.OR = [
      { policyNumber: { contains: query.search, mode: "insensitive" } },
      { policyType: { contains: query.search, mode: "insensitive" } },
      { customer: { user: { name: { contains: query.search, mode: "insensitive" } } } },
      { customer: { user: { email: { contains: query.search, mode: "insensitive" } } } },
    ];
  }

  return where;
}

async function listPolicies(user, query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = buildPolicyWhere(user, query);

  const [rows, total] = await Promise.all([
    prisma.policy.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: {
        customer: {
          include: {
            user: { select: { id: true, name: true, email: true } },
          },
        },
        plan: { select: { id: true, code: true, name: true, policyType: true } },
        _count: { select: { claims: true, premiumPayments: true, documents: true } },
      },
    }),
    prisma.policy.count({ where }),
  ]);

  return buildPaginatedResponse(rows.map(serializePolicy), total, page, limit);
}

async function getExpiringPolicies(user, days = 30) {
  const now = new Date();
  const cutoff = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

  const where = buildPolicyWhere(user, { expiringDays: days });
  where.endDate = { gte: now, lte: cutoff };

  const rows = await prisma.policy.findMany({
    where,
    orderBy: { endDate: "asc" },
    include: {
      customer: {
        include: { user: { select: { id: true, name: true, email: true } } },
      },
      plan: { select: { id: true, code: true, name: true, policyType: true } },
    },
  });

  return rows.map((p) => {
    const daysRemaining = Math.max(
      0,
      Math.ceil((new Date(p.endDate).getTime() - now.getTime()) / (24 * 60 * 60 * 1000))
    );
    return {
      ...serializePolicy(p),
      daysRemaining,
    };
  });
}

async function getPolicyById(user, id) {
  const policy = await prisma.policy.findUnique({
    where: { id },
    include: {
      customer: {
        include: {
          user: { select: { id: true, name: true, email: true } },
        },
      },
      plan: { select: { id: true, code: true, name: true, policyType: true } },
      renewedFrom: { select: { id: true, policyNumber: true } },
      renewals: { select: { id: true, policyNumber: true, status: true, startDate: true, endDate: true } },
      proposal: { select: { id: true, proposalNumber: true, reviewedById: true, reviewedAt: true } },
      nominees: { orderBy: { id: "asc" } },
      premiumSchedules: { orderBy: { installmentNo: "asc" } },
      claims: { orderBy: { submissionDate: "desc" } },
      premiumPayments: { orderBy: { paymentDate: "desc" } },
      documents: { orderBy: { uploadedAt: "desc" } },
    },
  });

  if (!policy) {
    throw new NotFoundError("Policy not found");
  }

  assertCustomerAccess(user, policy.customer);

  const serialized = serializePolicy(policy);
  serialized.claims = policy.claims.map((c) => ({
    ...c,
    claimAmount: toNumber(c.claimAmount),
    approvedAmount: c.approvedAmount !== null ? toNumber(c.approvedAmount) : null,
  }));
  serialized.premiumPayments = policy.premiumPayments.map((pay) => ({
    ...pay,
    amount: toNumber(pay.amount),
  }));
  serialized.premiumSchedules = (policy.premiumSchedules || []).map((s) => ({
    ...s,
    amount: toNumber(s.amount),
    gstAmount: toNumber(s.gstAmount || 0),
  }));
  serialized.documents = policy.documents
    .filter((doc) => !doc.deletedAt)
    .map(({ filePath, storedName, deletedById, ...doc }) => doc);

  return serialized;
}

async function createPolicy(actor, data, context = {}) {
  if (!hasPermission(actor.role, "policy:create")) {
    throw new ForbiddenError("You do not have permission to issue policies");
  }

  const now = new Date();
  const policyId = await prisma.$transaction(async (tx) => {
    await lockProposalRow(tx, data.proposalId);

    const proposal = await tx.proposal.findUnique({
      where: { id: data.proposalId },
      select: {
        id: true,
        proposalNumber: true,
        customerId: true,
        planId: true,
        policyType: true,
        requestedCoverage: true,
        estimatedPremium: true,
        netPremium: true,
        gstRateBps: true,
        gstAmount: true,
        pricingBreakdown: true,
        billingCycle: true,
        status: true,
        createdById: true,
        reviewedById: true,
        reviewedAt: true,
        quoteId: true,
      },
    });
    if (!proposal) throw new NotFoundError("Approved proposal not found");
    if (proposal.status !== "APPROVED") {
      throw new BadRequestError(
        `Policy can only be issued from an APPROVED proposal (current status: ${proposal.status})`,
        null,
        "PROPOSAL_NOT_APPROVED"
      );
    }

    // Two-person separation: neither the creator nor the approving UNDERWRITER may issue the policy.
    assertNotSelfApproval(actor.id, proposal.createdById, "a policy from a proposal you created");
    assertNotSelfApproval(actor.id, proposal.reviewedById, "a policy from a proposal you approved");

    const alreadyIssued = await tx.policy.findUnique({
      where: { proposalId: proposal.id },
      select: { id: true, policyNumber: true },
    });
    if (alreadyIssued) {
      throw new ConflictError(
        `Policy ${alreadyIssued.policyNumber} has already been issued from this proposal`,
        "POLICY_ALREADY_ISSUED"
      );
    }

    const kyc = await tx.kycRecord.findUnique({
      where: { customerId: proposal.customerId },
      select: { status: true },
    });
    if (!kyc || kyc.status !== "VERIFIED") {
      throw new BadRequestError(
        "Customer KYC must be VERIFIED before issuing a policy",
        null,
        "KYC_REQUIRED"
      );
    }

    const customer = await tx.customer.findUnique({
      where: { id: proposal.customerId },
      select: { id: true, userId: true },
    });

    let durationMonths = data.durationMonths || 12;
    let deductibleStr = "0.00";
    if (proposal.quoteId) {
      const quote = await tx.quote.findUnique({
        where: { id: proposal.quoteId },
        select: { durationMonths: true, deductible: true },
      });
      if (quote) {
        durationMonths = quote.durationMonths || durationMonths;
        deductibleStr = formatMinorUnits(toMinorUnits(quote.deductible));
      }
    } else if (proposal.planId) {
      const plan = await tx.policyPlan.findUnique({
        where: { id: proposal.planId },
        select: { durationMonths: true, defaultDeductible: true },
      });
      if (plan) {
        durationMonths = plan.durationMonths || durationMonths;
        deductibleStr = formatMinorUnits(toMinorUnits(plan.defaultDeductible));
      }
    }

    const startDate = data.startDate ? new Date(data.startDate) : now;
    const endDate = addMonths(startDate, durationMonths);

    // Policy is NEVER ACTIVE before both underwriting approval and verified payment (4B).
    const created = await tx.policy.create({
      data: {
        customerId: proposal.customerId,
        planId: proposal.planId || null,
        proposalId: proposal.id,
        policyNumber: generatePolicyNumber(),
        policyType: proposal.policyType,
        premiumAmount: formatMinorUnits(toMinorUnits(proposal.estimatedPremium)),
        netPremium:
          proposal.netPremium !== null && proposal.netPremium !== undefined
            ? formatMinorUnits(toMinorUnits(proposal.netPremium))
            : null,
        gstRateBps: proposal.gstRateBps || 0,
        gstAmount: formatMinorUnits(toMinorUnits(proposal.gstAmount || 0)),
        pricingBreakdown: proposal.pricingBreakdown || null,
        coverageAmount: formatMinorUnits(toMinorUnits(proposal.requestedCoverage)),
        deductible: deductibleStr,
        billingCycle: proposal.billingCycle,
        startDate,
        endDate,
        status: "PENDING_PAYMENT",
        notes: data.notes || `Issued from approved proposal ${proposal.proposalNumber}`,
        createdById: actor.id,
        approvedById: proposal.reviewedById,
        approvedAt: proposal.reviewedAt || now,
        issuedAt: now,
      },
      select: {
        id: true,
        policyNumber: true,
        policyType: true,
        customerId: true,
        billingCycle: true,
        premiumAmount: true,
        gstAmount: true,
        endDate: true,
      },
    });

    const proposalNominees = await tx.proposalNominee.findMany({
      where: { proposalId: proposal.id },
      orderBy: { id: "asc" },
    });
    if (proposalNominees.length > 0) {
      await tx.policyNominee.createMany({
        data: proposalNominees.map((n) => ({
          policyId: created.id,
          name: n.name,
          relationship: n.relationship,
          dob: n.dob,
          sharePercent: n.sharePercent,
          guardianName: n.guardianName,
          phone: n.phone,
        })),
      });
    }

    await generatePremiumSchedulesForPolicy(tx, created, startDate);

    await recordAudit(
      {
        actorId: actor.id,
        action: "POLICY_CREATED",
        entityType: "Policy",
        entityId: created.id,
        metadata: {
          policyNumber: created.policyNumber,
          proposalId: proposal.id,
          proposalNumber: proposal.proposalNumber,
          proposalReviewedById: proposal.reviewedById,
          status: "PENDING_PAYMENT",
          gstRateBps: proposal.gstRateBps || 0,
          premiumAmount: formatMinorUnits(toMinorUnits(created.premiumAmount)),
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    if (customer?.userId) {
      await createNotification(
        {
          userId: customer.userId,
          type: "POLICY_CREATED",
          title: "Policy Issued (Pending Payment)",
          message: `Your ${created.policyType} policy (${created.policyNumber}) has been issued and awaits verified payment before activation.`,
          entityType: "Policy",
          entityId: created.id,
        },
        tx
      );
    }

    return created.id;
  });

  const policy = await prisma.policy.findUnique({
    where: { id: policyId },
    include: POLICY_INCLUDE,
  });

  return serializePolicy(policy);
}

async function getPolicySchedule(user, policyId) {
  const policy = await prisma.policy.findUnique({
    where: { id: policyId },
    include: {
      customer: { select: { userId: true, agentId: true } },
      premiumSchedules: { orderBy: { installmentNo: "asc" } },
    },
  });
  if (!policy) throw new NotFoundError("Policy not found");
  assertCustomerAccess(user, policy.customer);

  return (policy.premiumSchedules || []).map((s) => ({
    ...s,
    amount: toNumber(s.amount),
    gstAmount: toNumber(s.gstAmount || 0),
  }));
}

async function getPolicyNominees(user, policyId) {
  const policy = await prisma.policy.findUnique({
    where: { id: policyId },
    include: {
      customer: { select: { userId: true, agentId: true } },
      nominees: { orderBy: { id: "asc" } },
    },
  });
  if (!policy) throw new NotFoundError("Policy not found");
  assertCustomerAccess(user, policy.customer);
  return policy.nominees || [];
}

async function replacePolicyNominees(actor, policyId, nominees, context = {}) {
  const policy = await prisma.policy.findUnique({
    where: { id: policyId },
    include: { customer: { select: { userId: true, agentId: true } } },
  });
  if (!policy) throw new NotFoundError("Policy not found");
  assertCustomerAccess(actor, policy.customer);

  if (policy.status === "CANCELLED" || policy.status === "EXPIRED") {
    throw new BadRequestError(`Cannot modify nominees on a ${policy.status} policy`);
  }

  await prisma.$transaction(async (tx) => {
    await lockPolicyRow(tx, policyId);
    await tx.policyNominee.deleteMany({ where: { policyId } });
    await tx.policyNominee.createMany({
      data: nominees.map((n) => ({
        policyId,
        name: n.name,
        relationship: n.relationship,
        dob: n.dob,
        sharePercent: n.sharePercent,
        guardianName: n.guardianName || null,
        phone: n.phone || null,
      })),
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "POLICY_NOMINEES_UPDATED",
        entityType: "Policy",
        entityId: policyId,
        metadata: { count: nominees.length },
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  return prisma.policyNominee.findMany({ where: { policyId }, orderBy: { id: "asc" } });
}

async function revivePolicy(actor, id, data, context = {}) {
  if (!hasPermission(actor.role, "policy:revive")) {
    throw new ForbiddenError("Only UNDERWRITER can revive lapsed policies");
  }

  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await lockPolicyRow(tx, id);
    const existing = await tx.policy.findUnique({
      where: { id },
      select: { id: true, policyNumber: true, status: true, lapsedAt: true, billingCycle: true, customerId: true },
    });
    if (!existing) throw new NotFoundError("Policy not found");
    if (!canTransitionPolicy(existing.status, "PENDING_PAYMENT") || existing.status !== "LAPSED") {
      throw new BadRequestError(`Only LAPSED policies can be revived (current status: ${existing.status})`);
    }

    const revivalWindowDays = await getConfigNumber("policy.revival_window_days", 180, tx);
    if (existing.lapsedAt) {
      const elapsedDays = Math.floor((now.getTime() - new Date(existing.lapsedAt).getTime()) / DAY_MS);
      if (elapsedDays > revivalWindowDays) {
        throw new BadRequestError(
          `Policy revival window (${revivalWindowDays} days) has expired (${elapsedDays} days elapsed)`
        );
      }
    }

    const graceDays = await getConfigNumber(
      existing.billingCycle === "MONTHLY" ? "policy.grace_days_monthly" : "policy.grace_days_other",
      existing.billingCycle === "MONTHLY" ? 15 : 30,
      tx
    );

    await tx.policy.update({
      where: { id },
      data: {
        status: "PENDING_PAYMENT",
        revivedAt: now,
        revivalNotes: data.notes,
      },
      select: { id: true },
    });

    await tx.premiumSchedule.updateMany({
      where: { policyId: id, status: "LAPSED" },
      data: {
        status: "DUE",
        dueDate: now,
        graceUntil: new Date(now.getTime() + graceDays * DAY_MS),
        revivedAt: now,
      },
    });

    const customer = await tx.customer.findUnique({
      where: { id: existing.customerId },
      select: { userId: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "POLICY_REVIVED",
        entityType: "Policy",
        entityId: id,
        metadata: { policyNumber: existing.policyNumber, notes: data.notes },
        ipAddress: context.ipAddress,
      },
      tx
    );

    if (customer?.userId) {
      await createNotification(
        {
          userId: customer.userId,
          type: "POLICY_REVIVED",
          title: "Policy Revival Initiated",
          message: `Policy ${existing.policyNumber} has moved to PENDING_PAYMENT. Complete payment within ${graceDays} days to reactivate.`,
          entityType: "Policy",
          entityId: id,
        },
        tx
      );
    }
  });

  const hydrated = await prisma.policy.findUnique({ where: { id }, include: POLICY_INCLUDE });
  return serializePolicy(hydrated);
}

async function updatePolicy(actor, id, data, context = {}) {
  if (!hasPermission(actor.role, "policy:update")) {
    throw new ForbiddenError("You do not have permission to update policies");
  }

  const existing = await prisma.policy.findUnique({
    where: { id },
    include: { customer: true },
  });
  if (!existing) {
    throw new NotFoundError("Policy not found");
  }
  assertCustomerAccess(actor, existing.customer);

  if (existing.status !== "ACTIVE") {
    throw new BadRequestError(
      `Only ACTIVE policies can be updated (current status: ${existing.status})`
    );
  }

  // Only non-financial metadata (`notes`) may be edited via PATCH; status and amounts cannot change here.
  const allowedUpdate = {};
  if (Object.prototype.hasOwnProperty.call(data, "notes")) {
    allowedUpdate.notes = data.notes;
  }

  if (Object.keys(allowedUpdate).length === 0) {
    throw new BadRequestError("No editable policy fields were provided");
  }

  await prisma.$transaction(async (tx) => {
    const result = await tx.policy.update({
      where: { id },
      data: allowedUpdate,
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "POLICY_UPDATED",
        entityType: "Policy",
        entityId: id,
        metadata: { fields: Object.keys(allowedUpdate), policyNumber: result.policyNumber },
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  const updated = await prisma.policy.findUnique({
    where: { id },
    include: POLICY_INCLUDE,
  });

  return serializePolicy(updated);
}

const NCB_BLOCKING_CLAIM_STATUSES = [
  "PENDING",
  "INTIMATED",
  "DOCUMENTS_PENDING",
  "ASSESSMENT",
  "UNDER_REVIEW",
  "SECOND_APPROVAL_REQUIRED",
  "APPROVED",
  "PARTIALLY_APPROVED",
  "PAYOUT_PENDING",
  "PAID",
  "CLOSED",
];

async function computeRenewalPricing(tx, existing, options = {}) {
  const ncbStep = await getConfigNumber("policy.ncb_step_percent", 10, tx);
  const ncbMax = await getConfigNumber("policy.ncb_max_percent", 50, tx);

  const isLife = String(existing.policyType || "").trim().toLowerCase() === "life";
  const claimCount = await tx.claim.count({
    where: {
      policyId: existing.id,
      status: { in: NCB_BLOCKING_CLAIM_STATUSES },
    },
  });
  const claimFree = claimCount === 0;
  const previousNcbPercent = Number(existing.ncbPercent || 0);
  const nextNcbPercent = isLife
    ? 0
    : claimFree
      ? Math.min(ncbMax, previousNcbPercent + ncbStep)
      : 0;
  const ncbBps = nextNcbPercent * 100;

  const durationMonths = options.durationMonths || 12;
  const billingCycle = options.billingCycle || existing.billingCycle;
  const coverageAmount =
    options.coverageAmount !== undefined
      ? options.coverageAmount
      : toNumber(existing.coverageAmount);

  if (existing.planId) {
    const plan = await tx.policyPlan.findUnique({ where: { id: existing.planId } });
    if (plan) {
      const gstInfo = await getGstRateBpsForPlan(plan, tx);
      const customer = await tx.customer.findUnique({
        where: { id: existing.customerId },
        select: { dob: true },
      });
      const ageYears = customer?.dob
        ? Math.max(
            18,
            Math.min(
              99,
              Math.floor((Date.now() - new Date(customer.dob).getTime()) / (365.25 * 24 * 60 * 60 * 1000))
            )
          )
        : 32;
      const existingAddOns = Array.isArray(existing.pricingBreakdown?.addOns)
        ? existing.pricingBreakdown.addOns.map((a) => a.code).filter(Boolean)
        : [];
      const priced = computePricingExact(
        plan,
        {
          coverageAmount,
          deductible: toNumber(existing.deductible),
          age: ageYears,
          billingCycle,
          durationMonths,
          addOnCodes: existingAddOns,
          noClaimBonusBps: ncbBps,
        },
        gstInfo
      );
      return {
        claimFree,
        claimCount,
        previousNcbPercent,
        ncbPercent: nextNcbPercent,
        ncbDiscountAmount: priced.exact.ncbDiscount,
        netPremium: priced.exact.taxableAmount,
        gstRateBps: priced.gst.rateBps,
        gstAmount: priced.exact.gstAmount,
        premiumAmount: priced.exact.totalTermPremium,
        coverageAmount: formatMinorUnits(toMinorUnits(coverageAmount)),
        billingCycle,
        durationMonths,
        breakdown: {
          currency: "INR",
          factors: priced.factors,
          gst: priced.gst,
          addOns: priced.addOns,
          amounts: priced.exact,
          renewal: { claimFree, claimCount, previousNcbPercent, nextNcbPercent },
        },
      };
    }
  }

  // Fallback for legacy policies without a linked PolicyPlan (exact BigInt math, never client price).
  const baseNetUnits = toMinorUnits(existing.netPremium ?? existing.premiumAmount);
  const proratedBaseUnits = divideMinorUnitsRoundHalfUp(baseNetUnits * BigInt(durationMonths), 12);
  const ncbDiscountUnits = multiplyBpsRoundHalfUp(proratedBaseUnits, ncbBps);
  const taxableUnits = proratedBaseUnits - ncbDiscountUnits;
  const gstRateBps = Number(existing.gstRateBps || 0);
  const gstUnits = multiplyBpsRoundHalfUp(taxableUnits, gstRateBps);
  const totalUnits = taxableUnits + gstUnits;

  return {
    claimFree,
    claimCount,
    previousNcbPercent,
    ncbPercent: nextNcbPercent,
    ncbDiscountAmount: formatMinorUnits(ncbDiscountUnits),
    netPremium: formatMinorUnits(taxableUnits),
    gstRateBps,
    gstAmount: formatMinorUnits(gstUnits),
    premiumAmount: formatMinorUnits(totalUnits),
    coverageAmount: formatMinorUnits(toMinorUnits(coverageAmount)),
    billingCycle,
    durationMonths,
    breakdown: {
      currency: "INR",
      gst: { rateBps: gstRateBps, ratePercent: gstRateBps / 100, exempt: gstRateBps === 0 },
      renewal: { claimFree, claimCount, previousNcbPercent, nextNcbPercent },
    },
  };
}

async function getRenewalPreview(user, id, options = {}) {
  const existing = await prisma.policy.findUnique({
    where: { id },
    include: { customer: { select: { userId: true, agentId: true } } },
  });
  if (!existing) throw new NotFoundError("Policy not found");
  assertCustomerAccess(user, existing.customer);

  if (existing.status === "CANCELLED" || existing.status === "PENDING_PAYMENT") {
    throw new BadRequestError(`Policy in status '${existing.status}' cannot be renewed`);
  }

  const windowDays = await getConfigNumber("policy.renewal_window_days_before", 60);
  const daysUntilEnd = Math.ceil((new Date(existing.endDate).getTime() - Date.now()) / DAY_MS);
  const calc = await computeRenewalPricing(prisma, existing, options);

  return {
    policyId: existing.id,
    policyNumber: existing.policyNumber,
    policyType: existing.policyType,
    endDate: existing.endDate,
    daysUntilEnd,
    renewalWindowDaysBefore: windowDays,
    eligibleNow: existing.status === "EXPIRED" || daysUntilEnd <= windowDays,
    ...calc,
    ncbDiscountAmount: toNumber(calc.ncbDiscountAmount),
    netPremium: toNumber(calc.netPremium),
    gstAmount: toNumber(calc.gstAmount),
    premiumAmount: toNumber(calc.premiumAmount),
    coverageAmount: toNumber(calc.coverageAmount),
  };
}

async function renewPolicy(actor, id, data, context = {}) {
  if (!hasPermission(actor.role, "policy:renew")) {
    throw new ForbiddenError("You do not have permission to renew policies");
  }

  const now = new Date();
  const renewedId = await prisma.$transaction(async (tx) => {
    await lockPolicyRow(tx, id);
    const existing = await tx.policy.findUnique({
      where: { id },
      select: {
        id: true,
        policyNumber: true,
        policyType: true,
        status: true,
        customerId: true,
        planId: true,
        coverageAmount: true,
        premiumAmount: true,
        netPremium: true,
        gstRateBps: true,
        gstAmount: true,
        deductible: true,
        billingCycle: true,
        endDate: true,
        ncbPercent: true,
        renewalSequence: true,
        pricingBreakdown: true,
      },
    });
    if (!existing) throw new NotFoundError("Policy not found");

    const customer = await tx.customer.findUnique({
      where: { id: existing.customerId },
      select: { id: true, userId: true, agentId: true },
    });
    assertCustomerAccess(actor, customer);

    if (existing.status === "CANCELLED" || existing.status === "PENDING_PAYMENT") {
      throw new BadRequestError(`Policy in status '${existing.status}' cannot be renewed`);
    }

    const windowDays = await getConfigNumber("policy.renewal_window_days_before", 60, tx);
    const daysUntilEnd = Math.ceil((new Date(existing.endDate).getTime() - now.getTime()) / DAY_MS);
    if (existing.status !== "EXPIRED" && daysUntilEnd > windowDays) {
      throw new BadRequestError(
        `Policy cannot be renewed more than ${windowDays} days before expiry (${daysUntilEnd} days remaining)`,
        null,
        "RENEWAL_TOO_EARLY"
      );
    }

    const calc = await computeRenewalPricing(tx, existing, data);
    const newStart = existing.endDate > now ? new Date(existing.endDate) : now;
    const newEnd = addMonths(newStart, calc.durationMonths);

    if (existing.status === "ACTIVE" && existing.endDate < now) {
      await tx.policy.update({
        where: { id: existing.id },
        data: { status: "EXPIRED" },
        select: { id: true },
      });
    }

    // Renewed policy starts in PENDING_PAYMENT and activates ONLY after verified payment.
    const created = await tx.policy.create({
      data: {
        customerId: existing.customerId,
        planId: existing.planId,
        renewedFromId: existing.id,
        policyNumber: generatePolicyNumber(),
        policyType: existing.policyType,
        premiumAmount: calc.premiumAmount,
        netPremium: calc.netPremium,
        gstRateBps: calc.gstRateBps,
        gstAmount: calc.gstAmount,
        pricingBreakdown: calc.breakdown,
        coverageAmount: calc.coverageAmount,
        deductible: formatMinorUnits(toMinorUnits(existing.deductible)),
        billingCycle: calc.billingCycle,
        startDate: newStart,
        endDate: newEnd,
        status: "PENDING_PAYMENT",
        issuedAt: now,
        ncbPercent: calc.ncbPercent,
        ncbDiscountAmount: calc.ncbDiscountAmount,
        renewalSequence: (existing.renewalSequence || 0) + 1,
        notes:
          data.notes ||
          `Renewed from ${existing.policyNumber} (NCB: ${calc.ncbPercent}%, ${calc.claimFree ? "claim-free" : "reset after claim"})`,
        createdById: actor.id,
      },
      select: {
        id: true,
        policyNumber: true,
        billingCycle: true,
        premiumAmount: true,
        gstAmount: true,
        endDate: true,
      },
    });

    const nominees = await tx.policyNominee.findMany({
      where: { policyId: existing.id },
      orderBy: { id: "asc" },
    });
    if (nominees.length > 0) {
      await tx.policyNominee.createMany({
        data: nominees.map((n) => ({
          policyId: created.id,
          name: n.name,
          relationship: n.relationship,
          dob: n.dob,
          sharePercent: n.sharePercent,
          guardianName: n.guardianName,
          phone: n.phone,
        })),
      });
    }

    await generatePremiumSchedulesForPolicy(tx, created, newStart);

    await recordAudit(
      {
        actorId: actor.id,
        action: "POLICY_RENEWED",
        entityType: "Policy",
        entityId: created.id,
        metadata: {
          renewedFromId: existing.id,
          renewedFromNumber: existing.policyNumber,
          newPolicyNumber: created.policyNumber,
          claimFree: calc.claimFree,
          previousNcbPercent: calc.previousNcbPercent,
          ncbPercent: calc.ncbPercent,
          ncbDiscountAmount: calc.ncbDiscountAmount,
          premiumAmount: calc.premiumAmount,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    if (customer?.userId) {
      await createNotification(
        {
          userId: customer.userId,
          type: "POLICY_RENEWED",
          title: "Renewal Policy Issued (Pending Payment)",
          message: `Policy ${existing.policyNumber} was renewed as ${created.policyNumber} with ${calc.ncbPercent}% No-Claim Bonus. Complete verified payment to activate.`,
          entityType: "Policy",
          entityId: created.id,
        },
        tx
      );
    }

    return created.id;
  });

  const renewed = await prisma.policy.findUnique({
    where: { id: renewedId },
    include: POLICY_INCLUDE,
  });

  return serializePolicy(renewed);
}

async function cancelPolicy(actor, id, data, context = {}) {
  if (!hasPermission(actor.role, "policy:cancel")) {
    throw new ForbiddenError("You do not have permission to cancel policies");
  }

  const existing = await prisma.policy.findUnique({
    where: { id },
    include: {
      customer: { include: { user: { select: { id: true, name: true, email: true } } } },
    },
  });
  if (!existing) {
    throw new NotFoundError("Policy not found");
  }
  assertCustomerAccess(actor, existing.customer);

  if (!canTransitionPolicy(existing.status, "CANCELLED")) {
    throw new BadRequestError(`Policy in status '${existing.status}' cannot be cancelled`);
  }

  // Prevent bypassing the free-look refund approval + FINANCE payout flow on eligible ACTIVE Health/Life policies.
  const typeKey = String(existing.policyType || "").trim().toLowerCase();
  if (existing.status === "ACTIVE" && (typeKey === "health" || typeKey === "life")) {
    const [freeLookDays, rawBasis, paidCount] = await Promise.all([
      getConfigNumber("policy.freelook_days_life_health", 30),
      getConfigValue("policy.freelook_start_basis"),
      prisma.premiumPayment.count({ where: { policyId: existing.id, paymentStatus: "PAID" } }),
    ]);
    const basis = rawBasis === "START_DATE" ? "START_DATE" : "ISSUE_DATE";
    const anchor = basis === "START_DATE" ? new Date(existing.startDate) : new Date(existing.issuedAt || existing.createdAt || existing.startDate);
    const eligibleUntil = new Date(
      Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), anchor.getUTCDate()) +
        freeLookDays * 24 * 60 * 60 * 1000 +
        (24 * 60 * 60 * 1000 - 1)
    );
    if (paidCount > 0 && new Date() <= eligibleUntil) {
      throw new BadRequestError(
        "This ACTIVE Health/Life policy is inside its free-look period with paid premiums. Use the free-look cancellation workflow so Finance reviews the refund.",
        null,
        "USE_FREELOOK_FLOW"
      );
    }
  }

  // Stage E1: policy cancellation outside free-look requires maker-checker (a different UNDERWRITER must approve).
  const reqRow = await prisma.$transaction(async (tx) => {
    const existingPending = await tx.policyChangeRequest.findFirst({
      where: { policyId: id, changeType: "CANCEL_POLICY", status: "PENDING" },
      select: { id: true },
    });
    if (existingPending) {
      throw new BadRequestError(
        "A pending cancellation request already exists for this policy",
        null,
        "CHANGE_REQUEST_PENDING"
      );
    }

    const created = await tx.policyChangeRequest.create({
      data: {
        policyId: id,
        changeType: "CANCEL_POLICY",
        proposedValues: { reason: data.reason },
        reason: data.reason,
        status: "PENDING",
        requestedById: actor.id,
      },
      include: {
        requestedBy: { select: { id: true, name: true, role: true } },
        policy: { select: { id: true, policyNumber: true, status: true } },
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "POLICY_CHANGE_REQUEST_CREATED",
        entityType: "PolicyChangeRequest",
        entityId: created.id,
        metadata: {
          policyId: id,
          policyNumber: existing.policyNumber,
          changeType: "CANCEL_POLICY",
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return created;
  });

  return {
    pendingApproval: true,
    changeRequest: reqRow,
    policy: serializePolicy(existing),
  };
}

async function createPolicyChangeRequest(actor, id, data, context = {}) {
  if (!hasPermission(actor.role, "policy:update")) {
    throw new ForbiddenError("You do not have permission to request policy changes");
  }

  if (data.changeType === "CANCEL_POLICY") {
    return cancelPolicy(actor, id, { reason: data.reason }, context);
  }

  const pv = data.proposedValues || {};
  if (data.changeType === "COVERAGE_CHANGE" && pv.coverageAmount === undefined) {
    throw new BadRequestError("proposedValues.coverageAmount is required for COVERAGE_CHANGE");
  }
  if (data.changeType === "PREMIUM_CHANGE" && pv.premiumAmount === undefined) {
    throw new BadRequestError("proposedValues.premiumAmount is required for PREMIUM_CHANGE");
  }
  if (
    data.changeType === "TERM_CHANGE" &&
    pv.startDate === undefined &&
    pv.endDate === undefined &&
    pv.billingCycle === undefined
  ) {
    throw new BadRequestError(
      "At least one of startDate, endDate, or billingCycle is required for TERM_CHANGE"
    );
  }

  const existing = await prisma.policy.findUnique({
    where: { id },
    include: { customer: { select: { id: true, userId: true, agentId: true } } },
  });
  if (!existing) {
    throw new NotFoundError("Policy not found");
  }
  assertCustomerAccess(actor, existing.customer);
  if (existing.status !== "ACTIVE" && existing.status !== "PENDING_PAYMENT") {
    throw new BadRequestError(
      `Policy in status '${existing.status}' cannot be modified`
    );
  }

  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.policyChangeRequest.create({
      data: {
        policyId: id,
        changeType: data.changeType,
        proposedValues: pv,
        reason: data.reason,
        status: "PENDING",
        requestedById: actor.id,
      },
      include: {
        requestedBy: { select: { id: true, name: true, role: true } },
        policy: { select: { id: true, policyNumber: true, status: true } },
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "POLICY_CHANGE_REQUEST_CREATED",
        entityType: "PolicyChangeRequest",
        entityId: row.id,
        metadata: {
          policyId: id,
          policyNumber: existing.policyNumber,
          changeType: data.changeType,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return row;
  });

  return created;
}

async function listPolicyChangeRequests(user, query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = {};
  if (query.status) where.status = query.status;
  if (query.policyId) where.policyId = Number(query.policyId);
  if (query.changeType) where.changeType = query.changeType;

  if (user.role === "CUSTOMER") {
    where.policy = { customer: { userId: user.id } };
  } else if (user.role === "AGENT") {
    where.policy = { customer: { agentId: user.id } };
  }

  const [rows, total] = await Promise.all([
    prisma.policyChangeRequest.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: {
        policy: { select: { id: true, policyNumber: true, policyType: true, status: true } },
        requestedBy: { select: { id: true, name: true, role: true } },
        reviewedBy: { select: { id: true, name: true, role: true } },
      },
    }),
    prisma.policyChangeRequest.count({ where }),
  ]);

  return buildPaginatedResponse(rows, total, page, limit);
}

async function reviewPolicyChangeRequest(actor, requestId, data, context = {}) {
  const updated = await prisma.$transaction(async (tx) => {
    const rawReq = await tx.policyChangeRequest.findUnique({
      where: { id: requestId },
    });
    if (!rawReq) {
      throw new NotFoundError("Policy change request not found");
    }
    if (rawReq.status !== "PENDING") {
      throw new BadRequestError(`Policy change request is already ${rawReq.status}`);
    }
    const policyRow = await tx.policy.findUnique({ where: { id: rawReq.policyId } });
    const customerRow = policyRow
      ? await tx.customer.findUnique({ where: { id: policyRow.customerId }, select: { id: true, userId: true } })
      : null;
    const reqRow = { ...rawReq, policy: policyRow ? { ...policyRow, customer: customerRow } : null };

    const requiredPerm = reqRow.changeType === "CANCEL_POLICY" ? "policy:cancel" : "policy:update";
    if (!hasPermission(actor.role, requiredPerm)) {
      throw new ForbiddenError(`Role '${actor.role}' cannot review ${reqRow.changeType}`);
    }

    assertNotSelfApproval(actor.id, reqRow.requestedById, "this policy change request");

    await lockPolicyRow(tx, reqRow.policyId);

    const now = new Date();
    let appliedAt = null;

    if (data.decision === "APPROVED") {
      const pv = reqRow.proposedValues || {};
      if (reqRow.changeType === "CANCEL_POLICY") {
        if (!canTransitionPolicy(reqRow.policy.status, "CANCELLED")) {
          throw new BadRequestError(
            `Policy in status '${reqRow.policy.status}' cannot be cancelled`
          );
        }
        // H4: Block cancellation while any claim is APPROVED, PARTIALLY_APPROVED, or PAYOUT_PENDING.
        const blockingClaims = await tx.claim.count({
          where: {
            policyId: reqRow.policyId,
            status: { in: ["APPROVED", "PARTIALLY_APPROVED", "PAYOUT_PENDING"] },
          },
        });
        if (blockingClaims > 0) {
          throw new ConflictError(
            "Policy cannot be cancelled while a claim is approved or pending payout",
            "CLAIM_IN_PAYOUT"
          );
        }

        await tx.policy.update({
          where: { id: reqRow.policyId },
          data: {
            status: "CANCELLED",
            cancellationReason: reqRow.reason,
            cancelledAt: now,
          },
          select: { id: true },
        });
        await tx.premiumSchedule.updateMany({
          where: { policyId: reqRow.policyId, status: { in: ["UPCOMING", "DUE", "GRACE"] } },
          data: { status: "VOID" },
        });
        await tx.paymentAttempt.updateMany({
          where: { policyId: reqRow.policyId, status: { in: ["CREATED", "PENDING"] } },
          data: { status: "EXPIRED", openScheduleId: null, failureReason: "Policy cancelled" },
        });
        await tx.commission.updateMany({
          where: { policyId: reqRow.policyId, status: "EARNED" },
          data: { status: "HELD" },
        });

        // H5: Optional pro-rata refund (default OFF) computed strictly on server and queued for FINANCE maker-checker payout.
        const proRataEnabled = (await getConfigValue("policy.cancellation_prorata_refund_enabled", tx)) === "true";
        if (proRataEnabled) {
          const paidPayments = await tx.premiumPayment.findMany({
            where: { policyId: reqRow.policyId, paymentStatus: "PAID" },
            select: { amount: true, refundedAmount: true },
          });
          let paidUnits = 0n;
          let refundedUnits = 0n;
          for (const p of paidPayments) {
            paidUnits += toMinorUnits(p.amount);
            refundedUnits += toMinorUnits(p.refundedAmount || 0);
          }
          const availUnits = paidUnits > refundedUnits ? paidUnits - refundedUnits : 0n;
          const startMs = new Date(reqRow.policy.startDate).getTime();
          const endMs = new Date(reqRow.policy.endDate).getTime();
          const totalDays = Math.max(1, Math.ceil((endMs - startMs) / DAY_MS));
          const unusedDays = Math.max(0, Math.min(totalDays, Math.ceil((endMs - now.getTime()) / DAY_MS)));
          const proRataUnits = (paidUnits * BigInt(unusedDays)) / BigInt(totalDays);
          const refundUnits = proRataUnits < availUnits ? proRataUnits : availUnits;
          if (refundUnits > 0n) {
            await tx.cancellationRequest.create({
              data: {
                requestNumber: generateReference("CNX"),
                policyId: reqRow.policyId,
                requestedById: reqRow.requestedById,
                reviewedById: actor.id,
                reviewedAt: now,
                cancellationType: "PRO_RATA",
                reason: reqRow.reason,
                anchorBasis: "START_DATE",
                anchorDate: reqRow.policy.startDate,
                eligibleUntil: reqRow.policy.endDate,
                policyPremiumPaid: formatMinorUnits(paidUnits),
                refundAmount: formatMinorUnits(refundUnits),
                status: "APPROVED_PENDING_PAYOUT",
                reviewNotes: `Pro-rata refund (${unusedDays}/${totalDays} unused days)`,
              },
              select: { id: true },
            });
          }
        }

        await recordAudit(
          {
            actorId: actor.id,
            action: "POLICY_CANCELLED",
            entityType: "Policy",
            entityId: reqRow.policyId,
            metadata: {
              policyNumber: reqRow.policy.policyNumber,
              changeRequestId: reqRow.id,
              reason: reqRow.reason,
            },
            ipAddress: context.ipAddress,
          },
          tx
        );
        if (reqRow.policy.customer?.userId) {
          await createNotification(
            {
              userId: reqRow.policy.customer.userId,
              type: "POLICY_CANCELLED",
              title: "Policy Cancelled",
              message: `Policy ${reqRow.policy.policyNumber} has been cancelled following independent review.`,
              entityType: "Policy",
              entityId: reqRow.policyId,
            },
            tx
          );
        }
      } else if (reqRow.changeType === "COVERAGE_CHANGE") {
        const nextCoverage = Number(pv.coverageAmount);
        const claims = await tx.claim.findMany({
          where: {
            policyId: reqRow.policyId,
            status: { notIn: ["REJECTED", "CLOSED"] },
          },
          select: { status: true, claimAmount: true, approvedAmount: true },
        });
        const usedCents = claims.reduce((sum, c) => {
          const isApproved = ["APPROVED", "PARTIALLY_APPROVED", "PAYOUT_PENDING", "PAID"].includes(c.status);
          const amt = isApproved && c.approvedAmount !== null ? Number(c.approvedAmount) : Number(c.claimAmount);
          return sum + Math.round(amt * 100);
        }, 0);
        if (Math.round(nextCoverage * 100) < usedCents) {
          throw new BadRequestError(
            "Cannot reduce coverage below total approved and open claims"
          );
        }
        await tx.policy.update({
          where: { id: reqRow.policyId },
          data: { coverageAmount: nextCoverage },
          select: { id: true },
        });
      } else if (reqRow.changeType === "PREMIUM_CHANGE") {
        await tx.policy.update({
          where: { id: reqRow.policyId },
          data: { premiumAmount: Number(pv.premiumAmount) },
          select: { id: true },
        });
      } else if (reqRow.changeType === "TERM_CHANGE") {
        const nextStart = pv.startDate ? new Date(pv.startDate) : new Date(reqRow.policy.startDate);
        const nextEnd = pv.endDate ? new Date(pv.endDate) : new Date(reqRow.policy.endDate);
        if (nextEnd <= nextStart) {
          throw new BadRequestError("Policy endDate must be after startDate");
        }
        const termUpdate = { startDate: nextStart, endDate: nextEnd };
        if (pv.billingCycle) termUpdate.billingCycle = pv.billingCycle;
        await tx.policy.update({
          where: { id: reqRow.policyId },
          data: termUpdate,
          select: { id: true },
        });
      }
      appliedAt = now;
    }

    const resRow = await tx.policyChangeRequest.update({
      where: { id: requestId },
      data: {
        status: data.decision,
        reviewedById: actor.id,
        reviewNotes: data.reviewNotes,
        reviewedAt: now,
        appliedAt,
      },
      select: { id: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: `POLICY_CHANGE_REQUEST_${data.decision}`,
        entityType: "PolicyChangeRequest",
        entityId: requestId,
        metadata: {
          policyId: reqRow.policyId,
          changeType: reqRow.changeType,
          decision: data.decision,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return resRow.id;
  });

  return prisma.policyChangeRequest.findUnique({
    where: { id: updated },
    include: {
      policy: { select: { id: true, policyNumber: true, status: true, coverageAmount: true, premiumAmount: true, startDate: true, endDate: true, billingCycle: true } },
      requestedBy: { select: { id: true, name: true, role: true } },
      reviewedBy: { select: { id: true, name: true, role: true } },
    },
  });
}

async function exportPolicies(user, query = {}) {
  const where = buildPolicyWhere(user, query);
  const rows = await prisma.policy.findMany({
    where,
    orderBy: { createdAt: "desc" },
    include: {
      customer: { include: { user: { select: { name: true, email: true } } } },
      plan: { select: { name: true } },
    },
  });
  return rows.map(serializePolicy);
}

module.exports = {
  listPolicies,
  getExpiringPolicies,
  getPolicyById,
  createPolicy,
  updatePolicy,
  getRenewalPreview,
  renewPolicy,
  revivePolicy,
  cancelPolicy,
  createPolicyChangeRequest,
  listPolicyChangeRequests,
  reviewPolicyChangeRequest,
  getPolicySchedule,
  getPolicyNominees,
  replacePolicyNominees,
  exportPolicies,
  syncExpiredPolicies,
  serializePolicy,
};
