const prisma = require("../config/prisma");
const { BadRequestError, NotFoundError } = require("../utils/errors");
const { assertCustomerAccess, canTransitionClaim } = require("../utils/access");
const { generateClaimNumber } = require("../utils/generators");
const { toNumber } = require("../utils/money");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { recordAudit } = require("./audit.service");
const { createNotification, notifyStaff } = require("./notification.service");
const { syncExpiredPolicies } = require("./policy.service");

function serializeClaim(claim) {
  return {
    ...claim,
    claimAmount: toNumber(claim.claimAmount),
    approvedAmount:
      claim.approvedAmount !== null && claim.approvedAmount !== undefined
        ? toNumber(claim.approvedAmount)
        : null,
    policy: claim.policy
      ? {
          ...claim.policy,
          premiumAmount:
            claim.policy.premiumAmount !== undefined
              ? toNumber(claim.policy.premiumAmount)
              : undefined,
          coverageAmount:
            claim.policy.coverageAmount !== undefined
              ? toNumber(claim.policy.coverageAmount)
              : undefined,
          deductible:
            claim.policy.deductible !== undefined
              ? toNumber(claim.policy.deductible)
              : undefined,
        }
      : undefined,
  };
}

function buildClaimWhere(user, query = {}) {
  const where = {};
  const policyFilter = {};

  if (user.role === "CUSTOMER") {
    policyFilter.customer = { userId: user.id };
  } else if (user.role === "AGENT") {
    policyFilter.customer = { OR: [{ agentId: user.id }, { agentId: null }] };
  }
  if (query.customerId) {
    policyFilter.customerId = Number(query.customerId);
  }
  if (Object.keys(policyFilter).length > 0) {
    where.policy = policyFilter;
  }

  if (query.policyId) {
    where.policyId = Number(query.policyId);
  }
  if (query.status) {
    where.status = query.status;
  }
  if (query.search) {
    where.OR = [
      { claimNumber: { contains: query.search, mode: "insensitive" } },
      { reason: { contains: query.search, mode: "insensitive" } },
      { policy: { policyNumber: { contains: query.search, mode: "insensitive" } } },
      { policy: { customer: { user: { name: { contains: query.search, mode: "insensitive" } } } } },
    ];
  }

  return where;
}

async function listClaims(user, query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = buildClaimWhere(user, query);

  const [rows, total] = await Promise.all([
    prisma.claim.findMany({
      where,
      skip,
      take: limit,
      orderBy: { submissionDate: "desc" },
      include: {
        policy: {
          include: {
            customer: {
              include: { user: { select: { id: true, name: true, email: true } } },
            },
          },
        },
        reviewedBy: { select: { id: true, name: true, email: true } },
        _count: { select: { documents: true } },
      },
    }),
    prisma.claim.count({ where }),
  ]);

  return buildPaginatedResponse(rows.map(serializeClaim), total, page, limit);
}

async function getClaimById(user, id) {
  const claim = await prisma.claim.findUnique({
    where: { id },
    include: {
      policy: {
        include: {
          customer: {
            include: { user: { select: { id: true, name: true, email: true } } },
          },
        },
      },
      reviewedBy: { select: { id: true, name: true, email: true } },
      documents: { orderBy: { uploadedAt: "desc" } },
    },
  });

  if (!claim) {
    throw new NotFoundError("Claim not found");
  }

  assertCustomerAccess(user, claim.policy.customer);

  const serialized = serializeClaim(claim);
  serialized.documents = claim.documents.map(({ filePath, ...doc }) => doc);
  return serialized;
}

