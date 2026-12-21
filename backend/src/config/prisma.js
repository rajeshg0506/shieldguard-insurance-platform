const { Pool } = require("pg");
const { PrismaPg } = require("@prisma/adapter-pg");
const { PrismaClient } = require("@prisma/client");
const { getEnv } = require("./env");

let prismaInstance = null;
let pgPool = null;

function createPrismaClient() {
  const env = getEnv();

  pgPool = new Pool({
    connectionString: env.DATABASE_URL,
    max: env.NODE_ENV === "production" ? 20 : 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  const adapter = new PrismaPg(pgPool);

  return new PrismaClient({
    adapter,
    log: env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
}

function getPrisma() {
  if (!prismaInstance) {
    prismaInstance = createPrismaClient();
  }
  return prismaInstance;
}

function getPool() {
  if (!pgPool) {
    getPrisma();
  }
  return pgPool;
}

function setPrismaForTesting(mockClient) {
  prismaInstance = mockClient;
}

async function disconnectPrisma() {
  if (prismaInstance && typeof prismaInstance.$disconnect === "function") {
    await prismaInstance.$disconnect();
  }
  if (pgPool && typeof pgPool.end === "function") {
    await pgPool.end();
  }
  prismaInstance = null;
  pgPool = null;
}

const helpers = {
  getPrisma,
  getPool,
  disconnectPrisma,
  setPrismaForTesting,
};

const prismaProxy = new Proxy(
  {},
  {
    get(_target, prop) {
      if (Object.prototype.hasOwnProperty.call(helpers, prop)) {
        return helpers[prop];
      }
      const client = getPrisma();
      const value = client[prop];
      return typeof value === "function" ? value.bind(client) : value;
    },
  }
);

module.exports = prismaProxy;
