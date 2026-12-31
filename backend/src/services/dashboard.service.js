const prisma = require("../config/prisma");
const { ForbiddenError } = require("../utils/errors");
const { toNumber } = require("../utils/money");
const { getConfigNumber } = require("./config.service");

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function daysBetween(a, b) {
  return Math.max(0, Math.floor((new Date(b).getTime() - new Date(a).getTime()) / DAY_MS));
}

async function getCustomerDashboard(user) {
  const now = new Date();
  const in30Days = new Date(now.getTime() + 30 * DAY_MS);
  const policyWhere = { customer: { userId: user.id } };

  const [policies, openPayments, claims, documents, unreadNotifications] = await Promise.all([
    prisma.policy.findMany({
      where: policyWhere,
      orderBy: { endDate: "asc" },
      select: {
        id: true,
        policyNumber: true,
        policyType: true,
        status: true,
        coverageAmount: true,
        premiumAmount: true,
        endDate: true,
      },
    }),
    prisma.premiumPayment.findMany({
      where: { policy: policyWhere, paymentStatus: { in: ["PENDING", "OVERDUE"] } },
      orderBy: [{ dueDate: "asc" }, { paymentDate: "asc" }],
      take: 5,
      select: {
        id: true,
        receiptNumber: true,
        billingPeriod: true,
        amount: true,
        dueDate: true,
        paymentStatus: true,
        policy: { select: { id: true, policyNumber: true, policyType: true } },
      },
    }),
    prisma.claim.findMany({
      where: { policy: policyWhere },
      orderBy: { submissionDate: "desc" },
      take: 8,
      select: {
        id: true,
        claimNumber: true,
        status: true,
        claimAmount: true,
        approvedAmount: true,
        submissionDate: true,
        reviewedAt: true,
        paidAt: true,
        policy: { select: { policyNumber: true, policyType: true } },
      },
    }),
    prisma.document.findMany({
      where: { customer: { userId: user.id } },
      orderBy: { uploadedAt: "desc" },
      take: 6,
      select: { id: true, fileName: true, category: true, uploadedAt: true },
    }),
    prisma.notification.count({ where: { userId: user.id, isRead: false } }),
  ]);

  let activeCover = 0;
  let activePoliciesCount = 0;
  const upcomingRenewals = [];

  for (const p of policies) {
    if (p.status === "ACTIVE") {
      activePoliciesCount += 1;
      activeCover += toNumber(p.coverageAmount);
      const end = new Date(p.endDate);
      if (end >= now && end <= in30Days) {
        upcomingRenewals.push({
          id: p.id,
          policyNumber: p.policyNumber,
          policyType: p.policyType,
          endDate: p.endDate,
          daysRemaining: Math.max(0, Math.ceil((end.getTime() - now.getTime()) / DAY_MS)),
          premiumAmount: toNumber(p.premiumAmount),
        });
      }
    }
  }

  return {
    role: "CUSTOMER",
    activeCover,
    activePoliciesCount,
    nextPremiumDue: openPayments[0]
      ? {
          id: openPayments[0].id,
          receiptNumber: openPayments[0].receiptNumber,
          billingPeriod: openPayments[0].billingPeriod,
          amount: toNumber(openPayments[0].amount),
          dueDate: openPayments[0].dueDate,
          paymentStatus: openPayments[0].paymentStatus,
          policyNumber: openPayments[0].policy.policyNumber,
          policyType: openPayments[0].policy.policyType,
        }
      : null,
    claimTimeline: claims.map((c) => ({
      id: c.id,
      claimNumber: c.claimNumber,
      policyNumber: c.policy.policyNumber,
      policyType: c.policy.policyType,
      status: c.status,
      claimAmount: toNumber(c.claimAmount),
      approvedAmount: c.approvedAmount !== null ? toNumber(c.approvedAmount) : null,
      submissionDate: c.submissionDate,
      reviewedAt: c.reviewedAt,
      paidAt: c.paidAt,
    })),
    upcomingRenewals,
    documents,
    supportSummary: {
      channel: "DEMO Support Desk",
      email: "support@shieldguard.demo",
      hours: "Mon–Sat, 9:00 AM – 6:00 PM IST",
    },
    unreadNotifications,
  };
}

