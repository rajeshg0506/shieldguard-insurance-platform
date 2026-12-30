/*
 * Playwright E2E + axe-core accessibility verification suite for ShieldGuard (DEMO).
 * Uses a fresh temporary PostgreSQL database (never touches the main database) and local Chrome/Chromium.
 *
 * Flows verified end-to-end:
 *   1. Public pages: DEMO banner, zero /api/auth/me 401 noise without session cookie, axe-core audit.
 *   2. Mandatory staff MFA enrollment via real browser UI (TOTP secret -> 6-digit code -> recovery codes -> dashboard).
 *   3. Buy policy: Quote -> KYC -> Proposal + Nominees -> UW approval -> Different-UW issue (PENDING_PAYMENT)
 *      -> Razorpay TEST order -> HMAC-signed raw-body webhook -> Policy ACTIVE & verified on Customer Dashboard UI.
 *   4. Claim dual approval & Finance payout -> CLOSED (verified on Claims UI).
 *   5. Free-look cancellation & Finance refund payout -> REFUND_PAID / CANCELLED (verified on Cancellations UI).
 *   6. All 6 role dashboards isolated (API 403 cross-role + UI 403 page + axe-core audit on every dashboard).
 */
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright-core");
const { AxeBuilder } = require("@axe-core/playwright");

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

function resolveChromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const win = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  if (process.platform === "win32" && fs.existsSync(win)) return win;
  return undefined;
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

async function runAxe(page, label) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  return {
    page: label,
    violations: result.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.length,
      targets: v.nodes.slice(0, 3).map((n) => n.target.join(" ")),
    })),
  };
}

