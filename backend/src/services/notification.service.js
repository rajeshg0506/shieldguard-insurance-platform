const prisma = require("../config/prisma");
const logger = require("../utils/logger");
const { NotFoundError } = require("../utils/errors");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");

async function createNotification(
  { userId, type = "SYSTEM", title, message, entityType = null, entityId = null },
  client = prisma
) {
  if (!userId) return null;
  try {
    return await client.notification.create({
      data: {
        userId,
        type,
        title,
        message,
        entityType,
        entityId,
      },
    });
  } catch (err) {
    logger.warn("Failed to create notification", {
      userId,
      type,
      error: err.message,
    });
    return null;
  }
}

async function notifyStaff({ type = "SYSTEM", title, message, entityType = null, entityId = null }) {
  try {
    const staffUsers = await prisma.user.findMany({
      where: {
        role: { in: ["ADMIN", "AGENT"] },
        isActive: true,
      },
      select: { id: true },
    });
    if (!staffUsers.length) return;
    await prisma.notification.createMany({
      data: staffUsers.map((u) => ({
        userId: u.id,
        type,
        title,
        message,
        entityType,
        entityId,
      })),
    });
  } catch (err) {
    logger.warn("Failed to notify staff", { type, error: err.message });
  }
}

async function listMyNotifications(user, query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = { userId: user.id };
  if (query.unreadOnly === "true" || query.unreadOnly === true) {
    where.isRead = false;
  }

  const [items, total, unreadCount] = await Promise.all([
    prisma.notification.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
    }),
    prisma.notification.count({ where }),
    prisma.notification.count({ where: { userId: user.id, isRead: false } }),
  ]);

  return {
    ...buildPaginatedResponse(items, total, page, limit),
    unreadCount,
  };
}

async function markRead(user, notificationId) {
  const existing = await prisma.notification.findFirst({
    where: { id: notificationId, userId: user.id },
  });
  if (!existing) {
    throw new NotFoundError("Notification not found");
  }
  return prisma.notification.update({
    where: { id: notificationId },
    data: { isRead: true },
  });
}

async function markAllRead(user) {
  const result = await prisma.notification.updateMany({
    where: { userId: user.id, isRead: false },
    data: { isRead: true },
  });
  return { updatedCount: result.count };
}

module.exports = {
  createNotification,
  notifyStaff,
  listMyNotifications,
  markRead,
  markAllRead,
};
