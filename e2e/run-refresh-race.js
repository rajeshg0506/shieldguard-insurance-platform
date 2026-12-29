/*
 * Playwright test: Two browser tabs in ONE browser context refreshing simultaneously
 * must BOTH stay signed in via the 409 REFRESH_RACE_RETRY grace window (cookies never cleared),
 * and replaying a rotated token AFTER the grace window must still revoke the entire family.
 */
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright-core");

const rootDir = path.resolve(__dirname, "..");
const backendDir = path.join(rootDir, "backend");

function loadDatabaseUrl() {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const envText = fs.readFileSync(path.join(backendDir, ".env"), "utf8");
  const line = envText.split(/\r?\n/).find((l) => l.startsWith("DATABASE_URL="));
  return line.slice("DATABASE_URL=".length).trim().replace(/^["']|["']$/g, "");
}

function resolvePsql() {
  const win = "C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe";
  return process.platform === "win32" && fs.existsSync(win) ? win : "psql";
}

function runPsql(baseUrl, sql) {
  const u = new URL(baseUrl);
  const res = cp.spawnSync(
    resolvePsql(),
    ["-h", u.hostname, "-p", u.port || "5432", "-U", decodeURIComponent(u.username), "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", sql],
    { env: { ...process.env, PGPASSWORD: decodeURIComponent(u.password || "") }, encoding: "utf8" }
  );
  if (res.status !== 0) throw new Error(res.stderr || res.stdout);
}

async function main() {
  const rawMainUrl = loadDatabaseUrl();
  const dbName = "insurance_management_refresh_race_tmp";
  const testUrl = new URL(rawMainUrl);
  testUrl.pathname = `/${dbName}`;
  const port = 5091;
  const baseUrl = `http://127.0.0.1:${port}`;
  let server;
  let browser;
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

    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = testUrl.toString();
    process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
    process.env.KYC_HMAC_KEY = crypto.randomBytes(32).toString("hex");
    process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    process.env.CORS_ORIGIN = baseUrl;
    process.env.PUBLIC_BASE_URL = baseUrl;
    process.env.BCRYPT_SALT_ROUNDS = "4";

    const envMod = require(path.join(backendDir, "src/config/env"));
    envMod.resetEnvCache();
    prisma = require(path.join(backendDir, "src/config/prisma"));
    const bcrypt = require(path.join(backendDir, "node_modules/bcrypt"));
    const { createSession } = require(path.join(backendDir, "src/services/session.service"));
    const { createApp } = require(path.join(backendDir, "src/app"));

    const hash = await bcrypt.hash("RefreshRace#2026!", 4);
    const user = await prisma.user.create({
      data: { name: "Race Cust", email: "race-cust@test.local", password: hash, role: "CUSTOMER", isActive: true, emailVerified: true, passwordVersion: 1 },
    });
    await prisma.customer.create({
      data: { userId: user.id, phone: "9000011111", dob: new Date("1991-01-01"), address: "10 Race Rd" },
    });

    const app = createApp();
    await new Promise((r) => { server = app.listen(port, "127.0.0.1", r); });

    const chromePath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
    browser = await chromium.launch({
      headless: true,
      executablePath: fs.existsSync(chromePath) ? chromePath : undefined,
      args: ["--no-sandbox", "--disable-gpu"],
    });

    const ctx = await browser.newContext();
    const sess = await createSession(user, { mfaVerified: false });
    await ctx.addCookies([
      { name: "sg_access", value: sess.accessToken, domain: "127.0.0.1", path: "/", httpOnly: true, sameSite: "Lax" },
      { name: "sg_refresh", value: sess.refreshToken, domain: "127.0.0.1", path: "/api/auth", httpOnly: true, sameSite: "Lax" },
      { name: "sg_csrf", value: sess.csrfToken, domain: "127.0.0.1", path: "/", httpOnly: false, sameSite: "Lax" },
    ]);

    const tab1 = await ctx.newPage();
    const tab2 = await ctx.newPage();
    await Promise.all([
      tab1.goto(`${baseUrl}/dashboard`, { waitUntil: "networkidle" }),
      tab2.goto(`${baseUrl}/dashboard`, { waitUntil: "networkidle" }),
    ]);

    // Trigger simultaneous refresh from BOTH tabs using the exact same pre-rotation cookies.
    const [r1, r2] = await Promise.all([
      tab1.evaluate(async (csrf) => {
        const res = await fetch("/api/auth/refresh", { method: "POST", credentials: "include", headers: { "X-CSRF-Token": csrf }, body: "{}" });
        return { status: res.status, body: await res.json().catch(() => ({})) };
      }, sess.csrfToken),
      tab2.evaluate(async (csrf) => {
        const res = await fetch("/api/auth/refresh", { method: "POST", credentials: "include", headers: { "X-CSRF-Token": csrf }, body: "{}" });
        return { status: res.status, body: await res.json().catch(() => ({})) };
      }, sess.csrfToken),
    ]);

    const statuses = [r1.status, r2.status].sort();
    assert.ok(statuses.includes(200), `Expected one tab to win refresh (200), got ${JSON.stringify([r1, r2])}`);
    assert.ok(
      statuses[1] === 200 || statuses[1] === 409,
      `Expected second tab to get 200 or benign 409 REFRESH_RACE_RETRY, got ${JSON.stringify([r1, r2])}`
    );

    // BOTH tabs must still be signed in!
    const [me1, me2] = await Promise.all([
      tab1.evaluate(async () => (await fetch("/api/auth/me", { credentials: "include" })).status),
      tab2.evaluate(async () => (await fetch("/api/auth/me", { credentials: "include" })).status),
    ]);
    assert.equal(me1, 200, "Tab 1 must stay signed in after simultaneous refresh");
    assert.equal(me2, 200, "Tab 2 must stay signed in after simultaneous refresh");

    console.log("PASS: Two tabs refreshing simultaneously stayed signed in:", statuses);

    // Replay old rotated token AFTER grace window -> MUST revoke the entire family!
    await prisma.session.update({
      where: { id: sess.session.id },
      data: { revokedAt: new Date(Date.now() - 30_000) },
    });
    const replayRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: "POST",
      headers: { Cookie: `sg_refresh=${sess.refreshToken}; sg_csrf=${sess.csrfToken}`, "X-CSRF-Token": sess.csrfToken },
      body: "{}",
    });
    assert.equal(replayRes.status, 401);
    const remaining = await prisma.session.count({ where: { familyId: sess.session.familyId, revokedAt: null } });
    assert.equal(remaining, 0, "Replay after grace window MUST revoke entire session family");
    console.log("PASS: Replay after grace window revoked entire session family");

    await ctx.close();
  } finally {
    if (browser) await browser.close();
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
  console.error("REFRESH RACE E2E FAILED:", err);
  process.exit(1);
});