async function getAgentDashboard(user) {
  const now = new Date();
  const in30Days = new Date(now.getTime() + 30 * DAY_MS);

  const [myCustomersCount, pendingProposals, policies, commissions, commissionAgg, unreadNotifications] =
    await Promise.all([
      prisma.customer.count({ where: { agentId: user.id } }),
      prisma.proposal.findMany({
        where: { customer: { agentId: user.id }, status: { in: ["PENDING", "INFO_REQUESTED"] } },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: {
          id: true,
          proposalNumber: true,
          policyType: true,
          status: true,
          requestedCoverage: true,
          createdAt: true,
          customer: { select: { user: { select: { name: true } } } },
        },
      }),
      prisma.policy.findMany({
        where: { customer: { agentId: user.id } },
        select: {
          id: true,
          policyNumber: true,
          policyType: true,
          status: true,
          endDate: true,
          premiumAmount: true,
          customer: { select: { user: { select: { name: true } } } },
        },
      }),
      prisma.commission.findMany({
        where: { agentId: user.id },
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true, amount: true, rateBps: true, status: true, createdAt: true },
      }),
      prisma.commission.aggregate({
        where: { agentId: user.id },
        _sum: { amount: true },
        _count: { _all: true },
      }),
      prisma.notification.count({ where: { userId: user.id, isRead: false } }),
    ]);

  const renewalsToFollowUp = [];
  const lapsedPolicies = [];
  for (const p of policies) {
    const end = new Date(p.endDate);
    if (p.status === "ACTIVE" && end >= now && end <= in30Days) {
      renewalsToFollowUp.push({
        id: p.id,
        policyNumber: p.policyNumber,
        policyType: p.policyType,
        customerName: p.customer.user.name,
        endDate: p.endDate,
        daysRemaining: Math.max(0, Math.ceil((end.getTime() - now.getTime()) / DAY_MS)),
      });
    } else if (p.status === "EXPIRED" || (p.status === "ACTIVE" && end < now)) {
      lapsedPolicies.push({
        id: p.id,
        policyNumber: p.policyNumber,
        policyType: p.policyType,
        customerName: p.customer.user.name,
        endDate: p.endDate,
      });
    }
  }

  const totalEarned = toNumber(commissionAgg?._sum?.amount || 0);

  return {
    role: "AGENT",
    myCustomersCount,
    pendingProposals: pendingProposals.map((p) => ({
      id: p.id,
      proposalNumber: p.proposalNumber,
      policyType: p.policyType,
      status: p.status,
      requestedCoverage: toNumber(p.requestedCoverage),
      customerName: p.customer.user.name,
      createdAt: p.createdAt,
    })),
    renewalsToFollowUp,
    lapsedPolicies,
    commissionSummary: {
      totalEarned,
      entriesCount: commissionAgg?._count?._all || 0,
      recent: commissions.map((c) => ({ ...c, amount: toNumber(c.amount) })),
    },
    unreadNotifications,
  };
}

async function getUnderwriterDashboard(user) {
  const now = new Date();
  const [proposals, infoRequestedCount, activePoliciesCount, unreadNotifications] =
    await Promise.all([
      prisma.proposal.findMany({
        where: { status: { in: ["PENDING", "INFO_REQUESTED"] } },
        orderBy: { createdAt: "asc" },
        take: 25,
        select: {
          id: true,
          proposalNumber: true,
          policyType: true,
          status: true,
          requestedCoverage: true,
          estimatedPremium: true,
          planId: true,
          createdAt: true,
          customer: { select: { dob: true, user: { select: { name: true } } } },
        },
      }),
      prisma.proposal.count({ where: { status: "INFO_REQUESTED" } }),
      prisma.policy.count({ where: { status: "ACTIVE" } }),
      prisma.notification.count({ where: { userId: user.id, isRead: false } }),
    ]);

  const proposalQueue = proposals.map((p) => {
    const ageDays = daysBetween(p.createdAt, now);
    const cov = toNumber(p.requestedCoverage);
    const riskFlags = [];
    if (cov >= 1_000_000) riskFlags.push("HIGH_COVERAGE");
    if (!p.planId) riskFlags.push("CUSTOM_PLAN");
    if (ageDays >= 3) riskFlags.push("AGING_QUEUE");
    if (p.customer?.dob) {
      const insuredAge = Math.floor(daysBetween(p.customer.dob, now) / 365.25);
      if (insuredAge >= 60) riskFlags.push("SENIOR_APPLICANT");
    }
    return {
      id: p.id,
      proposalNumber: p.proposalNumber,
      policyType: p.policyType,
      status: p.status,
      requestedCoverage: cov,
      estimatedPremium: toNumber(p.estimatedPremium),
      customerName: p.customer.user.name,
      ageDays,
      riskFlags,
      createdAt: p.createdAt,
    };
  });

  return {
    role: "UNDERWRITER",
    proposalQueue,
    totalPending: proposalQueue.filter((p) => p.status === "PENDING").length,
    infoRequestedCount,
    activePoliciesCount,
    unreadNotifications,
  };
}

