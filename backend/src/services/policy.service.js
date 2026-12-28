const prisma = require("../config/prisma");
const { BadRequestError, ForbiddenError, NotFoundError } = require("../utils/errors");
const { assertCustomerAccess, canTransitionPolicy } = require("../utils/access");
const { hasPermission } = require("../auth/permissions");
const { generatePolicyNumber } = require("../utils/generators");
const { toNumber } = require("../utils/money");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { recordAudit } = require("./audit.service");
const { createNotification } = require("./notification.service");

function serializePolicy(policy) {
  const isPastTerm = policy.endDate ? new Date(policy.endDate) < new Date() : false;
  return {
    ...policy,
    isPastTerm,
    premiumAmount: toNumber(policy.premiumAmount),
    coverageAmount: toNumber(policy.coverageAmount),
    deductible: toNumber(policy.deductible),
    plan: policy.plan
      ? {
          id: policy.plan.id,
          code: policy.plan.code,
          name: policy.plan.name,
          policyType: policy.plan.policyType,
        }
      : null,
  };
}

function addMonths(date, months) {
  const d = new Date(date);
  const originalDay = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(originalDay, lastDay));
  return d;
}

async function syncExpiredPolicies() {
  const now = new Date();
  await prisma.policy.updateMany({
    where: {
      status: "ACTIVE",
      endDate: { lt: now },
    },
    data: { status: "EXPIRED" },
  });
}

function buildPolicyWhere(user, query = {}) {
  const where = {};

  if (user.role === "CUSTOMER") {
    where.customer = { userId: user.id };
  } else if (user.role === "AGENT") {
    where.customer = { agentId: user.id };
  }

  if (query.customerId) {
    where.customerId = Number(query.customerId);
  }
  if (query.status) {
    where.status = query.status;
  }
  if (query.policyType) {
    where.policyType = { equals: query.policyType, mode: "insensitive" };
  }
  if (query.expiringDays) {
    const now = new Date();
    const cutoff = new Date(now.getTime() + Number(query.expiringDays) * 24 * 60 * 60 * 1000);
    where.status = "ACTIVE";
    where.endDate = { gte: now, lte: cutoff };
  }
  if (query.search) {
    where.OR = [
      { policyNumber: { contains: query.search, mode: "insensitive" } },
      { policyType: { contains: query.search, mode: "insensitive" } },
      { customer: { user: { name: { contains: query.search, mode: "insensitive" } } } },
      { customer: { user: { email: { contains: query.search, mode: "insensitive" } } } },
    ];
  }

  return where;
}

async function listPolicies(user, query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = buildPolicyWhere(user, query);

  const [rows, total] = await Promise.all([
    prisma.policy.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: {
        customer: {
          include: {
            user: { select: { id: true, name: true, email: true } },
          },
        },
        plan: { select: { id: true, code: true, name: true, policyType: true } },
        _count: { select: { claims: true, premiumPayments: true, documents: true } },
      },
    }),
    prisma.policy.count({ where }),
  ]);

  return buildPaginatedResponse(rows.map(serializePolicy), total, page, limit);
}

async function getExpiringPolicies(user, days = 30) {
  const now = new Date();
  const cutoff = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

  const where = buildPolicyWhere(user, { expiringDays: days });
  where.endDate = { gte: now, lte: cutoff };

  const rows = await prisma.policy.findMany({
    where,
    orderBy: { endDate: "asc" },
    include: {
      customer: {
        include: { user: { select: { id: true, name: true, email: true } } },
      },
      plan: { select: { id: true, code: true, name: true, policyType: true } },
    },
  });

  return rows.map((p) => {
    const daysRemaining = Math.max(
      0,
      Math.ceil((new Date(p.endDate).getTime() - now.getTime()) / (24 * 60 * 60 * 1000))
    );
    return {
      ...serializePolicy(p),
      daysRemaining,
    };
  });
}

