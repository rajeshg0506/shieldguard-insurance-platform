const prisma = require("../config/prisma");
const { formatMinorUnits, toMinorUnits } = require("../utils/money");
const { recordAudit } = require("./audit.service");
const { createNotification } = require("./notification.service");
const { getConfigNumber } = require("./config.service");
const { sendPolicyStatusNotice, sendPremiumReminder } = require("../utils/mailer");

const DAY_MS = 24 * 60 * 60 * 1000;

function addMonthsUtc(date, months) {
  const d = new Date(date);
  const originalDay = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(originalDay, lastDay));
  return d;
}

function billingPeriodForInstallment(billingCycle, dueDate, installmentNo) {
  const year = dueDate.getUTCFullYear();
  const month = dueDate.getUTCMonth() + 1;
  if (billingCycle === "MONTHLY") {
    return `${year}-${String(month).padStart(2, "0")}`;
  }
  if (billingCycle === "QUARTERLY") {
    const quarter = Math.floor((month - 1) / 3) + 1;
    return `${year}-Q${quarter}`;
  }
  return installmentNo === 1 ? String(year) : `${year}-${installmentNo}`;
}

function splitMinorUnitsExact(totalUnits, count) {
  const n = BigInt(Math.max(1, count));
  const base = totalUnits / n;
  const remainder = totalUnits - base * n;
  const parts = [];
  for (let i = 0; i < count; i += 1) {
    parts.push(i === count - 1 ? base + remainder : base);
  }
  return parts;
}

