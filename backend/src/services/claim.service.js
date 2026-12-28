const prisma = require("../config/prisma");
const { BadRequestError, ForbiddenError, NotFoundError } = require("../utils/errors");
const { assertCustomerAccess, canTransitionClaim } = require("../utils/access");
const { assertNotSelfApproval, hasPermission } = require("../auth/permissions");
const { generateClaimNumber } = require("../utils/generators");
const { formatMinorUnits, toMinorUnits, toNumber } = require("../utils/money");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { lockPolicyRow } = require("../utils/lock");
const { recordAudit } = require("./audit.service");
const { createNotification, notifyStaff } = require("./notification.service");
const { getConfigNumber } = require("./config.service");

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

// Count each claim once: approved amount for APPROVED / SECOND_APPROVAL_REQUIRED,
// claimed amount for open (PENDING / UNDER_REVIEW), 0 for REJECTED.
function computeUsedCoverageUnits(claims, excludeClaimId = null) {
  let total = 0n;
  for (const c of claims) {
    if (excludeClaimId !== null && c.id === excludeClaimId) continue;
    if (c.status === "APPROVED" || c.status === "SECOND_APPROVAL_REQUIRED") {
      total += toMinorUnits(
        c.approvedAmount !== null && c.approvedAmount !== undefined
          ? c.approvedAmount
          : c.claimAmount
      );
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
  const { claim, policy } = await prisma.$transaction(async (tx) => {
    await lockPolicyRow(tx, data.policyId);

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

    // Check policy status AND dates directly without relying on statusSync job having run.
    const todayMs = toUtcDateOnlyMs(new Date());
    const policyStartMs = toUtcDateOnlyMs(foundPolicy.startDate);
    const policyEndMs = toUtcDateOnlyMs(foundPolicy.endDate);
    if (foundPolicy.status !== "ACTIVE" || todayMs < policyStartMs || todayMs > policyEndMs) {
      throw new BadRequestError(
        `Claims can only be submitted during an active policy term (status: ${foundPolicy.status}, term: ${new Date(policyStartMs).toISOString().slice(0, 10)} to ${new Date(policyEndMs).toISOString().slice(0, 10)})`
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
        createdById: actor.id,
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
  if (!hasPermission(actor.role, "claim:review")) {
    throw new ForbiddenError("Only CLAIMS_OFFICER can review or decide claims");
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

    await lockPolicyRow(tx, existing.policyId);

    // Nobody (including ADMIN or officers) may approve their own claim.
    assertNotSelfApproval(actor.id, existing.createdById, "this claim");

    if (!canTransitionClaim(existing.status, data.status)) {
      throw new BadRequestError(
        `Invalid claim status transition from '${existing.status}' to '${data.status}'`
      );
    }

    const requestedUnits = toMinorUnits(existing.claimAmount);
    const now = new Date();
    let targetStatus = data.status;
    let approvedAmount = existing.approvedAmount !== null ? formatMinorUnits(toMinorUnits(existing.approvedAmount)) : null;
    const updateData = {
      reviewNotes: data.reviewNotes || existing.reviewNotes || null,
      reviewedById: actor.id,
      reviewedAt: now,
    };

    if (data.status === "APPROVED") {
      const limitInr = await getConfigNumber("claims.single_approval_limit_inr", 50000, tx);
      const limitUnits = toMinorUnits(limitInr);
      const approvedUnits =
        data.approvedAmount !== null && data.approvedAmount !== undefined
          ? toMinorUnits(data.approvedAmount)
          : existing.status === "SECOND_APPROVAL_REQUIRED" && existing.approvedAmount !== null
            ? toMinorUnits(existing.approvedAmount)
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
      updateData.approvedAmount = approvedAmount;

      if (existing.status === "SECOND_APPROVAL_REQUIRED") {
        // Above-limit claims require a second, DIFFERENT CLAIMS_OFFICER.
        assertNotSelfApproval(
          actor.id,
          existing.firstApproverId,
          "a second-level claim approval you already gave"
        );
        targetStatus = "APPROVED";
        updateData.secondApproverId = actor.id;
        updateData.secondApprovedAt = now;
      } else if (approvedUnits > limitUnits) {
        targetStatus = "SECOND_APPROVAL_REQUIRED";
        updateData.firstApproverId = actor.id;
        updateData.firstApprovedAt = now;
      } else {
        targetStatus = "APPROVED";
        updateData.firstApproverId = actor.id;
        updateData.firstApprovedAt = now;
      }
    } else if (data.status === "REJECTED") {
      approvedAmount = null;
      updateData.approvedAmount = null;
      if (existing.status === "SECOND_APPROVAL_REQUIRED") {
        assertNotSelfApproval(
          actor.id,
          existing.firstApproverId,
          "a second-level claim decision on a claim you first approved"
        );
      }
    }

    updateData.status = targetStatus;

    const result = await tx.claim.update({
      where: { id },
      data: updateData,
      include: {
        policy: {
          include: {
            customer: {
              include: { user: { select: { id: true, name: true, email: true } } },
            },
          },
        },
        reviewedBy: { select: { id: true, name: true, email: true } },
        firstApprover: { select: { id: true, name: true, email: true } },
        secondApprover: { select: { id: true, name: true, email: true } },
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: `CLAIM_${targetStatus}`,
        entityType: "Claim",
        entityId: id,
        metadata: {
          claimNumber: existing.claimNumber,
          fromStatus: existing.status,
          toStatus: targetStatus,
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
        title: `Claim ${targetStatus.replace(/_/g, " ")}`,
        message: `Your claim ${existing.claimNumber} status is now ${targetStatus.replace(/_/g, " ")}.`,
        entityType: "Claim",
        entityId: id,
      },
      tx
    );

    return result;
  });

  return serializeClaim(updated);
}

async function payoutClaim(actor, id, data, context = {}) {
  if (!hasPermission(actor.role, "claim:payout")) {
    throw new ForbiddenError("Only FINANCE can execute claim payouts");
  }

  const updated = await prisma.$transaction(async (tx) => {
    const existing = await tx.claim.findUnique({
      where: { id },
      include: {
        policy: {
          include: {
            customer: { include: { user: { select: { id: true, name: true } } } },
          },
        },
      },
    });
    if (!existing) throw new NotFoundError("Claim not found");

    await lockPolicyRow(tx, existing.policyId);

    if (existing.status !== "APPROVED") {
      throw new BadRequestError(`Only APPROVED claims can be paid out (current status: ${existing.status})`);
    }
    if (existing.paidAt) {
      throw new BadRequestError("This claim has already been paid out");
    }

    assertNotSelfApproval(actor.id, existing.createdById, "payout for your own claim");
    assertNotSelfApproval(actor.id, existing.firstApproverId, "payout for a claim you approved");
    assertNotSelfApproval(actor.id, existing.secondApproverId, "payout for a claim you approved");

    const result = await tx.claim.update({
      where: { id },
      data: {
        paidById: actor.id,
        paidAt: new Date(),
        payoutRef: data.payoutRef,
        reviewNotes: data.notes ? `${existing.reviewNotes || ""}\nPayout: ${data.notes}`.trim() : existing.reviewNotes,
      },
      include: {
        policy: {
          include: {
            customer: { include: { user: { select: { id: true, name: true, email: true } } } },
          },
        },
        paidBy: { select: { id: true, name: true, email: true } },
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "CLAIM_PAID_OUT",
        entityType: "Claim",
        entityId: id,
        metadata: {
          claimNumber: existing.claimNumber,
          payoutRef: data.payoutRef,
          amount: existing.approvedAmount ?? existing.claimAmount,
        },
        ipAddress: context.ipAddress,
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
  payoutClaim,
  exportClaims,
  serializeClaim,
  computeUsedCoverageUnits,
  assertIncidentDateInPolicyPeriod,
};
