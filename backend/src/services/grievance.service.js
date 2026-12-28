const prisma = require("../config/prisma");
const { BadRequestError, ForbiddenError, NotFoundError } = require("../utils/errors");
const { assertCustomerAccess } = require("../utils/access");
const { generateReference } = require("../utils/generators");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { recordAudit } = require("./audit.service");
const { createNotification } = require("./notification.service");
const { getConfigNumber } = require("./config.service");

const HOUR_MS = 60 * 60 * 1000;

const GRIEVANCE_INCLUDE = {
  customer: { include: { user: { select: { id: true, name: true, email: true } } } },
  policy: { select: { id: true, policyNumber: true, policyType: true } },
  claim: { select: { id: true, claimNumber: true, status: true } },
  createdBy: { select: { id: true, name: true, role: true } },
  assignedTo: { select: { id: true, name: true, role: true } },
  resolvedBy: { select: { id: true, name: true, role: true } },
  _count: { select: { messages: true } },
};

function enrichSla(ticket) {
  if (!ticket) return ticket;
  const now = Date.now();
  const dueMs = new Date(ticket.slaDueAt).getTime();
  const diffHours = Math.round((dueMs - now) / HOUR_MS);
  const isFinal = ticket.status === "RESOLVED" || ticket.status === "CLOSED";
  const slaBreached = !isFinal && now > dueMs;
  return {
    ...ticket,
    slaHoursRemaining: isFinal ? 0 : diffHours,
    slaBreached,
  };
}

function assertTicketAccess(user, ticket) {
  if (user.role === "CUSTOMER") {
    if (ticket.customer?.userId !== user.id) {
      throw new ForbiddenError("You do not have access to this grievance ticket");
    }
  } else if (user.role === "AGENT") {
    if (!ticket.customer || ticket.customer.agentId !== user.id) {
      throw new ForbiddenError("You can only access grievances for your assigned customers");
    }
  }
}

async function listGrievances(user, query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = {};
  if (user.role === "CUSTOMER") {
    where.customer = { userId: user.id };
  } else if (user.role === "AGENT") {
    where.customer = { agentId: user.id };
  }
  if (query.status) where.status = query.status;
  if (query.category) where.category = query.category;
  if (query.priority) where.priority = query.priority;

  const [rows, total] = await Promise.all([
    prisma.grievanceTicket.findMany({
      where,
      skip,
      take: limit,
      orderBy: [{ status: "asc" }, { slaDueAt: "asc" }],
      include: GRIEVANCE_INCLUDE,
    }),
    prisma.grievanceTicket.count({ where }),
  ]);

  return buildPaginatedResponse(rows.map(enrichSla), total, page, limit);
}

async function getGrievanceById(user, id) {
  const ticket = await prisma.grievanceTicket.findUnique({
    where: { id },
    include: {
      ...GRIEVANCE_INCLUDE,
      messages: {
        orderBy: { createdAt: "asc" },
        include: { author: { select: { id: true, name: true, role: true } } },
      },
    },
  });
  if (!ticket) throw new NotFoundError("Grievance ticket not found");
  assertTicketAccess(user, ticket);

  const isStaffHandler = !["CUSTOMER", "AGENT"].includes(user.role);
  const visibleMessages = isStaffHandler
    ? ticket.messages
    : ticket.messages.filter((m) => !m.isInternal);

  return enrichSla({ ...ticket, messages: visibleMessages });
}

