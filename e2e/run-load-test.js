/*
 * Autocannon load test against live Express + real temporary PostgreSQL database.
 * Tests:
 *   1. POST /api/public/quote (unauthenticated quote estimator; observes rate-limiter behavior)
 *   2. POST /api/auth/login (bcrypt cost 12 timing & PG-backed rate limiter)
 *   3. GET /api/dashboard (authenticated customer dashboard)
 *   4. GET /api/policies (authenticated customer policy list)
 *
 * Never touches the main database.
 */
const autocannon = require("autocannon");
const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const rootDir = path.resolve(__dirname, "..");
const backendDir = path.join(rootDir, "backend");

function loadDatabaseUrl() {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const envText = fs.readFileSync(path.join(backendDir, ".env"), "utf8");
  const line = envText.split(/\r?\n/).find((l) => l.startsWith("DATABASE_URL="));
  if (!line) throw new Error("DATABASE_URL missing from backend/.env");
  return line.slice("DATABASE_URL=".length).trim().replace(/^["']|["']$/g, "");
}

function resolvePsql() {
  const win = "C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe";
  if (process.platform === "win32" && fs.existsSync(win)) return win;
  return "psql";
}

function runPsql(baseUrl, sql) {
  const u = new URL(baseUrl);
  const res = cp.spawnSync(
    resolvePsql(),
    ["-h", u.hostname, "-p", u.port || "5432", "-U", decodeURIComponent(u.username), "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", sql],
    { env: { ...process.env, PGPASSWORD: decodeURIComponent(u.password || "") }, encoding: "utf8" }
  );
  if (res.status !== 0) throw new Error(`psql failed: ${res.stderr || res.stdout}`);
}

function runCannon(opts) {
  return new Promise((resolve, reject) => {
    autocannon(opts, (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
  });
}

function summarize(name, r) {
  return {
    endpoint: name,
    durationSec: r.duration,
    connections: optsRef[name]?.connections,
    totalRequests: r.requests.total,
    reqPerSecAvg: Number(r.requests.average.toFixed(1)),
    latencyAvgMs: Number(r.latency.average.toFixed(2)),
    latencyP50Ms: r.latency.p50,
    latencyP90Ms: r.latency.p90,
    latencyP97_5Ms: r.latency.p97_5,
    latencyP99Ms: r.latency.p99,
    status2xx: r["2xx"],
    status4xx: r["4xx"],
    status429: r.statusCodeStats?.["429"]?.count || 0,
    status5xx: r["5xx"],
    timeouts: r.timeouts,
    errors: r.errors,
  };
}

const optsRef = {};

async function main() {
  const rawMainUrl = loadDatabaseUrl();
  const dbName = "insurance_management_load_tmp";
  const testUrl = new URL(rawMainUrl);
  testUrl.pathname = `/${dbName}`;
  const port = 5099;
  const baseUrl = `http://127.0.0.1:${port}`;
  let server;
  let prisma;

  try {
    runPsql(rawMainUrl, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbName}' AND pid <> pg_backend_pid();`);
    runPsql(rawMainUrl, `DROP DATABASE IF EXISTS "${dbName}";`);
    runPsql(rawMainUrl, `CREATE DATABASE "${dbName}";`);

    const prismaBin = path.join(backendDir, "node_modules", ".bin", process.platform === "win32" ? "prisma.cmd" : "prisma");
    const mig = cp.spawnSync(prismaBin, ["migrate", "deploy"], {
      cwd: backendDir,
      env: { ...process.env, DATABASE_URL: testUrl.toString() },
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    if (mig.status !== 0) throw new Error(mig.stderr || mig.stdout);

    // Note: NODE_ENV=development enables REAL PostgreSQL-backed rate limiters & BCRYPT_SALT_ROUNDS=12!
    process.env.NODE_ENV = "development";
    process.env.DATABASE_URL = testUrl.toString();
    process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
    process.env.KYC_HMAC_KEY = crypto.randomBytes(32).toString("hex");
    process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    process.env.CORS_ORIGIN = baseUrl;
    process.env.PUBLIC_BASE_URL = baseUrl;
    process.env.BCRYPT_SALT_ROUNDS = "12";

    const envMod = require(path.join(backendDir, "src/config/env"));
    envMod.resetEnvCache();
    prisma = require(path.join(backendDir, "src/config/prisma"));
    const bcrypt = require(path.join(backendDir, "node_modules/bcrypt"));
    const { createSession } = require(path.join(backendDir, "src/services/session.service"));
    const { createApp } = require(path.join(backendDir, "src/app"));

    const loadPassword = "LoadTestStrong#12!";
    const hash = await bcrypt.hash(loadPassword, 12);
    const custUser = await prisma.user.create({
      data: { name: "Load Cust", email: "load-cust@test.local", password: hash, role: "CUSTOMER", isActive: true, emailVerified: true, passwordVersion: 1 },
    });
    const cust = await prisma.customer.create({
      data: { userId: custUser.id, phone: "9900000001", dob: new Date("1990-01-01"), address: "1 Load Way" },
    });
    const plan = await prisma.policyPlan.create({
      data: { code: "LOAD-HLTH", name: "Load Health", policyType: "Health", description: "Load test plan", baseAnnualRate: "10000.00", minCoverage: "300000.00", maxCoverage: "1000000.00", defaultDeductible: "5000.00", durationMonths: 12, features: ["Test"], isActive: true },
    });
    for (let i = 1; i <= 10; i += 1) {
      await prisma.policy.create({
        data: {
          customerId: cust.id,
          policyNumber: `POL-LOAD-${i}`,
          policyType: "Health",
          premiumAmount: "10000.00",
          coverageAmount: "500000.00",
          deductible: "5000.00",
          billingCycle: "ANNUAL",
          startDate: new Date(Date.now() - 10 * 86400_000),
          endDate: new Date(Date.now() + 355 * 86400_000),
          issuedAt: new Date(Date.now() - 10 * 86400_000),
          status: "ACTIVE",
        },
      });
    }

    const sess = await createSession(custUser, { mfaVerified: false });
    const token = sess.accessToken;
    const app = createApp();
    await new Promise((r) => { server = app.listen(port, "127.0.0.1", r); });

    const run = async (name, cfg) => {
      optsRef[name] = cfg;
      const out = await runCannon(cfg);
      return summarize(name, out);
    };

    const quoteBody = JSON.stringify({ planId: plan.id, coverageAmount: 500000, age: 32, billingCycle: "ANNUAL", durationMonths: 12 });
    const loginBody = JSON.stringify({ email: custUser.email, password: loadPassword });

    const summary = [
      await run("POST /api/public/quote", {
        url: `${baseUrl}/api/public/quote`,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: quoteBody,
        connections: 10,
        duration: 5,
      }),
      await run("POST /api/auth/login (bcrypt cost 12)", {
        url: `${baseUrl}/api/auth/login`,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: loginBody,
        connections: 5,
        duration: 5,
      }),
      await run("GET /api/dashboard", {
        url: `${baseUrl}/api/dashboard`,
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        connections: 10,
        duration: 5,
      }),
      await run("GET /api/policies", {
        url: `${baseUrl}/api/policies`,
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        connections: 10,
        duration: 5,
      }),
    ];

    console.log(JSON.stringify(summary, null, 2));
  } finally {
    if (server) await new Promise((r) => server.close(r));
    if (prisma?.disconnectPrisma) await prisma.disconnectPrisma();
    try {
      runPsql(rawMainUrl, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbName}' AND pid <> pg_backend_pid();`);
      runPsql(rawMainUrl, `DROP DATABASE IF EXISTS "${dbName}";`);
      console.log(`Cleaned up ${dbName}`);
    } catch {}
  }
}

main().catch((err) => {
  console.error("LOAD TEST FAILED:", err);
  process.exit(1);
});