async function getClaimsOfficerDashboard(user) {
  const now = new Date();
  const [openClaims, singleApprovalLimit, unreadNotifications] = await Promise.all([
    prisma.claim.findMany({
      where: {
        status: {
          in: ["PENDING", "INTIMATED", "DOCUMENTS_PENDING", "ASSESSMENT", "UNDER_REVIEW", "SECOND_APPROVAL_REQUIRED"],
        },
      },
      orderBy: [{ submissionDate: "asc" }, { claimAmount: "desc" }],
      take: 30,
      select: {
        id: true,
        claimNumber: true,
        status: true,
        claimAmount: true,
        approvedAmount: true,
        approvalLimitSnapshot: true,
        isPotentialDuplicate: true,
        incidentDate: true,
        submissionDate: true,
        policyId: true,
        policy: {
          select: {
            policyNumber: true,
            startDate: true,
            coverageAmount: true,
            customer: { select: { user: { select: { name: true } } } },
          },
        },
      },
    }),
    getConfigNumber("claims.single_approval_limit_inr", 50000),
    prisma.notification.count({ where: { userId: user.id, isRead: false } }),
  ]);

  const seenByPolicyDate = new Map();
  for (const c of openClaims) {
    const key = `${c.policyId}:${c.incidentDate ? new Date(c.incidentDate).toISOString().slice(0, 10) : "none"}`;
    seenByPolicyDate.set(key, (seenByPolicyDate.get(key) || 0) + 1);
  }

  const SLA_HOURS = 72;
  const claimQueue = openClaims.map((c) => {
    const ageHours = Math.max(0, Math.floor((now.getTime() - new Date(c.submissionDate).getTime()) / HOUR_MS));
    const amt = toNumber(c.claimAmount);
    const cov = toNumber(c.policy.coverageAmount);
    const limit = c.approvalLimitSnapshot !== null ? toNumber(c.approvalLimitSnapshot) : singleApprovalLimit;
    const fraudFlags = [];

    if (c.incidentDate) {
      const daysAfterStart = Math.floor(
        (new Date(c.incidentDate).getTime() - new Date(c.policy.startDate).getTime()) / DAY_MS
      );
      if (daysAfterStart >= 0 && daysAfterStart <= 30) fraudFlags.push("EARLY_CLAIM_AFTER_INCEPTION");
      const dupKey = `${c.policyId}:${new Date(c.incidentDate).toISOString().slice(0, 10)}`;
      if ((seenByPolicyDate.get(dupKey) || 0) > 1) fraudFlags.push("DUPLICATE_INCIDENT_DATE");
    }
    if (cov > 0 && amt >= cov * 0.85) fraudFlags.push("NEAR_COVERAGE_LIMIT");
    if (amt > limit) fraudFlags.push("ABOVE_DUAL_APPROVAL_LIMIT");
    if (c.isPotentialDuplicate) fraudFlags.push("POTENTIAL_DUPLICATE_CLAIM");

    return {
      id: c.id,
      claimNumber: c.claimNumber,
      policyNumber: c.policy.policyNumber,
      customerName: c.policy.customer.user.name,
      status: c.status,
      claimAmount: amt,
      approvedAmount: c.approvedAmount !== null ? toNumber(c.approvedAmount) : null,
      ageDays: Math.floor(ageHours / 24),
      slaHoursRemaining: SLA_HOURS - ageHours,
      slaBreached: ageHours > SLA_HOURS,
      fraudFlags,
      submissionDate: c.submissionDate,
    };
  });

  return {
    role: "CLAIMS_OFFICER",
    claimQueue,
    singleApprovalLimit,
    awaitingSecondApprovalCount: claimQueue.filter((c) => c.status === "SECOND_APPROVAL_REQUIRED").length,
    pendingCount: claimQueue.filter((c) => c.status === "PENDING").length,
    unreadNotifications,
  };
}

