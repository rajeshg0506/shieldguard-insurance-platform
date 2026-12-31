const crypto = require("crypto");
const prisma = require("../config/prisma");
const {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} = require("../utils/errors");
const { assertCustomerAccess } = require("../utils/access");
const { assertNotSelfApproval, hasPermission } = require("../auth/permissions");
const { generateReceiptNumber, generateReference } = require("../utils/generators");
const {
  divideMinorUnitsRoundHalfUp,
  formatMinorUnits,
  toMinorUnits,
  toNumber,
} = require("../utils/money");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { lockPaymentAttemptRow, lockPolicyRow, lockScheduleRow } = require("../utils/lock");
const { recordAudit } = require("./audit.service");
const { recordPaymentFailure } = require("../utils/metrics");
const { createNotification } = require("./notification.service");
const { getConfigNumber } = require("./config.service");
const razorpayService = require("./razorpay.service");

const PAYMENT_INCLUDE = {
  policy: {
    include: {
      customer: {
        include: { user: { select: { id: true, name: true, email: true } } },
      },
    },
  },
  recordedBy: { select: { id: true, name: true, email: true } },
  verifiedBy: { select: { id: true, name: true, email: true } },
  refundedBy: { select: { id: true, name: true, email: true } },
  reconciledBy: { select: { id: true, name: true, email: true } },
  proofDoc: { select: { id: true, fileName: true, category: true } },
};

function serializePayment(payment) {
  if (!payment) return payment;
  const isPastDue =
    payment.paymentStatus === "PENDING" &&
    payment.dueDate &&
    new Date(payment.dueDate) < new Date();
  return {
    ...payment,
    isPastDue: Boolean(isPastDue),
    amount: toNumber(payment.amount),
    refundedAmount:
      payment.refundedAmount !== null && payment.refundedAmount !== undefined
        ? toNumber(payment.refundedAmount)
        : null,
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
    return {
      startMs: Date.UTC(year, monthIdx, 1),
      endMs: Date.UTC(year, monthIdx + 1, 0),
    };
  }
  if (billingCycle === "QUARTERLY") {
    const m = /^(\d{4})-Q([1-4])$/.exec(period);
    if (!m) return null;
    const year = Number(m[1]);
    const quarter = Number(m[2]);
    const startMonthIdx = (quarter - 1) * 3;
    return {
      startMs: Date.UTC(year, startMonthIdx, 1),
      endMs: Date.UTC(year, startMonthIdx + 3, 0),
    };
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
    throw new BadRequestError(
      `Billing period '${period}' falls outside the policy term (${new Date(policyStartMs).toISOString().slice(0, 10)} to ${new Date(policyEndMs).toISOString().slice(0, 10)})`
    );
  }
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

  if (query.policyId) where.policyId = Number(query.policyId);
  // Exclude VOID legacy payments from default lists and totals unless explicitly filtered.
  where.paymentStatus = query.paymentStatus ? query.paymentStatus : { not: "VOID" };
  if (query.paymentMethod) where.paymentMethod = query.paymentMethod;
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
      include: PAYMENT_INCLUDE,
    }),
    prisma.premiumPayment.count({ where }),
  ]);

  return buildPaginatedResponse(rows.map(serializePayment), total, page, limit);
}

async function getPaymentById(user, id) {
  const payment = await prisma.premiumPayment.findUnique({
    where: { id },
    include: PAYMENT_INCLUDE,
  });

  if (!payment) throw new NotFoundError("Payment record not found");
  assertCustomerAccess(user, payment.policy.customer);
  return serializePayment(payment);
}

