const prisma = require("../config/prisma");
const { BadRequestError, ConflictError, NotFoundError } = require("../utils/errors");
const { assertCustomerAccess } = require("../utils/access");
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

    if (policy.status !== "ACTIVE") {
      throw new BadRequestError(
        `Payments can only be initiated for ACTIVE policies (current status: ${policy.status})`
      );
    }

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

    // No role (including ADMIN) can create a payment as PAID.
    // Amount is derived strictly from the policy on the server.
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

module.exports = {
  listPayments,
  getPaymentById,
  createPayment,
  exportPayments,
  syncOverduePayments,
  serializePayment,
  deriveBillingPeriod,
  getBillingPeriodRange,
  assertBillingPeriodInPolicyTerm,
  computeInstallmentAmountString,
};