async function getFinanceDashboard(user) {
  const [paidPayments, pendingOffline, approvedClaims, openMismatches, unreadNotifications] = await Promise.all([
    prisma.premiumPayment.findMany({
      where: { paymentStatus: "PAID" },
      select: {
        id: true,
        receiptNumber: true,
        amount: true,
        refundedAmount: true,
        reconciledAt: true,
        transactionRef: true,
      },
    }),
    prisma.premiumPayment.findMany({
      where: { isOffline: true, paymentStatus: { in: ["PENDING", "OVERDUE"] } },
      orderBy: { paymentDate: "asc" },
      take: 20,
      select: {
        id: true,
        receiptNumber: true,
        billingPeriod: true,
        amount: true,
        paymentMethod: true,
        transactionRef: true,
        recordedById: true,
        proofDocumentId: true,
        policy: { select: { policyNumber: true, customer: { select: { user: { select: { name: true } } } } } },
      },
    }),
    prisma.claim.findMany({
      where: { status: { in: ["APPROVED", "PARTIALLY_APPROVED", "PAYOUT_PENDING"] }, paidAt: null },
      orderBy: { reviewedAt: "asc" },
      take: 20,
      select: {
        id: true,
        claimNumber: true,
        approvedAmount: true,
        claimAmount: true,
        reviewedAt: true,
        policy: { select: { policyNumber: true, customer: { select: { user: { select: { name: true } } } } } },
      },
    }),
    prisma.reconciliationMismatch.findMany({
      where: { status: { in: ["OPEN", "PENDING_APPROVAL"] } },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        id: true,
        entityType: true,
        entityId: true,
        reason: true,
        status: true,
        proposedAction: true,
        proposedById: true,
        metadata: true,
        expectedAmount: true,
        actualAmount: true,
        createdAt: true,
      },
    }),
    prisma.notification.count({ where: { userId: user.id, isRead: false } }),
  ]);

  let collectionsTotal = 0;
  let refundsTotal = 0;
  let refundsCount = 0;
  let unreconciledPaidCount = 0;
  const reconciliationMismatches = [];

  for (const p of paidPayments) {
    collectionsTotal += toNumber(p.amount);
    if (p.refundedAmount && toNumber(p.refundedAmount) > 0) {
      refundsTotal += toNumber(p.refundedAmount);
      refundsCount += 1;
    }
    if (!p.reconciledAt) {
      unreconciledPaidCount += 1;
      if (!p.transactionRef) {
        reconciliationMismatches.push({
          id: p.id,
          receiptNumber: p.receiptNumber,
          amount: toNumber(p.amount),
          reason: "MISSING_TRANSACTION_REF",
        });
      }
    }
  }

  for (const m of openMismatches) {
    reconciliationMismatches.push({
      id: `rec-${m.id}`,
      mismatchId: m.id,
      receiptNumber: `${m.entityType} #${m.entityId}`,
      amount: toNumber(m.expectedAmount ?? m.actualAmount ?? 0),
      reason: m.reason,
      reasonCode: m.metadata?.reasonCode || null,
      status: m.status,
      proposedAction: m.proposedAction || null,
      proposedById: m.proposedById || null,
      source: "DAILY_RECONCILIATION",
    });
  }

  return {
    role: "FINANCE",
    collectionsTotal,
    pendingVerificationQueue: pendingOffline.map((p) => ({
      id: p.id,
      receiptNumber: p.receiptNumber,
      policyNumber: p.policy.policyNumber,
      customerName: p.policy.customer.user.name,
      billingPeriod: p.billingPeriod,
      amount: toNumber(p.amount),
      paymentMethod: p.paymentMethod,
      transactionRef: p.transactionRef,
      recordedById: p.recordedById,
      proofDocumentId: p.proofDocumentId,
    })),
    approvedUnpaidClaims: approvedClaims.map((c) => ({
      id: c.id,
      claimNumber: c.claimNumber,
      policyNumber: c.policy.policyNumber,
      customerName: c.policy.customer.user.name,
      amount: toNumber(c.approvedAmount ?? c.claimAmount),
      reviewedAt: c.reviewedAt,
    })),
    refundsSummary: { totalRefunded: refundsTotal, count: refundsCount },
    reconciliationMismatches,
    unreconciledPaidCount,
    unreadNotifications,
  };
}

