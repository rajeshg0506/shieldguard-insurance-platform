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

const CLAIM_INCLUDE = {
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
  paidBy: { select: { id: true, name: true, email: true } },
  closedBy: { select: { id: true, name: true, email: true } },
  _count: { select: { documents: true, documentRequests: true } },
};

const OPEN_COVERAGE_STATUSES = new Set([
  "PENDING",
  "INTIMATED",
  "DOCUMENTS_PENDING",
  "ASSESSMENT",
  "UNDER_REVIEW",
]);

const APPROVED_COVERAGE_STATUSES = new Set([
  "APPROVED",
  "PARTIALLY_APPROVED",
  "SECOND_APPROVAL_REQUIRED",
  "PAYOUT_PENDING",
  "PAID",
  "CLOSED",
]);

function serializeClaim(claim) {
  if (!claim) return claim;
  return {
    ...claim,
    claimAmount: toNumber(claim.claimAmount),
    approvedAmount:
      claim.approvedAmount !== null && claim.approvedAmount !== undefined
        ? toNumber(claim.approvedAmount)
        : null,
    deductibleApplied: toNumber(claim.deductibleApplied || 0),
    netApprovedAmount:
      claim.netApprovedAmount !== null && claim.netApprovedAmount !== undefined
        ? toNumber(claim.netApprovedAmount)
        : null,
    approvalLimitSnapshot:
      claim.approvalLimitSnapshot !== null && claim.approvalLimitSnapshot !== undefined
        ? toNumber(claim.approvalLimitSnapshot)
        : null,
    firstApprovedAmount:
      claim.firstApprovedAmount !== null && claim.firstApprovedAmount !== undefined
        ? toNumber(claim.firstApprovedAmount)
        : null,
    secondApprovedAmount:
      claim.secondApprovedAmount !== null && claim.secondApprovedAmount !== undefined
        ? toNumber(claim.secondApprovedAmount)
        : null,
    policy: claim.policy
      ? {
          ...claim.policy,
          premiumAmount:
            claim.policy.premiumAmount !== undefined ? toNumber(claim.policy.premiumAmount) : undefined,
          coverageAmount:
            claim.policy.coverageAmount !== undefined ? toNumber(claim.policy.coverageAmount) : undefined,
          deductible:
            claim.policy.deductible !== undefined ? toNumber(claim.policy.deductible) : undefined,
        }
      : undefined,
  };
}

function toUtcDateOnlyMs(date) {
  const d = new Date(date);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function normalizeReason(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function computeUsedCoverageUnits(claims, excludeClaimId = null) {
  let total = 0n;
  for (const c of claims) {
    if (excludeClaimId !== null && c.id === excludeClaimId) continue;
    if (APPROVED_COVERAGE_STATUSES.has(c.status)) {
      const effective =
        c.netApprovedAmount !== null && c.netApprovedAmount !== undefined
          ? c.netApprovedAmount
          : c.approvedAmount !== null && c.approvedAmount !== undefined
            ? c.approvedAmount
            : c.claimAmount;
      total += toMinorUnits(effective);
    } else if (OPEN_COVERAGE_STATUSES.has(c.status)) {
      total += toMinorUnits(c.claimAmount);
    }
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

async function appendClaimHistory(tx, { claimId, fromStatus = null, toStatus, changedById = null, note = null }) {
  if (!tx.claimStatusHistory || typeof tx.claimStatusHistory.create !== "function") return;
  await tx.claimStatusHistory.create({
    data: { claimId, fromStatus, toStatus, changedById, note },
  });
}

function buildClaimWhere(user, query = {}) {
  const where = {};
  const policyFilter = {};

  if (user.role === "CUSTOMER") {
    policyFilter.customer = { userId: user.id };
  } else if (user.role === "AGENT") {
    policyFilter.customer = { agentId: user.id };
  }
  if (query.customerId) policyFilter.customerId = Number(query.customerId);
  if (Object.keys(policyFilter).length > 0) where.policy = policyFilter;
  if (query.policyId) where.policyId = Number(query.policyId);
  if (query.status) where.status = query.status;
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
      include: CLAIM_INCLUDE,
    }),
    prisma.claim.count({ where }),
  ]);

  return buildPaginatedResponse(rows.map(serializeClaim), total, page, limit);
}

