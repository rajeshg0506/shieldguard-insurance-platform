const prisma = require("../config/prisma");
const { BadRequestError, NotFoundError } = require("../utils/errors");
const { assertNotSelfApproval } = require("../auth/permissions");
const { formatMinorUnits, toMinorUnits, toNumber } = require("../utils/money");
const { recordAudit } = require("./audit.service");

async function runDailyReconciliation(actorId = null, now = new Date()) {
  const mismatches = [];

  // 1. Expire overdue unpaid PaymentAttempts so customers can retry without being blocked.
  const expiredAttempts = await prisma.paymentAttempt.updateMany({
    where: {
      status: { in: ["CREATED", "PENDING"] },
      expiresAt: { lt: now },
    },
    data: {
      status: "EXPIRED",
      openScheduleId: null,
      failureReason: "Order expired before payment completion",
    },
  });

  // 2. Inspect PAID PaymentAttempts against linked PremiumPayment, PremiumSchedule, and Policy status.
  const paidAttempts = await prisma.paymentAttempt.findMany({
    where: { status: "PAID" },
    include: {
      payment: { select: { id: true, amount: true, paymentStatus: true, transactionRef: true } },
      schedule: { select: { id: true, amount: true, status: true, paidPaymentId: true } },
      policy: { select: { id: true, status: true } },
    },
  });

  for (const att of paidAttempts) {
    if (att.policy && (att.policy.status === "PENDING_PAYMENT" || att.policy.status === "LAPSED")) {
      mismatches.push({
        entityType: "Policy",
        entityId: att.policy.id,
        reason: "PAID_ATTEMPT_POLICY_NOT_ACTIVE",
        expectedAmount: formatMinorUnits(toMinorUnits(att.amount)),
        actualAmount: null,
      });
    }
    if (!att.payment || att.payment.paymentStatus !== "PAID") {
      mismatches.push({
        entityType: "PaymentAttempt",
        entityId: att.id,
        reason: "PAID_ATTEMPT_MISSING_PAID_RECEIPT",
        expectedAmount: formatMinorUnits(toMinorUnits(att.amount)),
        actualAmount: att.payment ? formatMinorUnits(toMinorUnits(att.payment.amount)) : null,
      });
    } else if (toMinorUnits(att.amount) !== toMinorUnits(att.payment.amount)) {
      mismatches.push({
        entityType: "PaymentAttempt",
        entityId: att.id,
        reason: "ATTEMPT_RECEIPT_AMOUNT_MISMATCH",
        expectedAmount: formatMinorUnits(toMinorUnits(att.amount)),
        actualAmount: formatMinorUnits(toMinorUnits(att.payment.amount)),
      });
    }

    if (!att.schedule || att.schedule.status !== "PAID") {
      mismatches.push({
        entityType: "PremiumSchedule",
        entityId: att.scheduleId,
        reason: "PAID_ATTEMPT_SCHEDULE_NOT_PAID",
        expectedAmount: formatMinorUnits(toMinorUnits(att.amount)),
        actualAmount: att.schedule ? formatMinorUnits(toMinorUnits(att.schedule.amount)) : null,
      });
    } else if (toMinorUnits(att.amount) !== toMinorUnits(att.schedule.amount)) {
      mismatches.push({
        entityType: "PremiumSchedule",
        entityId: att.scheduleId,
        reason: "ATTEMPT_SCHEDULE_AMOUNT_MISMATCH",
        expectedAmount: formatMinorUnits(toMinorUnits(att.schedule.amount)),
        actualAmount: formatMinorUnits(toMinorUnits(att.amount)),
      });
    }
  }

  // 3. Inspect PAID PremiumPayments missing transactionRef OR missing any PAID attempt/schedule source.
  const paidPayments = await prisma.premiumPayment.findMany({
    where: { paymentStatus: "PAID" },
    select: {
      id: true,
      amount: true,
      transactionRef: true,
      scheduleId: true,
      paymentAttempts: { where: { status: "PAID" }, select: { id: true } },
      schedule: { select: { id: true, status: true } },
    },
  });
  for (const pay of paidPayments) {
    if (!pay.transactionRef) {
      mismatches.push({
        entityType: "PremiumPayment",
        entityId: pay.id,
        reason: "MISSING_TRANSACTION_REF",
        expectedAmount: formatMinorUnits(toMinorUnits(pay.amount)),
        actualAmount: formatMinorUnits(toMinorUnits(pay.amount)),
      });
    }
    const hasPaidAttempt = pay.paymentAttempts.length > 0;
    const hasPaidSchedule = pay.schedule?.status === "PAID";
    if (!hasPaidAttempt && !hasPaidSchedule) {
      mismatches.push({
        entityType: "PremiumPayment",
        entityId: pay.id,
        reason: "RECEIPT_WITHOUT_PAID_SOURCE",
        expectedAmount: formatMinorUnits(toMinorUnits(pay.amount)),
        actualAmount: formatMinorUnits(toMinorUnits(pay.amount)),
      });
    }
  }

  // 4. Inspect PENDING_PAYMENT policies whose installment #1 is already PAID.
  const stuckPolicies = await prisma.policy.findMany({
    where: {
      status: "PENDING_PAYMENT",
      premiumSchedules: { some: { installmentNo: 1, status: "PAID" } },
    },
    select: { id: true },
  });
  for (const pol of stuckPolicies) {
    mismatches.push({
      entityType: "Policy",
      entityId: pol.id,
      reason: "FIRST_INSTALLMENT_PAID_POLICY_NOT_ACTIVE",
      expectedAmount: null,
      actualAmount: null,
    });
  }

  const checkedCount = paidAttempts.length + paidPayments.length + stuckPolicies.length;

  const runId = await prisma.$transaction(async (tx) => {
    const run = await tx.reconciliationRun.create({
      data: {
        runDate: now,
        checkedCount,
        mismatchCount: mismatches.length,
        status: mismatches.length > 0 ? "MISMATCHES_FOUND" : "OK",
        summary: {
          expiredAttemptsCleared: expiredAttempts.count,
          paidAttemptsChecked: paidAttempts.length,
          paidPaymentsChecked: paidPayments.length,
          stuckPoliciesChecked: stuckPolicies.length,
        },
        triggeredById: actorId,
      },
      select: { id: true },
    });

    if (mismatches.length > 0) {
      await tx.reconciliationMismatch.createMany({
        data: mismatches.map((m) => ({
          runId: run.id,
          entityType: m.entityType,
          entityId: m.entityId,
          reason: m.reason,
          expectedAmount: m.expectedAmount,
          actualAmount: m.actualAmount,
          status: "OPEN",
        })),
      });
    }

    await recordAudit(
      {
        actorId,
        action: "RECONCILIATION_RUN_COMPLETED",
        entityType: "ReconciliationRun",
        entityId: run.id,
        metadata: {
          checkedCount,
          mismatchCount: mismatches.length,
          expiredAttemptsCleared: expiredAttempts.count,
        },
      },
      tx
    );

    return run.id;
  });

  return prisma.reconciliationRun.findUnique({
    where: { id: runId },
    include: {
      mismatches: true,
      triggeredBy: { select: { id: true, name: true, email: true } },
    },
  });
}