async function getAdminDashboard(user) {
  const [
    totalCustomers,
    unassignedCustomersCount,
    activePoliciesCount,
    totalPoliciesCount,
    paidAgg,
    approvedClaimsAgg,
    usersByRoleRows,
    pendingInvitationsCount,
    securityAlerts,
    unreadNotifications,
  ] = await Promise.all([
    prisma.customer.count(),
    prisma.customer.count({ where: { agentId: null } }),
    prisma.policy.count({ where: { status: "ACTIVE" } }),
    prisma.policy.count(),
    prisma.premiumPayment.findMany({ where: { paymentStatus: "PAID" }, select: { amount: true } }),
    prisma.claim.findMany({ where: { status: "APPROVED" }, select: { approvedAmount: true, claimAmount: true } }),
    prisma.user.findMany({ select: { role: true, isActive: true } }),
    prisma.staffInvitation.count({ where: { acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } } }),
    prisma.auditLog.findMany({
      where: {
        action: {
          in: [
            "AUTH_LOGIN_FAILED",
            "AUTH_ACCOUNT_LOCKED",
            "MFA_ACCOUNT_LOCKED",
            "MFA_VERIFY_LOCKED",
            "AUTH_REGISTER_DUPLICATE_IGNORED",
            "USER_DEACTIVATED",
            "CUSTOMER_DEACTIVATED",
            "CONFIG_UPDATED",
          ],
        },
      },
      orderBy: { createdAt: "desc" },
      take: 10,
      select: { id: true, action: true, entityType: true, entityId: true, ipAddress: true, createdAt: true },
    }),
    prisma.notification.count({ where: { userId: user.id, isRead: false } }),
  ]);

  const collectedRevenue = paidAgg.reduce((s, r) => s + toNumber(r.amount), 0);
  const approvedPayouts = approvedClaimsAgg.reduce((s, r) => s + toNumber(r.approvedAmount ?? r.claimAmount), 0);
  const lossRatio = collectedRevenue > 0 ? Math.round((approvedPayouts / collectedRevenue) * 10000) / 100 : 0;

  const byRole = {};
  let activeUsers = 0;
  for (const u of usersByRoleRows) {
    byRole[u.role] = (byRole[u.role] || 0) + 1;
    if (u.isActive) activeUsers += 1;
  }

  return {
    role: "ADMIN",
    businessTotals: {
      totalCustomers,
      activePoliciesCount,
      totalPoliciesCount,
      collectedRevenue,
      approvedPayouts,
    },
    lossRatio,
    usersSummary: { totalUsers: usersByRoleRows.length, activeUsers, byRole },
    pendingInvitationsCount,
    unassignedCustomersCount,
    securityAlerts,
    unreadNotifications,
  };
}

async function getDashboardStats(user) {
  switch (user.role) {
    case "CUSTOMER":
      return getCustomerDashboard(user);
    case "AGENT":
      return getAgentDashboard(user);
    case "UNDERWRITER":
      return getUnderwriterDashboard(user);
    case "CLAIMS_OFFICER":
      return getClaimsOfficerDashboard(user);
    case "FINANCE":
      return getFinanceDashboard(user);
    case "ADMIN":
      return getAdminDashboard(user);
    default:
      throw new ForbiddenError(`No dashboard available for role '${user.role}'`);
  }
}

module.exports = {
  getDashboardStats,
  getCustomerDashboard,
  getAgentDashboard,
  getUnderwriterDashboard,
  getClaimsOfficerDashboard,
  getFinanceDashboard,
  getAdminDashboard,
};