async function createPayment(actor, data, context = {}) {
  const now = new Date();
  if (!data.scheduleId) {
    throw new BadRequestError(
      "scheduleId is required; legacy free-text billingPeriod payments are disabled.",
      null,
      "SCHEDULE_REQUIRED"
    );
  }

  const createdId = await prisma.$transaction(async (tx) => {
    await lockPolicyRow(tx, data.policyId);

    const policy = await tx.policy.findUnique({
      where: { id: data.policyId },
      select: {
        id: true,
        policyNumber: true,
        status: true,
        startDate: true,
        endDate: true,
        billingCycle: true,
        premiumAmount: true,
        customerId: true,
      },
    });
    if (!policy) throw new NotFoundError("Policy not found");

    const customer = await tx.customer.findUnique({
      where: { id: policy.customerId },
      select: { id: true, userId: true, agentId: true },
    });

    assertCustomerAccess(actor, customer);
    if (policy.status === "LAPSED") {
      throw new BadRequestError("Policy is LAPSED. Complete Underwriter revival first.", null, "POLICY_LAPSED");
    }
    if (policy.status !== "PENDING_PAYMENT") {
      assertPolicyActiveByDate(policy, now);
    }

    const schedule = await tx.premiumSchedule.findUnique({
      where: { id: data.scheduleId },
      select: { id: true, policyId: true, billingPeriod: true, amount: true, dueDate: true, status: true },
    });
    if (!schedule || schedule.policyId !== policy.id) {
      throw new NotFoundError("Premium schedule installment not found for this policy");
    }
    if (schedule.status === "PAID") {
      throw new ConflictError(`Installment ${schedule.billingPeriod} has already been paid`, "PERIOD_ALREADY_PAID");
    }
    if (schedule.status !== "DUE" && schedule.status !== "GRACE") {
      throw new BadRequestError(
        `Only the current DUE or GRACE installment can be requested (status: ${schedule.status})`,
        null,
        "INSTALLMENT_NOT_DUE"
      );
    }

    const billingPeriod = schedule.billingPeriod;
    const existingForPeriod = await tx.premiumPayment.findFirst({
      where: {
        paymentStatus: { not: "VOID" },
        OR: [
          { scheduleId: schedule.id },
          { policyId: policy.id, billingPeriod },
        ],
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

    const serverAmount = formatMinorUnits(toMinorUnits(schedule.amount));
    const created = await tx.premiumPayment.create({
      data: {
        policyId: policy.id,
        scheduleId: schedule.id,
        receiptNumber: generateReceiptNumber(),
        billingPeriod,
        amount: serverAmount,
        dueDate: schedule.dueDate,
        paymentDate: now,
        paymentStatus: "PENDING",
        paymentMethod: data.paymentMethod || "BANK_TRANSFER",
        transactionRef: null,
        notes: data.notes || null,
        isOffline: false,
        createdById: actor.id,
      },
      select: { id: true, receiptNumber: true },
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
          scheduleId: schedule.id,
          billingPeriod,
          amount: serverAmount,
          status: "PENDING",
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    if (customer?.userId) {
      await createNotification(
        {
          userId: customer.userId,
          type: "PAYMENT_RECEIVED",
          title: "Pending Payment Created",
          message: `Payment ${created.receiptNumber} (${billingPeriod}) for policy ${policy.policyNumber} is pending verification.`,
          entityType: "PremiumPayment",
          entityId: created.id,
        },
        tx
      );
    }

    return created.id;
  });

  const hydrated = await prisma.premiumPayment.findUnique({
    where: { id: createdId },
    include: PAYMENT_INCLUDE,
  });
  return serializePayment(hydrated);
}

async function settleVerifiedSchedulePayment(tx, opts) {
  const {
    policyId,
    scheduleId,
    attemptId = null,
    existingPaymentId = null,
    amountUnits,
    currency = "INR",
    transactionRef,
    paymentMethod = "CARD",
    isOffline = false,
    actorId = null,
    recordedById = null,
    verifiedById = null,
    signatureHash = null,
    notes = null,
    ipAddress = null,
  } = opts;

  if (String(currency).toUpperCase() !== "INR") {
    throw new BadRequestError(`Unsupported currency '${currency}'. Only INR is accepted.`, null, "CURRENCY_MISMATCH");
  }

  // Strict consistent lock order across all writers prevents deadlocks:
  // Policy -> PremiumSchedule -> PaymentAttempt
  await lockPolicyRow(tx, policyId);
  await lockScheduleRow(tx, scheduleId);
  if (attemptId) await lockPaymentAttemptRow(tx, attemptId);

  const policy = await tx.policy.findUnique({
    where: { id: policyId },
    select: { id: true, policyNumber: true, status: true, customerId: true },
  });
  if (!policy) throw new NotFoundError("Policy not found");
  if (policy.status === "CANCELLED" || policy.status === "EXPIRED") {
    throw new BadRequestError(`Cannot settle payment for a ${policy.status} policy`);
  }
  if (policy.status === "LAPSED") {
    throw new BadRequestError(
      "Policy is LAPSED. Complete Underwriter revival before accepting payment.",
      null,
      "POLICY_LAPSED"
    );
  }

  const schedule = await tx.premiumSchedule.findUnique({
    where: { id: scheduleId },
    select: {
      id: true,
      policyId: true,
      installmentNo: true,
      billingPeriod: true,
      amount: true,
      dueDate: true,
      status: true,
      paidPaymentId: true,
    },
  });
  if (!schedule || schedule.policyId !== policy.id) {
    throw new NotFoundError("Premium schedule installment not found for this policy");
  }

  const expectedUnits = toMinorUnits(schedule.amount);
  if (amountUnits !== expectedUnits) {
    throw new BadRequestError(
      `Payment amount (${formatMinorUnits(amountUnits)}) does not match installment due (${formatMinorUnits(expectedUnits)}). Partial or tampered payments are rejected.`,
      null,
      "AMOUNT_MISMATCH"
    );
  }

  if (schedule.status === "PAID") {
    return { alreadySettled: true, paymentId: schedule.paidPaymentId, policyActivated: false };
  }

  const now = new Date();
  let paymentRowId = existingPaymentId;
  // B1: ALWAYS reuse an existing PENDING/OVERDUE row for the same scheduleId or (policyId, billingPeriod)
  // so legacy pending rows NEVER break real settlement with P2002.
  if (!paymentRowId) {
    const colliding = await tx.premiumPayment.findFirst({
      where: {
        paymentStatus: { in: ["PAID", "PENDING", "OVERDUE"] },
        OR: [
          { scheduleId: schedule.id },
          { policyId: policy.id, billingPeriod: schedule.billingPeriod },
        ],
      },
      select: { id: true, paymentStatus: true, isOffline: true, recordedById: true, verifiedById: true },
    });
    if (colliding) {
      if (colliding.paymentStatus === "PAID") {
        return { alreadySettled: true, paymentId: colliding.id, policyActivated: false };
      }
      // H3: Never silently overwrite an offline-recorded PENDING/OVERDUE payment with a gateway capture.
      if (colliding.isOffline && !isOffline) {
        return { offlineCollision: true, offlinePaymentId: colliding.id };
      }
      paymentRowId = colliding.id;
    }
  }

  if (paymentRowId) {
    await tx.premiumPayment.update({
      where: { id: paymentRowId },
      data: {
        scheduleId: schedule.id,
        amount: formatMinorUnits(expectedUnits),
        paymentDate: now,
        paymentStatus: "PAID",
        paymentMethod,
        transactionRef,
        isOffline,
        recordedById: recordedById || undefined,
        verifiedById: verifiedById || actorId,
        verifiedAt: now,
        notes: notes || undefined,
      },
      select: { id: true },
    });
  } else {
    const createdPayment = await tx.premiumPayment.create({
      data: {
        policyId: policy.id,
        scheduleId: schedule.id,
        receiptNumber: generateReceiptNumber(),
        billingPeriod: schedule.billingPeriod,
        amount: formatMinorUnits(expectedUnits),
        dueDate: schedule.dueDate,
        paymentDate: now,
        paymentStatus: "PAID",
        paymentMethod,
        transactionRef,
        isOffline,
        createdById: actorId,
        recordedById,
        verifiedById: verifiedById || actorId,
        verifiedAt: now,
        notes,
      },
      select: { id: true },
    });
    paymentRowId = createdPayment.id;
  }

  await tx.premiumSchedule.update({
    where: { id: schedule.id },
    data: {
      status: "PAID",
      paidPaymentId: paymentRowId,
      paidAt: now,
    },
    select: { id: true },
  });

  if (attemptId) {
    await tx.paymentAttempt.update({
      where: { id: attemptId },
      data: {
        status: "PAID",
        openScheduleId: null,
        razorpayPaymentId: transactionRef,
        razorpaySignatureHash: signatureHash,
        paidAt: now,
        verifiedAt: now,
        paymentId: paymentRowId,
      },
      select: { id: true },
    });
  }

  const customer = await tx.customer.findUnique({
    where: { id: policy.customerId },
    select: { userId: true, agentId: true },
  });

  if (customer?.agentId && tx.commission?.create) {
    const existingComm = await tx.commission.findFirst({
      where: { policyId: policy.id, paymentId: paymentRowId },
      select: { id: true },
    });
    if (!existingComm) {
      const rateBps = await getConfigNumber("agent.commission_rate_bps", 1000, tx);
      const commissionUnits = divideMinorUnitsRoundHalfUp(
        expectedUnits * BigInt(Math.round(rateBps)),
        10000
      );
      if (commissionUnits > 0n) {
        await tx.commission.create({
          data: {
            agentId: customer.agentId,
            policyId: policy.id,
            paymentId: paymentRowId,
            rateBps: Math.round(rateBps),
            amount: formatMinorUnits(commissionUnits),
            status: "EARNED",
          },
        });
      }
    }
  }

  let policyActivated = false;
  if (policy.status === "PENDING_PAYMENT" && schedule.installmentNo === 1) {
    await tx.policy.update({
      where: { id: policy.id },
      data: { status: "ACTIVE", paymentConfirmedAt: now },
      select: { id: true },
    });
    policyActivated = true;
    await recordAudit(
      {
        actorId,
        action: "POLICY_ACTIVATED",
        entityType: "Policy",
        entityId: policy.id,
        metadata: {
          policyNumber: policy.policyNumber,
          paymentId: paymentRowId,
          scheduleId: schedule.id,
          source: isOffline ? "OFFLINE_VERIFIED" : "RAZORPAY_VERIFIED",
        },
        ipAddress,
      },
      tx
    );
  }

  await recordAudit(
    {
      actorId,
      action: isOffline ? "PAYMENT_OFFLINE_VERIFIED" : "PAYMENT_GATEWAY_SETTLED",
      entityType: "PremiumPayment",
      entityId: paymentRowId,
      metadata: {
        policyId: policy.id,
        scheduleId: schedule.id,
        billingPeriod: schedule.billingPeriod,
        amount: formatMinorUnits(expectedUnits),
        currency: "INR",
        policyActivated,
      },
      ipAddress,
    },
    tx
  );

  if (customer?.userId) {
    await createNotification(
      {
        userId: customer.userId,
        type: "PAYMENT_RECEIVED",
        title: policyActivated ? "Payment Verified — Policy Active" : "Payment Verified",
        message: policyActivated
          ? `Payment for ${policy.policyNumber} (${schedule.billingPeriod}) is verified. Your policy is now ACTIVE.`
          : `Payment for ${policy.policyNumber} (${schedule.billingPeriod}) is verified.`,
        entityType: "PremiumPayment",
        entityId: paymentRowId,
      },
      tx
    );
  }

  return { alreadySettled: false, paymentId: paymentRowId, policyActivated };
}

async function createRazorpayOrder(actor, data, context = {}) {
  razorpayService.assertRazorpayEnabled();
  const now = new Date();

  const prepared = await prisma.$transaction(async (tx) => {
    const schedule = await tx.premiumSchedule.findUnique({
      where: { id: data.scheduleId },
      select: {
        id: true,
        policyId: true,
        installmentNo: true,
        billingPeriod: true,
        amount: true,
        status: true,
      },
    });
    if (!schedule) throw new NotFoundError("Premium schedule installment not found");

    await lockPolicyRow(tx, schedule.policyId);
    await lockScheduleRow(tx, schedule.id);

    const policy = await tx.policy.findUnique({
      where: { id: schedule.policyId },
      select: { id: true, policyNumber: true, status: true, customerId: true },
    });
    const customer = await tx.customer.findUnique({
      where: { id: policy.customerId },
      select: { id: true, userId: true, agentId: true },
    });
    assertCustomerAccess(actor, customer);

    if (policy.status === "LAPSED") {
      throw new BadRequestError(
        "Policy is LAPSED. Complete Underwriter revival before paying online.",
        null,
        "POLICY_LAPSED"
      );
    }
    if (policy.status !== "ACTIVE" && policy.status !== "PENDING_PAYMENT") {
      throw new BadRequestError(`Policy in status '${policy.status}' cannot accept payments`);
    }
    if (schedule.status === "PAID") {
      throw new ConflictError("This installment is already paid", "PERIOD_ALREADY_PAID");
    }
    if (schedule.status !== "DUE" && schedule.status !== "GRACE") {
      throw new BadRequestError(
        `Only the current DUE or GRACE installment may be paid online (status: ${schedule.status})`,
        null,
        "INSTALLMENT_NOT_DUE"
      );
    }

    const earlierUnpaid = await tx.premiumSchedule.findFirst({
      where: {
        policyId: policy.id,
        status: { not: "PAID" },
        installmentNo: { lt: schedule.installmentNo },
      },
      select: { id: true, installmentNo: true },
    });
    if (earlierUnpaid) {
      throw new BadRequestError(
        `Installment #${earlierUnpaid.installmentNo} must be paid before installment #${schedule.installmentNo}`,
        null,
        "EARLIER_INSTALLMENT_UNPAID"
      );
    }

    // Expire any stale open attempt so a retry is never blocked.
    await tx.paymentAttempt.updateMany({
      where: {
        scheduleId: schedule.id,
        status: { in: ["CREATED", "PENDING"] },
        expiresAt: { lte: now },
      },
      data: {
        status: "EXPIRED",
        openScheduleId: null,
        failureReason: "Order expired before completion",
      },
    });

    const openExisting = await tx.paymentAttempt.findUnique({
      where: { openScheduleId: schedule.id },
      select: { id: true, attemptNumber: true },
    });
    if (openExisting) {
      throw new ConflictError(
        `An open payment attempt (${openExisting.attemptNumber}) already exists for this installment`,
        "OPEN_ATTEMPT_EXISTS"
      );
    }

    const ttlMinutes = await getConfigNumber("payment.order_ttl_minutes", 30, tx);
    const expiresAt = new Date(now.getTime() + ttlMinutes * 60 * 1000);
    const amountUnits = toMinorUnits(schedule.amount);
    const attemptNumber = generateReference("ATT");

    const attempt = await tx.paymentAttempt.create({
      data: {
        attemptNumber,
        policyId: policy.id,
        scheduleId: schedule.id,
        openScheduleId: schedule.id,
        createdById: actor.id,
        gateway: "RAZORPAY",
        status: "CREATED",
        amount: formatMinorUnits(amountUnits),
        currency: "INR",
        receiptRef: attemptNumber,
        expiresAt,
      },
      select: { id: true, attemptNumber: true, amount: true, currency: true, receiptRef: true, expiresAt: true },
    });

    return {
      attempt,
      amountPaise: Number(amountUnits),
      policyNumber: policy.policyNumber,
      billingPeriod: schedule.billingPeriod,
    };
  });

  let order;
  try {
    order = await razorpayService.createGatewayOrder({
      amountPaise: prepared.amountPaise,
      currency: "INR",
      receipt: prepared.attempt.receiptRef,
      notes: {
        policyNumber: prepared.policyNumber,
        billingPeriod: prepared.billingPeriod,
        attemptNumber: prepared.attempt.attemptNumber,
      },
    });
  } catch (err) {
    recordPaymentFailure();
    // Release openScheduleId cleanly so a gateway outage never blocks retries.
    await prisma.paymentAttempt.update({
      where: { id: prepared.attempt.id },
      data: {
        status: "FAILED",
        openScheduleId: null,
        failureReason: err.message || "Gateway order creation failed",
      },
    });
    throw err;
  }

  const updated = await prisma.paymentAttempt.update({
    where: { id: prepared.attempt.id },
    data: { status: "PENDING", razorpayOrderId: order.id },
  });

  await recordAudit({
    actorId: actor.id,
    action: "PAYMENT_ORDER_CREATED",
    entityType: "PaymentAttempt",
    entityId: updated.id,
    metadata: {
      attemptNumber: updated.attemptNumber,
      razorpayOrderId: order.id,
      amount: formatMinorUnits(toMinorUnits(updated.amount)),
      currency: "INR",
    },
    ipAddress: context.ipAddress,
  });

  const gateway = razorpayService.getPublicGatewayStatus();
  return {
    attemptId: updated.id,
    attemptNumber: updated.attemptNumber,
    razorpayOrderId: order.id,
    amount: toNumber(updated.amount),
    amountPaise: prepared.amountPaise,
    currency: "INR",
    expiresAt: updated.expiresAt,
    keyId: gateway.keyId,
  };
}

async function verifyRazorpayCallback(actor, data, context = {}) {
  const valid = razorpayService.verifyCheckoutSignature(
    data.razorpayOrderId,
    data.razorpayPaymentId,
    data.razorpaySignature
  );
  if (!valid) {
    recordPaymentFailure();
    throw new UnauthorizedError("Invalid Razorpay payment signature", "INVALID_PAYMENT_SIGNATURE");
  }

  const sigHash = crypto.createHash("sha256").update(data.razorpaySignature).digest("hex");
  const now = new Date();

  const settled = await prisma.$transaction(async (tx) => {
    const attempt = await tx.paymentAttempt.findUnique({
      where: { razorpayOrderId: data.razorpayOrderId },
      select: {
        id: true,
        policyId: true,
        scheduleId: true,
        amount: true,
        currency: true,
        status: true,
        expiresAt: true,
        paymentId: true,
      },
    });
    if (!attempt) throw new NotFoundError("Payment order not found");

    const policy = await tx.policy.findUnique({
      where: { id: attempt.policyId },
      select: { customerId: true },
    });
    const customer = await tx.customer.findUnique({
      where: { id: policy.customerId },
      select: { userId: true, agentId: true },
    });
    assertCustomerAccess(actor, customer);

    if (attempt.status === "PAID") {
      return { alreadySettled: true, paymentId: attempt.paymentId, policyActivated: false };
    }
    if (attempt.status === "EXPIRED" || new Date(attempt.expiresAt) <= now) {
      await tx.paymentAttempt.update({
        where: { id: attempt.id },
        data: { status: "EXPIRED", openScheduleId: null, failureReason: "Order expired" },
      });
      return { error: new BadRequestError("Payment order has expired. Please start a new payment.", null, "ORDER_EXPIRED") };
    }

    return settleVerifiedSchedulePayment(tx, {
      policyId: attempt.policyId,
      scheduleId: attempt.scheduleId,
      attemptId: attempt.id,
      amountUnits: toMinorUnits(attempt.amount),
      currency: attempt.currency,
      transactionRef: data.razorpayPaymentId,
      paymentMethod: "CARD",
      isOffline: false,
      actorId: actor.id,
      signatureHash: sigHash,
      ipAddress: context.ipAddress,
    });
  });

  if (settled.error) {
    throw settled.error;
  }

  const payment = await prisma.premiumPayment.findUnique({
    where: { id: settled.paymentId },
    include: PAYMENT_INCLUDE,
  });
  return { ...settled, payment: serializePayment(payment) };
}

let beforeWebhookCommitHook = null;
function setBeforeWebhookCommitHookForTesting(fn) {
  beforeWebhookCommitHook = typeof fn === "function" ? fn : null;
}

async function processRazorpayWebhook(rawBodyBuffer, signature, eventId, context = {}) {
  const sigValid = razorpayService.verifyWebhookSignature(rawBodyBuffer, signature);
  if (!sigValid) {
    recordPaymentFailure();
    throw new UnauthorizedError("Invalid webhook signature", "INVALID_WEBHOOK_SIGNATURE");
  }

  // Store SHA-256 hash only — never store or log raw webhook bodies with personal data.
  const payloadHash = crypto.createHash("sha256").update(rawBodyBuffer).digest("hex");
  let payload;
  try {
    payload = JSON.parse(rawBodyBuffer.toString("utf8"));
  } catch {
    throw new BadRequestError("Invalid webhook JSON payload");
  }

  const eventType = String(payload?.event || "unknown");
  const entity = payload?.payload?.payment?.entity || payload?.payload?.order?.entity || {};
  const refundEntity = payload?.payload?.refund?.entity || null;
  const orderId = entity.order_id || payload?.payload?.order?.entity?.id || null;
  const paymentRef = entity.id || refundEntity?.payment_id || null;
  const now = new Date();

  try {
    // WebhookEvent insert + settlement happen atomically in ONE transaction:
    // if a RETRYABLE error throws mid-way, the WebhookEvent row rolls back so Razorpay retries succeed.
    const txOut = await prisma.$transaction(async (tx) => {
      try {
        await tx.webhookEvent.create({
          data: {
            provider: "RAZORPAY",
            eventId,
            eventType,
            payloadHash,
            status: "RECEIVED",
            orderId,
            paymentId: paymentRef,
          },
        });
      } catch (err) {
        if (err?.code === "P2002") {
          return { duplicate: true, eventId, status: "IGNORED_DUPLICATE" };
        }
        throw err;
      }

      const finish = async (status, note, extra = {}) => {
        if (beforeWebhookCommitHook) {
          await beforeWebhookCommitHook({ eventId, eventType, tx });
        }
        await tx.webhookEvent.update({
          where: { eventId },
          data: { status, note: note || null, processedAt: new Date() },
        });
        return { duplicate: false, eventId, status, ...extra };
      };

      const recordCapturedNotSettled = async ({ attempt, reasonCode, expectedAmountUnits, actualAmountUnits, note }) => {
        const run = await tx.reconciliationRun.create({
          data: {
            runDate: now,
            checkedCount: 1,
            mismatchCount: 1,
            status: "MISMATCHES_FOUND",
            summary: { source: "WEBHOOK", eventId, reasonCode },
          },
          select: { id: true },
        });
        const mm = await tx.reconciliationMismatch.create({
          data: {
            runId: run.id,
            entityType: "PaymentAttempt",
            entityId: attempt.id,
            reason: "CAPTURED_NOT_SETTLED",
            expectedAmount: expectedAmountUnits !== null ? formatMinorUnits(expectedAmountUnits) : null,
            actualAmount: actualAmountUnits !== null ? formatMinorUnits(actualAmountUnits) : null,
            status: "OPEN",
            metadata: {
              reasonCode,
              eventId,
              orderId,
              paymentRef,
              currency: String(entity.currency || "").toUpperCase(),
              policyId: attempt.policyId,
              scheduleId: attempt.scheduleId,
            },
          },
          select: { id: true },
        });
        const financeUsers = await tx.user.findMany({
          where: { role: "FINANCE", isActive: true },
          select: { id: true },
        });
        for (const fin of financeUsers) {
          await createNotification(
            {
              userId: fin.id,
              type: "PAYMENT_RECEIVED",
              title: "Captured Payment Not Settled — Action Required",
              message: `Order ${orderId} captured (${paymentRef || "unknown ref"}) could not auto-settle (${reasonCode}). Resolve mismatch #${mm.id}.`,
              entityType: "ReconciliationMismatch",
              entityId: mm.id,
            },
            tx
          );
        }
        await recordAudit(
          {
            actorId: null,
            action: "WEBHOOK_CAPTURED_NOT_SETTLED",
            entityType: "ReconciliationMismatch",
            entityId: mm.id,
            metadata: { eventId, orderId, reasonCode },
            ipAddress: context.ipAddress,
          },
          tx
        );
        return finish("PROCESSED", `CAPTURED_NOT_SETTLED: ${note}`, { mismatchId: mm.id, reasonCode });
      };

      if (eventType === "payment.captured" || eventType === "order.paid") {
        if (!orderId) {
          return {
            error: new BadRequestError("Webhook event missing order_id"),
            ...(await finish("FAILED", "Missing order_id in event")),
          };
        }

        const attempt = await tx.paymentAttempt.findUnique({
          where: { razorpayOrderId: orderId },
          select: {
            id: true,
            policyId: true,
            scheduleId: true,
            amount: true,
            currency: true,
            status: true,
            expiresAt: true,
            paymentId: true,
          },
        });
        if (!attempt) {
          // H1: Bound unknown order_id retries (default 15m) using WebhookRetryState outside the rolled-back tx.
          const retryWindowMinutes = await getConfigNumber("webhook.unknown_order_retry_minutes", 15);
          const retryState = await prisma.webhookRetryState.upsert({
            where: { orderId },
            create: { orderId, eventId, firstSeenAt: now, lastSeenAt: now, attempts: 1, status: "RETRYING" },
            update: { lastSeenAt: now, attempts: { increment: 1 } },
          });
          const elapsedMs = now.getTime() - new Date(retryState.firstSeenAt).getTime();
          if (elapsedMs >= retryWindowMinutes * 60 * 1000) {
            await prisma.webhookRetryState.update({
              where: { orderId },
              data: { status: "IGNORED_UNKNOWN_ORDER" },
            });
            await recordAudit(
              {
                actorId: null,
                action: "WEBHOOK_IGNORED_UNKNOWN_ORDER",
                entityType: "WebhookEvent",
                metadata: { eventId, orderId, attempts: retryState.attempts, retryWindowMinutes },
                ipAddress: context.ipAddress,
              },
              tx
            );
            return finish("IGNORED_UNKNOWN_ORDER", `Unknown order_id exceeded ${retryWindowMinutes}m retry window`, {
              ignoredUnknownOrder: true,
            });
          }
          throw new AppError(
            "Order not found yet; retry webhook delivery",
            503,
            "RETRYABLE_ORDER_NOT_FOUND"
          );
        }

        if (attempt.status === "PAID") {
          return finish("PROCESSED", "Already PAID", {
            alreadySettled: true,
            paymentId: attempt.paymentId,
            policyActivated: false,
          });
        }

        // H2: Validate entity.amount BEFORE BigInt() conversion so missing/NaN/non-positive amounts never throw RangeError 500.
        const webhookCurrency = String(entity.currency || "").toUpperCase();
        const rawAmt = Number(entity.amount);
        const expectedPaise = toMinorUnits(attempt.amount);

        if (
          entity.amount === undefined ||
          entity.amount === null ||
          !Number.isFinite(rawAmt) ||
          !Number.isInteger(rawAmt) ||
          rawAmt <= 0
        ) {
          return recordCapturedNotSettled({
            attempt,
            reasonCode: "INVALID_AMOUNT",
            expectedAmountUnits: expectedPaise,
            actualAmountUnits: null,
            note: "Missing, non-finite, or non-positive webhook amount",
          });
        }

        const webhookPaise = BigInt(rawAmt);

        if (webhookCurrency !== "INR" || webhookCurrency !== attempt.currency.toUpperCase()) {
          return recordCapturedNotSettled({
            attempt,
            reasonCode: "CURRENCY_MISMATCH",
            expectedAmountUnits: expectedPaise,
            actualAmountUnits: webhookPaise,
            note: `Currency mismatch: ${webhookCurrency}`,
          });
        }

        if (webhookPaise !== expectedPaise) {
          return recordCapturedNotSettled({
            attempt,
            reasonCode: "AMOUNT_MISMATCH",
            expectedAmountUnits: expectedPaise,
            actualAmountUnits: webhookPaise,
            note: `Amount mismatch: expected ${expectedPaise}, got ${webhookPaise}`,
          });
        }

        const [policy, schedule] = await Promise.all([
          tx.policy.findUnique({ where: { id: attempt.policyId }, select: { id: true, status: true } }),
          tx.premiumSchedule.findUnique({ where: { id: attempt.scheduleId }, select: { id: true, status: true } }),
        ]);

        // B2a: Even if the local order timer expired or an earlier attempt failed, settle valid captured money
        // whenever amount/currency match, schedule is unpaid, and policy is ACTIVE or PENDING_PAYMENT.
        const eligiblePolicy = policy && (policy.status === "ACTIVE" || policy.status === "PENDING_PAYMENT");
        const eligibleSchedule = schedule && schedule.status !== "PAID";
        if (!eligiblePolicy || !eligibleSchedule) {
          return recordCapturedNotSettled({
            attempt,
            reasonCode: !eligiblePolicy ? `POLICY_${policy?.status || "MISSING"}` : "SCHEDULE_ALREADY_PAID",
            expectedAmountUnits: expectedPaise,
            actualAmountUnits: webhookPaise,
            note: !eligiblePolicy ? `Policy ineligible (${policy?.status})` : "Schedule already PAID",
          });
        }

        const lateCapture = attempt.status === "EXPIRED" || attempt.status === "FAILED" || new Date(attempt.expiresAt) <= now;
        const settled = await settleVerifiedSchedulePayment(tx, {
          policyId: attempt.policyId,
          scheduleId: attempt.scheduleId,
          attemptId: attempt.id,
          amountUnits: webhookPaise,
          currency: webhookCurrency,
          transactionRef: paymentRef || orderId,
          paymentMethod: "CARD",
          isOffline: false,
          actorId: null,
          notes: lateCapture ? "Settled via late payment.captured webhook" : undefined,
          ipAddress: context.ipAddress,
        });
        // H3: Route offline-pending collision to CAPTURED_NOT_SETTLED instead of overwriting offline metadata.
        if (settled?.offlineCollision) {
          return recordCapturedNotSettled({
            attempt,
            reasonCode: "OFFLINE_PAYMENT_COLLISION",
            expectedAmountUnits: expectedPaise,
            actualAmountUnits: webhookPaise,
            note: `Offline payment #${settled.offlinePaymentId} pending on same schedule`,
          });
        }
        return finish("PROCESSED", lateCapture ? "Settled (late capture)" : "Settled", { ...settled, lateCapture });
      }

      if (eventType === "payment.failed") {
        if (!orderId) {
          return finish("IGNORED", "payment.failed missing order_id");
        }
        const attempt = await tx.paymentAttempt.findUnique({
          where: { razorpayOrderId: orderId },
          select: { id: true, status: true },
        });
        if (!attempt) {
          return finish("IGNORED", "Unknown order_id");
        }
        // Out-of-order safety: never downgrade a PAID attempt.
        if (attempt.status === "PAID") {
          return finish("IGNORED", "Ignored out-of-order payment.failed for already PAID attempt", {
            reason: "OUT_OF_ORDER_IGNORED",
          });
        }
        await tx.paymentAttempt.update({
          where: { id: attempt.id },
          data: {
            status: "FAILED",
            openScheduleId: null,
            failureReason: String(entity.error_description || "Payment failed at gateway").slice(0, 300),
          },
        });
        return finish("PROCESSED", "Marked FAILED", { attemptStatus: "FAILED" });
      }

      if (eventType === "refund.processed" && refundEntity?.payment_id) {
        const payment = await tx.premiumPayment.findFirst({
          where: { transactionRef: refundEntity.payment_id },
          select: { id: true, policyId: true, amount: true, refundedAmount: true },
        });
        if (payment) {
          await lockPolicyRow(tx, payment.policyId);
          const gatewayRefundId = refundEntity.id ? String(refundEntity.id).trim() : null;
          if (gatewayRefundId) {
            const dupRefund = await tx.paymentRefund.findUnique({
              where: { gatewayRefundId },
              select: { id: true },
            });
            if (dupRefund) {
              return finish("PROCESSED", "Duplicate refundId ignored", { refunded: false, duplicateRefund: true });
            }
          }

          const refUnits = BigInt(Math.round(Number(refundEntity.amount || 0)));
          const paidUnits = toMinorUnits(payment.amount);
          const prevUnits = toMinorUnits(payment.refundedAmount || 0);
          const remainingUnits = paidUnits > prevUnits ? paidUnits - prevUnits : 0n;
          const applyUnits = refUnits > remainingUnits ? remainingUnits : refUnits > 0n ? refUnits : 0n;
          const nextTotalUnits = prevUnits + applyUnits;

          if (applyUnits > 0n) {
            await tx.paymentRefund.create({
              data: {
                paymentId: payment.id,
                gatewayRefundId,
                amount: formatMinorUnits(applyUnits),
                source: "WEBHOOK",
                reference: gatewayRefundId || payment.id.toString(),
              },
            });
            await tx.premiumPayment.update({
              where: { id: payment.id },
              data: {
                refundedAmount: formatMinorUnits(nextTotalUnits),
                refundRef: gatewayRefundId || payment.id.toString(),
                refundedAt: new Date(),
              },
            });
            await tx.commission.updateMany({
              where: {
                paymentId: payment.id,
                status: { in: nextTotalUnits >= paidUnits ? ["EARNED", "HELD"] : ["EARNED"] },
              },
              data: { status: nextTotalUnits >= paidUnits ? "REVERSED" : "HELD" },
            });
          }
          return finish("PROCESSED", "Refund accumulated", {
            refunded: applyUnits > 0n,
            appliedAmount: formatMinorUnits(applyUnits),
            totalRefunded: formatMinorUnits(nextTotalUnits),
          });
        }
      }

      return finish("IGNORED", `Unhandled event type: ${eventType}`);
    });

    if (txOut.error) {
      throw txOut.error;
    }
    return txOut;
  } catch (err) {
    throw err;
  }
}

async function listPaymentAttempts(user, query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = {};
  if (user.role === "CUSTOMER") {
    where.policy = { customer: { userId: user.id } };
  } else if (user.role === "AGENT") {
    where.policy = { customer: { agentId: user.id } };
  }
  if (query.policyId) where.policyId = Number(query.policyId);
  if (query.status) where.status = query.status;

  const [rows, total] = await Promise.all([
    prisma.paymentAttempt.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        attemptNumber: true,
        policyId: true,
        scheduleId: true,
        gateway: true,
        status: true,
        amount: true,
        currency: true,
        razorpayOrderId: true,
        razorpayPaymentId: true,
        failureReason: true,
        expiresAt: true,
        paidAt: true,
        paymentId: true,
        createdAt: true,
      },
    }),
    prisma.paymentAttempt.count({ where }),
  ]);

  return buildPaginatedResponse(
    rows.map((r) => ({ ...r, amount: toNumber(r.amount) })),
    total,
    page,
    limit
  );
}

async function recordOfflinePayment(actor, data, context = {}) {
  if (!hasPermission(actor.role, "payment:record_offline")) {
    throw new ForbiddenError("Only FINANCE can record offline payments");
  }

  const now = new Date();
  const createdId = await prisma.$transaction(async (tx) => {
    await lockPolicyRow(tx, data.policyId);

    const policy = await tx.policy.findUnique({
      where: { id: data.policyId },
      select: {
        id: true,
        policyNumber: true,
        status: true,
        startDate: true,
        endDate: true,
        billingCycle: true,
        premiumAmount: true,
        customerId: true,
      },
    });
    if (!policy) throw new NotFoundError("Policy not found");
    if (policy.status === "LAPSED") {
      throw new BadRequestError("Lapsed policy must go through Underwriter revival first", null, "POLICY_LAPSED");
    }
    if (policy.status !== "PENDING_PAYMENT") {
      assertPolicyActiveByDate(policy, now);
    }

    const proofDoc = await tx.document.findUnique({
      where: { id: data.proofDocumentId },
      select: { id: true, customerId: true, policyId: true },
    });
    if (!proofDoc || proofDoc.customerId !== policy.customerId) {
      throw new BadRequestError("Proof document must exist and belong to this policyholder");
    }

    let schedule = null;
    if (data.scheduleId) {
      schedule = await tx.premiumSchedule.findUnique({
        where: { id: data.scheduleId },
        select: { id: true, policyId: true, billingPeriod: true, amount: true, status: true, dueDate: true },
      });
      if (!schedule || schedule.policyId !== policy.id) {
        throw new BadRequestError("Schedule installment does not belong to this policy");
      }
      if (schedule.status === "PAID") {
        throw new ConflictError(`Installment ${schedule.billingPeriod} is already paid`, "PERIOD_ALREADY_PAID");
      }
    }

    const billingPeriod = schedule
      ? schedule.billingPeriod
      : data.billingPeriod || deriveBillingPeriod(policy.billingCycle, now);
    if (!schedule) {
      assertBillingPeriodInPolicyTerm(billingPeriod, policy);
    }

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

    const serverAmount = schedule
      ? formatMinorUnits(toMinorUnits(schedule.amount))
      : computeInstallmentAmountString(policy);
    const created = await tx.premiumPayment.create({
      data: {
        policyId: policy.id,
        scheduleId: schedule ? schedule.id : null,
        receiptNumber: generateReceiptNumber(),
        billingPeriod,
        amount: serverAmount,
        dueDate: schedule ? schedule.dueDate : computeDefaultDueDate(now),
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
      select: { id: true, receiptNumber: true },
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

    return created.id;
  });

  const hydrated = await prisma.premiumPayment.findUnique({
    where: { id: createdId },
    include: PAYMENT_INCLUDE,
  });
  return serializePayment(hydrated);
}

async function verifyOfflinePayment(actor, id, data = {}, context = {}) {
  if (!hasPermission(actor.role, "payment:verify_offline")) {
    throw new ForbiddenError("Only FINANCE can verify offline payments");
  }

  await prisma.$transaction(async (tx) => {
    const existing = await tx.premiumPayment.findUnique({
      where: { id },
      select: {
        id: true,
        receiptNumber: true,
        policyId: true,
        scheduleId: true,
        amount: true,
        isOffline: true,
        paymentStatus: true,
        transactionRef: true,
        proofDocumentId: true,
        recordedById: true,
        createdById: true,
        paymentMethod: true,
        notes: true,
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

    assertNotSelfApproval(actor.id, existing.recordedById, "an offline payment you recorded");
    assertNotSelfApproval(actor.id, existing.createdById, "a payment you created");

    // If tied to a PremiumSchedule row, activate/settle through the exact same unified path.
    if (existing.scheduleId) {
      await settleVerifiedSchedulePayment(tx, {
        policyId: existing.policyId,
        scheduleId: existing.scheduleId,
        existingPaymentId: existing.id,
        amountUnits: toMinorUnits(existing.amount),
        currency: "INR",
        transactionRef: existing.transactionRef,
        paymentMethod: existing.paymentMethod,
        isOffline: true,
        actorId: actor.id,
        recordedById: existing.recordedById,
        verifiedById: actor.id,
        notes: data.notes ? `${existing.notes || ""}\nVerified: ${data.notes}`.trim() : existing.notes,
        ipAddress: context.ipAddress,
      });
      return;
    }

    const policy = await tx.policy.findUnique({
      where: { id: existing.policyId },
      select: { id: true, policyNumber: true, customerId: true },
    });
    const customer = await tx.customer.findUnique({
      where: { id: policy.customerId },
      select: { userId: true, agentId: true },
    });

    await tx.premiumPayment.update({
      where: { id },
      data: {
        paymentStatus: "PAID",
        verifiedById: actor.id,
        verifiedAt: new Date(),
        notes: data.notes ? `${existing.notes || ""}\nVerified: ${data.notes}`.trim() : existing.notes,
      },
      select: { id: true },
    });

    if (customer?.agentId && tx.commission?.create) {
      const rateBps = await getConfigNumber("agent.commission_rate_bps", 1000, tx);
      const commissionUnits = divideMinorUnitsRoundHalfUp(
        toMinorUnits(existing.amount) * BigInt(Math.round(rateBps)),
        10000
      );
      if (commissionUnits > 0n) {
        await tx.commission.create({
          data: {
            agentId: customer.agentId,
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

    if (customer?.userId) {
      await createNotification(
        {
          userId: customer.userId,
          type: "PAYMENT_RECEIVED",
          title: "Payment Verified",
          message: `Offline payment ${existing.receiptNumber} for policy ${policy.policyNumber} has been verified.`,
          entityType: "PremiumPayment",
          entityId: id,
        },
        tx
      );
    }
  });

  const hydrated = await prisma.premiumPayment.findUnique({
    where: { id },
    include: PAYMENT_INCLUDE,
  });
  return serializePayment(hydrated);
}

async function refundPayment(actor, id, data, context = {}) {
  if (!hasPermission(actor.role, "payment:refund")) {
    throw new ForbiddenError("Only FINANCE can issue refunds");
  }

  await prisma.$transaction(async (tx) => {
    const existing = await tx.premiumPayment.findUnique({
      where: { id },
      select: {
        id: true,
        receiptNumber: true,
        policyId: true,
        amount: true,
        refundedAmount: true,
        paymentStatus: true,
        verifiedById: true,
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

    const nextTotalUnits = prevRefundUnits + reqRefundUnits;
    await tx.paymentRefund.create({
      data: {
        paymentId: id,
        amount: formatMinorUnits(reqRefundUnits),
        source: "FINANCE",
        reference: data.refundRef,
        createdById: actor.id,
      },
    });
    await tx.premiumPayment.update({
      where: { id },
      data: {
        refundedAmount: formatMinorUnits(nextTotalUnits),
        refundRef: data.refundRef,
        refundedById: actor.id,
        refundedAt: new Date(),
      },
      select: { id: true },
    });
    await tx.commission.updateMany({
      where: {
        paymentId: id,
        status: { in: nextTotalUnits >= paidUnits ? ["EARNED", "HELD"] : ["EARNED"] },
      },
      data: { status: nextTotalUnits >= paidUnits ? "REVERSED" : "HELD" },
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
  });

  const hydrated = await prisma.premiumPayment.findUnique({
    where: { id },
    include: PAYMENT_INCLUDE,
  });
  return serializePayment(hydrated);
}

async function reconcilePayment(actor, id, context = {}) {
  if (!hasPermission(actor.role, "payment:reconcile")) {
    throw new ForbiddenError("Only FINANCE can reconcile payments");
  }

  const existing = await prisma.premiumPayment.findUnique({ where: { id }, select: { id: true, receiptNumber: true, paymentStatus: true } });
  if (!existing) throw new NotFoundError("Payment record not found");
  if (existing.paymentStatus !== "PAID") {
    throw new BadRequestError("Only PAID payments can be reconciled");
  }

  await prisma.premiumPayment.update({
    where: { id },
    data: { reconciledAt: new Date(), reconciledById: actor.id },
    select: { id: true },
  });

  await recordAudit({
    actorId: actor.id,
    action: "PAYMENT_RECONCILED",
    entityType: "PremiumPayment",
    entityId: id,
    metadata: { receiptNumber: existing.receiptNumber },
    ipAddress: context.ipAddress,
  });

  const hydrated = await prisma.premiumPayment.findUnique({
    where: { id },
    include: PAYMENT_INCLUDE,
  });
  return serializePayment(hydrated);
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

module.exports = {
  listPayments,
  getPaymentById,
  createPayment,
  settleVerifiedSchedulePayment,
  createRazorpayOrder,
  verifyRazorpayCallback,
  processRazorpayWebhook,
  setBeforeWebhookCommitHookForTesting,
  listPaymentAttempts,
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