async function main() {
  const rawMainUrl = loadDatabaseUrl();
  const dbName = "insurance_management_e2e_tmp";
  const testUrl = new URL(rawMainUrl);
  testUrl.pathname = `/${dbName}`;

  const webhookSecret = "e2e_whsec_" + crypto.randomBytes(16).toString("hex");
  const port = 5088;
  const baseUrl = `http://127.0.0.1:${port}`;
  let server;
  let browser;
  let prisma;
  const axeReports = [];
  const results = [];

  const pass = (name) => {
    results.push({ name, ok: true });
    console.log(`PASS: ${name}`);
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
    if (mig.status !== 0) throw new Error(`migrate deploy failed: ${mig.stderr || mig.stdout}`);

    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = testUrl.toString();
    process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
    process.env.KYC_HMAC_KEY = crypto.randomBytes(32).toString("hex");
    process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    process.env.CORS_ORIGIN = baseUrl;
    process.env.PUBLIC_BASE_URL = baseUrl;
    process.env.BCRYPT_SALT_ROUNDS = "4";
    process.env.RAZORPAY_KEY_ID = "rzp_test_e2e_demo123";
    process.env.RAZORPAY_KEY_SECRET = "e2e_rzp_secret_" + crypto.randomBytes(12).toString("hex");
    process.env.RAZORPAY_WEBHOOK_SECRET = webhookSecret;

    const envMod = require(path.join(backendDir, "src/config/env"));
    envMod.resetEnvCache();
    prisma = require(path.join(backendDir, "src/config/prisma"));
    const bcrypt = require(path.join(backendDir, "node_modules/bcrypt"));
    const razorpayService = require(path.join(backendDir, "src/services/razorpay.service"));
    const { createSession } = require(path.join(backendDir, "src/services/session.service"));
    const { computeTotpAtStep } = require(path.join(backendDir, "src/utils/totp"));
    const { createApp } = require(path.join(backendDir, "src/app"));

    let orderSeq = 1;
    razorpayService.setOrderTransportForTesting(async (payload) => ({
      id: `order_e2e_${orderSeq++}`,
      amount: payload.amount,
      currency: payload.currency,
      status: "created",
    }));

    const hash = await bcrypt.hash("StrongE2EPass#99!", 4);
    const makeUser = (name, email, role, totpEnabled = true) =>
      prisma.user.create({
        data: { name, email, password: hash, role, isActive: true, emailVerified: true, totpEnabled, passwordVersion: 1 },
      });

    const admin = await makeUser("E2E Admin", "e2e-admin@test.local", "ADMIN", true);
    const agent = await makeUser("E2E Agent", "e2e-agent@test.local", "AGENT", true);
    const uw1 = await makeUser("E2E UW One", "e2e-uw1@test.local", "UNDERWRITER", false); // tests browser MFA enrollment!
    const uw2 = await makeUser("E2E UW Two", "e2e-uw2@test.local", "UNDERWRITER", true);
    const co1 = await makeUser("E2E Claims One", "e2e-co1@test.local", "CLAIMS_OFFICER", true);
    const co2 = await makeUser("E2E Claims Two", "e2e-co2@test.local", "CLAIMS_OFFICER", true);
    const fin1 = await makeUser("E2E Finance One", "e2e-fin1@test.local", "FINANCE", true);
    const custUser = await makeUser("E2E Customer", "e2e-cust@test.local", "CUSTOMER", false);
    const cust = await prisma.customer.create({
      data: { userId: custUser.id, agentId: agent.id, phone: "9800011122", dob: new Date("1990-05-10"), address: "42 Indiranagar, Bengaluru" },
    });

    const healthPlan = await prisma.policyPlan.create({
      data: {
        code: "E2E-HEALTH",
        name: "ShieldGuard Health Plus",
        policyType: "Health",
        description: "Health coverage (0% GST exempt)",
        baseAnnualRate: "12000.00",
        minCoverage: "300000.00",
        maxCoverage: "2000000.00",
        defaultDeductible: "5000.00",
        durationMonths: 12,
        features: ["Cashless network", "Free-look 30 days"],
        isActive: true,
      },
    });

    const app = createApp();
    await new Promise((r) => { server = app.listen(port, "127.0.0.1", r); });

    browser = await chromium.launch({
      headless: true,
      executablePath: resolveChromePath(),
      args: ["--no-sandbox", "--disable-gpu"],
    });

    const apiJson = async (pathname, { method = "GET", token, body } = {}) => {
      const res = await fetch(`${baseUrl}${pathname}`, {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const json = await res.json().catch(() => ({}));
      return { status: res.status, json };
    };

    const setSessionCookies = async (context, user, mfaVerified = true) => {
      const sess = await createSession(user, { mfaVerified });
      await context.addCookies([
        { name: "sg_access", value: sess.accessToken, domain: "127.0.0.1", path: "/", httpOnly: true, sameSite: "Lax" },
        { name: "sg_csrf", value: sess.csrfToken, domain: "127.0.0.1", path: "/", httpOnly: false, sameSite: "Lax" },
      ]);
      return sess;
    };

    // ---- FLOW 1: Public pages, zero /api/auth/me 401 noise, and axe-core audit ----
    {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      const meCalls = [];
      page.on("request", (req) => {
        if (req.url().includes("/api/auth/me")) meCalls.push(req.url());
      });

      for (const route of ["/", "/products", "/quote", "/faq", "/login"]) {
        await page.goto(`${baseUrl}${route}`, { waitUntil: "networkidle" });
        const bodyText = await page.textContent("body");
        assert.match(bodyText || "", /DEMO/i, `Expected DEMO label on ${route}`);
        axeReports.push(await runAxe(page, `public:${route}`));
      }
      assert.equal(meCalls.length, 0, `Unauthenticated public pages should NOT call /api/auth/me, got: ${meCalls}`);
      await ctx.close();
      pass("Flow 1: Public pages render DEMO label, zero /api/auth/me 401 noise, and axe-core audited");
    }

    // ---- FLOW 2: Mandatory Staff MFA Enrollment in browser UI ----
    {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      await page.goto(`${baseUrl}/login`, { waitUntil: "networkidle" });
      await page.fill("#auth-email", uw1.email);
      await page.fill("#auth-password", "StrongE2EPass#99!");
      await page.click('button[type="submit"]');

      await page.waitForSelector("#mfa-enroll-code", { timeout: 8000 });
      const manualKey = (await page.locator("div:has(> strong:text('Manual Key:')) .mono").textContent()).trim();
      assert.ok(manualKey.length >= 16, "Expected TOTP Base32 secret on enrollment screen");

      const code = computeTotpAtStep(manualKey, Math.floor(Date.now() / 1000 / 30));
      await page.fill("#mfa-enroll-code", code);
      await page.click('button:has-text("Verify & Enable MFA")');
      await page.waitForSelector('button:has-text("I Saved These Codes")', { timeout: 8000 });
      await page.click('button:has-text("I Saved These Codes")');
      await page.waitForSelector("text=Underwriter", { timeout: 8000 });
      await ctx.close();
      pass("Flow 2: Staff mandatory TOTP MFA enrollment UI -> recovery codes -> Underwriter dashboard");
    }

    // ---- Prepare bearer tokens backed by real Session rows (Stage C5 requires sid + typ="access") ----
    const custTok = (await createSession(custUser, { mfaVerified: false })).accessToken;
    const uw1Tok = (await createSession(uw1, { mfaVerified: true })).accessToken;
    const uw2Tok = (await createSession(uw2, { mfaVerified: true })).accessToken;
    const co1Tok = (await createSession(co1, { mfaVerified: true })).accessToken;
    const co2Tok = (await createSession(co2, { mfaVerified: true })).accessToken;
    const fin1Tok = (await createSession(fin1, { mfaVerified: true })).accessToken;

    // ---- FLOW 3: Buy policy -> Razorpay order -> signed test webhook -> ACTIVE ----
    let boughtPolicyId;
    {
      const q = await apiJson("/api/quotes", {
        method: "POST",
        token: custTok,
        body: { planId: healthPlan.id, coverageAmount: 500000, age: 34, billingCycle: "ANNUAL", durationMonths: 12 },
      });
      assert.equal(q.status, 201, `quote failed: ${JSON.stringify(q.json)}`);

      const kyc = await apiJson("/api/kyc", {
        method: "POST",
        token: custTok,
        body: { documentType: "PAN", documentNumber: "ABCDE1234F" },
      });
      assert.equal(kyc.status, 201, `kyc failed: ${JSON.stringify(kyc.json)}`);
      const kycRev = await apiJson(`/api/kyc/${kyc.json.data.id}/review`, {
        method: "PATCH",
        token: uw1Tok,
        body: { status: "VERIFIED" },
      });
      assert.equal(kycRev.status, 200, `kyc review failed: ${JSON.stringify(kycRev.json)}`);

      const prop = await apiJson("/api/proposals", {
        method: "POST",
        token: custTok,
        body: {
          quoteId: q.json.data.id,
          nominees: [{ name: "Meera Rao", relationship: "Spouse", dob: "1992-03-15", sharePercent: 100 }],
        },
      });
      assert.equal(prop.status, 201, `proposal failed: ${JSON.stringify(prop.json)}`);

      const propRev = await apiJson(`/api/proposals/${prop.json.data.id}/review`, {
        method: "PATCH",
        token: uw1Tok,
        body: { status: "APPROVED", reviewNotes: "Clean declarations" },
      });
      assert.equal(propRev.status, 200, `proposal review failed: ${JSON.stringify(propRev.json)}`);

      const issued = await apiJson(`/api/proposals/${prop.json.data.id}/issue-policy`, {
        method: "POST",
        token: uw2Tok,
      });
      assert.equal(issued.status, 201, `issue-policy failed: ${JSON.stringify(issued.json)}`);
      boughtPolicyId = issued.json.data.id;
      assert.equal(issued.json.data.status, "PENDING_PAYMENT");

      const sched = await apiJson(`/api/policies/${boughtPolicyId}/schedule`, { token: custTok });
      assert.equal(sched.status, 200);
      const dueRow = (sched.json.data || [])[0];
      assert.ok(dueRow, "Expected first schedule row");

      const ord = await apiJson("/api/payments/razorpay/order", {
        method: "POST",
        token: custTok,
        body: { scheduleId: dueRow.id },
      });
      assert.equal(ord.status, 201, `order failed: ${JSON.stringify(ord.json)}`);

      // Send HMAC-SHA256 signed raw-body Razorpay webhook
      const whPayload = JSON.stringify({
        event: "payment.captured",
        payload: {
          payment: {
            entity: {
              id: "pay_e2e_001",
              order_id: ord.json.data.razorpayOrderId,
              amount: ord.json.data.amountPaise,
              currency: "INR",
              status: "captured",
            },
          },
        },
      });
      const whSig = crypto.createHmac("sha256", webhookSecret).update(Buffer.from(whPayload)).digest("hex");
      const whRes = await fetch(`${baseUrl}/api/webhooks/razorpay`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Razorpay-Signature": whSig,
          "X-Razorpay-Event-Id": "evt_e2e_buy_001",
        },
        body: whPayload,
      });
      assert.equal(whRes.status, 200, `webhook failed: ${await whRes.text()}`);

      const ctx = await browser.newContext();
      await setSessionCookies(ctx, custUser, false);
      const page = await ctx.newPage();
      await page.goto(`${baseUrl}/policies`, { waitUntil: "networkidle" });
      const text = await page.textContent("body");
      assert.match(text || "", /ACTIVE/, "Expected bought policy to render as ACTIVE in UI");
      await ctx.close();
      pass("Flow 3: Quote -> KYC -> Proposal -> Different-UW issue -> signed test webhook -> ACTIVE in UI");
    }

    // ---- FLOW 4: Claim dual approval (co1 + co2) -> Finance payout -> CLOSED ----
    {
      const claim = await apiJson("/api/claims", {
        method: "POST",
        token: custTok,
        body: {
          policyId: boughtPolicyId,
          claimAmount: 150000,
          incidentDate: new Date().toISOString().slice(0, 10),
          reason: "Hospitalization claim above single-officer approval limit",
        },
      });
      assert.equal(claim.status, 201, `claim failed: ${JSON.stringify(claim.json)}`);
      const claimId = claim.json.data.id;

      const r1 = await apiJson(`/api/claims/${claimId}/review`, {
        method: "PATCH",
        token: co1Tok,
        body: { status: "APPROVED", approvedAmount: 145000, reviewNotes: "Verified bills, deductibles applied" },
      });
      assert.equal(r1.status, 200, `co1 review failed: ${JSON.stringify(r1.json)}`);
      assert.equal(r1.json.data.status, "SECOND_APPROVAL_REQUIRED");

      const r2 = await apiJson(`/api/claims/${claimId}/review`, {
        method: "PATCH",
        token: co2Tok,
        body: { status: "APPROVED", approvedAmount: 145000, reviewNotes: "Concur with assessment" },
      });
      assert.equal(r2.status, 200, `co2 review failed: ${JSON.stringify(r2.json)}`);
      assert.ok(["APPROVED", "PAYOUT_PENDING"].includes(r2.json.data.status));

      const pay = await apiJson(`/api/claims/${claimId}/payout`, {
        method: "POST",
        token: fin1Tok,
        body: { payoutRef: "UTR-E2E-CLAIM-001", notes: "NEFT settlement completed" },
      });
      assert.equal(pay.status, 200, `payout failed: ${JSON.stringify(pay.json)}`);

      const cls = await apiJson(`/api/claims/${claimId}/close`, {
        method: "POST",
        token: co1Tok,
        body: { note: "Settled and closed" },
      });
      assert.equal(cls.status, 200, `close failed: ${JSON.stringify(cls.json)}`);
      assert.equal(cls.json.data.status, "CLOSED");

      const ctx = await browser.newContext();
      await setSessionCookies(ctx, custUser, false);
      const page = await ctx.newPage();
      await page.goto(`${baseUrl}/claims`, { waitUntil: "networkidle" });
      assert.match((await page.textContent("body")) || "", /CLOSED/);
      await ctx.close();
      pass("Flow 4: Claim dual approval -> Finance payout -> CLOSED verified in UI");
    }

    // ---- FLOW 5: Free-look cancellation & Finance refund payout ----
    {
      const freeLookPol = await prisma.policy.create({
        data: {
          customerId: cust.id,
          policyNumber: `POL-E2E-FL-${Date.now()}`,
          policyType: "Health",
          premiumAmount: "10000.00",
          coverageAmount: "500000.00",
          deductible: "5000.00",
          billingCycle: "ANNUAL",
          startDate: new Date(Date.now() - 5 * 86400_000),
          endDate: new Date(Date.now() + 360 * 86400_000),
          issuedAt: new Date(Date.now() - 5 * 86400_000),
          status: "ACTIVE",
        },
      });
      const req = await apiJson(`/api/policies/${freeLookPol.id}/freelook-cancel`, {
        method: "POST",
        token: custTok,
        body: { reason: "Decided not to continue within free-look window" },
      });
      assert.equal(req.status, 201, `freelook failed: ${JSON.stringify(req.json)}`);
      const cancelId = req.json.data.id;

      const rev = await apiJson(`/api/cancellations/${cancelId}/review`, {
        method: "PATCH",
        token: uw1Tok,
        body: { status: "APPROVED_PENDING_PAYOUT", reviewNotes: "Within 30-day window" },
      });
      assert.equal(rev.status, 200, `cancel review failed: ${JSON.stringify(rev.json)}`);

      const ref = await apiJson(`/api/cancellations/${cancelId}/payout`, {
        method: "POST",
        token: fin1Tok,
        body: { payoutRef: "UTR-E2E-REFUND-001", notes: "Free-look refund sent" },
      });
      assert.equal(ref.status, 200, `refund payout failed: ${JSON.stringify(ref.json)}`);
      assert.equal(ref.json.data.status, "REFUND_PAID");

      const ctx = await browser.newContext();
      await setSessionCookies(ctx, fin1, true);
      const page = await ctx.newPage();
      await page.goto(`${baseUrl}/cancellations`, { waitUntil: "networkidle" });
      assert.match((await page.textContent("body")) || "", /REFUND_PAID|REFUND PAID/i);
      await ctx.close();
      pass("Flow 5: Free-look cancellation -> UW approval -> Finance refund payout verified in UI");
    }

    // ---- FLOW 6: All 6 role dashboards isolated + 403 guard + axe-core audit ----
    {
      const roleCases = [
        { user: custUser, mfa: false, role: "CUSTOMER", otherApi: "/api/dashboard/admin", expectText: /Customer|Active Cover|Next Premium/i },
        { user: agent, mfa: true, role: "AGENT", otherApi: "/api/dashboard/finance", expectText: /Agent|Customers|Commission/i },
        { user: uw2, mfa: true, role: "UNDERWRITER", otherApi: "/api/dashboard/claims-officer", expectText: /Underwriter|Proposal/i },
        { user: co1, mfa: true, role: "CLAIMS_OFFICER", otherApi: "/api/dashboard/underwriter", expectText: /Claim|SLA|Queue/i },
        { user: fin1, mfa: true, role: "FINANCE", otherApi: "/api/dashboard/admin", expectText: /Finance|Collections|Reconciliation/i },
        { user: admin, mfa: true, role: "ADMIN", otherApi: "/api/dashboard/customer", expectText: /Admin|Loss Ratio|Governance/i },
      ];

      for (const rc of roleCases) {
        const ctx = await browser.newContext();
        const sess = await setSessionCookies(ctx, rc.user, rc.mfa);
        const page = await ctx.newPage();
        await page.goto(`${baseUrl}/dashboard`, { waitUntil: "networkidle" });
        const bodyText = await page.textContent("body");
        assert.match(bodyText || "", rc.expectText, `${rc.role} dashboard missing expected content`);

        const crossRes = await apiJson(rc.otherApi, { token: sess.accessToken });
        assert.equal(crossRes.status, 403, `${rc.role} must get 403 on ${rc.otherApi}`);

        if (rc.role !== "ADMIN") {
          await page.goto(`${baseUrl}/admin`, { waitUntil: "networkidle" });
          assert.match((await page.textContent("body")) || "", /403|Access Denied|Forbidden/i, `${rc.role} must see 403 on /admin`);
        }

        await page.goto(`${baseUrl}/dashboard`, { waitUntil: "networkidle" });
        axeReports.push(await runAxe(page, `dashboard:${rc.role}`));
        await ctx.close();
      }
      pass("Flow 6: All 6 role dashboards isolated (API 403 + UI 403 + axe-core audited)");
    }

    const totalViolations = axeReports.reduce((acc, r) => acc + r.violations.length, 0);
    console.log("\n=== AXE-CORE SUMMARY ===");
    console.log(JSON.stringify({ pagesAudited: axeReports.length, totalViolations, axeReports }, null, 2));
    console.log(`\nE2E PASSED: ${results.length}/${results.length} flows`);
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
  console.error("E2E FAILED:", err);
  process.exit(1);
});