async function createClaim(actor, data, context = {}) {
  await syncExpiredPolicies();

  const policy = await prisma.policy.findUnique({
    where: { id: data.policyId },
    include: {
      customer: {
        include: { user: { select: { id: true, name: true, email: true } } },
      },
    },
  });

  if (!policy) {
    throw new NotFoundError("Policy not found");
  }

  assertCustomerAccess(actor, policy.customer);

  if (policy.status !== "ACTIVE") {
    throw new BadRequestError(
      `Claims can only be submitted on ACTIVE policies (current status: ${policy.status})`
    );
  }

  const coverage = toNumber(policy.coverageAmount);
  if (coverage > 0 && data.claimAmount > coverage) {
    throw new BadRequestError(
      `Claim amount (${data.claimAmount}) exceeds policy coverage limit (${coverage})`
    );
  }

  const claim = await prisma.$transaction(async (tx) => {
    const created = await tx.claim.create({
      data: {
        policyId: data.policyId,
        claimNumber: generateClaimNumber(),
        claimAmount: data.claimAmount,
        reason: data.reason,
        incidentDate: data.incidentDate || new Date(),
        status: "PENDING",
      },
      include: {
        policy: {
          include: {
            customer: {
              include: { user: { select: { id: true, name: true, email: true } } },
            },
          },
        },
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "CLAIM_SUBMITTED",
        entityType: "Claim",
        entityId: created.id,
        metadata: {
          claimNumber: created.claimNumber,
          policyNumber: policy.policyNumber,
          claimAmount: data.claimAmount,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    await createNotification(
      {
        userId: policy.customer.userId,
        type: "CLAIM_SUBMITTED",
        title: "Claim Submitted",
        message: `Claim ${created.claimNumber} for policy ${policy.policyNumber} has been submitted for review.`,
        entityType: "Claim",
        entityId: created.id,
      },
      tx
    );

    return created;
  });

  await notifyStaff({
    type: "CLAIM_SUBMITTED",
    title: "New Claim Pending Review",
    message: `${policy.customer.user.name} submitted claim ${claim.claimNumber} (${policy.policyNumber}).`,
    entityType: "Claim",
    entityId: claim.id,
  });

  return serializeClaim(claim);
}

async function reviewClaim(actor, id, data, context = {}) {
  const existing = await prisma.claim.findUnique({
    where: { id },
    include: {
      policy: {
        include: {
          customer: {
            include: { user: { select: { id: true, name: true, email: true } } },
          },
        },
      },
    },
  });

  if (!existing) {
    throw new NotFoundError("Claim not found");
  }

  assertCustomerAccess(actor, existing.policy.customer);

  if (!canTransitionClaim(existing.status, data.status)) {
    throw new BadRequestError(
      `Invalid claim status transition from '${existing.status}' to '${data.status}'`
    );
  }

  const requestedAmount = toNumber(existing.claimAmount);
  let approvedAmount = null;
  if (data.status === "APPROVED") {
    approvedAmount =
      data.approvedAmount !== null && data.approvedAmount !== undefined
        ? data.approvedAmount
        : requestedAmount;
    if (approvedAmount > requestedAmount) {
      throw new BadRequestError(
        `Approved amount (${approvedAmount}) cannot exceed requested claim amount (${requestedAmount})`
      );
    }
  }

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.claim.update({
      where: { id },
      data: {
        status: data.status,
        approvedAmount,
        reviewNotes: data.reviewNotes || existing.reviewNotes || null,
        reviewedById: actor.id,
        reviewedAt: new Date(),
      },
      include: {
        policy: {
          include: {
            customer: {
              include: { user: { select: { id: true, name: true, email: true } } },
            },
          },
        },
        reviewedBy: { select: { id: true, name: true, email: true } },
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: `CLAIM_${data.status}`,
        entityType: "Claim",
        entityId: id,
        metadata: {
          claimNumber: existing.claimNumber,
          fromStatus: existing.status,
          toStatus: data.status,
          approvedAmount,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    await createNotification(
      {
        userId: existing.policy.customer.userId,
        type: "CLAIM_UPDATED",
        title: `Claim ${data.status.replace("_", " ")}`,
        message: `Your claim ${existing.claimNumber} status is now ${data.status.replace("_", " ")}.`,
        entityType: "Claim",
        entityId: id,
      },
      tx
    );

    return result;
  });

  return serializeClaim(updated);
}

async function exportClaims(user, query = {}) {
  const where = buildClaimWhere(user, query);
  const rows = await prisma.claim.findMany({
    where,
    orderBy: { submissionDate: "desc" },
    include: {
      policy: {
        include: {
          customer: { include: { user: { select: { name: true, email: true } } } },
        },
      },
      reviewedBy: { select: { name: true } },
    },
  });
  return rows.map(serializeClaim);
}

module.exports = {
  listClaims,
  getClaimById,
  createClaim,
  reviewClaim,
  exportClaims,
  serializeClaim,
};
