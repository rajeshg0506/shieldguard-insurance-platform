const { issueSessionToken } = require("./helpers/testSession");
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

describe("Phase 6A + Pre-6 fixes real-PostgreSQL verification", { skip: !TEST_DB_URL }, () => {
  let prisma;
  let disconnectPrisma;
  let server;
  let baseUrl;
  let envMod;
  let issueAccessToken;
  let custUser;
  let cust;
  let policy;
  let custToken;
  let tmpUploadDir;
  let tmpBackupDir;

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
    tmpUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "sg-6a-up-"));
    tmpBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), "sg-6a-bk-"));
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = TEST_DB_URL;
    process.env.JWT_SECRET = "phase6a-pg-test-secret-at-least-32-chars!";
    process.env.KYC_HMAC_KEY = "phase6a-hmac-test-key-at-least-32-chars!";
    process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    process.env.PRIVATE_UPLOAD_DIR = tmpUploadDir;
    process.env.BCRYPT_SALT_ROUNDS = "4";

    envMod = require("../src/config/env");
    envMod.resetEnvCache();
    prisma = require("../src/config/prisma");
    disconnectPrisma = prisma.disconnectPrisma;
    ({ issueAccessToken } = require("../src/utils/session"));
    const bcrypt = require("bcrypt");
    const { createApp } = require("../src/app");

    const passHash = await bcrypt.hash("StrongCust6APass#99!", 4);
    custUser = await prisma.user.create({
      data: { name: "P6A Customer", email: "p6a-cust@test.local", password: passHash, role: "CUSTOMER", isActive: true, passwordVersion: 1 },
    });
    custToken = await issueSessionToken(prisma, custUser);
    cust = await prisma.customer.create({
      data: { userId: custUser.id, phone: "9500000001", dob: new Date("1990-01-01"), address: "10 MG Rd" },
    });

    const now = new Date();
    policy = await prisma.policy.create({
      data: {
        customerId: cust.id,
        policyNumber: `POL-6A-${Date.now()}`,
        policyType: "Health",
        premiumAmount: "12000.00",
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
    fs.rmSync(tmpBackupDir, { recursive: true, force: true });
  });

  it("handles two simultaneous requests with the same Idempotency-Key atomically (creates exactly 1 record)", async () => {
    const body = {
      policyId: policy.id,
      claimAmount: 12000,
      incidentDate: new Date().toISOString().slice(0, 10),
      reason: "Concurrent idempotency test claim",
    };
    const [r1, r2] = await Promise.all([
      api("/api/claims", {
        method: "POST",
        headers: { Authorization: `Bearer ${custToken}`, "Idempotency-Key": "race-key-claim-0001" },
        body: JSON.stringify(body),
      }),
      api("/api/claims", {
        method: "POST",
        headers: { Authorization: `Bearer ${custToken}`, "Idempotency-Key": "race-key-claim-0001" },
        body: JSON.stringify(body),
      }),
    ]);

    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);
    const b1 = (await r1.json()).data;
    const b2 = (await r2.json()).data;
    assert.equal(b1.id, b2.id);

    const claimsCount = await prisma.claim.count({ where: { policyId: policy.id } });
    assert.equal(claimsCount, 1);

    const replayedFlags = [r1.headers.get("idempotency-replayed"), r2.headers.get("idempotency-replayed")];
    assert.ok(replayedFlags.includes("true"));
  });

  it("sends Content-Disposition: attachment and X-Content-Type-Options: nosniff on document, PDF, and CSV downloads", async () => {
    // 1. Document upload + download
    const form = new FormData();
    form.append("file", new Blob(["%PDF-1.4\n1 0 obj\n<<>>\nendobj\n"], { type: "application/pdf" }), "dl-check.pdf");
    form.append("customerId", String(cust.id));
    form.append("category", "CLAIM");
    const up = await api("/api/documents", {
      method: "POST",
      headers: { Authorization: `Bearer ${custToken}` },
      body: form,
    });
    assert.equal(up.status, 201);
    const docId = (await up.json()).data.id;

    const dl = await fetch(`${baseUrl}/api/documents/${docId}/download`, {
      headers: { Authorization: `Bearer ${custToken}` },
    });
    assert.equal(dl.status, 200);
    assert.match(dl.headers.get("content-disposition") || "", /^attachment;/);
    assert.equal(dl.headers.get("x-content-type-options"), "nosniff");

    // 2. Policy CIS PDF download
    const cisPdf = await fetch(`${baseUrl}/api/policies/${policy.id}/cis/pdf`, {
      headers: { Authorization: `Bearer ${custToken}` },
    });
    assert.equal(cisPdf.status, 200);
    assert.match(cisPdf.headers.get("content-disposition") || "", /^attachment;/);
    assert.equal(cisPdf.headers.get("x-content-type-options"), "nosniff");

    // 3. CSV export download (create agent token for export permission)
    const agUser = await prisma.user.create({
      data: { name: "P6A Agent", email: "p6a-ag@test.local", password: "x".repeat(60), role: "AGENT", isActive: true, passwordVersion: 1 },
    });
    const agTok = await issueSessionToken(prisma, agUser);
    const csv = await fetch(`${baseUrl}/api/policies/export`, {
      headers: { Authorization: `Bearer ${agTok}` },
    });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get("content-disposition") || "", /^attachment;/);
    assert.equal(csv.headers.get("x-content-type-options"), "nosniff");
  });

  it("uses PostgreSQL advisory locking so two instances never run the same job simultaneously", async () => {
    const { runWithAdvisoryLock } = require("../src/jobs/runner");

    let releaseFirst;
    const firstStarted = new Promise((res) => { releaseFirst = res; });
    let finishFirst;
    const holdFirst = new Promise((res) => { finishFirst = res; });

    const job1 = runWithAdvisoryLock("sg:test-lock-job", async () => {
      releaseFirst();
      await holdFirst;
      return "done";
    }, TEST_DB_URL);

    await firstStarted;
    const job2 = await runWithAdvisoryLock("sg:test-lock-job", async () => "should-not-run", TEST_DB_URL);
    assert.equal(job2.ran, false);
    assert.equal(job2.reason, "LOCK_HELD");

    finishFirst();
    const out1 = await job1;
    assert.equal(out1.ran, true);
    assert.equal(out1.result, "done");
  });

  it("creates AES-256-GCM encrypted backup of DB + private uploads and verifies restore into empty temp DB", async () => {
    const { createEncryptedBackup } = require("../scripts/backup-encrypted");
    const { runRestoreTest } = require("../scripts/restore-test");
    const backupKey = crypto.randomBytes(32);

    const { manifestPath, manifest } = createEncryptedBackup({
      databaseUrl: TEST_DB_URL,
      uploadDir: tmpUploadDir,
      outDir: tmpBackupDir,
      retentionDays: 14,
      backupKey,
    });
    assert.ok(fs.existsSync(manifestPath));
    assert.ok(manifest.uploadsCount >= 1);

    const restoreOut = runRestoreTest({
      manifestPath,
      adminDatabaseUrl: TEST_DB_URL,
      backupKey,
    });
    assert.equal(restoreOut.ok, true);
    assert.ok(restoreOut.restoredUsers >= 1);
    assert.ok(restoreOut.restoredTables >= 20);
    assert.equal(restoreOut.restoredUploads, manifest.uploadsCount);
  });

  it("validates production DATA_ENCRYPTION_KEY requirement, mail templates, and safe disabled mode", async () => {
    const { renderTemplate, sendMail } = require("../src/utils/mailer");
    const rendered = renderTemplate("password-reset", { expiresAt: "2026-12-28T12:00:00Z", token: "tok_test_abc" });
    assert.match(rendered.text, /DEMO/i);
    assert.match(rendered.html, /tok_test_abc/);

    const mailOut = await sendMail({ to: "user@test.local", subject: "Hi", template: "account-locked", metadata: { unlockAt: "later" } });
    assert.equal(mailOut.delivered, false);

    // Production mode refuses missing DATA_ENCRYPTION_KEY
    const prevNodeEnv = process.env.NODE_ENV;
    const prevRounds = process.env.BCRYPT_SALT_ROUNDS;
    const prevDataKey = process.env.DATA_ENCRYPTION_KEY;
    const prevKeys = process.env.DATA_ENCRYPTION_KEYS;
    try {
      process.env.NODE_ENV = "production";
      process.env.BCRYPT_SALT_ROUNDS = "12";
      process.env.DATA_ENCRYPTION_KEY = "";
      process.env.DATA_ENCRYPTION_KEYS = "";
      envMod.resetEnvCache();
      assert.throws(() => envMod.getEnv(), /DATA_ENCRYPTION_KEY/);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.BCRYPT_SALT_ROUNDS = prevRounds;
      process.env.DATA_ENCRYPTION_KEY = prevDataKey;
      process.env.DATA_ENCRYPTION_KEYS = prevKeys;
      envMod.resetEnvCache();
    }
  });
});
