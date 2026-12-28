const prisma = require("../config/prisma");
const { BadRequestError, NotFoundError } = require("../utils/errors");
const { assertCustomerAccess, canTransitionProposal } = require("../utils/access");
const { assertNotSelfApproval } = require("../auth/permissions");
const { generateReference } = require("../utils/generators");
const { formatMinorUnits, toMinorUnits, toNumber } = require("../utils/money");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { recordAudit } = require("./audit.service");
const { createNotification } = require("./notification.service");

function serializeProposal(proposal) {
  return {
    ...proposal,
    requestedCoverage: toNumber(proposal.requestedCoverage),
    estimatedPremium: toNumber(proposal.estimatedPremium),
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
      include: {
        customer: {
          include: { user: { select: { id: true, name: true, email: true } } },
        },
        plan: { select: { id: true, code: true, name: true, policyType: true } },
        createdBy: { select: { id: true, name: true, role: true } },
        reviewedBy: { select: { id: true, name: true, role: true } },
      },
    }),
    prisma.proposal.count({ where }),
  ]);

  return buildPaginatedResponse(rows.map(serializeProposal), total, page, limit);
}

async function getProposalById(user, id) {
  const proposal = await prisma.proposal.findUnique({
    where: { id },
    include: {
      customer: {
        include: { user: { select: { id: true, name: true, email: true } } },
      },
      plan: { select: { id: true, code: true, name: true, policyType: true } },
      createdBy: { select: { id: true, name: true, role: true } },
      reviewedBy: { select: { id: true, name: true, role: true } },
    },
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

  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    include: { user: { select: { id: true, name: true, email: true } } },
  });
  if (!customer) throw new NotFoundError("Customer not found");
  assertCustomerAccess(actor, customer);

  let estimatedUnits = toMinorUnits(data.requestedCoverage) / 100n;
  if (estimatedUnits < 10000n) estimatedUnits = 10000n;

  if (data.planId) {
    const plan = await prisma.policyPlan.findUnique({ where: { id: data.planId } });
    if (!plan || !plan.isActive) {
      throw new BadRequestError("Selected policy plan is invalid or inactive");
    }
    const baseUnits = toMinorUnits(plan.baseAnnualRate);
    estimatedUnits = baseUnits > 0n ? baseUnits : estimatedUnits;
  }

  const proposal = await prisma.$transaction(async (tx) => {
    const created = await tx.proposal.create({
      data: {
        proposalNumber: generateReference("PRP"),
        customerId,
        planId: data.planId || null,
        policyType: data.policyType,
        requestedCoverage: formatMinorUnits(toMinorUnits(data.requestedCoverage)),
        estimatedPremium: formatMinorUnits(estimatedUnits),
        billingCycle: data.billingCycle || "ANNUAL",
        notes: data.notes || null,
        status: "PENDING",
        createdById: actor.id,
      },
      include: {
        customer: {
          include: { user: { select: { id: true, name: true, email: true } } },
        },
        plan: { select: { id: true, code: true, name: true, policyType: true } },
        createdBy: { select: { id: true, name: true, role: true } },
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "PROPOSAL_CREATED",
        entityType: "Proposal",
        entityId: created.id,
        metadata: {
          proposalNumber: created.proposalNumber,
          policyType: created.policyType,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return created;
  });

  return serializeProposal(proposal);
}

async function reviewProposal(actor, id, data, context = {}) {
  const updated = await prisma.$transaction(async (tx) => {
    const existing = await tx.proposal.findUnique({
      where: { id },
      include: {
        customer: { include: { user: { select: { id: true, name: true } } } },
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

    const result = await tx.proposal.update({
      where: { id },
      data: {
        status: data.status,
        reviewNotes: data.reviewNotes || existing.reviewNotes || null,
        reviewedById: actor.id,
        reviewedAt: new Date(),
      },
      include: {
        customer: {
          include: { user: { select: { id: true, name: true, email: true } } },
        },
        plan: { select: { id: true, code: true, name: true, policyType: true } },
        createdBy: { select: { id: true, name: true, role: true } },
        reviewedBy: { select: { id: true, name: true, role: true } },
      },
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

    await createNotification(
      {
        userId: existing.customer.userId,
        type: "PROPOSAL_UPDATED",
        title: `Proposal ${data.status.replace("_", " ")}`,
        message: `Proposal ${existing.proposalNumber} has been updated to ${data.status.replace("_", " ")}.`,
        entityType: "Proposal",
        entityId: id,
      },
      tx
    );

    return result;
  });

  return serializeProposal(updated);
}

module.exports = {
  listProposals,
  getProposalById,
  createProposal,
  reviewProposal,
};