async function generatePremiumSchedulesForPolicy(tx, policy, startDate = new Date()) {
  const stepMonths =
    policy.billingCycle === "MONTHLY" ? 1 : policy.billingCycle === "QUARTERLY" ? 3 : 12;

  const start = new Date(startDate);
  const end = new Date(policy.endDate);
  const totalMonths = Math.max(
    1,
    (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
      (end.getUTCMonth() - start.getUTCMonth())
  );
  const installmentCount = Math.max(1, Math.ceil(totalMonths / stepMonths));

  const graceKey =
    policy.billingCycle === "MONTHLY" ? "policy.grace_days_monthly" : "policy.grace_days_other";
  const graceDays = await getConfigNumber(
    graceKey,
    policy.billingCycle === "MONTHLY" ? 15 : 30,
    tx
  );

  const totalUnits = toMinorUnits(policy.premiumAmount);
  const gstUnits = toMinorUnits(policy.gstAmount || 0);
  const installmentAmounts = splitMinorUnitsExact(totalUnits, installmentCount);
  const installmentGst = splitMinorUnitsExact(gstUnits, installmentCount);

  const usedPeriods = new Set();
  const rows = [];
  for (let i = 0; i < installmentCount; i += 1) {
    const installmentNo = i + 1;
    const dueDate = addMonthsUtc(start, i * stepMonths);
    const graceUntil = new Date(dueDate.getTime() + graceDays * DAY_MS);
    let billingPeriod = billingPeriodForInstallment(policy.billingCycle, dueDate, installmentNo);
    if (usedPeriods.has(billingPeriod)) {
      billingPeriod = `${billingPeriod}-${installmentNo}`;
    }
    usedPeriods.add(billingPeriod);

    rows.push({
      policyId: policy.id,
      installmentNo,
      billingPeriod,
      dueDate,
      graceUntil,
      amount: formatMinorUnits(installmentAmounts[i]),
      gstAmount: formatMinorUnits(installmentGst[i]),
      status: installmentNo === 1 ? "DUE" : "UPCOMING",
    });
  }

  await tx.premiumSchedule.createMany({ data: rows });
  return rows;
}

async function syncPremiumSchedules(now = new Date()) {
  // 1. UPCOMING -> DUE when dueDate <= now
  const toDue = await prisma.premiumSchedule.updateMany({
    where: { status: "UPCOMING", dueDate: { lte: now } },
    data: { status: "DUE" },
  });

  // 2. DUE -> GRACE when past dueDate and within graceUntil
  const toGrace = await prisma.premiumSchedule.updateMany({
    where: {
      status: "DUE",
      dueDate: { lt: now },
      graceUntil: { gte: now },
    },
    data: { status: "GRACE" },
  });

  // 3. DUE or GRACE -> LAPSED when graceUntil < now (and lapse parent policy)
  const expiredInstallments = await prisma.premiumSchedule.findMany({
    where: {
      status: { in: ["DUE", "GRACE"] },
      graceUntil: { lt: now },
    },
    select: { id: true, policyId: true, billingPeriod: true },
  });

  let lapsedCount = 0;
  const affectedPolicyIds = [...new Set(expiredInstallments.map((r) => r.policyId))];
  for (const policyId of affectedPolicyIds) {
    const notice = await prisma.$transaction(async (tx) => {
      await tx.premiumSchedule.updateMany({
        where: {
          policyId,
          status: { in: ["DUE", "GRACE"] },
          graceUntil: { lt: now },
        },
        data: { status: "LAPSED", lapsedAt: now },
      });

      const policy = await tx.policy.findUnique({
        where: { id: policyId },
        select: { id: true, policyNumber: true, status: true, customerId: true },
      });
      if (!policy || (policy.status !== "ACTIVE" && policy.status !== "PENDING_PAYMENT")) {
        return null;
      }

      await tx.policy.update({
        where: { id: policyId },
        data: { status: "LAPSED", lapsedAt: now },
        select: { id: true },
      });

      const customer = await tx.customer.findUnique({
        where: { id: policy.customerId },
        select: { userId: true },
      });

      await recordAudit(
        {
          action: "POLICY_LAPSED",
          entityType: "Policy",
          entityId: policyId,
          metadata: { policyNumber: policy.policyNumber, previousStatus: policy.status },
        },
        tx
      );

      if (customer?.userId) {
        await createNotification(
          {
            userId: customer.userId,
            type: "POLICY_LAPSED",
            title: "Policy Lapsed",
            message: `Policy ${policy.policyNumber} has lapsed after its grace period expired. Contact support or your underwriter for revival.`,
            entityType: "Policy",
            entityId: policyId,
          },
          tx
        );
        const user = await tx.user.findUnique({
          where: { id: customer.userId },
          select: { email: true },
        });
        return user ? { to: user.email, policyNumber: policy.policyNumber } : null;
      }
      return null;
    });

    lapsedCount += 1;
    if (notice) {
      await sendPolicyStatusNotice({
        to: notice.to,
        policyNumber: notice.policyNumber,
        status: "LAPSED",
        reason: "Grace period expired without verified payment",
      });
    }
  }

  return {
    movedToDue: toDue.count,
    movedToGrace: toGrace.count,
    lapsedPolicies: lapsedCount,
  };
}

async function sendPremiumReminders(now = new Date()) {
  const daysBefore = await getConfigNumber("policy.reminder_days_before_due", 7);
  const windowEnd = new Date(now.getTime() + daysBefore * DAY_MS);
  const dayAgo = new Date(now.getTime() - DAY_MS);

  const candidates = await prisma.premiumSchedule.findMany({
    where: {
      status: { in: ["UPCOMING", "DUE", "GRACE"] },
      dueDate: { lte: windowEnd },
      OR: [
        { reminderSentAt: null },
        { status: "GRACE", lastReminderAt: { lt: dayAgo } },
      ],
    },
    include: {
      policy: {
        select: {
          id: true,
          policyNumber: true,
          status: true,
          customer: { select: { userId: true, user: { select: { email: true } } } },
        },
      },
    },
    take: 200,
  });

  let sent = 0;
  for (const row of candidates) {
    if (!row.policy || ["CANCELLED", "EXPIRED", "LAPSED"].includes(row.policy.status)) continue;
    const email = row.policy.customer?.user?.email;
    const userId = row.policy.customer?.userId;
    if (!email || !userId) continue;

    await sendPremiumReminder({
      to: email,
      policyNumber: row.policy.policyNumber,
      billingPeriod: row.billingPeriod,
      dueDate: row.dueDate,
      graceUntil: row.graceUntil,
      amountInr: formatMinorUnits(toMinorUnits(row.amount)),
      status: row.status,
    });

    await prisma.$transaction(async (tx) => {
      await tx.premiumSchedule.update({
        where: { id: row.id },
        data: {
          reminderSentAt: row.reminderSentAt || now,
          lastReminderAt: now,
          reminderCount: { increment: 1 },
        },
        select: { id: true },
      });

      await createNotification(
        {
          userId,
          type: "PAYMENT_REMINDER",
          title: row.status === "GRACE" ? "Grace Period Premium Due" : "Upcoming Premium Reminder",
          message: `Installment ${row.billingPeriod} for policy ${row.policy.policyNumber} (INR ${formatMinorUnits(toMinorUnits(row.amount))}) is due ${row.dueDate.toISOString().slice(0, 10)} (grace until ${row.graceUntil.toISOString().slice(0, 10)}).`,
          entityType: "Policy",
          entityId: row.policy.id,
        },
        tx
      );
    });

    sent += 1;
  }

  return { remindersSent: sent };
}

module.exports = {
  splitMinorUnitsExact,
  billingPeriodForInstallment,
  generatePremiumSchedulesForPolicy,
  syncPremiumSchedules,
  sendPremiumReminders,
};
