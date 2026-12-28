const bcrypt = require("bcrypt");
const prisma = require("../config/prisma");
const { getEnv } = require("../config/env");
const {
  BadRequestError,
  ConflictError,
  NotFoundError,
} = require("../utils/errors");
const { assertCustomerAccess } = require("../utils/access");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { toNumber } = require("../utils/money");
const { recordAudit } = require("./audit.service");
const { bumpPasswordVersion } = require("../utils/session");
const { MAX_PASSWORD_BYTES } = require("../validators/auth.validator");

function serializeCustomer(customer) {
  return {
    id: customer.id,
    userId: customer.userId,
    agentId: customer.agentId,
    phone: customer.phone,
    dob: customer.dob,
    address: customer.address,
    emergencyContact: customer.emergencyContact,
    nationalId: customer.nationalId,
    createdAt: customer.createdAt,
    updatedAt: customer.updatedAt,
    user: customer.user
      ? {
          id: customer.user.id,
          name: customer.user.name,
          email: customer.user.email,
          role: customer.user.role,
          isActive: customer.user.isActive,
          lastLoginAt: customer.user.lastLoginAt,
        }
      : undefined,
    agent: customer.agent
      ? {
          id: customer.agent.id,
          name: customer.agent.name,
          email: customer.agent.email,
        }
      : null,
    _count: customer._count,
  };
}

function buildCustomerWhere(user, query = {}) {
  const where = {};

  if (user.role === "AGENT") {
    where.agentId = user.id;
  } else if (user.role === "CUSTOMER") {
    where.userId = user.id;
  } else if (query.agentId) {
    where.agentId = Number(query.agentId);
  }

  if (query.isActive !== undefined) {
    where.user = { ...(where.user || {}), isActive: query.isActive };
  }

  if (query.search) {
    const searchFilter = [
      { user: { name: { contains: query.search, mode: "insensitive" } } },
      { user: { email: { contains: query.search, mode: "insensitive" } } },
      { phone: { contains: query.search, mode: "insensitive" } },
      { address: { contains: query.search, mode: "insensitive" } },
    ];
    if (where.OR) {
      where.AND = [{ OR: where.OR }, { OR: searchFilter }];
      delete where.OR;
    } else {
      where.OR = searchFilter;
    }
  }

  return where;
}

async function listCustomers(user, query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = buildCustomerWhere(user, query);

  const [rows, total] = await Promise.all([
    prisma.customer.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: {
        user: {
          select: { id: true, name: true, email: true, role: true, isActive: true, lastLoginAt: true },
        },
        agent: {
          select: { id: true, name: true, email: true },
        },
        _count: {
          select: { policies: true, documents: true },
        },
      },
    }),
    prisma.customer.count({ where }),
  ]);

  return buildPaginatedResponse(rows.map(serializeCustomer), total, page, limit);
}

async function listAgents() {
  return prisma.user.findMany({
    where: { role: { in: ["ADMIN", "AGENT"] }, isActive: true },
    select: { id: true, name: true, email: true, role: true },
    orderBy: { name: "asc" },
  });
}

async function getCustomerById(user, id) {
  const customer = await prisma.customer.findUnique({
    where: { id },
    include: {
      user: {
        select: { id: true, name: true, email: true, role: true, isActive: true, lastLoginAt: true },
      },
      agent: {
        select: { id: true, name: true, email: true },
      },
      policies: {
        orderBy: { createdAt: "desc" },
        include: {
          _count: { select: { claims: true, premiumPayments: true } },
        },
      },
      documents: {
        orderBy: { uploadedAt: "desc" },
      },
    },
  });

  if (!customer) {
    throw new NotFoundError("Customer not found");
  }

  assertCustomerAccess(user, customer);

  const serialized = serializeCustomer(customer);
  serialized.policies = customer.policies.map((p) => ({
    ...p,
    premiumAmount: toNumber(p.premiumAmount),
    coverageAmount: toNumber(p.coverageAmount),
    deductible: toNumber(p.deductible),
  }));
  serialized.documents = customer.documents.map(({ filePath, ...doc }) => doc);

  return serialized;
}

