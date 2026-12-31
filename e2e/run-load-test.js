/*
 * Autocannon load test (Stage I5) against live Express + real temporary PostgreSQL database.
 * Creates 5 distinct logged-in test customers backed by real Session rows.
 *
 * Phase 1 — Staging Capacity Profile (PG-backed rate limiters ON with raised staging ceilings, BCRYPT_SALT_ROUNDS=12):
 *   Measures true throughput, latency percentiles (p50/p90/p97.5/p99), and error rate without hitting 429s.
 * Phase 2 — Default Rate-Limit Behavior (production default ceilings):
 *   Verifies (IP, email) login pair capping without blocking a different account on the same IP,
 *   public quote 20/15m capping, and zero ERR_ERL_DOUBLE_COUNT warnings.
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

function summarize(name, r, conns) {
  const errCount = (r.errors || 0) + (r.timeouts || 0) + (r["5xx"] || 0);
  const total = r.requests.total || 0;
  return {
    endpoint: name,
    durationSec: r.duration,
    connections: conns,
    totalRequests: total,
    reqPerSecAvg: Number(r.requests.average.toFixed(1)),
    latencyAvgMs: Number(r.latency.average.toFixed(2)),
    latencyP50Ms: r.latency.p50,
    latencyP90Ms: r.latency.p90,
    latencyP97_5Ms: r.latency.p97_5,
    latencyP99Ms: r.latency.p99,
    status2xx: r["2xx"] || 0,
    status4xx: r["4xx"] || 0,
    status429: r.statusCodeStats?.["429"]?.count || 0,
    status5xx: r["5xx"] || 0,
    timeouts: r.timeouts || 0,
    errors: r.errors || 0,
    errorRatePct: total > 0 ? Number(((errCount / total) * 100).toFixed(2)) : 0,
  };
}

function clearBackendAppCache() {
  for (const key of Object.keys(require.cache)) {
    if (key.includes(path.join("backend", "src", "app.js")) || key.includes(path.join("backend", "src", "routes")) || key.includes(path.join("backend", "src", "middleware", "rateLimit.middleware.js"))) {
      delete require.cache[key];
    }
  }
}

async function main() {
  const rawMainUrl = loadDatabaseUrl();
  const dbName = "insurance_management_load_tmp";
  const testUrl = new URL(rawMainUrl);
  testUrl.pathname = `/${dbName}`;
  const stagingPort = 5098;
  const defaultPort = 5099;
  const stagingUrl = `http://127.0.0.1:${stagingPort}`;
  const defaultUrl = `http://127.0.0.1:${defaultPort}`;
  let stagingServer;
  let defaultServer;
  let prisma;

  const origConsoleError = console.error;
  const doubleCountWarnings = [];
  console.error = (...args) => {
    const line = args.map(String).join(" ");
    if (line.includes("ERR_ERL_DOUBLE_COUNT")) doubleCountWarnings.push(line);
    origConsoleError(...args);
  };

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

    // Common test DB & crypto setup
    process.env.NODE_ENV = "development";
    process.env.TRUST_PROXY = "1";
    process.env.DATABASE_URL = testUrl.toString();
    process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
    process.env.KYC_HMAC_KEY = crypto.randomBytes(32).toString("hex");
    process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    process.env.CORS_ORIGIN = `${stagingUrl},${defaultUrl}`;
    process.env.PUBLIC_BASE_URL = stagingUrl;
    process.env.BCRYPT_SALT_ROUNDS = "12";

    // Phase 1 env: raised staging rate-limit ceilings so we measure true capacity with PG limiter still active.
    process.env.RATE_LIMIT_MAX = "50000";
    process.env.API_AUTH_RATE_LIMIT_MAX = "50000";
    process.env.AUTH_RATE_LIMIT_MAX = "50000";
    process.env.AUTH_LOGIN_PAIR_MAX = "50000";
    process.env.MFA_RATE_LIMIT_MAX = "50000";
    process.env.PUBLIC_QUOTE_RATE_LIMIT_MAX = "50000";

    const envMod = require(path.join(backendDir, "src/config/env"));
    envMod.resetEnvCache();
    prisma = require(path.join(backendDir, "src/config/prisma"));
    const bcrypt = require(path.join(backendDir, "node_modules/bcrypt"));
    const { createSession } = require(path.join(backendDir, "src/services/session.service"));

    const loadPassword = "LoadTestStrong#12!";
    const hash = await bcrypt.hash(loadPassword, 12);
    const plan = await prisma.policyPlan.create({
      data: { code: "LOAD-HLTH", name: "Load Health", policyType: "Health", description: "Load test plan", baseAnnualRate: "10000.00", minCoverage: "300000.00", maxCoverage: "1000000.00", defaultDeductible: "5000.00", durationMonths: 12, features: ["Test"], isActive: true },
    });

    const users = [];
    const tokens = [];
    for (let u = 1; u <= 5; u += 1) {
      const usr = await prisma.user.create({
        data: { name: `Load Cust ${u}`, email: `load-cust-${u}@test.local`, password: hash, role: "CUSTOMER", isActive: true, emailVerified: true, passwordVersion: 1 },
      });
      const cust = await prisma.customer.create({
        data: { userId: usr.id, phone: `990000000${u}`, dob: new Date("1990-01-01"), address: `${u} Load Way` },
      });
      for (let i = 1; i <= 5; i += 1) {
        await prisma.policy.create({
          data: {
            customerId: cust.id,
            policyNumber: `POL-LOAD-${u}-${i}`,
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
      const sess = await createSession(usr, { mfaVerified: false });
      users.push(usr);
      tokens.push(sess.accessToken);
    }

    // Boot Phase 1 staging capacity server
    const stagingApp = require(path.join(backendDir, "src/app")).createApp();
    await new Promise((r) => { stagingServer = stagingApp.listen(stagingPort, "127.0.0.1", r); });

    const quoteBody = JSON.stringify({ planId: plan.id, coverageAmount: 500000, age: 32, billingCycle: "ANNUAL", durationMonths: 12 });

    const capacityResults = [
      summarize(
        "POST /api/public/quote",
        await runCannon({ url: `${stagingUrl}/api/public/quote`, method: "POST", headers: { "Content-Type": "application/json" }, body: quoteBody, connections: 10, duration: 5 }),
        10
      ),
      summarize(
        "GET /api/dashboard (5 sessions)",
        await runCannon({
          url: stagingUrl,
          connections: 10,
          duration: 5,
          requests: tokens.map((tok) => ({
            method: "GET",
            path: "/api/dashboard",
            headers: { Authorization: `Bearer ${tok}` },
          })),
        }),
        10
      ),
      summarize(
        "GET /api/policies (5 sessions)",
        await runCannon({
          url: stagingUrl,
          connections: 10,
          duration: 5,
          requests: tokens.map((tok) => ({
            method: "GET",
            path: "/api/policies",
            headers: { Authorization: `Bearer ${tok}` },
          })),
        }),
        10
      ),
      summarize(
        "POST /api/auth/login (5 accounts, bcrypt cost 12)",
        await runCannon({
          url: stagingUrl,
          connections: 5,
          duration: 5,
          requests: users.map((u) => ({
            method: "POST",
            path: "/api/auth/login",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: u.email, password: loadPassword }),
          })),
        }),
        5
      ),
    ];

    await new Promise((r) => stagingServer.close(r));
    stagingServer = null;

    // Phase 2: Reset to DEFAULT production rate-limit ceilings and verify real 429 enforcement!
    process.env.RATE_LIMIT_MAX = "300";
    process.env.API_AUTH_RATE_LIMIT_MAX = "1200";
    process.env.AUTH_RATE_LIMIT_MAX = "100";
    process.env.AUTH_LOGIN_PAIR_MAX = "10";
    process.env.MFA_RATE_LIMIT_MAX = "20";
    process.env.PUBLIC_QUOTE_RATE_LIMIT_MAX = "20";
    envMod.resetEnvCache();
    clearBackendAppCache();

    // Clear buckets from Phase 1 before testing default limits
    await prisma.rateLimitBucket.deleteMany({});

    const defaultApp = require(path.join(backendDir, "src/app")).createApp();
    await new Promise((r) => { defaultServer = defaultApp.listen(defaultPort, "127.0.0.1", r); });

    // Shared-office-IP check BEFORE the massive flood exhausts the 100/15m IP ceiling:
    for (let i = 0; i < 11; i += 1) {
      await fetch(`${defaultUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.202" },
        body: JSON.stringify({ email: users[0].email, password: loadPassword }),
      });
    }
    const pairBlockedUser1 = await fetch(`${defaultUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.202" },
      body: JSON.stringify({ email: users[0].email, password: loadPassword }),
    });
    const sharedIpUser2 = await fetch(`${defaultUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.202" },
      body: JSON.stringify({ email: users[1].email, password: loadPassword }),
    });

    const quoteRL = summarize(
      "POST /api/public/quote (default 20/15m)",
      await runCannon({ url: `${defaultUrl}/api/public/quote`, method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.200" }, body: quoteBody, connections: 5, duration: 2 }),
      5
    );
    const loginFloodRL = summarize(
      "POST /api/auth/login flood (default IP ceiling 100/15m)",
      await runCannon({ url: `${defaultUrl}/api/auth/login`, method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.201" }, body: JSON.stringify({ email: users[0].email, password: loadPassword }), connections: 5, duration: 2 }),
      5
    );

    console.log(
      JSON.stringify(
        {
          phase1_stagingCapacity: capacityResults,
          phase2_defaultRateLimitBehavior: [quoteRL, loginFloodRL],
          sharedOfficeIpPairCheck: {
            user1StatusAfter11Attempts: pairBlockedUser1.status,
            user2StatusSameIp: sharedIpUser2.status,
          },
          doubleCountWarnings: doubleCountWarnings.length,
        },
        null,
        2
      )
    );
  } finally {
    console.error = origConsoleError;
    if (stagingServer) await new Promise((r) => stagingServer.close(r));
    if (defaultServer) await new Promise((r) => defaultServer.close(r));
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
