const prisma = require("../config/prisma");
const { roundMoney, toNumber } = require("../utils/money");
const { syncExpiredPolicies } = require("./policy.service");
const { syncOverduePayments } = require("./payment.service");

function getMonthKey(date) {
  const d = new Date(date);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function getLastNMonthKeys(count = 6) {
  const now = new Date();
  const keys = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    keys.push({
      key: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`,
      label: d.toLocaleString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" }),
      revenue: 0,
      claims: 0,
    });
  }
  return keys;
}

async function getDashboardStats(user) {
  await Promise.all([syncExpiredPolicies(), syncOverduePayments()]);

  const now = new Date();
  const in30Days = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  const sixMonthsAgo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1));

  const customerWhere =
    user.role === "CUSTOMER"
      ? { userId: user.id }
      : user.role === "AGENT"
        ? { OR: [{ agentId: user.id }, { agentId: null }] }
        : {};

  const policyWhere =
    user.role === "CUSTOMER"
      ? { customer: { userId: user.id } }
      : user.role === "AGENT"
        ? { customer: { OR: [{ agentId: user.id }, { agentId: null }] } }
        : {};

  const claimWhere = { policy: policyWhere };
  const paymentWhere = { policy: policyWhere };

  const [
    totalCustomers,
    policies,
    claims,
    payments,
    unreadNotifications,
    recentClaims,
    recentPayments,
  ] = await Promise.all([
    prisma.customer.count({ where: customerWhere }),
    prisma.policy.findMany({
      where: policyWhere,
      select: {
        id: true,
        policyNumber: true,
        policyType: true,
        status: true,
        premiumAmount: true,
        coverageAmount: true,
        endDate: true,
        customer: { select: { user: { select: { name: true } } } },
      },
    }),
    prisma.claim.findMany({
      where: claimWhere,
      select: {
        id: true,
        status: true,
        claimAmount: true,
        approvedAmount: true,
        submissionDate: true,
      },
    }),
    prisma.premiumPayment.findMany({
      where: paymentWhere,
      select: {
        id: true,
        receiptNumber: true,
        amount: true,
        paymentStatus: true,
        paymentDate: true,
        dueDate: true,
        policy: {
          select: {
            policyNumber: true,
            customer: { select: { user: { select: { name: true } } } },
          },
        },
      },
    }),
    prisma.notification.count({ where: { userId: user.id, isRead: false } }),
    prisma.claim.findMany({
      where: claimWhere,
      take: 5,
      orderBy: { submissionDate: "desc" },
      include: {
        policy: {
          select: {
            policyNumber: true,
            policyType: true,
            customer: { select: { user: { select: { name: true } } } },
          },
        },
      },
    }),
    prisma.premiumPayment.findMany({
      where: paymentWhere,
      take: 5,
      orderBy: { paymentDate: "desc" },
      include: {
        policy: {
          select: {
            policyNumber: true,
            customer: { select: { user: { select: { name: true } } } },
          },
        },
      },
    }),
  ]);

  const policyByStatus = { ACTIVE: 0, EXPIRED: 0, CANCELLED: 0 };
  const policyByTypeMap = new Map();
  let totalCoverage = 0;
  let activePremiumVolume = 0;
  const upcomingRenewals = [];

  for (const p of policies) {
    policyByStatus[p.status] = (policyByStatus[p.status] || 0) + 1;
    policyByTypeMap.set(p.policyType, (policyByTypeMap.get(p.policyType) || 0) + 1);
    if (p.status === "ACTIVE") {
      totalCoverage += toNumber(p.coverageAmount);
      activePremiumVolume += toNumber(p.premiumAmount);
      const end = new Date(p.endDate);
      if (end >= now && end <= in30Days) {
        upcomingRenewals.push({
          id: p.id,
          policyNumber: p.policyNumber,
          policyType: p.policyType,
          customerName: p.customer?.user?.name || "N/A",
          endDate: p.endDate,
          daysRemaining: Math.max(
            0,
            Math.ceil((end.getTime() - now.getTime()) / (24 * 60 * 60 * 1000))
          ),
          premiumAmount: toNumber(p.premiumAmount),
        });
      }
    }
  }
  upcomingRenewals.sort((a, b) => a.daysRemaining - b.daysRemaining);

  const claimsByStatus = { PENDING: 0, UNDER_REVIEW: 0, APPROVED: 0, REJECTED: 0 };
  let totalClaimedAmount = 0;
  let totalApprovedPayout = 0;

  const monthlySeries = getLastNMonthKeys(6);
  const monthlyMap = new Map(monthlySeries.map((m) => [m.key, m]));

  for (const c of claims) {
    claimsByStatus[c.status] = (claimsByStatus[c.status] || 0) + 1;
    const amt = toNumber(c.claimAmount);
    totalClaimedAmount += amt;
    if (c.status === "APPROVED") {
      totalApprovedPayout += toNumber(c.approvedAmount ?? c.claimAmount);
    }
    if (new Date(c.submissionDate) >= sixMonthsAgo) {
      const bucket = monthlyMap.get(getMonthKey(c.submissionDate));
      if (bucket) {
        bucket.claims = roundMoney(bucket.claims + amt);
      }
    }
  }

  let collectedRevenue = 0;
  let pendingRevenue = 0;
  let overdueRevenue = 0;
  const overduePayments = [];

  for (const pay of payments) {
    const amt = toNumber(pay.amount);
    if (pay.paymentStatus === "PAID") {
      collectedRevenue += amt;
      if (new Date(pay.paymentDate) >= sixMonthsAgo) {
        const bucket = monthlyMap.get(getMonthKey(pay.paymentDate));
        if (bucket) {
          bucket.revenue = roundMoney(bucket.revenue + amt);
        }
      }
    } else if (pay.paymentStatus === "PENDING") {
      pendingRevenue += amt;
    } else if (pay.paymentStatus === "OVERDUE") {
      overdueRevenue += amt;
      overduePayments.push({
        id: pay.id,
        receiptNumber: pay.receiptNumber,
        policyNumber: pay.policy?.policyNumber || "N/A",
        customerName: pay.policy?.customer?.user?.name || "N/A",
        amount: amt,
        dueDate: pay.dueDate,
      });
    }
  }

  const lossRatio =
    collectedRevenue > 0 ? roundMoney((totalApprovedPayout / collectedRevenue) * 100) : 0;

  return {
    summary: {
      totalCustomers,
      totalPolicies: policies.length,
      activePolicies: policyByStatus.ACTIVE,
      expiringSoonCount: upcomingRenewals.length,
      totalCoverage: roundMoney(totalCoverage),
      activePremiumVolume: roundMoney(activePremiumVolume),
      totalClaims: claims.length,
      openClaims: claimsByStatus.PENDING + claimsByStatus.UNDER_REVIEW,
      totalClaimedAmount: roundMoney(totalClaimedAmount),
      totalApprovedPayout: roundMoney(totalApprovedPayout),
      collectedRevenue: roundMoney(collectedRevenue),
      pendingRevenue: roundMoney(pendingRevenue),
      overdueRevenue: roundMoney(overdueRevenue),
      overdueCount: overduePayments.length,
      lossRatio,
      unreadNotifications,
    },
    breakdowns: {
      policiesByStatus: policyByStatus,
      policiesByType: Array.from(policyByTypeMap.entries()).map(([type, count]) => ({
        type,
        count,
      })),
      claimsByStatus,
    },
    monthlySeries,
    upcomingRenewals: upcomingRenewals.slice(0, 6),
    overduePayments: overduePayments.slice(0, 6),
    recentClaims: recentClaims.map((c) => ({
      id: c.id,
      claimNumber: c.claimNumber,
      policyNumber: c.policy?.policyNumber || "N/A",
      customerName: c.policy?.customer?.user?.name || "N/A",
      claimAmount: toNumber(c.claimAmount),
      status: c.status,
      submissionDate: c.submissionDate,
    })),
    recentPayments: recentPayments.map((p) => ({
      id: p.id,
      receiptNumber: p.receiptNumber,
      policyNumber: p.policy?.policyNumber || "N/A",
      customerName: p.policy?.customer?.user?.name || "N/A",
      amount: toNumber(p.amount),
      paymentStatus: p.paymentStatus,
      paymentDate: p.paymentDate,
    })),
  };
}

module.exports = {
  getDashboardStats,
};