async function getClaimById(user, id) {
  const claim = await prisma.claim.findUnique({
    where: { id },
    include: {
      ...CLAIM_INCLUDE,
      documents: { orderBy: { uploadedAt: "desc" } },
      statusHistory: {
        orderBy: { createdAt: "asc" },
        include: { changedBy: { select: { id: true, name: true, role: true } } },
      },
      documentRequests: {
        orderBy: { createdAt: "desc" },
        include: {
          requestedBy: { select: { id: true, name: true, role: true } },
          document: { select: { id: true, fileName: true, category: true } },
        },
      },
    },
  });

  if (!claim) throw new NotFoundError("Claim not found");
  assertCustomerAccess(user, claim.policy.customer);

  const serialized = serializeClaim(claim);
  serialized.documents = (claim.documents || []).map(({ filePath, ...doc }) => doc);
  return serialized;
}

async function getClaimHistory(user, id) {
  const claim = await prisma.claim.findUnique({
    where: { id },
    select: {
      id: true,
      claimNumber: true,
      submissionDate: true,
      status: true,
      policy: { select: { customer: { select: { userId: true, agentId: true } } } },
      statusHistory: {
        orderBy: { createdAt: "asc" },
        include: { changedBy: { select: { id: true, name: true, role: true } } },
      },
    },
  });
  if (!claim) throw new NotFoundError("Claim not found");
  assertCustomerAccess(user, claim.policy.customer);

  const rows = claim.statusHistory || [];
  const enriched = rows.map((row, idx) => {
    const prevMs = idx === 0 ? new Date(claim.submissionDate).getTime() : new Date(rows[idx - 1].createdAt).getTime();
    const curMs = new Date(row.createdAt).getTime();
    const hoursFromPrev = Math.max(0, Math.round(((curMs - prevMs) / 3_600_000) * 100) / 100);
    return { ...row, hoursInPreviousStage: hoursFromPrev };
  });

  return {
    claimId: claim.id,
    claimNumber: claim.claimNumber,
    currentStatus: claim.status,
    history: enriched,
  };
}

