const prisma = require("../config/prisma");
const { BadRequestError, ConflictError, NotFoundError } = require("../utils/errors");
const { assertCustomerAccess } = require("../utils/access");
const { assertNotSelfApproval } = require("../auth/permissions");
const { generateReference } = require("../utils/generators");
const { formatMinorUnits, toMinorUnits, toNumber } = require("../utils/money");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { lockPolicyRow } = require("../utils/lock");
const { recordAudit } = require("./audit.service");
const { createNotification } = require("./notification.service");
const { getConfigNumber, getConfigValue } = require("./config.service");

const DAY_MS = 24 * 60 * 60 * 1000;

function toUtcDayStartMs(date) {
  const d = new Date(date);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function resolveFreelookWindow(policy, freeLookDays, startBasis) {
  const basis = startBasis === "START_DATE" ? "START_DATE" : "ISSUE_DATE";
  const anchorDate =
    basis === "START_DATE"
      ? new Date(policy.startDate)
      : new Date(policy.issuedAt || policy.createdAt || policy.startDate);
  // Inclusive through the end of UTC day (anchorDay + freeLookDays).
  const eligibleUntil = new Date(toUtcDayStartMs(anchorDate) + freeLookDays * DAY_MS + (DAY_MS - 1));
  return { basis, anchorDate, eligibleUntil };
}

const CANCELLATION_INCLUDE = {
  policy: {
    select: {
      id: true,
      policyNumber: true,
      policyType: true,
      status: true,
      customer: { include: { user: { select: { id: true, name: true, email: true } } } },
    },
  },
  requestedBy: { select: { id: true, name: true, role: true } },
  reviewedBy: { select: { id: true, name: true, role: true } },
  payoutBy: { select: { id: true, name: true, role: true } },
};

function serializeCancellation(row) {
  if (!row) return row;
  return {
    ...row,
    policyPremiumPaid: toNumber(row.policyPremiumPaid),
    refundAmount: toNumber(row.refundAmount),
  };
}

async function listCancellations(user, query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = {};
  if (user.role === "CUSTOMER") {
    where.policy = { customer: { userId: user.id } };
  } else if (user.role === "AGENT") {
    where.policy = { customer: { agentId: user.id } };
  }
  if (query.status) where.status = query.status;

  const [rows, total] = await Promise.all([
    prisma.cancellationRequest.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: CANCELLATION_INCLUDE,
    }),
    prisma.cancellationRequest.count({ where }),
  ]);

  return buildPaginatedResponse(rows.map(serializeCancellation), total, page, limit);
}