async function listReconciliationRuns(limit = 20) {
  const rows = await prisma.reconciliationRun.findMany({
    orderBy: { runDate: "desc" },
    take: limit,
    include: {
      triggeredBy: { select: { id: true, name: true } },
      mismatches: { orderBy: { createdAt: "desc" } },
    },
  });
  return rows.map((r) => ({
    ...r,
    mismatches: r.mismatches.map((m) => ({
      ...m,
      expectedAmount: m.expectedAmount !== null ? toNumber(m.expectedAmount) : null,
      actualAmount: m.actualAmount !== null ? toNumber(m.actualAmount) : null,
    })),
  }));
}

async function resolveMismatch(actor, id, note, context = {}) {
  const existing = await prisma.reconciliationMismatch.findUnique({ where: { id } });
  if (!existing) throw new NotFoundError("Reconciliation mismatch not found");

  await prisma.$transaction(async (tx) => {
    await tx.reconciliationMismatch.update({
      where: { id },
      data: {
        status: "RESOLVED",
        resolvedById: actor.id,
        resolvedAt: new Date(),
        resolutionNote: note,
      },
      select: { id: true },
    });
    await recordAudit(
      {
        actorId: actor.id,
        action: "RECONCILIATION_MISMATCH_RESOLVED",
        entityType: "ReconciliationMismatch",
        entityId: id,
        metadata: { note },
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  return prisma.reconciliationMismatch.findUnique({ where: { id } });
}

async function proposeMismatchResolution(actor, id, { action, note }, context = {}) {
  if (!["REFUND", "SETTLE"].includes(action)) {
    throw new BadRequestError("Resolution action must be REFUND or SETTLE");
  }
  const existing = await prisma.reconciliationMismatch.findUnique({ where: { id } });
  if (!existing) throw new NotFoundError("Reconciliation mismatch not found");
  if (existing.status === "RESOLVED") {
    throw new BadRequestError("Mismatch is already resolved");
  }

  await prisma.$transaction(async (tx) => {
    await tx.reconciliationMismatch.update({
      where: { id },
      data: {
        status: "PENDING_APPROVAL",
        proposedAction: action,
        proposedById: actor.id,
        proposedAt: new Date(),
        proposedNote: note || null,
      },
      select: { id: true },
    });
    await recordAudit(
      {
        actorId: actor.id,
        action: "RECONCILIATION_RESOLUTION_PROPOSED",
        entityType: "ReconciliationMismatch",
        entityId: id,
        metadata: { action, note: note || null },
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  return prisma.reconciliationMismatch.findUnique({ where: { id } });
}

async function approveMismatchResolution(actor, id, { decision, note }, context = {}) {
  if (!["APPROVE", "REJECT"].includes(decision)) {
    throw new BadRequestError("Decision must be APPROVE or REJECT");
  }
  const existing = await prisma.reconciliationMismatch.findUnique({ where: { id } });
  if (!existing) throw new NotFoundError("Reconciliation mismatch not found");
  if (existing.status !== "PENDING_APPROVAL" || !existing.proposedById) {
    throw new BadRequestError("Mismatch does not have a pending resolution proposal");
  }
  assertNotSelfApproval(actor.id, existing.proposedById, "a mismatch resolution you proposed");

  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.reconciliationMismatch.update({
      where: { id },
      data:
        decision === "APPROVE"
          ? {
              status: "RESOLVED",
              approvedById: actor.id,
              approvedAt: now,
              resolvedById: actor.id,
              resolvedAt: now,
              resolutionNote: `${existing.proposedAction}: ${note || existing.proposedNote || "Approved"}`.slice(0, 500),
            }
          : {
              status: "OPEN",
              proposedAction: null,
              proposedById: null,
              proposedAt: null,
              proposedNote: null,
              resolutionNote: `Rejected proposal: ${note || ""}`.trim().slice(0, 500),
            },
      select: { id: true },
    });
    await recordAudit(
      {
        actorId: actor.id,
        action: decision === "APPROVE" ? "RECONCILIATION_RESOLUTION_APPROVED" : "RECONCILIATION_RESOLUTION_REJECTED",
        entityType: "ReconciliationMismatch",
        entityId: id,
        metadata: { action: existing.proposedAction, decision, note: note || null },
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  return prisma.reconciliationMismatch.findUnique({ where: { id } });
}

module.exports = {
  runDailyReconciliation,
  listReconciliationRuns,
  resolveMismatch,
  proposeMismatchResolution,
  approveMismatchResolution,
};