async function createCustomer(actor, data, context = {}) {
  const existing = await prisma.user.findUnique({
    where: { email: data.email },
    select: { id: true },
  });
  if (existing) {
    throw new ConflictError("A user with this email already exists");
  }

  let agentId = actor.role === "AGENT" ? actor.id : data.agentId || null;
  if (agentId) {
    const agent = await prisma.user.findFirst({
      where: { id: agentId, role: { in: ["ADMIN", "AGENT"] }, isActive: true },
      select: { id: true },
    });
    if (!agent) {
      throw new BadRequestError("Assigned agent not found or inactive");
    }
  }

  if (Buffer.byteLength(String(data.password || ""), "utf8") > MAX_PASSWORD_BYTES) {
    throw new BadRequestError(`Password must not exceed ${MAX_PASSWORD_BYTES} bytes in UTF-8`);
  }
  const hashedPassword = await bcrypt.hash(data.password, getEnv().BCRYPT_SALT_ROUNDS);

  const customer = await prisma.$transaction(async (tx) => {
    const createdUser = await tx.user.create({
      data: {
        name: data.name,
        email: data.email,
        password: hashedPassword,
        role: "CUSTOMER",
        customer: {
          create: {
            agentId,
            phone: data.phone,
            dob: data.dob,
            address: data.address,
            emergencyContact: data.emergencyContact || null,
            nationalId: data.nationalId || null,
          },
        },
      },
      include: {
        customer: {
          include: {
            user: {
              select: { id: true, name: true, email: true, role: true, isActive: true, lastLoginAt: true },
            },
            agent: { select: { id: true, name: true, email: true } },
          },
        },
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "CUSTOMER_CREATED",
        entityType: "Customer",
        entityId: createdUser.customer.id,
        metadata: { email: data.email, agentId },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return createdUser.customer;
  });

  return serializeCustomer(customer);
}

async function updateCustomer(actor, id, data, context = {}) {
  const existing = await prisma.customer.findUnique({
    where: { id },
    include: { user: true },
  });
  if (!existing) {
    throw new NotFoundError("Customer not found");
  }

  assertCustomerAccess(actor, existing);

  if (data.agentId !== undefined) {
    if (actor.role !== "ADMIN") {
      delete data.agentId;
    } else if (data.agentId !== null) {
      const agent = await prisma.user.findFirst({
        where: { id: data.agentId, role: { in: ["ADMIN", "AGENT"] }, isActive: true },
        select: { id: true },
      });
      if (!agent) {
        throw new BadRequestError("Assigned agent not found or inactive");
      }
    }
  }

  const updated = await prisma.$transaction(async (tx) => {
    const userUpdate = {};
    let shouldRevokeSessions = false;
    if (data.name !== undefined) userUpdate.name = data.name;
    if (data.isActive !== undefined && actor.role === "ADMIN") {
      userUpdate.isActive = data.isActive;
      if (data.isActive === false && existing.user.isActive) {
        shouldRevokeSessions = true;
      }
    }
    if (Object.keys(userUpdate).length > 0) {
      await tx.user.update({
        where: { id: existing.userId },
        data: userUpdate,
      });
    }
    if (shouldRevokeSessions) {
      await bumpPasswordVersion(existing.userId, tx);
    }

    const customerUpdate = {};
    for (const field of ["phone", "dob", "address", "emergencyContact", "nationalId", "agentId"]) {
      if (data[field] !== undefined) customerUpdate[field] = data[field];
    }

    const result = await tx.customer.update({
      where: { id },
      data: customerUpdate,
      include: {
        user: {
          select: { id: true, name: true, email: true, role: true, isActive: true, lastLoginAt: true },
        },
        agent: { select: { id: true, name: true, email: true } },
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "CUSTOMER_UPDATED",
        entityType: "Customer",
        entityId: id,
        metadata: { fields: Object.keys(data) },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return result;
  });

  return serializeCustomer(updated);
}

async function deactivateCustomer(actor, id, context = {}) {
  const existing = await prisma.customer.findUnique({
    where: { id },
    include: { user: { select: { id: true, email: true, isActive: true } } },
  });
  if (!existing) {
    throw new NotFoundError("Customer not found");
  }

  await prisma.$transaction(async (tx) => {
    // Soft deactivation only: never hard-delete customers or cascade-delete financial/audit records.
    await tx.user.update({
      where: { id: existing.userId },
      data: { isActive: false },
    });
    await bumpPasswordVersion(existing.userId, tx);

    await recordAudit(
      {
        actorId: actor.id,
        action: "CUSTOMER_DEACTIVATED",
        entityType: "Customer",
        entityId: id,
        metadata: { userId: existing.userId, wasActive: existing.user.isActive },
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  return { deactivated: true, id };
}

async function exportCustomers(user, query = {}) {
  const where = buildCustomerWhere(user, query);
  const rows = await prisma.customer.findMany({
    where,
    orderBy: { createdAt: "desc" },
    include: {
      user: { select: { name: true, email: true, isActive: true } },
      agent: { select: { name: true } },
      _count: { select: { policies: true } },
    },
  });
  return rows.map(serializeCustomer);
}

async function listUnassignedCustomers(query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = { agentId: null };

  if (query.search) {
    where.OR = [
      { user: { name: { contains: query.search, mode: "insensitive" } } },
      { user: { email: { contains: query.search, mode: "insensitive" } } },
      { phone: { contains: query.search, mode: "insensitive" } },
    ];
  }

  const [rows, total] = await Promise.all([
    prisma.customer.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "asc" },
      include: {
        user: {
          select: { id: true, name: true, email: true, role: true, isActive: true, lastLoginAt: true },
        },
        agent: { select: { id: true, name: true, email: true } },
        _count: { select: { policies: true, documents: true } },
      },
    }),
    prisma.customer.count({ where }),
  ]);

  return buildPaginatedResponse(rows.map(serializeCustomer), total, page, limit);
}

async function assignAgent(actor, id, agentId, context = {}) {
  const existing = await prisma.customer.findUnique({ where: { id } });
  if (!existing) {
    throw new NotFoundError("Customer not found");
  }

  if (agentId !== null) {
    const agent = await prisma.user.findFirst({
      where: { id: agentId, role: { in: ["ADMIN", "AGENT"] }, isActive: true },
      select: { id: true },
    });
    if (!agent) {
      throw new BadRequestError("Assigned agent not found or inactive");
    }
  }

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.customer.update({
      where: { id },
      data: { agentId },
      include: {
        user: {
          select: { id: true, name: true, email: true, role: true, isActive: true, lastLoginAt: true },
        },
        agent: { select: { id: true, name: true, email: true } },
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "CUSTOMER_AGENT_ASSIGNED",
        entityType: "Customer",
        entityId: id,
        metadata: { previousAgentId: existing.agentId, nextAgentId: agentId },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return result;
  });

  return serializeCustomer(updated);
}

module.exports = {
  listCustomers,
  listUnassignedCustomers,
  listAgents,
  assignAgent,
  getCustomerById,
  createCustomer,
  updateCustomer,
  deactivateCustomer,
  exportCustomers,
  serializeCustomer,
};
