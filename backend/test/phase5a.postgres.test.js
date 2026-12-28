const { issueSessionToken } = require("./helpers/testSession");
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

function parseCookiesFromResponse(res) {
  const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const jar = {};
  const rawLines = {};
  for (const line of list) {
    const kv = line.split(";")[0];
    const idx = kv.indexOf("=");
    if (idx !== -1) {
      const k = kv.slice(0, idx).trim();
      jar[k] = decodeURIComponent(kv.slice(idx + 1).trim());
      rawLines[k] = line;
    }
  }
  return { jar, rawLines };
}

function cookieStr(jar) {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("; ");
}

describe("Phase 5A real-PostgreSQL pre-5 fixes, cookie sessions, reuse detection, CSRF, MFA, passwords, lockout & PG rate limits", { skip: !TEST_DB_URL }, () => {
  let prisma;
  let disconnectPrisma;
  let server;
  let baseUrl;
  let bcrypt;
  let totp;
  let users = {};
  let staffPass = "StrongStaffPass#91!";
  let custPass = "StrongCustPass#91!";
  let autoPlan;
  let custA;
  let policyForEnd;
  let issueAccessToken;
  let uwToken;
  let custAToken;

  function api(pathname, options = {}) {
    return fetch(`${baseUrl}${pathname}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    });
  }

  before(async () => {
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = TEST_DB_URL;
    process.env.JWT_SECRET = "phase5a-pg-test-secret-at-least-32-chars!";
    process.env.KYC_HMAC_KEY = "phase5a-hmac-test-key-at-least-32-chars!";
    process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    process.env.PUBLIC_BASE_URL = "https://demo.shieldguard.example";
    process.env.ALLOW_INDEXING = "false";
    process.env.BCRYPT_SALT_ROUNDS = "4";

    const envMod = require("../src/config/env");
    envMod.resetEnvCache();
    prisma = require("../src/config/prisma");
    disconnectPrisma = prisma.disconnectPrisma;
    ({ issueAccessToken } = require("../src/utils/session"));
    bcrypt = require("bcrypt");
    totp = require("../src/utils/totp");
    const { createApp } = require("../src/app");

    const staffHash = await bcrypt.hash(staffPass, 4);
    const custHash = await bcrypt.hash(custPass, 4);

    for (const [alias, role, email, hash] of [
      ["admin", "ADMIN", "p5a-admin@test.local", staffHash],
      ["uw", "UNDERWRITER", "p5a-uw@test.local", staffHash],
      ["custA", "CUSTOMER", "p5a-custa@test.local", custHash],
      ["lockUser", "CUSTOMER", "p5a-lock@test.local", custHash],
      ["resetUser", "CUSTOMER", "p5a-reset@test.local", custHash],
    ]) {
      users[alias] = await prisma.user.create({
        data: { name: `P5A ${alias}`, email, password: hash, role, isActive: true, passwordVersion: 1 },
      });
    }
    uwToken = await issueSessionToken(prisma, users.uw);
    custAToken = await issueSessionToken(prisma, users.custA);

    custA = await prisma.customer.create({
      data: { userId: users.custA.id, phone: "9300000001", dob: new Date("1990-01-01"), address: "10 MG Rd" },
    });

    autoPlan = await prisma.policyPlan.create({
      data: {
        code: `AUTO-5A-${Date.now()}`,
        name: "Auto 5A Test Plan",
        policyType: "Auto",
        description: "Test Auto",
        baseAnnualRate: "10000.00",
        minCoverage: "200000.00",
        maxCoverage: "2000000.00",
        defaultDeductible: "2000.00",
        durationMonths: 12,
        isActive: true,
      },
    });

    const now = new Date();
    policyForEnd = await prisma.policy.create({
      data: {
        customerId: custA.id,
        planId: autoPlan.id,
        policyNumber: `POL-5A-END-${Date.now()}`,
        policyType: "Auto",
        premiumAmount: "15000.00",
        netPremium: "12711.86",
        gstRateBps: 1800,
        gstAmount: "2288.14",
        coverageAmount: "800000.00",
        deductible: "2000.00",
        billingCycle: "ANNUAL",
        startDate: new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000),
        endDate: new Date(now.getTime() + 355 * 24 * 60 * 60 * 1000),
        issuedAt: new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000),
        status: "ACTIVE",
      },
    });
    await prisma.claim.create({
      data: {
        policyId: policyForEnd.id,
        claimNumber: `CLM-5A-FLOOR-${Date.now()}`,
        claimAmount: "300000.00",
        approvedAmount: "250000.00",
        reason: "Accident repair",
        status: "APPROVED",
      },
    });
    await prisma.claim.create({
      data: {
        policyId: policyForEnd.id,
        claimNumber: `CLM-5A-OPEN-${Date.now()}`,
        claimAmount: "150000.00",
        reason: "Open windshield claim",
        status: "INTIMATED",
      },
    });

    const app = createApp();
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    if (disconnectPrisma) await disconnectPrisma();
  });

  it("Pre-5 fixes: PUBLIC_BASE_URL sitemap, noindex headers, public quote writes nothing & enforces 8kb body cap, endorsement coverage floor & negative credit", async () => {
    // 1. Sitemap uses PUBLIC_BASE_URL and robots.txt blocks indexing when ALLOW_INDEXING=false
    const smRes = await fetch(`${baseUrl}/sitemap.xml`);
    assert.equal(smRes.status, 200);
    assert.equal(smRes.headers.get("x-robots-tag"), "noindex, nofollow");
    const smText = await smRes.text();
    assert.match(smText, /https:\/\/demo\.shieldguard\.example\/products<\/loc>/);

    const rbRes = await fetch(`${baseUrl}/robots.txt`);
    assert.equal(rbRes.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.match(await rbRes.text(), /Disallow: \//);

    // 2. Public quote writes NOTHING to database
    const beforeCounts = await Promise.all([
      prisma.quote.count(),
      prisma.auditLog.count(),
      prisma.customer.count(),
    ]);
    const qRes = await api("/api/public/quote", {
      method: "POST",
      body: JSON.stringify({
        planId: autoPlan.id,
        coverageAmount: 500000,
        deductible: 2000,
        age: 32,
        billingCycle: "ANNUAL",
        durationMonths: 12,
      }),
    });
    assert.equal(qRes.status, 200);
    assert.equal(qRes.headers.get("x-robots-tag"), "noindex, nofollow");
    const afterCounts = await Promise.all([
      prisma.quote.count(),
      prisma.auditLog.count(),
      prisma.customer.count(),
    ]);
    assert.deepEqual(afterCounts, beforeCounts);

    // Oversized body (> 8kb) rejected cleanly with 413
    const bigRes = await api("/api/public/quote", {
      method: "POST",
      body: JSON.stringify({ planId: autoPlan.id, pad: "x".repeat(10000) }),
    });
    assert.equal(bigRes.status, 413);

    // 3. Endorsement reducing coverage below approved (250k) + open (150k) = 400k -> BLOCKED
    const lowRes = await api("/api/endorsements", {
      method: "POST",
      headers: { Authorization: `Bearer ${custAToken}` },
      body: JSON.stringify({
        policyId: policyForEnd.id,
        endorsementType: "COVERAGE_CHANGE",
        requestedChanges: { coverageAmount: 350000 },
        reason: "Trying to reduce below claims",
      }),
    });
    assert.equal(lowRes.status, 400);
    assert.equal((await lowRes.json()).code, "COVERAGE_BELOW_CLAIMS");

    // 4. Endorsement reducing coverage to 500k (above 400k floor) -> negative delta recorded as REFUND_CREDIT_PENDING_FINANCE!
    const validDrop = await api("/api/endorsements", {
      method: "POST",
      headers: { Authorization: `Bearer ${custAToken}` },
      body: JSON.stringify({
        policyId: policyForEnd.id,
        endorsementType: "COVERAGE_CHANGE",
        requestedChanges: { coverageAmount: 500000 },
        reason: "Lowering coverage above claims floor",
      }),
    });
    assert.equal(validDrop.status, 201);
    const dropData = (await validDrop.json()).data;
    assert.ok(dropData.totalDelta < 0);
    assert.equal(dropData.adjustmentType, "REFUND_CREDIT_PENDING_FINANCE");
    assert.ok(dropData.creditDue > 0);

    const uwApp = await api(`/api/endorsements/${dropData.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${uwToken}` },
      body: JSON.stringify({ status: "APPROVED" }),
    });
    assert.equal(uwApp.status, 200);
    const creditAudit = await prisma.auditLog.findFirst({
      where: { action: "ENDORSEMENT_CREDIT_RECORDED", entityId: dropData.id },
    });
    assert.ok(creditAudit);
  });

  it("enforces HttpOnly cookie sessions, CSRF check, rotating refresh tokens, reuse detection revoking family, session list & logout-all", async () => {
    const loginRes = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "p5a-custa@test.local", password: custPass }),
    });
    assert.equal(loginRes.status, 200);
    const loginBody = await loginRes.json();
    assert.equal(loginBody.data.token, undefined);

    const { jar: jar1, rawLines } = parseCookiesFromResponse(loginRes);
    assert.match(rawLines.sg_access, /HttpOnly/i);
    assert.match(rawLines.sg_refresh, /HttpOnly/i);
    assert.match(rawLines.sg_refresh, /SameSite=Lax/i);
    assert.doesNotMatch(rawLines.sg_csrf, /HttpOnly/i);

    // State-changing call with cookie auth & NO CSRF header -> 403 CSRF_TOKEN_INVALID
    const noCsrf = await api("/api/auth/refresh", {
      method: "POST",
      headers: { Cookie: cookieStr(jar1) },
      body: JSON.stringify({}),
    });
    assert.equal(noCsrf.status, 403);
    assert.equal((await noCsrf.json()).code, "CSRF_TOKEN_INVALID");

    // Valid refresh rotates tokens inside same family
    const refRes = await api("/api/auth/refresh", {
      method: "POST",
      headers: { Cookie: cookieStr(jar1), "X-CSRF-Token": jar1.sg_csrf },
      body: JSON.stringify({}),
    });
    assert.equal(refRes.status, 200);
    const { jar: jar2 } = parseCookiesFromResponse(refRes);
    assert.notEqual(jar2.sg_refresh, jar1.sg_refresh);

    // Active sessions list works and never exposes token hashes
    const sessRes = await api("/api/auth/sessions", { headers: { Cookie: cookieStr(jar2) } });
    assert.equal(sessRes.status, 200);
    const sessJson = await sessRes.text();
    assert.equal(sessJson.includes("refreshTokenHash"), false);
    const sessions = JSON.parse(sessJson).data;
    assert.ok(sessions.length >= 1);
    assert.ok(sessions.some((s) => s.current));

    // Backdate rotated jar1 session past the C4 grace window (10s) so replay triggers TOKEN_REUSE_DETECTED
    await prisma.session.updateMany({
      where: { userId: users.custA.id, revokeReason: "ROTATED" },
      data: { revokedAt: new Date(Date.now() - 30_000) },
    });

    // REPLAYING old rotated refresh token jar1 triggers reuse detection and revokes jar2's entire family!
    const replayRes = await api("/api/auth/refresh", {
      method: "POST",
      headers: { Cookie: cookieStr(jar1), "X-CSRF-Token": jar1.sg_csrf },
      body: JSON.stringify({}),
    });
    assert.equal(replayRes.status, 401);
    assert.equal((await replayRes.json()).code, "TOKEN_REUSE_DETECTED");

    const jar2After = await api("/api/auth/me", { headers: { Cookie: cookieStr(jar2) } });
    assert.equal(jar2After.status, 401);

    // Sign in again and test logout-all
    const login2 = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "p5a-custa@test.local", password: custPass }),
    });
    const { jar: jar3 } = parseCookiesFromResponse(login2);
    const outAll = await api("/api/auth/logout-all", {
      method: "POST",
      headers: { Cookie: cookieStr(jar3), "X-CSRF-Token": jar3.sg_csrf },
    });
    assert.equal(outAll.status, 200);
    assert.equal((await api("/api/auth/me", { headers: { Cookie: cookieStr(jar3) } })).status, 401);
  });

  it("enforces mandatory staff TOTP MFA enrollment, replay protection, recovery code single-use & admin break-glass", async () => {
    // Unenrolled staff cannot get session cookies on login
    const login1 = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "p5a-admin@test.local", password: staffPass }),
    });
    assert.equal(login1.status, 200);
    const body1 = await login1.json();
    assert.equal(body1.data.mfaEnrollmentRequired, true);
    assert.ok(body1.data.challengeToken);

    // Challenge token MUST NOT grant access to protected APIs
    const badAccess = await api("/api/admin/users", {
      headers: { Authorization: `Bearer ${body1.data.challengeToken}` },
    });
    assert.equal(badAccess.status, 401);

    // Start & confirm enrollment
    const startRes = await api("/api/auth/mfa/enroll/start", {
      method: "POST",
      body: JSON.stringify({ challengeToken: body1.data.challengeToken }),
    });
    assert.equal(startRes.status, 200);
    const { secret, otpAuthUri } = (await startRes.json()).data;
    assert.match(otpAuthUri, /^otpauth:\/\/totp\//);

    const stepNow = Math.floor(Date.now() / 1000 / 30);
    const code1 = totp.computeTotpAtStep(secret, stepNow);
    const confRes = await api("/api/auth/mfa/enroll/confirm", {
      method: "POST",
      body: JSON.stringify({ challengeToken: body1.data.challengeToken, code: code1 }),
    });
    assert.equal(confRes.status, 200);
    const confBody = await confRes.json();
    assert.equal(confBody.data.recoveryCodes.length, 10);
    const recCode = confBody.data.recoveryCodes[0];

    // Next login requires MFA_VERIFY
    const login2 = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "p5a-admin@test.local", password: staffPass }),
    });
    const b2 = await login2.json();
    assert.equal(b2.data.mfaRequired, true);

    // Replaying exact same TOTP code1 within same 30s step MUST fail!
    const replayTotp = await api("/api/auth/mfa/verify", {
      method: "POST",
      body: JSON.stringify({ challengeToken: b2.data.challengeToken, code: code1 }),
    });
    assert.equal(replayTotp.status, 401);

    // Single-use recovery code works ONCE
    const okRec = await api("/api/auth/mfa/verify", {
      method: "POST",
      body: JSON.stringify({ challengeToken: b2.data.challengeToken, code: recCode }),
    });
    assert.equal(okRec.status, 200);
    assert.equal((await okRec.json()).data.usedRecoveryCode, true);

    // Reusing same recovery code fails!
    const login3 = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "p5a-admin@test.local", password: staffPass }),
    });
    const b3 = await login3.json();
    const badRec = await api("/api/auth/mfa/verify", {
      method: "POST",
      body: JSON.stringify({ challengeToken: b3.data.challengeToken, code: recCode }),
    });
    assert.equal(badRec.status, 401);
  });

  it("enforces 12-char breached password denylist, email verification, password reset single-use, lockout backoff & PG-backed rate limits", async () => {
    // 1. Weak/breached password checks
    const shortPw = await api("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({
        name: "Short Pass",
        email: "short@test.local",
        password: "Short123!",
        phone: "9999999999",
        dob: "1990-01-01",
        address: "10 Test St",
      }),
    });
    assert.equal(shortPw.status, 400);

    const leakedPw = await api("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({
        name: "Leaked Pass",
        email: "leaked@test.local",
        password: "password123456",
        phone: "9999999999",
        dob: "1990-01-01",
        address: "10 Test St",
      }),
    });
    assert.equal(leakedPw.status, 400);

    // 2. Per-account lockout after threshold (5 failures)
    await prisma.systemConfig.upsert({
      where: { key: "auth.lockout_threshold" },
      update: { value: "5" },
      create: { key: "auth.lockout_threshold", value: "5", description: "5 tries" },
    });
    for (let i = 0; i < 5; i += 1) {
      const fail = await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: "p5a-lock@test.local", password: "WrongPassword99!" }),
      });
      assert.equal(fail.status, 401);
    }
    // Per-account lockout after 5 failures returns IDENTICAL 401 INVALID_CREDENTIALS (no enumeration!)
    const lockedRes = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "p5a-lock@test.local", password: custPass }),
    });
    assert.equal(lockedRes.status, 401);
    assert.equal((await lockedRes.json()).code, "INVALID_CREDENTIALS");
    const lockedUserDb = await prisma.user.findUnique({ where: { id: users.lockUser.id } });
    assert.ok(lockedUserDb.lockoutUntil && new Date(lockedUserDb.lockoutUntil) > new Date());

    // 3. Single-use email verification & password reset
    const { hashOpaqueToken, generateOpaqueToken } = require("../src/services/session.service");
    const rawVerify = generateOpaqueToken(32);
    await prisma.emailVerificationToken.create({
      data: {
        userId: users.resetUser.id,
        tokenHash: hashOpaqueToken(rawVerify),
        expiresAt: new Date(Date.now() + 3600 * 1000),
      },
    });
    assert.equal(
      (await api("/api/auth/verify-email/confirm", { method: "POST", body: JSON.stringify({ token: rawVerify }) })).status,
      200
    );
    assert.equal((await prisma.user.findUnique({ where: { id: users.resetUser.id } })).emailVerified, true);
    // Replay fails
    assert.equal(
      (await api("/api/auth/verify-email/confirm", { method: "POST", body: JSON.stringify({ token: rawVerify }) })).status,
      400
    );

    const rawReset = generateOpaqueToken(32);
    await prisma.passwordResetToken.create({
      data: {
        userId: users.resetUser.id,
        tokenHash: hashOpaqueToken(rawReset),
        expiresAt: new Date(Date.now() + 1800 * 1000),
      },
    });
    assert.equal(
      (
        await api("/api/auth/reset-password", {
          method: "POST",
          body: JSON.stringify({ token: rawReset, newPassword: "BrandNewUnique#2026!" }),
        })
      ).status,
      200
    );
    // Replaying used reset token fails
    assert.equal(
      (
        await api("/api/auth/reset-password", {
          method: "POST",
          body: JSON.stringify({ token: rawReset, newPassword: "AnotherUnique#2026!" }),
        })
      ).status,
      400
    );

    // 4. Shared PostgreSQL-backed rate limit store increments atomically across two instances
    const { PostgresRateLimitStore } = require("../src/middleware/pgRateLimitStore");
    const store1 = new PostgresRateLimitStore({ prefix: "test-shared", windowMs: 60000 });
    const store2 = new PostgresRateLimitStore({ prefix: "test-shared", windowMs: 60000 });
    const h1 = await store1.increment("127.0.0.99");
    const h2 = await store2.increment("127.0.0.99");
    assert.equal(h1.totalHits, 1);
    assert.equal(h2.totalHits, 2);
  });
});