async function requestFreelookCancellation(actor, policyId, data, context = {}) {
  const now = new Date();
  const createdId = await prisma.$transaction(async (tx) => {
    await lockPolicyRow(tx, policyId);
    const policy = await tx.policy.findUnique({
      where: { id: policyId },
      select: {
        id: true,
        policyNumber: true,
        policyType: true,
        status: true,
        startDate: true,
        issuedAt: true,
        createdAt: true,
        paymentConfirmedAt: true,
        customerId: true,
      },
    });
    if (!policy) throw new NotFoundError("Policy not found");

    const customer = await tx.customer.findUnique({
      where: { id: policy.customerId },
      select: { id: true, userId: true, agentId: true },
    });
    assertCustomerAccess(actor, customer);

    if (policy.status !== "ACTIVE") {
      throw new BadRequestError(
        `Free-look cancellation is only available for ACTIVE policies (current status: ${policy.status})`,
        null,
        "FREELOOK_NOT_ACTIVE"
      );
    }

    const typeKey = String(policy.policyType || "").trim().toLowerCase();
    if (typeKey !== "life" && typeKey !== "health") {
      throw new BadRequestError(
        `Free-look cancellation applies only to Health and Life policies (this policy is ${policy.policyType})`,
        null,
        "FREELOOK_NOT_APPLICABLE"
      );
    }

    const [freeLookDays, rawBasis] = await Promise.all([
      getConfigNumber("policy.freelook_days_life_health", 30, tx),
      getConfigValue("policy.freelook_start_basis", tx),
    ]);
    const { basis, anchorDate, eligibleUntil } = resolveFreelookWindow(policy, freeLookDays, rawBasis);
    if (now > eligibleUntil) {
      throw new BadRequestError(
        `Free-look window (${freeLookDays} days from ${basis === "START_DATE" ? "policy start date" : "policy issue date"} ${anchorDate.toISOString().slice(0, 10)}) expired on ${eligibleUntil.toISOString().slice(0, 10)}`,
        null,
        "FREELOOK_EXPIRED"
      );
    }

    const existingReq = await tx.cancellationRequest.findFirst({
      where: { policyId: policy.id, status: { in: ["PENDING_REVIEW", "APPROVED_PENDING_PAYOUT"] } },
      select: { id: true, requestNumber: true },
    });
    if (existingReq) {
      throw new ConflictError(`Cancellation request ${existingReq.requestNumber} is already open for this policy`);
    }

    // Server computes exact refundable balance strictly from verified PAID payments minus prior refunds.
    const paidPayments = await tx.premiumPayment.findMany({
      where: { policyId: policy.id, paymentStatus: "PAID" },
      select: { amount: true, refundedAmount: true },
    });
    let paidUnits = 0n;
    let refundedUnits = 0n;
    for (const p of paidPayments) {
      paidUnits += toMinorUnits(p.amount);
      refundedUnits += toMinorUnits(p.refundedAmount || 0);
    }
    const refundableUnits = paidUnits > refundedUnits ? paidUnits - refundedUnits : 0n;

    const created = await tx.cancellationRequest.create({
      data: {
        requestNumber: generateReference("CNX"),
        policyId: policy.id,
        requestedById: actor.id,
        cancellationType: "FREE_LOOK",
        reason: data.reason,
        anchorBasis: basis,
        anchorDate,
        eligibleUntil,
        policyPremiumPaid: formatMinorUnits(paidUnits),
        refundAmount: formatMinorUnits(refundableUnits),
        status: "PENDING_REVIEW",
      },
      select: { id: true, requestNumber: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "FREELOOK_CANCELLATION_REQUESTED",
        entityType: "CancellationRequest",
        entityId: created.id,
        metadata: {
          requestNumber: created.requestNumber,
          policyNumber: policy.policyNumber,
          anchorBasis: basis,
          anchorDate: anchorDate.toISOString().slice(0, 10),
          eligibleUntil: eligibleUntil.toISOString().slice(0, 10),
          refundAmount: formatMinorUnits(refundableUnits),
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return created.id;
  });

  const hydrated = await prisma.cancellationRequest.findUnique({
    where: { id: createdId },
    include: CANCELLATION_INCLUDE,
  });
  return serializeCancellation(hydrated);
}

async function reviewCancellation(actor, id, data, context = {}) {
  await prisma.$transaction(async (tx) => {
    const existing = await tx.cancellationRequest.findUnique({
      where: { id },
      select: { id: true, requestNumber: true, policyId: true, requestedById: true, status: true, reason: true },
    });
    if (!existing) throw new NotFoundError("Cancellation request not found");
    if (existing.status !== "PENDING_REVIEW") {
      throw new BadRequestError(`Request in status '${existing.status}' cannot be reviewed`);
    }
    assertNotSelfApproval(actor.id, existing.requestedById, "a cancellation request you submitted");

    await lockPolicyRow(tx, existing.policyId);
    const now = new Date();
    await tx.cancellationRequest.update({
      where: { id },
      data: {
        status: data.status,
        reviewedById: actor.id,
        reviewedAt: now,
        reviewNotes: data.reviewNotes || null,
      },
      select: { id: true },
    });

    const policy = await tx.policy.findUnique({
      where: { id: existing.policyId },
      select: { policyNumber: true, customerId: true },
    });

    if (data.status === "APPROVED_PENDING_PAYOUT") {
      // H4: Block cancellation while any claim is APPROVED, PARTIALLY_APPROVED, or PAYOUT_PENDING.
      const blockingClaims = await tx.claim.count({
        where: {
          policyId: existing.policyId,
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
        where: { id: existing.policyId },
        data: {
          status: "CANCELLED",
          cancellationReason: `Free-look cancellation (${existing.requestNumber}): ${existing.reason}`,
          cancelledAt: now,
        },
        select: { id: true },
      });
      await tx.premiumSchedule.updateMany({
        where: { policyId: existing.policyId, status: { in: ["UPCOMING", "DUE", "GRACE"] } },
        data: { status: "VOID" },
      });
      await tx.paymentAttempt.updateMany({
        where: { policyId: existing.policyId, status: { in: ["CREATED", "PENDING"] } },
        data: { status: "EXPIRED", openScheduleId: null, failureReason: "Policy cancelled" },
      });
      await tx.commission.updateMany({
        where: { policyId: existing.policyId, status: "EARNED" },
        data: { status: "HELD" },
      });
    }

    const customer = await tx.customer.findUnique({
      where: { id: policy.customerId },
      select: { userId: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: data.status === "APPROVED_PENDING_PAYOUT" ? "FREELOOK_APPROVED" : "FREELOOK_REJECTED",
        entityType: "CancellationRequest",
        entityId: id,
        metadata: { requestNumber: existing.requestNumber, policyNumber: policy.policyNumber },
        ipAddress: context.ipAddress,
      },
      tx
    );

    if (customer?.userId) {
      await createNotification(
        {
          userId: customer.userId,
          type: "POLICY_CANCELLED",
          title:
            data.status === "APPROVED_PENDING_PAYOUT"
              ? "Free-Look Cancellation Approved"
              : "Free-Look Cancellation Rejected",
          message:
            data.status === "APPROVED_PENDING_PAYOUT"
              ? `Policy ${policy.policyNumber} is cancelled. Your refund request is queued with Finance.`
              : `Free-look cancellation ${existing.requestNumber} was rejected: ${data.reviewNotes}`,
          entityType: "Policy",
          entityId: existing.policyId,
        },
        tx
      );
    }
  });

  const hydrated = await prisma.cancellationRequest.findUnique({
    where: { id },
    include: CANCELLATION_INCLUDE,
  });
  return serializeCancellation(hydrated);
}

async function payoutCancellationRefund(actor, id, data, context = {}) {
  await prisma.$transaction(async (tx) => {
    const existing = await tx.cancellationRequest.findUnique({
      where: { id },
      select: {
        id: true,
        requestNumber: true,
        policyId: true,
        requestedById: true,
        reviewedById: true,
        status: true,
        refundAmount: true,
      },
    });
    if (!existing) throw new NotFoundError("Cancellation request not found");
    if (existing.status !== "APPROVED_PENDING_PAYOUT") {
      throw new BadRequestError(`Only APPROVED_PENDING_PAYOUT requests can be refunded (current: ${existing.status})`);
    }
    assertNotSelfApproval(actor.id, existing.requestedById, "a refund for your own request");
    assertNotSelfApproval(actor.id, existing.reviewedById, "a refund for a cancellation you approved");

    await lockPolicyRow(tx, existing.policyId);
    const now = new Date();
    await tx.cancellationRequest.update({
      where: { id },
      data: {
        status: "REFUND_PAID",
        payoutById: actor.id,
        payoutAt: now,
        payoutRef: data.payoutRef,
        reviewNotes: data.notes ? `Refund: ${data.notes}` : undefined,
      },
      select: { id: true },
    });

    // Allocate refund back onto verified PAID PremiumPayment records.
    let remainingUnits = toMinorUnits(existing.refundAmount);
    const paidRows = await tx.premiumPayment.findMany({
      where: { policyId: existing.policyId, paymentStatus: "PAID" },
      orderBy: { paymentDate: "desc" },
      select: { id: true, amount: true, refundedAmount: true },
    });
    for (const p of paidRows) {
      if (remainingUnits <= 0n) break;
      const paidU = toMinorUnits(p.amount);
      const prevRefU = toMinorUnits(p.refundedAmount || 0);
      const availU = paidU > prevRefU ? paidU - prevRefU : 0n;
      if (availU <= 0n) continue;
      const takeU = remainingUnits < availU ? remainingUnits : availU;
      await tx.premiumPayment.update({
        where: { id: p.id },
        data: {
          refundedAmount: formatMinorUnits(prevRefU + takeU),
          refundRef: data.payoutRef,
          refundedById: actor.id,
          refundedAt: now,
        },
        select: { id: true },
      });
      await tx.paymentRefund.create({
        data: {
          paymentId: p.id,
          amount: formatMinorUnits(takeU),
          source: "FREELOOK",
          reference: data.payoutRef,
          createdById: actor.id,
          processedAt: now,
        },
      });
      remainingUnits -= takeU;
    }

    await tx.commission.updateMany({
      where: { policyId: existing.policyId, status: { in: ["EARNED", "HELD"] } },
      data: { status: "REVERSED" },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "FREELOOK_REFUND_PAID",
        entityType: "CancellationRequest",
        entityId: id,
        metadata: {
          requestNumber: existing.requestNumber,
          payoutRef: data.payoutRef,
          refundAmount: formatMinorUnits(toMinorUnits(existing.refundAmount)),
        },
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  const hydrated = await prisma.cancellationRequest.findUnique({
    where: { id },
    include: CANCELLATION_INCLUDE,
  });
  return serializeCancellation(hydrated);
}

async function requestUnderwriterCancellation(actor, policyId, data, context = {}) {
  const now = new Date();
  const cType = data.cancellationType === "NON_DISCLOSURE" ? "UNDERWRITER_NON_DISCLOSURE" : "UNDERWRITER_FRAUD";
  const createdId = await prisma.$transaction(async (tx) => {
    await lockPolicyRow(tx, policyId);
    const policy = await tx.policy.findUnique({
      where: { id: policyId },
      select: {
        id: true,
        policyNumber: true,
        policyType: true,
        status: true,
        startDate: true,
        issuedAt: true,
        createdAt: true,
        customerId: true,
      },
    });
    if (!policy) throw new NotFoundError("Policy not found");
    if (policy.status !== "ACTIVE") {
      throw new BadRequestError(`Only ACTIVE policies can be cancelled for fraud/non-disclosure (current: ${policy.status})`);
    }

    const existingReq = await tx.cancellationRequest.findFirst({
      where: { policyId: policy.id, status: { in: ["PENDING_REVIEW", "APPROVED_PENDING_PAYOUT"] } },
      select: { id: true, requestNumber: true },
    });
    if (existingReq) {
      throw new ConflictError(`Cancellation request ${existingReq.requestNumber} is already open for this policy`);
    }

    const [freeLookDays, rawBasis] = await Promise.all([
      getConfigNumber("policy.freelook_days_life_health", 30, tx),
      getConfigValue("policy.freelook_start_basis", tx),
    ]);
    const { basis, anchorDate, eligibleUntil } = resolveFreelookWindow(policy, freeLookDays, rawBasis);

    const paidPayments = await tx.premiumPayment.findMany({
      where: { policyId: policy.id, paymentStatus: "PAID" },
      select: { amount: true, refundedAmount: true },
    });
    let paidUnits = 0n;
    let refundedUnits = 0n;
    for (const p of paidPayments) {
      paidUnits += toMinorUnits(p.amount);
      refundedUnits += toMinorUnits(p.refundedAmount || 0);
    }
    const refundableUnits = paidUnits > refundedUnits ? paidUnits - refundedUnits : 0n;

    const created = await tx.cancellationRequest.create({
      data: {
        requestNumber: generateReference("CNX"),
        policyId: policy.id,
        requestedById: actor.id,
        cancellationType: cType,
        reason: data.reason,
        anchorBasis: basis,
        anchorDate,
        eligibleUntil,
        policyPremiumPaid: formatMinorUnits(paidUnits),
        refundAmount: formatMinorUnits(refundableUnits),
        status: "PENDING_REVIEW",
      },
      select: { id: true, requestNumber: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "UNDERWRITER_CANCELLATION_REQUESTED",
        entityType: "CancellationRequest",
        entityId: created.id,
        metadata: {
          requestNumber: created.requestNumber,
          policyNumber: policy.policyNumber,
          cancellationType: cType,
          refundAmount: formatMinorUnits(refundableUnits),
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return created.id;
  });

  const hydrated = await prisma.cancellationRequest.findUnique({
    where: { id: createdId },
    include: CANCELLATION_INCLUDE,
  });
  return serializeCancellation(hydrated);
}

module.exports = {
  resolveFreelookWindow,
  listCancellations,
  requestFreelookCancellation,
  requestUnderwriterCancellation,
  reviewCancellation,
  payoutCancellationRefund,
};
