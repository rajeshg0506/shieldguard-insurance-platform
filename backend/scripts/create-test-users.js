require("dotenv").config();

if (process.env.NODE_ENV === "production") {
  console.error("Refusing to create test users when NODE_ENV=production.");
  process.exit(1);
}

const crypto = require("crypto");
const bcrypt = require("bcrypt");
const { getEnv } = require("../src/config/env");
const { getPrisma, disconnectPrisma } = require("../src/config/prisma");

const TEST_ACCOUNTS = [
  { role: "ADMIN", name: "Test Admin", email: "test-admin@shieldguard.local" },
  { role: "AGENT", name: "Test Agent", email: "test-agent@shieldguard.local" },
  { role: "UNDERWRITER", name: "Test Underwriter", email: "test-underwriter@shieldguard.local" },
  { role: "CLAIMS_OFFICER", name: "Test Claims Officer", email: "test-claims@shieldguard.local" },
  { role: "FINANCE", name: "Test Finance", email: "test-finance@shieldguard.local" },
  { role: "CUSTOMER", name: "Test Customer", email: "test-customer@shieldguard.local" },
];

function generateRandomPassword() {
  // 20-char random password containing letters, digits, and symbols (<= 72 bytes).
  return `Sg!${crypto.randomBytes(12).toString("base64url")}`;
}

async function main() {
  const env = getEnv();
  const sharedPassword = process.env.TEST_USERS_PASSWORD;
  if (sharedPassword && Buffer.byteLength(sharedPassword, "utf8") > 72) {
    throw new Error("TEST_USERS_PASSWORD must not exceed 72 bytes");
  }
  if (sharedPassword && sharedPassword.length < 12) {
    throw new Error("TEST_USERS_PASSWORD must be at least 12 characters");
  }

  const prisma = getPrisma();
  const created = [];
  let agentId = null;

  try {
    for (const acct of TEST_ACCOUNTS) {
      const existing = await prisma.user.findUnique({ where: { email: acct.email } });
      if (existing) {
        if (acct.role === "AGENT") agentId = existing.id;
        created.push({ role: acct.role, email: acct.email, status: "ALREADY_EXISTS" });
        continue;
      }

      const rawPassword = sharedPassword || generateRandomPassword();
      const hash = await bcrypt.hash(rawPassword, env.BCRYPT_SALT_ROUNDS);

      const user = await prisma.user.create({
        data: {
          name: acct.name,
          email: acct.email,
          password: hash,
          role: acct.role,
          isActive: true,
          passwordVersion: 1,
          ...(acct.role === "CUSTOMER"
            ? {
                customer: {
                  create: {
                    agentId,
                    phone: "+91-9000000001",
                    dob: new Date("1992-05-15"),
                    address: "100 MG Road, Bengaluru, KA",
                  },
                },
              }
            : {}),
        },
      });

      if (acct.role === "AGENT") agentId = user.id;
      created.push({
        role: acct.role,
        email: acct.email,
        status: "CREATED",
        password: sharedPassword ? "(from TEST_USERS_PASSWORD)" : rawPassword,
      });
    }

    console.log("Test user provisioning complete (passwords shown once; never stored in plaintext):");
    for (const row of created) {
      console.log(JSON.stringify(row));
    }
  } finally {
    await disconnectPrisma();
  }
}

main().catch((err) => {
  console.error("Failed to create test users:", err.message);
  process.exit(1);
});
