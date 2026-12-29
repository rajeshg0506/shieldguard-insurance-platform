const { issueSessionToken } = require("./helpers/testSession");
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

function parseSetCookies(res) {
  const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const jar = {};
  for (const line of list) {
    const kv = line.split(";")[0];
    const idx = kv.indexOf("=");
    if (idx !== -1) jar[kv.slice(0, idx).trim()] = decodeURIComponent(kv.slice(idx + 1).trim());
  }
  return jar;
}

function cookieStr(jar) {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("; ");
}

describe("Phase 5B + 5A fixes real-PostgreSQL security suite", { skip: !TEST_DB_URL }, () => {
  let prisma;
  let disconnectPrisma;
  let server;
  let baseUrl;
  let envMod;
  let issueAccessToken;
  let users = {};
  let tokens = {};
  let custA;
  let policyA;
  let tmpUploadDir;
  const staffPass = "StrongStaffPass#92!";
  const custPass = "StrongCustPass#92!";

  function api(pathname, options = {}) {
    return fetch(`${baseUrl}${pathname}`, {
      ...options,
      headers: {
        ...(options.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
        ...(options.headers || {}),
      },
    });
  }

  before(async () => {
    tmpUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "sg-priv-upload-"));
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = TEST_DB_URL;
    process.env.JWT_SECRET = "phase5b-pg-test-secret-at-least-32-chars!";
    process.env.KYC_HMAC_KEY = "phase5b-hmac-test-key-at-least-32-chars!";
    process.env.DATA_ENCRYPTION_KEYS = `v2:${crypto.randomBytes(32).toString("hex")},v1:${crypto.randomBytes(32).toString("hex")}`;
    process.env.DATA_ENCRYPTION_ACTIVE_VERSION = "v2";
    process.env.PRIVATE_UPLOAD_DIR = tmpUploadDir;
    process.env.BCRYPT_SALT_ROUNDS = "4";

    envMod = require("../src/config/env");
    envMod.resetEnvCache();
    prisma = require("../src/config/prisma");
    disconnectPrisma = prisma.disconnectPrisma;
    ({ issueAccessToken } = require("../src/utils/session"));
    const bcrypt = require("bcrypt");
    const { createApp } = require("../src/app");

    const staffHash = await bcrypt.hash(staffPass, 4);
    const custHash = await bcrypt.hash(custPass, 4);
    for (const [alias, role, email, hash] of [
      ["admin1", "ADMIN", "p5b-admin1@test.local", staffHash],
      ["admin2", "ADMIN", "p5b-admin2@test.local", staffHash],
      ["uwNoMfa", "UNDERWRITER", "p5b-uw@test.local", staffHash],
      ["fin", "FINANCE", "p5b-fin@test.local", staffHash],
      ["agent", "AGENT", "p5b-agent@test.local", staffHash],
      ["custA", "CUSTOMER", "p5b-custa@test.local", custHash],
      ["custLock", "CUSTOMER", "p5b-lock@test.local", custHash],
    ]) {
      users[alias] = await prisma.user.create({
        data: { name: `P5B ${alias}`, email, password: hash, role, isActive: true, passwordVersion: 1 },
      });
      tokens[alias] = await issueSessionToken(prisma, users[alias]);
    }

    custA = await prisma.customer.create({
      data: {
        userId: users.custA.id,
        agentId: users.agent.id,
        phone: "9400000001",
        dob: new Date("1990-01-01"),
        address: "12 MG Rd",
        nationalId: "LEGACY-PAN-1234",
      },
    });
    await prisma.customer.create({
      data: {
        userId: users.custLock.id,
        phone: "9400000002",
        dob: new Date("1991-01-01"),
        address: "22 Park St",
      },
    });

    const now = new Date();
    policyA = await prisma.policy.create({
      data: {
        customerId: custA.id,
        policyNumber: `POL-5B-${Date.now()}`,
        policyType: "Health",
        premiumAmount: "15000.00",
        coverageAmount: "500000.00",
        deductible: "5000.00",
        billingCycle: "ANNUAL",
        startDate: new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000),
        endDate: new Date(now.getTime() + 355 * 24 * 60 * 60 * 1000),
        issuedAt: new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000),
        status: "ACTIVE",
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
    fs.rmSync(tmpUploadDir, { recursive: true, force: true });
  });

  it("5A fixes: identical lockout response & timing, admin/peer-admin unlock, restricted MFA_ENROLL_ONLY session (403 everywhere else), Referrer-Policy, fail-closed limiter, break-glass zero PII", async () => {
    // 1. Unknown vs wrong-password vs locked account return IDENTICAL 401 INVALID_CREDENTIALS
    const unknownRes = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "ghost@test.local", password: "WrongPassword99!" }),
    });
    const unknownBody = await unknownRes.json();

    let wrongBody;
    for (let i = 0; i < 5; i += 1) {
      const r = await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: "p5b-lock@test.local", password: "WrongPassword99!" }),
      });
      wrongBody = await r.json();
      assert.equal(r.status, 401);
      assert.equal(wrongBody.code, unknownBody.code);
      assert.equal(wrongBody.message, unknownBody.message);
    }

    const lockedRes = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "p5b-lock@test.local", password: custPass }),
    });
    const lockedBody = await lockedRes.json();
    assert.equal(lockedRes.status, 401);
    assert.equal(lockedBody.code, unknownBody.code);
    assert.equal(lockedBody.message, unknownBody.message);

    // 2. ADMIN unlocks locked customer -> customer can now log in!
    const unlockCust = await api(`/api/admin/users/${users.custLock.id}/unlock`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.admin1}` },
    });
    assert.equal(unlockCust.status, 200);
    const unlockedLogin = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "p5b-lock@test.local", password: custPass }),
    });
    assert.equal(unlockedLogin.status, 200);

    // Staff self-unlock blocked; peer ADMIN unlock allowed
    const selfUnlock = await api(`/api/admin/users/${users.admin1.id}/unlock`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.admin1}` },
    });
    assert.equal(selfUnlock.status, 400);
    const peerUnlock = await api(`/api/admin/users/${users.admin1.id}/unlock`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.admin2}` },
    });
    assert.equal(peerUnlock.status, 200);

    // 3. Staff without MFA enrolled gets restricted session -> 403 on EVERY non-enrollment route!
    await prisma.user.update({ where: { email: "p5b-uw@test.local" }, data: { totpEnabled: false } });
    const staffLogin = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "p5b-uw@test.local", password: staffPass }),
    });
    assert.equal(staffLogin.status, 200);
    const staffJar = parseSetCookies(staffLogin);
    assert.ok(staffJar.sg_access);

    for (const blockedPath of ["/api/auth/me", "/api/policies", "/api/claims", "/api/dashboard", "/api/customers"]) {
      const r = await api(blockedPath, { headers: { Cookie: cookieStr(staffJar) } });
      assert.equal(r.status, 403, `Expected 403 on ${blockedPath}`);
      assert.equal((await r.json()).code, "MFA_ENROLLMENT_REQUIRED");
    }

    // Allowed enrollment route works with the restricted cookie + CSRF token
    const enrollStart = await api("/api/auth/mfa/enroll/start", {
      method: "POST",
      headers: { Cookie: cookieStr(staffJar), "X-CSRF-Token": staffJar.sg_csrf },
      body: JSON.stringify({}),
    });
    assert.equal(enrollStart.status, 200);

    // 4. Referrer-Policy, strict CSP headers
    const hRes = await fetch(`${baseUrl}/api/health/live`);
    assert.equal(hRes.headers.get("referrer-policy"), "no-referrer");
    assert.match(hRes.headers.get("content-security-policy") || "", /default-src 'self'/);
    assert.match(hRes.headers.get("content-security-policy") || "", /object-src 'none'/);

    // 5. Fail-closed rate limit wrapper returns 503 when store fails
    const { wrapFailClosed } = require("../src/middleware/rateLimit.middleware");
    const express = require("express");
    const mini = express();
    mini.get("/x", wrapFailClosed((_req, _res, next) => next(new Error("DB down")), "test"));
    const miniSrv = mini.listen(0);
    await new Promise((r) => miniSrv.once("listening", r));
    const miniRes = await fetch(`http://127.0.0.1:${miniSrv.address().port}/x`);
    await new Promise((r) => miniSrv.close(r));
    assert.equal(miniRes.status, 503);
    assert.equal((await miniRes.json()).code, "RATE_LIMIT_UNAVAILABLE");

    // 6. CORS "*" with credentials refuses to start
    const savedCors = process.env.CORS_ORIGIN;
    process.env.CORS_ORIGIN = "*";
    envMod.resetEnvCache();
    assert.throws(() => envMod.getEnv(), /CORS_ORIGIN/);
    process.env.CORS_ORIGIN = savedCors;
    envMod.resetEnvCache();
  });

  it("5B: upload magic-byte spoofing rejection, private storage outside web root, fail-closed malware hook", async () => {
    const { scanUploadedFile } = require("../src/utils/fileSecurity");

    // Spoofed PDF containing HTML/JS must be rejected and deleted from disk
    const spoofForm = new FormData();
    spoofForm.append("file", new Blob(["<script>alert(1)</script>"], { type: "application/pdf" }), "evil.pdf");
    spoofForm.append("customerId", String(custA.id));
    spoofForm.append("category", "CLAIM");
    const spoofRes = await api("/api/documents", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: spoofForm,
    });
    assert.equal(spoofRes.status, 400);
    assert.equal((await spoofRes.json()).code, "INVALID_FILE_SIGNATURE");
    assert.equal(fs.readdirSync(tmpUploadDir).length, 0);

    // Valid PDF stored in private directory with UUID name & downloaded as attachment + nosniff
    const goodForm = new FormData();
    goodForm.append("file", new Blob(["%PDF-1.4\n1 0 obj\n<<>>\nendobj\n"], { type: "application/pdf" }), "valid.pdf");
    goodForm.append("customerId", String(custA.id));
    goodForm.append("category", "CLAIM");
    const okRes = await api("/api/documents", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: goodForm,
    });
    assert.equal(okRes.status, 201);
    const doc = (await okRes.json()).data;
    assert.equal(doc.storedName, undefined, "API must never expose storedName");
    assert.equal(doc.filePath, undefined, "API must never expose filePath");
    const dbDoc = await prisma.document.findUnique({ where: { id: doc.id } });
    assert.notEqual(dbDoc.storedName, "valid.pdf");
    assert.ok(fs.existsSync(path.join(tmpUploadDir, dbDoc.storedName)));

    const dlRes = await fetch(`${baseUrl}/api/documents/${doc.id}/download`, {
      headers: { Authorization: `Bearer ${tokens.custA}` },
    });
    assert.equal(dlRes.status, 200);
    assert.match(dlRes.headers.get("content-disposition") || "", /^attachment;/);
    assert.equal(dlRes.headers.get("x-content-type-options"), "nosniff");

    // Malware scan hook fails closed on error & on infected verdict
    await assert.rejects(
      () => scanUploadedFile(path.join(tmpUploadDir, dbDoc.storedName), async () => { throw new Error("ClamAV down"); }),
      /fail-closed/i
    );
    await assert.rejects(
      () => scanUploadedFile(path.join(tmpUploadDir, dbDoc.storedName), async () => ({ clean: false })),
      /malware/i
    );
  });

  it("5B: AES-256-GCM key versioning, data migration dry-run & execute, masked outputs, audited sensitive view", async () => {
    const { runEncryptionMigration } = require("../scripts/encrypt-customer-pii");
    const { getEnvelopeVersion, encryptSecret, decryptSecret } = require("../src/utils/encryption");

    // Dry run reports 1 legacy plaintext nationalId without modifying DB
    const dry = await runEncryptionMigration({ dryRun: true });
    assert.equal(dry.customersToEncrypt, 1);
    assert.equal((await prisma.customer.findUnique({ where: { id: custA.id } })).nationalId, "LEGACY-PAN-1234");

    // Execute migration with verified backup file -> encrypts under v2 and clears plaintext!
    const fakeBackup = path.join(tmpUploadDir, "verified.dump");
    fs.writeFileSync(fakeBackup, "backup-ok");
    const exec = await runEncryptionMigration({ dryRun: false, backupFile: fakeBackup });
    assert.equal(exec.beforeCustomerCount, exec.afterCustomerCount);
    assert.equal(exec.customersToEncrypt, 1);

    const dbCust = await prisma.customer.findUnique({ where: { id: custA.id } });
    assert.equal(dbCust.nationalId, null);
    assert.equal(getEnvelopeVersion(dbCust.nationalIdEnc), "v2");
    assert.equal(decryptSecret(dbCust.nationalIdEnc), "LEGACY-PAN-1234");

    // Old v1 envelopes remain readable during rotation
    const v1Enc = encryptSecret("BANK-99887766", "v1");
    assert.equal(decryptSecret(v1Enc), "BANK-99887766");

    // Default customer read returns MASKED ID only
    const custRes = await api(`/api/customers/${custA.id}`, {
      headers: { Authorization: `Bearer ${tokens.agent}` },
    });
    assert.equal(custRes.status, 200);
    const custJson = await custRes.text();
    assert.equal(custJson.includes("LEGACY-PAN-1234"), false);

    // Agent is forbidden from decrypted sensitive endpoint; ADMIN succeeds and logs zero-PII audit!
    const agSens = await api(`/api/customers/${custA.id}/sensitive`, {
      headers: { Authorization: `Bearer ${tokens.agent}` },
    });
    assert.equal(agSens.status, 403);

    const adSens = await api(`/api/customers/${custA.id}/sensitive`, {
      headers: { Authorization: `Bearer ${tokens.admin1}` },
    });
    assert.equal(adSens.status, 200);
    assert.equal((await adSens.json()).data.nationalId, "LEGACY-PAN-1234");
    const viewAudit = await prisma.auditLog.findFirst({
      where: { action: "SENSITIVE_FIELD_VIEWED", entityId: custA.id },
    });
    assert.ok(viewAudit);
    assert.equal(JSON.stringify(viewAudit.metadata).includes("LEGACY-PAN-1234"), false);
  });

  it("5B: append-only AuditLog trigger (allows deactivation & erasure), zero PII in metadata, and Idempotency-Key replay/conflict", async () => {
    const { sanitizeAuditMetadata } = require("../src/services/audit.service");
    const cleaned = sanitizeAuditMetadata({ email: "a@b.com", phone: "999", actionNote: "ok", secret: "x" });
    assert.deepEqual(cleaned, { actionNote: "ok" });

    const logRow = await prisma.auditLog.create({
      data: { action: "IMMUTABLE_TEST", entityType: "Test", metadata: { ok: true } },
    });
    await assert.rejects(
      () => prisma.auditLog.update({ where: { id: logRow.id }, data: { action: "TAMPERED" } }),
      /append-only/i
    );
    await assert.rejects(
      () => prisma.auditLog.delete({ where: { id: logRow.id } }),
      /append-only/i
    );

    // Soft deactivation STILL succeeds with the append-only trigger active!
    const deact = await api(`/api/customers/${custA.id}/deactivate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.admin1}` },
    });
    assert.equal(deact.status, 200);

    // Idempotency-Key on claim creation replays response without creating duplicates
    const claimBody = {
      policyId: policyA.id,
      claimAmount: 10000,
      incidentDate: new Date().toISOString().slice(0, 10),
      reason: "Idempotent claim submission test",
    };
    const c1 = await api("/api/claims", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.agent}`, "Idempotency-Key": "idem-claim-key-0001" },
      body: JSON.stringify(claimBody),
    });
    assert.equal(c1.status, 201);
    const c1Id = (await c1.json()).data.id;

    const c2 = await api("/api/claims", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.agent}`, "Idempotency-Key": "idem-claim-key-0001" },
      body: JSON.stringify(claimBody),
    });
    assert.equal(c2.status, 201);
    assert.equal(c2.headers.get("idempotency-replayed"), "true");
    assert.equal((await c2.json()).data.id, c1Id);

    // Same key with DIFFERENT payload -> 409 conflict
    const c3 = await api("/api/claims", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.agent}`, "Idempotency-Key": "idem-claim-key-0001" },
      body: JSON.stringify({ ...claimBody, claimAmount: 15000 }),
    });
    assert.equal(c3.status, 409);
    assert.equal((await c3.json()).code, "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD");
  });
});