async function getPolicyById(user, id) {
  const policy = await prisma.policy.findUnique({
    where: { id },
    include: {
      customer: {
        include: {
          user: { select: { id: true, name: true, email: true } },
        },
      },
      plan: { select: { id: true, code: true, name: true, policyType: true } },
      renewedFrom: { select: { id: true, policyNumber: true } },
      renewals: { select: { id: true, policyNumber: true, status: true, startDate: true, endDate: true } },
      claims: { orderBy: { submissionDate: "desc" } },
      premiumPayments: { orderBy: { paymentDate: "desc" } },
      documents: { orderBy: { uploadedAt: "desc" } },
    },
  });

  if (!policy) {
    throw new NotFoundError("Policy not found");
  }

  assertCustomerAccess(user, policy.customer);

  const serialized = serializePolicy(policy);
  serialized.claims = policy.claims.map((c) => ({
    ...c,
    claimAmount: toNumber(c.claimAmount),
    approvedAmount: c.approvedAmount !== null ? toNumber(c.approvedAmount) : null,
  }));
  serialized.premiumPayments = policy.premiumPayments.map((pay) => ({
    ...pay,
    amount: toNumber(pay.amount),
  }));
  serialized.documents = policy.documents.map(({ filePath, ...doc }) => doc);

  return serialized;
}