async function createClaim(actor, data, context = {}) {
  const txResult = await prisma.$transaction(async (tx) => {
    await lockPolicyRow(tx, data.policyId);

    const foundPolicy = await tx.policy.findUnique({
      where: { id: data.policyId },
      select: {
        id: true,
        policyNumber: true,
        status: true,
        startDate: true,
        endDate: true,
        cancelledAt: true,
        coverageAmount: true,
        deductible: true,
        customerId: true,
      },
    });
    if (!foundPolicy) throw new NotFoundError("Policy not found");

    const customer = await tx.customer.findUnique({
      where: { id: foundPolicy.customerId },
      select: { id: true, userId: true, agentId: true },
    });
    assertCustomerAccess(actor, customer);

    if (!data.incidentDate) throw new BadRequestError("Incident date is required");

    const todayMs = toUtcDateOnlyMs(new Date());
    const policyStartMs = toUtcDateOnlyMs(foundPolicy.startDate);
    const policyEndMs = toUtcDateOnlyMs(foundPolicy.endDate);
    const incidentMs = toUtcDateOnlyMs(data.incidentDate);

    // H Check #2: Allow post-cancellation claims for incidents that occurred INSIDE the covered period
    // (startDate <= incidentDate <= min(cancelledAt, endDate)). Reject incidents after cancellation.
    if (foundPolicy.status === "CANCELLED") {
      const cancelCutoffMs = foundPolicy.cancelledAt
        ? Math.min(policyEndMs, toUtcDateOnlyMs(foundPolicy.cancelledAt))
        : policyEndMs;
      if (incidentMs < policyStartMs || incidentMs > cancelCutoffMs || incidentMs > todayMs) {
        throw new BadRequestError(
          `Claims on a cancelled policy are only allowed for incidents inside the covered period (${new Date(policyStartMs).toISOString().slice(0, 10)} to ${new Date(cancelCutoffMs).toISOString().slice(0, 10)})`
        );
      }
    } else if (foundPolicy.status !== "ACTIVE" || todayMs < policyStartMs || todayMs > policyEndMs) {
      throw new BadRequestError(
        `Claims can only be submitted during an active policy term (status: ${foundPolicy.status}, term: ${new Date(policyStartMs).toISOString().slice(0, 10)} to ${new Date(policyEndMs).toISOString().slice(0, 10)})`
      );
    }

    assertIncidentDateInPolicyPeriod(data.incidentDate, foundPolicy);

    const existingClaims = await tx.claim.findMany({
      where: { policyId: foundPolicy.id },
      select: {
        id: true,
        claimNumber: true,
        status: true,
        claimAmount: true,
        approvedAmount: true,
        netApprovedAmount: true,
        incidentDate: true,
        reason: true,
      },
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

    // Duplicate-claim detection (same policy, same incident UTC date, and matching amount or normalized reason).
    const incDay = new Date(toUtcDateOnlyMs(data.incidentDate)).toISOString().slice(0, 10);
    const normReason = normalizeReason(data.reason);
    let duplicateOfClaimId = null;
    const duplicateFlags = [];
    for (const prev of existingClaims) {
      if (prev.status === "REJECTED") continue;
      if (!prev.incidentDate) continue;
      const prevDay = new Date(toUtcDateOnlyMs(prev.incidentDate)).toISOString().slice(0, 10);
      if (prevDay !== incDay) continue;
      if (toMinorUnits(prev.claimAmount) === requestedUnits) {
        duplicateFlags.push("SAME_INCIDENT_DATE_AND_AMOUNT");
        duplicateOfClaimId = prev.id;
      }
      if (normReason && normalizeReason(prev.reason) === normReason) {
        duplicateFlags.push("SAME_INCIDENT_DATE_AND_REASON");
        duplicateOfClaimId = prev.id;
      }
    }
    const isPotentialDuplicate = duplicateFlags.length > 0;

    // Snapshot approval limit at claim creation so future config edits only affect new claims.
    const limitAtCreation = await getConfigNumber("claims.single_approval_limit_inr", 50000, tx);
    const limitSnapshot = formatMinorUnits(toMinorUnits(limitAtCreation));

    const created = await tx.claim.create({
      data: {
        policyId: data.policyId,
        claimNumber: generateClaimNumber(),
        claimAmount: formatMinorUnits(requestedUnits),
        reason: data.reason,
        incidentDate: data.incidentDate,
        status: "INTIMATED",
        createdById: actor.id,
        approvalLimitSnapshot: limitSnapshot,
        isPotentialDuplicate,
        duplicateOfClaimId,
        duplicateFlags: isPotentialDuplicate ? [...new Set(duplicateFlags)] : null,
      },
      select: { id: true, claimNumber: true },
    });

    await appendClaimHistory(tx, {
      claimId: created.id,
      fromStatus: null,
      toStatus: "INTIMATED",
      changedById: actor.id,
      note: isPotentialDuplicate
        ? `Claim intimated (flagged potential duplicate of claim #${duplicateOfClaimId})`
        : "Claim intimated",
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
          claimAmount: formatMinorUnits(requestedUnits),
          approvalLimitSnapshot: limitSnapshot,
          isPotentialDuplicate,
          duplicateOfClaimId,
          incidentDate: data.incidentDate.toISOString(),
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    if (customer?.userId) {
      await createNotification(
        {
          userId: customer.userId,
          type: "CLAIM_SUBMITTED",
          title: "Claim Intimated",
          message: `Claim ${created.claimNumber} for policy ${foundPolicy.policyNumber} has been intimated.`,
          entityType: "Claim",
          entityId: created.id,
        },
        tx
      );
    }

    return {
      claimId: created.id,
      claimNumber: created.claimNumber,
      policyNumber: foundPolicy.policyNumber,
      isPotentialDuplicate,
    };
  });

  await notifyStaff({
    type: "CLAIM_SUBMITTED",
    title: txResult.isPotentialDuplicate ? "New Claim (Duplicate Flag)" : "New Claim Intimated",
    message: `Claim ${txResult.claimNumber} (${txResult.policyNumber}) is awaiting review.`,
    entityType: "Claim",
    entityId: txResult.claimId,
  });

  const hydrated = await prisma.claim.findUnique({ where: { id: txResult.claimId }, include: CLAIM_INCLUDE });
  return serializeClaim(hydrated);
}

async function reviewClaim(actor, id, data, context = {}) {
  if (!hasPermission(actor.role, "claim:review")) {
    throw new ForbiddenError("Only CLAIMS_OFFICER can review or decide claims");
  }

  let approvalRestarted = false;

  await prisma.$transaction(async (tx) => {
    const existing = await tx.claim.findUnique({
      where: { id },
      select: {
        id: true,
        claimNumber: true,
        policyId: true,
        claimAmount: true,
        approvedAmount: true,
        deductibleApplied: true,
        netApprovedAmount: true,
        approvalLimitSnapshot: true,
        status: true,
        createdById: true,
        reviewNotes: true,
        firstApproverId: true,
        firstApprovedAmount: true,
      },
    });
    if (!existing) throw new NotFoundError("Claim not found");

    await lockPolicyRow(tx, existing.policyId);

    const policy = await tx.policy.findUnique({
      where: { id: existing.policyId },
      select: { id: true, coverageAmount: true, deductible: true, customerId: true },
    });
    const customer = await tx.customer.findUnique({
      where: { id: policy.customerId },
      select: { userId: true },
    });

    assertNotSelfApproval(actor.id, existing.createdById, "this claim");

    if (!canTransitionClaim(existing.status, data.status)) {
      throw new BadRequestError(
        `Invalid claim status transition from '${existing.status}' to '${data.status}'`
      );
    }

    const requestedUnits = toMinorUnits(existing.claimAmount);
    const now = new Date();
    let targetStatus = data.status;
    let auditAction = `CLAIM_${targetStatus}`;
    let approvedAmount =
      existing.approvedAmount !== null && existing.approvedAmount !== undefined
        ? formatMinorUnits(toMinorUnits(existing.approvedAmount))
        : null;

    const updateData = {
      reviewNotes: data.reviewNotes || existing.reviewNotes || null,
      reviewedById: actor.id,
      reviewedAt: now,
    };

    if (data.status === "APPROVED" || data.status === "PARTIALLY_APPROVED") {
      const effectiveLimitInr =
        existing.approvalLimitSnapshot !== null && existing.approvalLimitSnapshot !== undefined
          ? existing.approvalLimitSnapshot
          : await getConfigNumber("claims.single_approval_limit_inr", 50000, tx);
      const limitUnits = toMinorUnits(effectiveLimitInr);

      const grossUnits =
        data.approvedAmount !== null && data.approvedAmount !== undefined
          ? toMinorUnits(data.approvedAmount)
          : existing.status === "SECOND_APPROVAL_REQUIRED" && existing.firstApprovedAmount !== null
            ? toMinorUnits(existing.firstApprovedAmount)
            : requestedUnits;

      if (grossUnits <= 0n) {
        throw new BadRequestError("Approved amount must be greater than zero");
      }
      if (grossUnits > requestedUnits) {
        throw new BadRequestError(
          `Approved amount (${formatMinorUnits(grossUnits)}) cannot exceed requested claim amount (${formatMinorUnits(requestedUnits)})`
        );
      }
      if (data.status === "PARTIALLY_APPROVED" && grossUnits >= requestedUnits) {
        throw new BadRequestError("PARTIALLY_APPROVED amount must be less than the requested claim amount");
      }

      // Apply policy deductible server-side using exact BigInt minor units.
      const policyDeductibleUnits = toMinorUnits(policy.deductible || 0);
      const deductibleAppliedUnits = grossUnits < policyDeductibleUnits ? grossUnits : policyDeductibleUnits;
      const netUnits = grossUnits - deductibleAppliedUnits;
      if (netUnits <= 0n) {
        throw new BadRequestError(
          `Approved amount (${formatMinorUnits(grossUnits)}) does not exceed the policy deductible (${formatMinorUnits(policyDeductibleUnits)}). Reject the claim with a written reason instead.`,
          null,
          "BELOW_DEDUCTIBLE"
        );
      }

      const policyClaims = await tx.claim.findMany({
        where: { policyId: existing.policyId },
        select: { id: true, status: true, claimAmount: true, approvedAmount: true, netApprovedAmount: true },
      });
      const coverageUnits = toMinorUnits(policy.coverageAmount);
      const usedExcludingSelf = computeUsedCoverageUnits(policyClaims, existing.id);
      const remainingUnits = coverageUnits - usedExcludingSelf;
      if (coverageUnits > 0n && netUnits > remainingUnits) {
        const displayRemaining = remainingUnits > 0n ? formatMinorUnits(remainingUnits) : "0.00";
        throw new BadRequestError(
          `Net approved amount (${formatMinorUnits(netUnits)}) exceeds remaining policy coverage (${displayRemaining})`
        );
      }

      approvedAmount = formatMinorUnits(grossUnits);
      updateData.approvedAmount = approvedAmount;
      updateData.deductibleApplied = formatMinorUnits(deductibleAppliedUnits);
      updateData.netApprovedAmount = formatMinorUnits(netUnits);

      if (existing.status === "SECOND_APPROVAL_REQUIRED") {
        assertNotSelfApproval(
          actor.id,
          existing.firstApproverId,
          "a second-level claim approval you already gave"
        );
        const firstUnits = toMinorUnits(existing.firstApprovedAmount ?? existing.approvedAmount);
        if (grossUnits !== firstUnits) {
          approvalRestarted = true;
          auditAction = "CLAIM_APPROVAL_RESTARTED";
          targetStatus = "SECOND_APPROVAL_REQUIRED";
          updateData.firstApproverId = actor.id;
          updateData.firstApprovedAmount = approvedAmount;
          updateData.firstApprovedAt = now;
          updateData.secondApproverId = null;
          updateData.secondApprovedAmount = null;
          updateData.secondApprovedAt = null;
        } else {
          targetStatus = data.status;
          updateData.secondApproverId = actor.id;
          updateData.secondApprovedAmount = approvedAmount;
          updateData.secondApprovedAt = now;
        }
      } else if (netUnits > limitUnits) {
        targetStatus = "SECOND_APPROVAL_REQUIRED";
        updateData.firstApproverId = actor.id;
        updateData.firstApprovedAmount = approvedAmount;
        updateData.firstApprovedAt = now;
      } else {
        targetStatus = data.status;
        updateData.firstApproverId = actor.id;
        updateData.firstApprovedAmount = approvedAmount;
        updateData.firstApprovedAt = now;
      }
    } else if (data.status === "REJECTED") {
      approvedAmount = null;
      updateData.approvedAmount = null;
      updateData.deductibleApplied = "0.00";
      updateData.netApprovedAmount = null;
      if (existing.status === "SECOND_APPROVAL_REQUIRED") {
        assertNotSelfApproval(
          actor.id,
          existing.firstApproverId,
          "a second-level claim decision on a claim you first approved"
        );
      }
    }

    updateData.status = targetStatus;

    await tx.claim.update({ where: { id }, data: updateData, select: { id: true } });

    await appendClaimHistory(tx, {
      claimId: id,
      fromStatus: existing.status,
      toStatus: targetStatus,
      changedById: actor.id,
      note: approvalRestarted
        ? `Approval restarted at gross ${approvedAmount} (was ${existing.firstApprovedAmount})`
        : data.reviewNotes || null,
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: auditAction,
        entityType: "Claim",
        entityId: id,
        metadata: {
          claimNumber: existing.claimNumber,
          fromStatus: existing.status,
          toStatus: targetStatus,
          grossApprovedAmount: approvedAmount,
          deductibleApplied: updateData.deductibleApplied || null,
          netApprovedAmount: updateData.netApprovedAmount || null,
          approvalRestarted,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    if (customer?.userId) {
      await createNotification(
        {
          userId: customer.userId,
          type: "CLAIM_UPDATED",
          title: approvalRestarted
            ? "Claim Approval Restarted"
            : `Claim ${targetStatus.replace(/_/g, " ")}`,
          message: approvalRestarted
            ? `Claim ${existing.claimNumber} amount was revised to ${approvedAmount} and requires confirmation by another officer.`
            : `Your claim ${existing.claimNumber} status is now ${targetStatus.replace(/_/g, " ")}.`,
          entityType: "Claim",
          entityId: id,
        },
        tx
      );
    }
  });

  const hydrated = await prisma.claim.findUnique({ where: { id }, include: CLAIM_INCLUDE });
  return { ...serializeClaim(hydrated), approvalRestarted };
}

async function createDocumentRequest(actor, claimId, data, context = {}) {
  await prisma.$transaction(async (tx) => {
    const claim = await tx.claim.findUnique({
      where: { id: claimId },
      select: { id: true, claimNumber: true, status: true, policyId: true },
    });
    if (!claim) throw new NotFoundError("Claim not found");
    if (["PAID", "CLOSED", "REJECTED"].includes(claim.status)) {
      throw new BadRequestError(`Cannot request documents for a ${claim.status} claim`);
    }

    const reqRow = await tx.claimDocumentRequest.create({
      data: {
        claimId,
        requestedById: actor.id,
        title: data.title,
        description: data.description || null,
        status: "OPEN",
      },
      select: { id: true },
    });

    if (canTransitionClaim(claim.status, "DOCUMENTS_PENDING")) {
      await tx.claim.update({
        where: { id: claimId },
        data: { status: "DOCUMENTS_PENDING" },
        select: { id: true },
      });
      await appendClaimHistory(tx, {
        claimId,
        fromStatus: claim.status,
        toStatus: "DOCUMENTS_PENDING",
        changedById: actor.id,
        note: `Requested document: ${data.title}`,
      });
    }

    const policy = await tx.policy.findUnique({ where: { id: claim.policyId }, select: { customerId: true } });
    const customer = await tx.customer.findUnique({ where: { id: policy.customerId }, select: { userId: true } });

    await recordAudit(
      {
        actorId: actor.id,
        action: "CLAIM_DOCUMENT_REQUESTED",
        entityType: "ClaimDocumentRequest",
        entityId: reqRow.id,
        metadata: { claimId, title: data.title },
        ipAddress: context.ipAddress,
      },
      tx
    );

    if (customer?.userId) {
      await createNotification(
        {
          userId: customer.userId,
          type: "CLAIM_UPDATED",
          title: "Claim Document Requested",
          message: `Please upload '${data.title}' for claim ${claim.claimNumber}.`,
          entityType: "Claim",
          entityId: claimId,
        },
        tx
      );
    }
  });

  return getClaimById(actor, claimId);
}

async function fulfillDocumentRequest(actor, claimId, reqId, data, context = {}) {
  await prisma.$transaction(async (tx) => {
    const claim = await tx.claim.findUnique({
      where: { id: claimId },
      select: { id: true, policyId: true, status: true },
    });
    if (!claim) throw new NotFoundError("Claim not found");

    const policy = await tx.policy.findUnique({ where: { id: claim.policyId }, select: { customerId: true } });
    const customer = await tx.customer.findUnique({
      where: { id: policy.customerId },
      select: { userId: true, agentId: true },
    });
    assertCustomerAccess(actor, customer);

    const docReq = await tx.claimDocumentRequest.findUnique({ where: { id: reqId } });
    if (!docReq || docReq.claimId !== claimId) {
      throw new NotFoundError("Document request not found for this claim");
    }

    const doc = await tx.document.findUnique({
      where: { id: data.documentId },
      select: { id: true, customerId: true },
    });
    if (!doc || doc.customerId !== policy.customerId) {
      throw new BadRequestError("Document must belong to the same policyholder");
    }

    await tx.claimDocumentRequest.update({
      where: { id: reqId },
      data: { status: "SUBMITTED", documentId: doc.id, fulfilledAt: new Date() },
      select: { id: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "CLAIM_DOCUMENT_SUBMITTED",
        entityType: "ClaimDocumentRequest",
        entityId: reqId,
        metadata: { claimId, documentId: doc.id },
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  return getClaimById(actor, claimId);
}

async function payoutClaim(actor, id, data, context = {}) {
  if (!hasPermission(actor.role, "claim:payout")) {
    throw new ForbiddenError("Only FINANCE can execute claim payouts");
  }

  await prisma.$transaction(async (tx) => {
    const existing = await tx.claim.findUnique({
      where: { id },
      select: {
        id: true,
        claimNumber: true,
        policyId: true,
        status: true,
        paidAt: true,
        claimAmount: true,
        approvedAmount: true,
        netApprovedAmount: true,
        deductibleApplied: true,
        reviewNotes: true,
        createdById: true,
        firstApproverId: true,
        secondApproverId: true,
      },
    });
    if (!existing) throw new NotFoundError("Claim not found");

    await lockPolicyRow(tx, existing.policyId);

    const payableStatuses = new Set(["APPROVED", "PARTIALLY_APPROVED", "PAYOUT_PENDING"]);
    if (!payableStatuses.has(existing.status)) {
      throw new BadRequestError(
        `Only APPROVED, PARTIALLY_APPROVED, or PAYOUT_PENDING claims can be paid out (current status: ${existing.status})`
      );
    }
    if (existing.paidAt) throw new BadRequestError("This claim has already been paid out");

    assertNotSelfApproval(actor.id, existing.createdById, "payout for your own claim");
    assertNotSelfApproval(actor.id, existing.firstApproverId, "payout for a claim you approved");
    assertNotSelfApproval(actor.id, existing.secondApproverId, "payout for a claim you approved");

    const payoutAmount = existing.netApprovedAmount ?? existing.approvedAmount ?? existing.claimAmount;

    await tx.claim.update({
      where: { id },
      data: {
        status: "PAID",
        paidById: actor.id,
        paidAt: new Date(),
        payoutRef: data.payoutRef,
        reviewNotes: data.notes
          ? `${existing.reviewNotes || ""}\nPayout: ${data.notes}`.trim()
          : existing.reviewNotes,
      },
      select: { id: true },
    });

    await appendClaimHistory(tx, {
      claimId: id,
      fromStatus: existing.status,
      toStatus: "PAID",
      changedById: actor.id,
      note: `Payout ${data.payoutRef} disbursed (${formatMinorUnits(toMinorUnits(payoutAmount))})`,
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
          amount: formatMinorUnits(toMinorUnits(payoutAmount)),
          deductibleApplied: formatMinorUnits(toMinorUnits(existing.deductibleApplied || 0)),
        },
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  const hydrated = await prisma.claim.findUnique({ where: { id }, include: CLAIM_INCLUDE });
  return serializeClaim(hydrated);
}

async function closeClaim(actor, id, data = {}, context = {}) {
  if (!hasPermission(actor.role, "claim:close")) {
    throw new ForbiddenError("You do not have permission to close claims");
  }

  await prisma.$transaction(async (tx) => {
    const existing = await tx.claim.findUnique({
      where: { id },
      select: { id: true, claimNumber: true, status: true },
    });
    if (!existing) throw new NotFoundError("Claim not found");
    if (!canTransitionClaim(existing.status, "CLOSED")) {
      throw new BadRequestError(`Only PAID claims can be closed (current status: ${existing.status})`);
    }

    await tx.claim.update({
      where: { id },
      data: { status: "CLOSED", closedById: actor.id, closedAt: new Date() },
      select: { id: true },
    });

    await appendClaimHistory(tx, {
      claimId: id,
      fromStatus: existing.status,
      toStatus: "CLOSED",
      changedById: actor.id,
      note: data.note || "Claim closed",
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "CLAIM_CLOSED",
        entityType: "Claim",
        entityId: id,
        metadata: { claimNumber: existing.claimNumber },
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  const hydrated = await prisma.claim.findUnique({ where: { id }, include: CLAIM_INCLUDE });
  return serializeClaim(hydrated);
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
  getClaimHistory,
  createClaim,
  reviewClaim,
  createDocumentRequest,
  fulfillDocumentRequest,
  payoutClaim,
  closeClaim,
  exportClaims,
  serializeClaim,
  computeUsedCoverageUnits,
  assertIncidentDateInPolicyPeriod,
};
