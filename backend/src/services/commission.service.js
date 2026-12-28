const prisma = require("../config/prisma");
const { toNumber } = require("../utils/money");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");

async function listCommissions(user, query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = {};

  if (user.role === "AGENT") {
    where.agentId = user.id;
  } else if (query.agentId) {
    const agentId = Number(query.agentId);
    if (Number.isInteger(agentId) && agentId > 0) {
      where.agentId = agentId;
    }
  }

  const [rows, total] = await Promise.all([
    prisma.commission.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: {
        agent: { select: { id: true, name: true, email: true } },
        policy: { select: { id: true, policyNumber: true, policyType: true } },
        payment: { select: { id: true, receiptNumber: true, billingPeriod: true, amount: true } },
      },
    }),
    prisma.commission.count({ where }),
  ]);

  const items = rows.map((row) => ({
    ...row,
    amount: toNumber(row.amount),
    payment: row.payment ? { ...row.payment, amount: toNumber(row.payment.amount) } : null,
  }));

  return buildPaginatedResponse(items, total, page, limit);
}

module.exports = {
  listCommissions,
};
