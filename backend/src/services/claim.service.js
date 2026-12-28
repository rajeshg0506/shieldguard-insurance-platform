const prisma = require("../config/prisma");
const { BadRequestError, ForbiddenError, NotFoundError } = require("../utils/errors");
const { assertCustomerAccess, canTransitionClaim, isAdmin } = require("../utils/access");
const { generateClaimNumber } = require("../utils/generators");
const { formatMinorUnits, toMinorUnits, toNumber } = require("../utils/money");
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

function toUtcDateOnlyMs(date) {
  const d = new Date(date);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

// Count each claim once: approved amount for APPROVED, claimed amount for open, 0 for REJECTED.
function computeUsedCoverageUnits(claims, excludeClaimId = null) {
  let total = 0n;
  for (const c of claims) {
    if (excludeClaimId !== null && c.id === excludeClaimId) continue;
    if (c.status === "APPROVED") {
      total += toMinorUnits(c.approvedAmount !== null && c.approvedAmount !== undefined ? c.approvedAmount : c.claimAmount);
    } else if (c.status === "PENDING" || c.status === "UNDER_REVIEW") {
      total += toMinorUnits(c.claimAmount);
    }
    // REJECTED contributes 0
  }
  return total;
}

function assertIncidentDateInPolicyPeriod(incidentDate, policy) {
  const incMs = toUtcDateOnlyMs(incidentDate);
  const startMs = toUtcDateOnlyMs(policy.startDate);
  const endMs = toUtcDateOnlyMs(policy.endDate);
  const todayMs = toUtcDateOnlyMs(new Date());

  if (incMs > todayMs) {
    throw new BadRequestError("Incident date cannot be in the future");
  }
  if (incMs < startMs || incMs > endMs) {
    throw new BadRequestError(
      `Incident date must fall within the policy period (${new Date(startMs).toISOString().slice(0, 10)} to ${new Date(endMs).toISOString().slice(0, 10)})`
    );
  }
}

function buildClaimWhere(user, query = {}) {
  const where = {};
  const policyFilter = {};

  if (user.role === "CUSTOMER") {
    policyFilter.customer = { userId: user.id };
  } else if (user.role === "AGENT") {
    policyFilter.customer = { agentId: user.id };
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

  const { claim, policy } = await prisma.$transaction(async (tx) => {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw`SELECT id FROM "Policy" WHERE id = ${data.policyId} FOR UPDATE`;
    }

    const foundPolicy = await tx.policy.findUnique({
      where: { id: data.policyId },
      include: {
        customer: {
          include: { user: { select: { id: true, name: true, email: true } } },
        },
      },
    });

    if (!foundPolicy) {
      throw new NotFoundError("Policy not found");
    }

    assertCustomerAccess(actor, foundPolicy.customer);

    if (foundPolicy.status !== "ACTIVE") {
      throw new BadRequestError(
        `Claims can only be submitted on ACTIVE policies (current status: ${foundPolicy.status})`
      );
    }

    if (!data.incidentDate) {
      throw new BadRequestError("Incident date is required");
    }
    assertIncidentDateInPolicyPeriod(data.incidentDate, foundPolicy);

    const existingClaims = await tx.claim.findMany({
      where: { policyId: foundPolicy.id },
      select: { id: true, status: true, claimAmount: true, approvedAmount: true },
    });

    const coverageUnits = toMinorUnits(foundPolicy.coverageAmount);
    const usedUnits = computeUsedCoverageUnits(existingClaims);
    const remainingUnits = coverageUnits - usedUnits;
    const requestedUnits = toMinorUnits(data.claimAmount);

    if (coverageUnits > 0n && requestedUnits > remainingUnits) {
      const displayRemaining = remainingUnits > 0n ? formatMinorUnits(remainingUnits) : "0.00";
      throw new BadRequestError(
        `Claim amount (${formatMinorUnits(requestedUnits)}) exceeds remaining policy coverage (${displayRemaining})`
      );
    }

    const created = await tx.claim.create({
      data: {
        policyId: data.policyId,
        claimNumber: generateClaimNumber(),
        claimAmount: formatMinorUnits(requestedUnits),
        reason: data.reason,
        incidentDate: data.incidentDate,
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
          policyNumber: foundPolicy.policyNumber,
          claimAmount: data.claimAmount,
          incidentDate: data.incidentDate.toISOString(),
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    await createNotification(
      {
        userId: foundPolicy.customer.userId,
        type: "CLAIM_SUBMITTED",
        title: "Claim Submitted",
        message: `Claim ${created.claimNumber} for policy ${foundPolicy.policyNumber} has been submitted for review.`,
        entityType: "Claim",
        entityId: created.id,
      },
      tx
    );

    return { claim: created, policy: foundPolicy };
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
  if (!isAdmin(actor)) {
    throw new ForbiddenError("Only ADMIN can review or decide claims");
  }

  const updated = await prisma.$transaction(async (tx) => {
    const existing = await tx.claim.findUnique({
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

    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw`SELECT id FROM "Policy" WHERE id = ${existing.policyId} FOR UPDATE`;
    }

    assertCustomerAccess(actor, existing.policy.customer);

    if (!canTransitionClaim(existing.status, data.status)) {
      throw new BadRequestError(
        `Invalid claim status transition from '${existing.status}' to '${data.status}'`
      );
    }

    const requestedUnits = toMinorUnits(existing.claimAmount);
    let approvedAmount = null;

    if (data.status === "APPROVED") {
      const approvedUnits =
        data.approvedAmount !== null && data.approvedAmount !== undefined
          ? toMinorUnits(data.approvedAmount)
          : requestedUnits;

      if (approvedUnits <= 0n) {
        throw new BadRequestError("Approved amount must be greater than zero");
      }
      if (approvedUnits > requestedUnits) {
        throw new BadRequestError(
          `Approved amount (${formatMinorUnits(approvedUnits)}) cannot exceed requested claim amount (${formatMinorUnits(requestedUnits)})`
        );
      }

      // Re-verify remaining coverage excluding this claim so each claim is counted exactly once.
      const policyClaims = await tx.claim.findMany({
        where: { policyId: existing.policyId },
        select: { id: true, status: true, claimAmount: true, approvedAmount: true },
      });
      const coverageUnits = toMinorUnits(existing.policy.coverageAmount);
      const usedExcludingSelf = computeUsedCoverageUnits(policyClaims, existing.id);
      const remainingUnits = coverageUnits - usedExcludingSelf;
      if (coverageUnits > 0n && approvedUnits > remainingUnits) {
        const displayRemaining = remainingUnits > 0n ? formatMinorUnits(remainingUnits) : "0.00";
        throw new BadRequestError(
          `Approved amount (${formatMinorUnits(approvedUnits)}) exceeds remaining policy coverage (${displayRemaining})`
        );
      }

      approvedAmount = formatMinorUnits(approvedUnits);
    }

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
  computeUsedCoverageUnits,
  assertIncidentDateInPolicyPeriod,
};