async function createPolicy(actor, data, context = {}) {
  if (!hasPermission(actor.role, "policy:create")) {
    throw new ForbiddenError("You do not have permission to issue policies");
  }

  const customer = await prisma.customer.findUnique({
    where: { id: data.customerId },
    include: { user: { select: { id: true, name: true, email: true } } },
  });
  if (!customer) {
    throw new NotFoundError("Customer not found");
  }
  assertCustomerAccess(actor, customer);

  if (data.planId) {
    const plan = await prisma.policyPlan.findUnique({ where: { id: data.planId } });
    if (!plan || !plan.isActive) {
      throw new BadRequestError("Selected policy plan is invalid or inactive");
    }
  }

  const now = new Date();
  const status = data.endDate < now ? "EXPIRED" : "ACTIVE";

  const policy = await prisma.$transaction(async (tx) => {
    const created = await tx.policy.create({
      data: {
        customerId: data.customerId,
        planId: data.planId || null,
        policyNumber: generatePolicyNumber(),
        policyType: data.policyType,
        premiumAmount: data.premiumAmount,
        coverageAmount: data.coverageAmount,
        deductible: data.deductible ?? 0,
        billingCycle: data.billingCycle || "ANNUAL",
        startDate: data.startDate,
        endDate: data.endDate,
        status,
        notes: data.notes || null,
        createdById: actor.id,
      },
      include: {
        customer: { include: { user: { select: { id: true, name: true, email: true } } } },
        plan: { select: { id: true, code: true, name: true, policyType: true } },
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "POLICY_CREATED",
        entityType: "Policy",
        entityId: created.id,
        metadata: {
          policyNumber: created.policyNumber,
          policyType: created.policyType,
          customerId: created.customerId,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    await createNotification(
      {
        userId: customer.userId,
        type: "POLICY_CREATED",
        title: "New Policy Issued",
        message: `Your ${created.policyType} policy (${created.policyNumber}) has been issued.`,
        entityType: "Policy",
        entityId: created.id,
      },
      tx
    );

    return created;
  });

  return serializePolicy(policy);
}

async function updatePolicy(actor, id, data, context = {}) {
  if (!hasPermission(actor.role, "policy:update")) {
    throw new ForbiddenError("You do not have permission to update policies");
  }

  const existing = await prisma.policy.findUnique({
    where: { id },
    include: { customer: true },
  });
  if (!existing) {
    throw new NotFoundError("Policy not found");
  }
  assertCustomerAccess(actor, existing.customer);

  if (existing.status !== "ACTIVE") {
    throw new BadRequestError(
      `Only ACTIVE policies can be updated (current status: ${existing.status})`
    );
  }

  // Only non-financial metadata (`notes`) may be edited via PATCH; status and amounts cannot change here.
  const allowedUpdate = {};
  if (Object.prototype.hasOwnProperty.call(data, "notes")) {
    allowedUpdate.notes = data.notes;
  }

  if (Object.keys(allowedUpdate).length === 0) {
    throw new BadRequestError("No editable policy fields were provided");
  }

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.policy.update({
      where: { id },
      data: allowedUpdate,
      include: {
        customer: { include: { user: { select: { id: true, name: true, email: true } } } },
        plan: { select: { id: true, code: true, name: true, policyType: true } },
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "POLICY_UPDATED",
        entityType: "Policy",
        entityId: id,
        metadata: { fields: Object.keys(allowedUpdate), policyNumber: result.policyNumber },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return result;
  });

  return serializePolicy(updated);
}

async function renewPolicy(actor, id, data, context = {}) {
  if (!hasPermission(actor.role, "policy:renew")) {
    throw new ForbiddenError("You do not have permission to renew policies");
  }

  const existing = await prisma.policy.findUnique({
    where: { id },
    include: {
      customer: { include: { user: { select: { id: true, name: true, email: true } } } },
      plan: true,
    },
  });
  if (!existing) {
    throw new NotFoundError("Policy not found");
  }
  assertCustomerAccess(actor, existing.customer);

  if (existing.status === "CANCELLED") {
    throw new BadRequestError("Cancelled policies cannot be renewed directly; create a new policy instead");
  }

  const now = new Date();
  const newStart = existing.endDate > now ? new Date(existing.endDate) : now;
  const newEnd = addMonths(newStart, data.durationMonths || 12);

  const renewed = await prisma.$transaction(async (tx) => {
    if (existing.status === "ACTIVE" && existing.endDate < now) {
      await tx.policy.update({
        where: { id: existing.id },
        data: { status: "EXPIRED" },
      });
    }

    const created = await tx.policy.create({
      data: {
        customerId: existing.customerId,
        planId: existing.planId,
        renewedFromId: existing.id,
        policyNumber: generatePolicyNumber(),
        policyType: existing.policyType,
        premiumAmount:
          data.premiumAmount !== undefined ? data.premiumAmount : existing.premiumAmount,
        coverageAmount:
          data.coverageAmount !== undefined ? data.coverageAmount : existing.coverageAmount,
        deductible: existing.deductible,
        billingCycle: data.billingCycle || existing.billingCycle,
        startDate: newStart,
        endDate: newEnd,
        status: "ACTIVE",
        notes: data.notes || `Renewed from policy ${existing.policyNumber}`,
        createdById: actor.id,
      },
      include: {
        customer: { include: { user: { select: { id: true, name: true, email: true } } } },
        plan: { select: { id: true, code: true, name: true, policyType: true } },
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "POLICY_RENEWED",
        entityType: "Policy",
        entityId: created.id,
        metadata: {
          renewedFromId: existing.id,
          renewedFromNumber: existing.policyNumber,
          newPolicyNumber: created.policyNumber,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    await createNotification(
      {
        userId: existing.customer.userId,
        type: "POLICY_RENEWED",
        title: "Policy Renewed",
        message: `Policy ${existing.policyNumber} was renewed as ${created.policyNumber}.`,
        entityType: "Policy",
        entityId: created.id,
      },
      tx
    );

    return created;
  });

  return serializePolicy(renewed);
}

async function cancelPolicy(actor, id, data, context = {}) {
  if (!hasPermission(actor.role, "policy:cancel")) {
    throw new ForbiddenError("You do not have permission to cancel policies");
  }

  const existing = await prisma.policy.findUnique({
    where: { id },
    include: {
      customer: { include: { user: { select: { id: true, name: true, email: true } } } },
    },
  });
  if (!existing) {
    throw new NotFoundError("Policy not found");
  }
  assertCustomerAccess(actor, existing.customer);

  if (!canTransitionPolicy(existing.status, "CANCELLED")) {
    throw new BadRequestError(`Policy in status '${existing.status}' cannot be cancelled`);
  }

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.policy.update({
      where: { id },
      data: {
        status: "CANCELLED",
        cancellationReason: data.reason,
        cancelledAt: new Date(),
      },
      include: {
        customer: { include: { user: { select: { id: true, name: true, email: true } } } },
        plan: { select: { id: true, code: true, name: true, policyType: true } },
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "POLICY_CANCELLED",
        entityType: "Policy",
        entityId: id,
        metadata: { policyNumber: result.policyNumber, reason: data.reason },
        ipAddress: context.ipAddress,
      },
      tx
    );

    await createNotification(
      {
        userId: existing.customer.userId,
        type: "POLICY_CANCELLED",
        title: "Policy Cancelled",
        message: `Policy ${result.policyNumber} has been cancelled. Reason: ${data.reason}`,
        entityType: "Policy",
        entityId: id,
      },
      tx
    );

    return result;
  });

  return serializePolicy(updated);
}

async function exportPolicies(user, query = {}) {
  const where = buildPolicyWhere(user, query);
  const rows = await prisma.policy.findMany({
    where,
    orderBy: { createdAt: "desc" },
    include: {
      customer: { include: { user: { select: { name: true, email: true } } } },
      plan: { select: { name: true } },
    },
  });
  return rows.map(serializePolicy);
}

module.exports = {
  listPolicies,
  getExpiringPolicies,
  getPolicyById,
  createPolicy,
  updatePolicy,
  renewPolicy,
  cancelPolicy,
  exportPolicies,
  syncExpiredPolicies,
  serializePolicy,
};
