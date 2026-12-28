const prisma = require("../config/prisma");
const { BadRequestError, ConflictError, ForbiddenError, NotFoundError } = require("../utils/errors");
const { assertCustomerAccess } = require("../utils/access");
const { assertNotSelfApproval, hasPermission } = require("../auth/permissions");
const { generateReceiptNumber } = require("../utils/generators");
const {
  divideMinorUnitsRoundHalfUp,
  formatMinorUnits,
  toMinorUnits,
  toNumber,
} = require("../utils/money");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { lockPolicyRow } = require("../utils/lock");
const { recordAudit } = require("./audit.service");
const { createNotification } = require("./notification.service");
const { getConfigNumber } = require("./config.service");

function serializePayment(payment) {
  const isPastDue =
    payment.paymentStatus === "PENDING" &&
    payment.dueDate &&
    new Date(payment.dueDate) < new Date();
  return {
    ...payment,
    isPastDue: Boolean(isPastDue),
    amount: toNumber(payment.amount),
    policy: payment.policy
      ? {
          ...payment.policy,
          premiumAmount:
            payment.policy.premiumAmount !== undefined
              ? toNumber(payment.policy.premiumAmount)
              : undefined,
          coverageAmount:
            payment.policy.coverageAmount !== undefined
              ? toNumber(payment.policy.coverageAmount)
              : undefined,
        }
      : undefined,
  };
}

function deriveBillingPeriod(billingCycle, date = new Date()) {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  if (billingCycle === "MONTHLY") {
    return `${year}-${String(month).padStart(2, "0")}`;
  }
  if (billingCycle === "QUARTERLY") {
    const quarter = Math.floor((month - 1) / 3) + 1;
    return `${year}-Q${quarter}`;
  }
  return String(year);
}

function isValidPeriodForCycle(period, billingCycle) {
  if (billingCycle === "MONTHLY") return /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
  if (billingCycle === "QUARTERLY") return /^\d{4}-Q[1-4]$/.test(period);
  return /^\d{4}$/.test(period);
}

