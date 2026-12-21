const prisma = require("./prisma");
const { disconnectPrisma } = require("./prisma");

async function checkDatabaseHealth() {
  const start = Date.now();
  await prisma.$queryRaw`SELECT 1`;
  return {
    status: "up",
    latencyMs: Date.now() - start,
  };
}

async function disconnectDatabase() {
  await disconnectPrisma();
}

module.exports = {
  checkDatabaseHealth,
  disconnectDatabase,
};
