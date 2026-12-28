const prisma = require("../config/prisma");
const { BadRequestError, ConflictError, NotFoundError } = require("../utils/errors");
const { assertCustomerAccess, canTransitionProposal } = require("../utils/access");
const { assertNotSelfApproval } = require("../auth/permissions");
const { generateReference } = require("../utils/generators");
const { formatMinorUnits, toMinorUnits, toNumber } = require("../utils/money");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { assertRowLockAvailable, lockProposalRow } = require("../utils/lock");
const { recordAudit } = require("./audit.service");
const { createNotification } = require("./notification.service");
const { computePricingExact, getGstRateBpsForPlan } = require("./pricing.service");

const PROPOSAL_INCLUDE = {
  customer: {
    include: {
      user: { select: { id: true, name: true, email: true } },
      kycRecord: { select: { id: true, status: true, documentType: true, documentNumberMasked: true, verifiedAt: true } },
    },
  },
  plan: { select: { id: true, code: true, name: true, policyType: true } },
  quote: { select: { id: true, quoteNumber: true, status: true, expiresAt: true } },
  nominees: { orderBy: { id: "asc" } },
  policy: { select: { id: true, policyNumber: true, status: true } },
  createdBy: { select: { id: true, name: true, role: true } },
  reviewedBy: { select: { id: true, name: true, role: true } },
};

function serializeProposal(proposal) {
  if (!proposal) return proposal;
  return {
    ...proposal,
    requestedCoverage: toNumber(proposal.requestedCoverage),
    estimatedPremium: toNumber(proposal.estimatedPremium),
    netPremium:
      proposal.netPremium !== null && proposal.netPremium !== undefined
        ? toNumber(proposal.netPremium)
        : null,
    gstAmount: toNumber(proposal.gstAmount || 0),
  };
}

function buildProposalWhere(user, query = {}) {
  const where = {};
  if (user.role === "CUSTOMER") {
    where.customer = { userId: user.id };
  } else if (user.role === "AGENT") {
    where.customer = { agentId: user.id };
  }
  if (query.customerId) where.customerId = Number(query.customerId);
  if (query.status) where.status = query.status;
  if (query.search) {
    where.OR = [
      { proposalNumber: { contains: query.search, mode: "insensitive" } },
      { policyType: { contains: query.search, mode: "insensitive" } },
      { customer: { user: { name: { contains: query.search, mode: "insensitive" } } } },
    ];
  }
  return where;
}

async function listProposals(user, query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = buildProposalWhere(user, query);

  const [rows, total] = await Promise.all([
    prisma.proposal.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: PROPOSAL_INCLUDE,
    }),
    prisma.proposal.count({ where }),
  ]);

  return buildPaginatedResponse(rows.map(serializeProposal), total, page, limit);
}

async function getProposalById(user, id) {
  const proposal = await prisma.proposal.findUnique({
    where: { id },
    include: PROPOSAL_INCLUDE,
  });
  if (!proposal) throw new NotFoundError("Proposal not found");
  assertCustomerAccess(user, proposal.customer);
  return serializeProposal(proposal);
}

