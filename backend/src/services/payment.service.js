const prisma = require("../config/prisma");
const { BadRequestError, NotFoundError } = require("../utils/errors");
const { assertCustomerAccess } = require("../utils/access");
const { generateReceiptNumber } = require("../utils/generators");
const { toNumber } = require("../utils/money");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { recordAudit } = require("./audit.service");
const { createNotification } = require("./notification.service");

function serializePayment(payment) {
  return {
    ...payment,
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
      { policy: { policyNumber: { contains: query.search, mode: "insensitive" } } },
      { policy: { customer: { user: { name: { contains: query.search, mode: "insensitive" } } } } },
    ];
  }

  return where;
}

async function listPayments(user, query = {}) {
  await syncOverduePayments();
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
  await syncOverduePayments();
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

  const now = new Date();
  let status = data.paymentStatus || "PAID";
  if (actor.role === "CUSTOMER" && status === "OVERDUE") {
    status = "PENDING";
  }
  if (status === "PENDING" && data.dueDate && data.dueDate < now) {
    status = "OVERDUE";
  }

  const payment = await prisma.$transaction(async (tx) => {
    const created = await tx.premiumPayment.create({
      data: {
        policyId: data.policyId,
        receiptNumber: generateReceiptNumber(),
        amount: data.amount,
        dueDate: data.dueDate || null,
        paymentDate: data.paymentDate || now,
        paymentStatus: status,
        paymentMethod: data.paymentMethod || "BANK_TRANSFER",
        transactionRef: data.transactionRef || null,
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
        action: "PAYMENT_CREATED",
        entityType: "PremiumPayment",
        entityId: created.id,
        metadata: {
          receiptNumber: created.receiptNumber,
          policyNumber: policy.policyNumber,
          amount: data.amount,
          status,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    await createNotification(
      {
        userId: policy.customer.userId,
        type: status === "OVERDUE" ? "PAYMENT_OVERDUE" : "PAYMENT_RECEIVED",
        title:
          status === "PAID"
            ? "Payment Receipt Recorded"
            : status === "OVERDUE"
              ? "Premium Payment Overdue"
              : "Premium Payment Scheduled",
        message: `Payment ${created.receiptNumber} for policy ${policy.policyNumber} (${status}).`,
        entityType: "PremiumPayment",
        entityId: created.id,
      },
      tx
    );

    return created;
  });

  return serializePayment(payment);
}

async function markPaymentPaid(actor, id, data = {}, context = {}) {
  const existing = await prisma.premiumPayment.findUnique({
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
    throw new NotFoundError("Payment record not found");
  }

  assertCustomerAccess(actor, existing.policy.customer);

  if (existing.paymentStatus === "PAID") {
    throw new BadRequestError("This payment is already marked as PAID");
  }

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.premiumPayment.update({
      where: { id },
      data: {
        paymentStatus: "PAID",
        paymentMethod: data.paymentMethod || existing.paymentMethod,
        transactionRef:
          data.transactionRef !== undefined ? data.transactionRef : existing.transactionRef,
        paymentDate: data.paymentDate || new Date(),
        notes: data.notes !== undefined ? data.notes : existing.notes,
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
        action: "PAYMENT_MARKED_PAID",
        entityType: "PremiumPayment",
        entityId: id,
        metadata: {
          receiptNumber: existing.receiptNumber,
          previousStatus: existing.paymentStatus,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    await createNotification(
      {
        userId: existing.policy.customer.userId,
        type: "PAYMENT_RECEIVED",
        title: "Payment Confirmed",
        message: `Payment ${existing.receiptNumber} for policy ${existing.policy.policyNumber} has been marked as paid.`,
        entityType: "PremiumPayment",
        entityId: id,
      },
      tx
    );

    return result;
  });

  return serializePayment(updated);
}

async function exportPayments(user, query = {}) {
  await syncOverduePayments();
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
  markPaymentPaid,
  exportPayments,
  syncOverduePayments,
  serializePayment,
};