async function createGrievance(actor, data, context = {}) {
  let customer;
  if (actor.role === "CUSTOMER") {
    customer = await prisma.customer.findUnique({
      where: { userId: actor.id },
      select: { id: true, userId: true, agentId: true },
    });
    if (!customer) throw new BadRequestError("Customer profile not found");
  } else {
    if (!data.customerId) {
      throw new BadRequestError("customerId is required when filing on behalf of a customer");
    }
    customer = await prisma.customer.findUnique({
      where: { id: data.customerId },
      select: { id: true, userId: true, agentId: true },
    });
    if (!customer) throw new NotFoundError("Customer not found");
    assertCustomerAccess(actor, customer);
  }

  if (data.policyId) {
    const p = await prisma.policy.findUnique({
      where: { id: data.policyId },
      select: { customerId: true },
    });
    if (!p || p.customerId !== customer.id) {
      throw new BadRequestError("Selected policy does not belong to this customer");
    }
  }
  if (data.claimId) {
    const c = await prisma.claim.findUnique({
      where: { id: data.claimId },
      select: { policy: { select: { customerId: true } } },
    });
    if (!c || c.policy.customerId !== customer.id) {
      throw new BadRequestError("Selected claim does not belong to this customer");
    }
  }

  const slaHours = await getConfigNumber("grievance.sla_hours", 336);
  const now = new Date();
  const slaDueAt = new Date(now.getTime() + slaHours * HOUR_MS);

  const createdId = await prisma.$transaction(async (tx) => {
    const created = await tx.grievanceTicket.create({
      data: {
        ticketNumber: generateReference("GRV"),
        customerId: customer.id,
        policyId: data.policyId || null,
        claimId: data.claimId || null,
        createdById: actor.id,
        category: data.category,
        priority: data.priority,
        subject: data.subject,
        description: data.description,
        status: "OPEN",
        slaHours,
        slaDueAt,
      },
      select: { id: true, ticketNumber: true },
    });

    await tx.grievanceMessage.create({
      data: {
        ticketId: created.id,
        authorId: actor.id,
        authorRole: actor.role,
        message: data.description,
        isInternal: false,
      },
      select: { id: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "GRIEVANCE_CREATED",
        entityType: "GrievanceTicket",
        entityId: created.id,
        metadata: {
          ticketNumber: created.ticketNumber,
          category: data.category,
          priority: data.priority,
          slaHours,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return created.id;
  });

  return getGrievanceById(actor, createdId);
}

async function addGrievanceMessage(actor, id, data, context = {}) {
  const existing = await prisma.grievanceTicket.findUnique({
    where: { id },
    include: { customer: { select: { userId: true, agentId: true } } },
  });
  if (!existing) throw new NotFoundError("Grievance ticket not found");
  assertTicketAccess(actor, existing);

  if (existing.status === "CLOSED") {
    throw new BadRequestError("Cannot post messages to a CLOSED grievance ticket");
  }

  const isStaffHandler = !["CUSTOMER", "AGENT"].includes(actor.role);
  const isInternal = Boolean(data.isInternal && isStaffHandler);

  await prisma.$transaction(async (tx) => {
    await tx.grievanceMessage.create({
      data: {
        ticketId: id,
        authorId: actor.id,
        authorRole: actor.role,
        message: data.message,
        isInternal,
      },
      select: { id: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "GRIEVANCE_REPLIED",
        entityType: "GrievanceTicket",
        entityId: id,
        metadata: { isInternal },
        ipAddress: context.ipAddress,
      },
      tx
    );

    if (!isInternal && isStaffHandler && existing.customer?.userId) {
      await createNotification(
        {
          userId: existing.customer.userId,
          type: "GRIEVANCE_UPDATED",
          title: `Update on Grievance ${existing.ticketNumber}`,
          message: "Our grievance officer posted a new response on your ticket.",
          entityType: "GrievanceTicket",
          entityId: id,
        },
        tx
      );
    }
  });

  return getGrievanceById(actor, id);
}

async function updateGrievanceStatus(actor, id, data, context = {}) {
  const existing = await prisma.grievanceTicket.findUnique({
    where: { id },
    include: { customer: { select: { userId: true } } },
  });
  if (!existing) throw new NotFoundError("Grievance ticket not found");

  if (existing.status === "CLOSED") {
    throw new BadRequestError("Ticket is already CLOSED");
  }
  if (data.status === "CLOSED" && existing.status !== "RESOLVED") {
    throw new BadRequestError("Only RESOLVED grievances can be CLOSED");
  }

  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.grievanceTicket.update({
      where: { id },
      data: {
        status: data.status,
        assignedToId: data.assignedToId !== undefined ? data.assignedToId : existing.assignedToId || actor.id,
        resolutionSummary:
          data.status === "RESOLVED" ? data.resolutionSummary : existing.resolutionSummary,
        resolvedById: data.status === "RESOLVED" ? actor.id : existing.resolvedById,
        resolvedAt: data.status === "RESOLVED" ? now : existing.resolvedAt,
        closedAt: data.status === "CLOSED" ? now : existing.closedAt,
      },
      select: { id: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: `GRIEVANCE_${data.status}`,
        entityType: "GrievanceTicket",
        entityId: id,
        metadata: { ticketNumber: existing.ticketNumber },
        ipAddress: context.ipAddress,
      },
      tx
    );

    if (existing.customer?.userId) {
      await createNotification(
        {
          userId: existing.customer.userId,
          type: "GRIEVANCE_UPDATED",
          title: `Grievance ${existing.ticketNumber}: ${data.status}`,
          message:
            data.status === "RESOLVED"
              ? `Your grievance has been resolved: ${data.resolutionSummary}`
              : `Grievance status updated to ${data.status}.`,
          entityType: "GrievanceTicket",
          entityId: id,
        },
        tx
      );
    }
  });

  return getGrievanceById(actor, id);
}

async function escalateGrievance(actor, id, data, context = {}) {
  const existing = await prisma.grievanceTicket.findUnique({
    where: { id },
    include: { customer: { select: { userId: true, agentId: true } } },
  });
  if (!existing) throw new NotFoundError("Grievance ticket not found");
  assertTicketAccess(actor, existing);

  if (existing.status === "RESOLVED" || existing.status === "CLOSED") {
    throw new BadRequestError(`Cannot escalate a ${existing.status} grievance ticket`);
  }

  const nextLevel = Math.min(3, (existing.escalationLevel || 0) + 1);
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.grievanceTicket.update({
      where: { id },
      data: {
        status: "ESCALATED",
        escalationLevel: nextLevel,
        escalatedAt: now,
        escalationReason: data.reason,
        priority: nextLevel >= 2 ? "CRITICAL" : "HIGH",
      },
      select: { id: true },
    });

    await tx.grievanceMessage.create({
      data: {
        ticketId: id,
        authorId: actor.id,
        authorRole: actor.role,
        message: `[ESCALATED L${nextLevel}] ${data.reason}`,
        isInternal: false,
      },
      select: { id: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "GRIEVANCE_ESCALATED",
        entityType: "GrievanceTicket",
        entityId: id,
        metadata: {
          ticketNumber: existing.ticketNumber,
          escalationLevel: nextLevel,
          reason: data.reason,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    if (existing.customer?.userId) {
      await createNotification(
        {
          userId: existing.customer.userId,
          type: "GRIEVANCE_ESCALATED",
          title: `Grievance Escalated (Level ${nextLevel})`,
          message: `Ticket ${existing.ticketNumber} has been escalated for senior review.`,
          entityType: "GrievanceTicket",
          entityId: id,
        },
        tx
      );
    }
  });

  return getGrievanceById(actor, id);
}

async function escalateOverdueGrievances(now = new Date()) {
  const overdue = await prisma.grievanceTicket.findMany({
    where: {
      status: { in: ["OPEN", "IN_PROGRESS"] },
      slaDueAt: { lt: now },
    },
    include: { customer: { select: { userId: true } } },
    take: 200,
  });

  let escalated = 0;
  for (const ticket of overdue) {
    await prisma.$transaction(async (tx) => {
      await tx.grievanceTicket.update({
        where: { id: ticket.id },
        data: {
          status: "ESCALATED",
          escalationLevel: Math.max(1, (ticket.escalationLevel || 0) + 1),
          escalatedAt: now,
          escalationReason: "Automatic SLA breach escalation by scheduled job",
          priority: "HIGH",
        },
        select: { id: true },
      });
      await recordAudit(
        {
          action: "GRIEVANCE_AUTO_ESCALATED",
          entityType: "GrievanceTicket",
          entityId: ticket.id,
          metadata: { ticketNumber: ticket.ticketNumber, slaDueAt: ticket.slaDueAt.toISOString() },
        },
        tx
      );
      if (ticket.customer?.userId) {
        await createNotification(
          {
            userId: ticket.customer.userId,
            type: "GRIEVANCE_ESCALATED",
            title: `Grievance SLA Breached: ${ticket.ticketNumber}`,
            message: "Your ticket exceeded its SLA target and was automatically escalated.",
            entityType: "GrievanceTicket",
            entityId: ticket.id,
          },
          tx
        );
      }
    });
    escalated += 1;
  }

  return { escalatedGrievances: escalated };
}

module.exports = {
  listGrievances,
  getGrievanceById,
  createGrievance,
  addGrievanceMessage,
  updateGrievanceStatus,
  escalateGrievance,
  escalateOverdueGrievances,
};