async function createProposal(actor, data, context = {}) {
  const customerId = actor.role === "CUSTOMER" ? actor.customerId : data.customerId;
  if (!customerId) {
    throw new BadRequestError("A valid customerId is required");
  }

  const now = new Date();
  const txResult = await prisma.$transaction(async (tx) => {
    const customer = await tx.customer.findUnique({
      where: { id: customerId },
      select: { id: true, userId: true, agentId: true, dob: true },
    });
    if (!customer) throw new NotFoundError("Customer not found");
    assertCustomerAccess(actor, customer);

    let planId = data.planId || null;
    let quoteId = null;
    let policyType = data.policyType;
    let requestedCoverageStr = data.requestedCoverage
      ? formatMinorUnits(toMinorUnits(data.requestedCoverage))
      : null;
    let billingCycle = data.billingCycle || "ANNUAL";
    let estimatedPremiumStr = null;
    let netPremiumStr = null;
    let gstRateBps = 0;
    let gstAmountStr = "0.00";
    let pricingBreakdown = null;

    if (data.quoteId) {
      if (assertRowLockAvailable(tx)) {
        await tx.$queryRaw`SELECT id FROM "Quote" WHERE id = ${data.quoteId} FOR UPDATE`;
      }
      const quote = await tx.quote.findUnique({ where: { id: data.quoteId } });
      if (!quote) throw new NotFoundError("Quote not found");
      if (quote.status === "CONVERTED") {
        throw new ConflictError("Quote has already been converted to a proposal");
      }
      if (quote.status === "EXPIRED" || new Date(quote.expiresAt) <= now) {
        await tx.quote.update({ where: { id: quote.id }, data: { status: "EXPIRED" } });
        return { error: new BadRequestError("This quote has expired. Please calculate a fresh quote.", null, "QUOTE_EXPIRED") };
      }
      if (quote.customerId && quote.customerId !== customerId) {
        throw new BadRequestError("Quote belongs to a different customer");
      }

      quoteId = quote.id;
      planId = quote.planId;
      policyType = quote.policyType;
      billingCycle = quote.billingCycle;
      requestedCoverageStr = formatMinorUnits(toMinorUnits(quote.coverageAmount));
      estimatedPremiumStr = formatMinorUnits(toMinorUnits(quote.totalTermPremium));
      netPremiumStr = formatMinorUnits(toMinorUnits(quote.taxableAmount));
      gstRateBps = quote.gstRateBps;
      gstAmountStr = formatMinorUnits(toMinorUnits(quote.gstAmount));
      pricingBreakdown = quote.breakdown;

      await tx.quote.update({
        where: { id: quote.id },
        data: { status: "CONVERTED", customerId },
        select: { id: true },
      });
    } else if (planId) {
      const plan = await tx.policyPlan.findUnique({ where: { id: planId } });
      if (!plan || !plan.isActive) {
        throw new BadRequestError("Selected policy plan is invalid or inactive");
      }
      policyType = plan.policyType;
      const gstInfo = await getGstRateBpsForPlan(plan, tx);
      const age = customer.dob
        ? Math.max(
            18,
            Math.min(
              95,
              now.getUTCFullYear() - new Date(customer.dob).getUTCFullYear()
            )
          )
        : 32;
      const priced = computePricingExact(
        plan,
        {
          coverageAmount: Number(requestedCoverageStr),
          age,
          billingCycle,
          durationMonths: plan.durationMonths || 12,
        },
        gstInfo
      );
      estimatedPremiumStr = priced.exact.totalTermPremium;
      netPremiumStr = priced.exact.taxableAmount;
      gstRateBps = priced.gst.rateBps;
      gstAmountStr = priced.exact.gstAmount;
      pricingBreakdown = {
        currency: "INR",
        factors: priced.factors,
        gst: priced.gst,
        addOns: priced.addOns,
        amounts: priced.exact,
      };
    } else {
      const baseUnits = toMinorUnits(requestedCoverageStr) / 100n;
      const minUnits = baseUnits < 10000n ? 10000n : baseUnits;
      estimatedPremiumStr = formatMinorUnits(minUnits);
      netPremiumStr = estimatedPremiumStr;
    }

    const created = await tx.proposal.create({
      data: {
        proposalNumber: generateReference("PRP"),
        customerId,
        planId,
        quoteId,
        policyType,
        requestedCoverage: requestedCoverageStr,
        estimatedPremium: estimatedPremiumStr,
        netPremium: netPremiumStr,
        gstRateBps,
        gstAmount: gstAmountStr,
        pricingBreakdown,
        declarations: data.declarations || null,
        billingCycle,
        notes: data.notes || null,
        status: "PENDING",
        createdById: actor.id,
      },
      select: { id: true, proposalNumber: true, policyType: true },
    });

    if (Array.isArray(data.nominees) && data.nominees.length > 0) {
      await tx.proposalNominee.createMany({
        data: data.nominees.map((nom) => ({
          proposalId: created.id,
          name: nom.name,
          relationship: nom.relationship,
          dob: nom.dob,
          sharePercent: nom.sharePercent,
          guardianName: nom.guardianName || null,
          phone: nom.phone || null,
        })),
      });
    }

    await recordAudit(
      {
        actorId: actor.id,
        action: "PROPOSAL_CREATED",
        entityType: "Proposal",
        entityId: created.id,
        metadata: {
          proposalNumber: created.proposalNumber,
          policyType: created.policyType,
          quoteId,
          gstRateBps,
          nomineeCount: Array.isArray(data.nominees) ? data.nominees.length : 0,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return { createdId: created.id };
  });

  if (txResult.error) {
    throw txResult.error;
  }

  const hydrated = await prisma.proposal.findUnique({
    where: { id: txResult.createdId },
    include: PROPOSAL_INCLUDE,
  });
  return serializeProposal(hydrated);
}

async function reviewProposal(actor, id, data, context = {}) {
  await prisma.$transaction(async (tx) => {
    await lockProposalRow(tx, id);
    const existing = await tx.proposal.findUnique({
      where: { id },
      select: {
        id: true,
        proposalNumber: true,
        status: true,
        createdById: true,
        reviewNotes: true,
        customerId: true,
      },
    });
    if (!existing) throw new NotFoundError("Proposal not found");

    // Nobody may approve/review their own proposal (including ADMIN).
    assertNotSelfApproval(actor.id, existing.createdById, "this proposal");

    if (!canTransitionProposal(existing.status, data.status)) {
      throw new BadRequestError(
        `Invalid proposal status transition from '${existing.status}' to '${data.status}'`
      );
    }

    let kycVerifiedAt = null;
    if (data.status === "APPROVED") {
      const kyc = await tx.kycRecord.findUnique({
        where: { customerId: existing.customerId },
        select: { status: true, verifiedAt: true },
      });
      if (!kyc || kyc.status !== "VERIFIED") {
        throw new BadRequestError(
          "Customer KYC must be VERIFIED before approving a proposal",
          null,
          "KYC_REQUIRED"
        );
      }
      kycVerifiedAt = kyc.verifiedAt || new Date();
    }

    await tx.proposal.update({
      where: { id },
      data: {
        status: data.status,
        reviewNotes: data.reviewNotes || existing.reviewNotes || null,
        reviewedById: actor.id,
        reviewedAt: new Date(),
        ...(kycVerifiedAt ? { kycVerifiedAt } : {}),
      },
      select: { id: true },
    });

    const customer = await tx.customer.findUnique({
      where: { id: existing.customerId },
      select: { userId: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: `PROPOSAL_${data.status}`,
        entityType: "Proposal",
        entityId: id,
        metadata: {
          proposalNumber: existing.proposalNumber,
          fromStatus: existing.status,
          toStatus: data.status,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    if (customer?.userId) {
      await createNotification(
        {
          userId: customer.userId,
          type: "PROPOSAL_UPDATED",
          title: `Proposal ${data.status.replace("_", " ")}`,
          message: `Proposal ${existing.proposalNumber} has been updated to ${data.status.replace("_", " ")}.`,
          entityType: "Proposal",
          entityId: id,
        },
        tx
      );
    }
  });

  const hydrated = await prisma.proposal.findUnique({
    where: { id },
    include: PROPOSAL_INCLUDE,
  });
  return serializeProposal(hydrated);
}

module.exports = {
  listProposals,
  getProposalById,
  createProposal,
  reviewProposal,
};