function toUtcDateOnlyMs(date) {
  const d = new Date(date);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function getBillingPeriodRange(period, billingCycle) {
  if (billingCycle === "MONTHLY") {
    const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(period);
    if (!m) return null;
    const year = Number(m[1]);
    const monthIdx = Number(m[2]) - 1;
    const startMs = Date.UTC(year, monthIdx, 1);
    const endMs = Date.UTC(year, monthIdx + 1, 0);
    return { startMs, endMs };
  }
  if (billingCycle === "QUARTERLY") {
    const m = /^(\d{4})-Q([1-4])$/.exec(period);
    if (!m) return null;
    const year = Number(m[1]);
    const quarter = Number(m[2]);
    const startMonthIdx = (quarter - 1) * 3;
    const startMs = Date.UTC(year, startMonthIdx, 1);
    const endMs = Date.UTC(year, startMonthIdx + 3, 0);
    return { startMs, endMs };
  }
  const m = /^(\d{4})$/.exec(period);
  if (!m) return null;
  const year = Number(m[1]);
  return {
    startMs: Date.UTC(year, 0, 1),
    endMs: Date.UTC(year, 11, 31),
  };
}

function assertBillingPeriodInPolicyTerm(period, policy) {
  const range = getBillingPeriodRange(period, policy.billingCycle);
  if (!range) {
    throw new BadRequestError(
      `Billing period '${period}' does not match policy billing cycle '${policy.billingCycle}'`
    );
  }
  const policyStartMs = toUtcDateOnlyMs(policy.startDate);
  const policyEndMs = toUtcDateOnlyMs(policy.endDate);

  if (range.endMs < policyStartMs || range.startMs > policyEndMs) {
    const startIso = new Date(policyStartMs).toISOString().slice(0, 10);
    const endIso = new Date(policyEndMs).toISOString().slice(0, 10);
    throw new BadRequestError(
      `Billing period '${period}' falls outside the policy term (${startIso} to ${endIso})`
    );
  }
}

function computeInstallmentAmountString(policy) {
  const premiumUnits = toMinorUnits(policy.premiumAmount);
  const divisor =
    policy.billingCycle === "MONTHLY" ? 12 : policy.billingCycle === "QUARTERLY" ? 4 : 1;
  const installmentUnits = divideMinorUnitsRoundHalfUp(premiumUnits, divisor);
  if (installmentUnits <= 0n) {
    throw new BadRequestError("Policy installment amount must be greater than zero");
  }
  return formatMinorUnits(installmentUnits);
}

function computeDefaultDueDate(now = new Date()) {
  return new Date(now.getTime() + 15 * 24 * 60 * 60 * 1000);
}

async function syncOverduePayments() {
  const now = new Date();
  await prisma.premiumPayment.updateMany({
    where: {
      paymentStatus: "PENDING",
      dueDate: { lt: now },
    },
    data: { paymentStatus: "OVERDUE" },
  });
}

function buildPaymentWhere(user, query = {}) {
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
  if (query.paymentStatus) {
    where.paymentStatus = query.paymentStatus;
  }
  if (query.paymentMethod) {
    where.paymentMethod = query.paymentMethod;
  }
  if (query.search) {
    where.OR = [
      { receiptNumber: { contains: query.search, mode: "insensitive" } },
      { transactionRef: { contains: query.search, mode: "insensitive" } },
      { billingPeriod: { contains: query.search, mode: "insensitive" } },
      { policy: { policyNumber: { contains: query.search, mode: "insensitive" } } },
      { policy: { customer: { user: { name: { contains: query.search, mode: "insensitive" } } } } },
    ];
  }

  return where;
}

async function listPayments(user, query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = buildPaymentWhere(user, query);

  const [rows, total] = await Promise.all([
    prisma.premiumPayment.findMany({
      where,
      skip,
      take: limit,
      orderBy: { paymentDate: "desc" },
      include: {
        policy: {
          include: {
            customer: {
              include: { user: { select: { id: true, name: true, email: true } } },
            },
          },
        },
      },
    }),
    prisma.premiumPayment.count({ where }),
  ]);

  return buildPaginatedResponse(rows.map(serializePayment), total, page, limit);
}

async function getPaymentById(user, id) {
  const payment = await prisma.premiumPayment.findUnique({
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

  if (!payment) {
    throw new NotFoundError("Payment record not found");
  }

  assertCustomerAccess(user, payment.policy.customer);
  return serializePayment(payment);
}

function assertPolicyActiveByDate(policy, now = new Date()) {
  const todayMs = toUtcDateOnlyMs(now);
  const startMs = toUtcDateOnlyMs(policy.startDate);
  const endMs = toUtcDateOnlyMs(policy.endDate);
  if (policy.status !== "ACTIVE" || todayMs < startMs || todayMs > endMs) {
    throw new BadRequestError(
      `Payments can only be created during an active policy term (status: ${policy.status}, term: ${new Date(startMs).toISOString().slice(0, 10)} to ${new Date(endMs).toISOString().slice(0, 10)})`
    );
  }
}

async function createPayment(actor, data, context = {}) {
  const now = new Date();

  const payment = await prisma.$transaction(async (tx) => {
    await lockPolicyRow(tx, data.policyId);

    const policy = await tx.policy.findUnique({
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
    assertPolicyActiveByDate(policy, now);

    const billingPeriod = data.billingPeriod || deriveBillingPeriod(policy.billingCycle, now);
    if (!isValidPeriodForCycle(billingPeriod, policy.billingCycle)) {
      throw new BadRequestError(
        `Billing period '${billingPeriod}' does not match policy billing cycle '${policy.billingCycle}'`
      );
    }
    assertBillingPeriodInPolicyTerm(billingPeriod, policy);

    const existingForPeriod = await tx.premiumPayment.findFirst({
      where: {
        policyId: policy.id,
        billingPeriod,
      },
      select: { id: true, receiptNumber: true, paymentStatus: true },
    });

    if (existingForPeriod) {
      if (existingForPeriod.paymentStatus === "PAID") {
        throw new ConflictError(
          `Billing period ${billingPeriod} has already been paid (${existingForPeriod.receiptNumber})`,
          "PERIOD_ALREADY_PAID"
        );
      }
      throw new ConflictError(
        `An open payment (${existingForPeriod.receiptNumber}) already exists for billing period ${billingPeriod}`,
        "DUPLICATE_PENDING_PAYMENT"
      );
    }

    const serverAmount = computeInstallmentAmountString(policy);
    const dueDate = computeDefaultDueDate(now);

    const created = await tx.premiumPayment.create({
      data: {
        policyId: policy.id,
        receiptNumber: generateReceiptNumber(),
        billingPeriod,
        amount: serverAmount,
        dueDate,
        paymentDate: now,
        paymentStatus: "PENDING",
        paymentMethod: data.paymentMethod || "BANK_TRANSFER",
        transactionRef: null,
        notes: data.notes || null,
        isOffline: false,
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
        action: "PAYMENT_REQUEST_CREATED",
        entityType: "PremiumPayment",
        entityId: created.id,
        metadata: {
          receiptNumber: created.receiptNumber,
          policyNumber: policy.policyNumber,
          billingPeriod,
          amount: serverAmount,
          status: "PENDING",
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    await createNotification(
      {
        userId: policy.customer.userId,
        type: "PAYMENT_RECEIVED",
        title: "Pending Payment Created",
        message: `Payment ${created.receiptNumber} (${billingPeriod}) for policy ${policy.policyNumber} is pending verification.`,
        entityType: "PremiumPayment",
        entityId: created.id,
      },
      tx
    );

    return created;
  });

  return serializePayment(payment);
}

async function exportPayments(user, query = {}) {
  const where = buildPaymentWhere(user, query);
  const rows = await prisma.premiumPayment.findMany({
    where,
    orderBy: { paymentDate: "desc" },
    include: {
      policy: {
        include: {
          customer: { include: { user: { select: { name: true, email: true } } } },
        },
      },
    },
  });
  return rows.map(serializePayment);
}

async function recordOfflinePayment(actor, data, context = {}) {
  if (!hasPermission(actor.role, "payment:record_offline")) {
    throw new ForbiddenError("Only FINANCE can record offline payments");
  }

  const now = new Date();
  const payment = await prisma.$transaction(async (tx) => {
    await lockPolicyRow(tx, data.policyId);

    const policy = await tx.policy.findUnique({
      where: { id: data.policyId },
      include: { customer: { include: { user: { select: { id: true, name: true, email: true } } } } },
    });
    if (!policy) throw new NotFoundError("Policy not found");
    assertPolicyActiveByDate(policy, now);

    const proofDoc = await tx.document.findUnique({
      where: { id: data.proofDocumentId },
      select: { id: true, customerId: true, policyId: true },
    });
    if (!proofDoc || proofDoc.customerId !== policy.customerId) {
      throw new BadRequestError("Proof document must exist and belong to this policyholder");
    }

    const billingPeriod = data.billingPeriod || deriveBillingPeriod(policy.billingCycle, now);
    assertBillingPeriodInPolicyTerm(billingPeriod, policy);

    const existingForPeriod = await tx.premiumPayment.findFirst({
      where: { policyId: policy.id, billingPeriod },
      select: { id: true, receiptNumber: true, paymentStatus: true },
    });
    if (existingForPeriod) {
      throw new ConflictError(
        existingForPeriod.paymentStatus === "PAID"
          ? `Billing period ${billingPeriod} is already paid (${existingForPeriod.receiptNumber})`
          : `An open payment (${existingForPeriod.receiptNumber}) already exists for billing period ${billingPeriod}`,
        existingForPeriod.paymentStatus === "PAID" ? "PERIOD_ALREADY_PAID" : "DUPLICATE_PENDING_PAYMENT"
      );
    }

    const serverAmount = computeInstallmentAmountString(policy);
    const created = await tx.premiumPayment.create({
      data: {
        policyId: policy.id,
        receiptNumber: generateReceiptNumber(),
        billingPeriod,
        amount: serverAmount,
        dueDate: computeDefaultDueDate(now),
        paymentDate: now,
        paymentStatus: "PENDING",
        paymentMethod: data.paymentMethod,
        transactionRef: data.transactionRef,
        proofDocumentId: proofDoc.id,
        isOffline: true,
        createdById: actor.id,
        recordedById: actor.id,
        notes: data.notes || null,
      },
      include: {
        policy: { include: { customer: { include: { user: { select: { id: true, name: true, email: true } } } } } },
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "PAYMENT_OFFLINE_RECORDED",
        entityType: "PremiumPayment",
        entityId: created.id,
        metadata: {
          receiptNumber: created.receiptNumber,
          billingPeriod,
          amount: serverAmount,
          transactionRef: data.transactionRef,
          proofDocumentId: proofDoc.id,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return created;
  });

  return serializePayment(payment);
}

async function verifyOfflinePayment(actor, id, data = {}, context = {}) {
  if (!hasPermission(actor.role, "payment:verify_offline")) {
    throw new ForbiddenError("Only FINANCE can verify offline payments");
  }

  const updated = await prisma.$transaction(async (tx) => {
    const existing = await tx.premiumPayment.findUnique({
      where: { id },
      include: {
        policy: { include: { customer: { include: { user: { select: { id: true, name: true, email: true } } } } } },
      },
    });
    if (!existing) throw new NotFoundError("Payment record not found");

    await lockPolicyRow(tx, existing.policyId);

    if (!existing.isOffline) {
      throw new BadRequestError("Only offline recorded payments can be verified via this endpoint");
    }
    if (existing.paymentStatus === "PAID") {
      throw new ConflictError("Payment is already verified as PAID");
    }
    if (!existing.transactionRef || !existing.proofDocumentId) {
      throw new BadRequestError("Reference number and proof document are required before verification");
    }

    // Strict two-person rule: verifier must be different from recorder and creator.
    assertNotSelfApproval(actor.id, existing.recordedById, "an offline payment you recorded");
    assertNotSelfApproval(actor.id, existing.createdById, "a payment you created");

    const now = new Date();
    const result = await tx.premiumPayment.update({
      where: { id },
      data: {
        paymentStatus: "PAID",
        verifiedById: actor.id,
        verifiedAt: now,
        notes: data.notes ? `${existing.notes || ""}\nVerified: ${data.notes}`.trim() : existing.notes,
      },
      include: {
        policy: { include: { customer: { include: { user: { select: { id: true, name: true, email: true } } } } } },
      },
    });

    // Record agent commission if policyholder has an assigned agent.
    if (existing.policy.customer.agentId && tx.commission?.create) {
      const rateBps = await getConfigNumber("agent.commission_rate_bps", 1000, tx);
      const commissionUnits = divideMinorUnitsRoundHalfUp(
        toMinorUnits(existing.amount) * BigInt(Math.round(rateBps)),
        10000
      );
      if (commissionUnits > 0n) {
        await tx.commission.create({
          data: {
            agentId: existing.policy.customer.agentId,
            policyId: existing.policyId,
            paymentId: existing.id,
            rateBps: Math.round(rateBps),
            amount: formatMinorUnits(commissionUnits),
            status: "EARNED",
          },
        });
      }
    }

    await recordAudit(
      {
        actorId: actor.id,
        action: "PAYMENT_OFFLINE_VERIFIED",
        entityType: "PremiumPayment",
        entityId: id,
        metadata: {
          receiptNumber: existing.receiptNumber,
          recordedById: existing.recordedById,
          transactionRef: existing.transactionRef,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    await createNotification(
      {
        userId: existing.policy.customer.userId,
        type: "PAYMENT_RECEIVED",
        title: "Payment Verified",
        message: `Offline payment ${existing.receiptNumber} for policy ${existing.policy.policyNumber} has been verified.`,
        entityType: "PremiumPayment",
        entityId: id,
      },
      tx
    );

    return result;
  });

  return serializePayment(updated);
}

async function refundPayment(actor, id, data, context = {}) {
  if (!hasPermission(actor.role, "payment:refund")) {
    throw new ForbiddenError("Only FINANCE can issue refunds");
  }

  const updated = await prisma.$transaction(async (tx) => {
    const existing = await tx.premiumPayment.findUnique({
      where: { id },
      include: {
        policy: { include: { customer: { include: { user: { select: { id: true, name: true, email: true } } } } } },
      },
    });
    if (!existing) throw new NotFoundError("Payment record not found");
    await lockPolicyRow(tx, existing.policyId);

    if (existing.paymentStatus !== "PAID") {
      throw new BadRequestError("Only PAID payments can be refunded");
    }
    assertNotSelfApproval(actor.id, existing.verifiedById, "a refund on a payment you verified");

    const paidUnits = toMinorUnits(existing.amount);
    const prevRefundUnits = toMinorUnits(existing.refundedAmount || 0);
    const reqRefundUnits = toMinorUnits(data.amount);
    if (prevRefundUnits + reqRefundUnits > paidUnits) {
      throw new BadRequestError("Refund amount exceeds remaining refundable balance");
    }

    const totalRefund = formatMinorUnits(prevRefundUnits + reqRefundUnits);
    const result = await tx.premiumPayment.update({
      where: { id },
      data: {
        refundedAmount: totalRefund,
        refundRef: data.refundRef,
        refundedById: actor.id,
        refundedAt: new Date(),
      },
      include: {
        policy: { include: { customer: { include: { user: { select: { id: true, name: true, email: true } } } } } },
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "PAYMENT_REFUNDED",
        entityType: "PremiumPayment",
        entityId: id,
        metadata: { receiptNumber: existing.receiptNumber, refundAmount: data.amount, refundRef: data.refundRef },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return result;
  });

  return serializePayment(updated);
}

async function reconcilePayment(actor, id, context = {}) {
  if (!hasPermission(actor.role, "payment:reconcile")) {
    throw new ForbiddenError("Only FINANCE can reconcile payments");
  }

  const existing = await prisma.premiumPayment.findUnique({ where: { id } });
  if (!existing) throw new NotFoundError("Payment record not found");
  if (existing.paymentStatus !== "PAID") {
    throw new BadRequestError("Only PAID payments can be reconciled");
  }

  const updated = await prisma.premiumPayment.update({
    where: { id },
    data: { reconciledAt: new Date(), reconciledById: actor.id },
    include: {
      policy: { include: { customer: { include: { user: { select: { id: true, name: true, email: true } } } } } },
    },
  });

  await recordAudit({
    actorId: actor.id,
    action: "PAYMENT_RECONCILED",
    entityType: "PremiumPayment",
    entityId: id,
    metadata: { receiptNumber: existing.receiptNumber },
    ipAddress: context.ipAddress,
  });

  return serializePayment(updated);
}

module.exports = {
  listPayments,
  getPaymentById,
  createPayment,
  recordOfflinePayment,
  verifyOfflinePayment,
  refundPayment,
  reconcilePayment,
  exportPayments,
  syncOverduePayments,
  serializePayment,
  deriveBillingPeriod,
  getBillingPeriodRange,
  assertBillingPeriodInPolicyTerm,
  computeInstallmentAmountString,
};
