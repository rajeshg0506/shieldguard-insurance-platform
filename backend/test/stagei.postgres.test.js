const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const bcrypt = require("bcrypt");
const { issueSessionToken } = require("./helpers/testSession");

const TEST_DB_URL = process.env.TEST_DATABASE_URL || "";
const shouldRun = /_test(\?|$)/i.test(TEST_DB_URL);

describe(
  "Stage H checks (2–4) & Stage I (I1 rate-limit buckets, I2 no ERR_ERL_DOUBLE_COUNT, I3 erasure 7-day retention)",
  { skip: !shouldRun },
  () => {
    let app;
    let prisma;
    let server;
    let baseUrl;
    let tmpUploadDir;
    let custUser;
    let cust;
    let co1;
    let fin1;
    let fin2;
    let admin;
    let custTok;
    let co1Tok;
    let fin1Tok;
    let fin2Tok;
    let adminTok;

    async function api(urlPath, { method = "GET", token, body, ip, targetBase = baseUrl } = {}) {
      const headers = { "Content-Type": "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (ip) headers["X-Forwarded-For"] = ip;
      const res = await fetch(`${targetBase}${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const json = await res.json().catch(() => ({}));
      return { status: res.status, json };
    }

    before(async () => {
      tmpUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "sg-stagei-"));
      process.env.DATABASE_URL = TEST_DB_URL;
      process.env.NODE_ENV = "test";
      process.env.TRUST_PROXY = "1";
      process.env.JWT_SECRET = crypto.randomBytes(48).toString("hex");
      process.env.KYC_HMAC_KEY = crypto.randomBytes(32).toString("hex");
      process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
      process.env.PRIVATE_UPLOAD_DIR = tmpUploadDir;
      process.env.BCRYPT_SALT_ROUNDS = "4";

      require("../src/config/env").resetEnvCache();
      prisma = require("../src/config/prisma");
      app = require("../src/app").createApp();

      const pwHash = await bcrypt.hash("StageIStrong#2026!", 4);
      custUser = await prisma.user.create({
        data: { name: "SI Cust", email: "si-cust@test.local", password: pwHash, role: "CUSTOMER", isActive: true },
      });
      cust = await prisma.customer.create({
        data: { userId: custUser.id, phone: "9800012345", dob: new Date("1990-01-01"), address: "1 Stage I Blvd" },
      });
      co1 = await prisma.user.create({
        data: { name: "SI CO", email: "si-co@test.local", password: pwHash, role: "CLAIMS_OFFICER", totpEnabled: true },
      });
      fin1 = await prisma.user.create({
        data: { name: "SI Fin1", email: "si-fin1@test.local", password: pwHash, role: "FINANCE", totpEnabled: true },
      });
      fin2 = await prisma.user.create({
        data: { name: "SI Fin2", email: "si-fin2@test.local", password: pwHash, role: "FINANCE", totpEnabled: true },
      });
      admin = await prisma.user.create({
        data: { name: "SI Admin", email: "si-admin@test.local", password: pwHash, role: "ADMIN", totpEnabled: true },
      });

      custTok = await issueSessionToken(prisma, custUser);
      co1Tok = await issueSessionToken(prisma, co1, { mfa: true });
      fin1Tok = await issueSessionToken(prisma, fin1, { mfa: true });
      fin2Tok = await issueSessionToken(prisma, fin2, { mfa: true });
      adminTok = await issueSessionToken(prisma, admin, { mfa: true });

      server = app.listen(0, "127.0.0.1");
      await new Promise((r) => server.once("listening", r));
      baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
      if (server) await new Promise((r) => server.close(r));
      if (prisma) await prisma.$disconnect();
      if (tmpUploadDir && fs.existsSync(tmpUploadDir)) {
        fs.rmSync(tmpUploadDir, { recursive: true, force: true });
      }
    });

    it("H Check #2: claim for incident inside covered window CAN still be intimated & settled after CANCELLED, while post-cancel incident is blocked", async () => {
      const start = new Date(Date.now() - 60 * 86400_000);
      const cancelledAt = new Date(Date.now() - 10 * 86400_000);
      const end = new Date(Date.now() + 300 * 86400_000);
      const pol = await prisma.policy.create({
        data: {
          customerId: cust.id,
          policyNumber: "POL-SI-CNX-CLM",
          policyType: "Health",
          premiumAmount: "15000.00",
          coverageAmount: "300000.00",
          billingCycle: "ANNUAL",
          startDate: start,
          endDate: end,
          issuedAt: start,
          cancelledAt,
          status: "CANCELLED",
        },
      });

      // Incident AFTER cancellation date must be rejected
      const afterInc = new Date(Date.now() - 3 * 86400_000).toISOString().slice(0, 10);
      const blocked = await api("/api/claims", {
        method: "POST",
        token: custTok,
        body: { policyId: pol.id, claimAmount: 20000, incidentDate: afterInc, reason: "Post-cancel event" },
      });
      assert.equal(blocked.status, 400);

      // Incident INSIDE covered period (before cancelledAt) MUST be allowed and settleable
      const insideInc = new Date(Date.now() - 25 * 86400_000).toISOString().slice(0, 10);
      const allowed = await api("/api/claims", {
        method: "POST",
        token: custTok,
        body: { policyId: pol.id, claimAmount: 20000, incidentDate: insideInc, reason: "Covered pre-cancel event" },
      });
      assert.equal(allowed.status, 201, `Expected 201 for covered incident on cancelled policy, got ${allowed.status}: ${JSON.stringify(allowed.json)}`);

      const claimId = allowed.json.data.id;
      const rev = await api(`/api/claims/${claimId}/review`, {
        method: "PATCH",
        token: co1Tok,
        body: { status: "APPROVED", approvedAmount: 18000, reviewNotes: "Verified pre-cancellation bills" },
      });
      assert.equal(rev.status, 200);
      const pay = await api(`/api/claims/${claimId}/payout`, {
        method: "POST",
        token: fin1Tok,
        body: { payoutRef: "UTR-SI-PRECNX-1", notes: "Settled covered pre-cancel claim" },
      });
      assert.equal(pay.status, 200);
    });

    it("H Check #3: VOID schedule rows are ignored by syncPremiumSchedules, reminders, reconciliation & dashboards", async () => {
      const { syncPremiumSchedules, sendPremiumReminders } = require("../src/services/schedule.service");
      const { runDailyReconciliation } = require("../src/services/reconciliation.service");
      const past = new Date(Date.now() - 60 * 86400_000);
      const pol = await prisma.policy.create({
        data: {
          customerId: cust.id,
          policyNumber: "POL-SI-VOID",
          policyType: "Auto",
          premiumAmount: "10000.00",
          coverageAmount: "200000.00",
          billingCycle: "ANNUAL",
          startDate: past,
          endDate: new Date(Date.now() + 300 * 86400_000),
          status: "CANCELLED",
        },
      });
      const voidRow = await prisma.premiumSchedule.create({
        data: {
          policyId: pol.id,
          installmentNo: 1,
          billingPeriod: "2026-VOID",
          dueDate: past,
          graceUntil: new Date(Date.now() - 30 * 86400_000),
          amount: "10000.00",
          status: "VOID",
        },
      });

      await syncPremiumSchedules(new Date());
      await sendPremiumReminders(new Date());
      const recon = await runDailyReconciliation(null, new Date());

      const freshVoid = await prisma.premiumSchedule.findUnique({ where: { id: voidRow.id } });
      assert.equal(freshVoid.status, "VOID", "VOID schedule must never move to DUE/GRACE/LAPSED");
      assert.equal(freshVoid.reminderSentAt, null, "VOID schedule must never receive reminders");
      assert.equal(
        (recon.mismatches || []).some((m) => m.entityType === "PremiumSchedule" && m.entityId === voidRow.id),
        false,
        "VOID schedule must never be flagged as missing mismatch"
      );
      const custDash = await api("/api/dashboard/customer", { token: custTok });
      assert.equal(custDash.status, 200);
      const finDash = await api("/api/dashboard/finance", { token: fin1Tok });
      assert.equal(finDash.status, 200);
      assert.equal(finDash.json.data.collectionsTotal, 0, "VOID schedule must never count as revenue");
    });

    it("H Check #4: CAPTURED_NOT_SETTLED stays visible on Finance dashboard in OPEN & PENDING_APPROVAL states with maker-checker refund", async () => {
      const run = await prisma.reconciliationRun.create({
        data: { runDate: new Date(), checkedCount: 1, mismatchCount: 1, status: "MISMATCHES_FOUND" },
      });
      const mm = await prisma.reconciliationMismatch.create({
        data: {
          runId: run.id,
          entityType: "PaymentAttempt",
          entityId: 999,
          reason: "CAPTURED_NOT_SETTLED",
          expectedAmount: "12000.00",
          actualAmount: "12000.00",
          status: "OPEN",
          metadata: { reasonCode: "POLICY_CANCELLED", orderId: "order_si_cnx" },
        },
      });

      const d1 = await api("/api/dashboard/finance", { token: fin1Tok });
      const openItem = (d1.json.data.reconciliationMismatches || []).find((m) => m.mismatchId === mm.id);
      assert.ok(openItem, "OPEN CAPTURED_NOT_SETTLED mismatch must include mismatchId on Finance dashboard");

      const prop = await api(`/api/reconciliation/mismatches/${mm.id}/propose-resolution`, {
        method: "POST",
        token: fin1Tok,
        body: { action: "REFUND", note: "Refund captured money for cancelled policy" },
      });
      assert.equal(prop.status, 200);

      // Must remain visible on Finance dashboard while PENDING_APPROVAL so second Finance user can approve!
      const d2 = await api("/api/dashboard/finance", { token: fin2Tok });
      const pendItem = (d2.json.data.reconciliationMismatches || []).find((m) => m.mismatchId === mm.id);
      assert.ok(pendItem && pendItem.status === "PENDING_APPROVAL", "PENDING_APPROVAL mismatch must stay visible on Finance dashboard");

      // Self-approval blocked
      const selfApp = await api(`/api/reconciliation/mismatches/${mm.id}/approve-resolution`, {
        method: "POST",
        token: fin1Tok,
        body: { decision: "APPROVE", note: "Self try" },
      });
      assert.equal(selfApp.status, 403);

      // Second Finance user approves refund
      const okApp = await api(`/api/reconciliation/mismatches/${mm.id}/approve-resolution`, {
        method: "POST",
        token: fin2Tok,
        body: { decision: "APPROVE", note: "Confirmed gateway refund" },
      });
      assert.equal(okApp.status, 200);
      assert.equal((await prisma.reconciliationMismatch.findUnique({ where: { id: mm.id } })).status, "RESOLVED");
    });

    it("I1 & I2: login limits by IP+email so shared office IP does NOT block another user, and public routes emit zero ERR_ERL_DOUBLE_COUNT", async () => {
      const prevFlag = process.env.ENABLE_PG_RATE_LIMIT_TEST;
      process.env.ENABLE_PG_RATE_LIMIT_TEST = "true";
      const origErr = console.error;
      const errLogs = [];
      console.error = (...args) => errLogs.push(args.map(String).join(" "));

      try {
        const limApp = require("../src/app").createApp();
        const limSrv = limApp.listen(0, "127.0.0.1");
        await new Promise((r) => limSrv.once("listening", r));
        const limUrl = `http://127.0.0.1:${limSrv.address().port}`;
        try {
          // Hit public plans + public quote -> must NOT trigger ERR_ERL_DOUBLE_COUNT
          await api("/api/public/plans", { targetBase: limUrl, ip: "198.51.100.10" });
          await api("/api/public/quote", {
            method: "POST",
            targetBase: limUrl,
            ip: "198.51.100.10",
            body: { planId: 1, coverageAmount: 500000, age: 30, billingCycle: "ANNUAL", durationMonths: 12 },
          });
          assert.equal(
            errLogs.some((l) => l.includes("ERR_ERL_DOUBLE_COUNT")),
            false,
            `Found ERR_ERL_DOUBLE_COUNT warning:\n${errLogs.join("\n")}`
          );

          // Shared office IP: exhaust user A's login pair bucket (10 attempts) -> user B on SAME IP still logs in!
          const sharedIp = "203.0.113.50";
          const pwHash = await bcrypt.hash("OfficePass#2026!", 4);
          const userB = await prisma.user.create({
            data: { name: "Office B", email: "office-b@test.local", password: pwHash, role: "CUSTOMER", isActive: true },
          });
          for (let i = 0; i < 11; i += 1) {
            await api("/api/auth/login", {
              method: "POST",
              targetBase: limUrl,
              ip: sharedIp,
              body: { email: "office-a@test.local", password: `WrongPass#${i}!` },
            });
          }
          const blockedA = await api("/api/auth/login", {
            method: "POST",
            targetBase: limUrl,
            ip: sharedIp,
            body: { email: "office-a@test.local", password: "WrongPass#99!" },
          });
          assert.equal(blockedA.status, 429, "User A should hit pair limit (429)");

          const allowedB = await api("/api/auth/login", {
            method: "POST",
            targetBase: limUrl,
            ip: sharedIp,
            body: { email: userB.email, password: "OfficePass#2026!" },
          });
          assert.equal(allowedB.status, 200, "User B on shared IP MUST NOT be blocked by User A");
        } finally {
          await new Promise((r) => limSrv.close(r));
        }
      } finally {
        console.error = origErr;
        if (prevFlag === undefined) delete process.env.ENABLE_PG_RATE_LIMIT_TEST;
        else process.env.ENABLE_PG_RATE_LIMIT_TEST = prevFlag;
      }
    });

    it("I3: privacy-erasure soft-deleted docs purge after 7 days (honoring legalHold) while normal soft deletes stay 90 days", async () => {
      const { purgeSoftDeletedDocuments } = require("../src/services/document.service");

      const makeDoc = async (name, { deletedDaysAgo, reason = null, legalHold = false }) => {
        const storedName = `${crypto.randomUUID()}.pdf`;
        const filePath = path.join(tmpUploadDir, storedName);
        fs.writeFileSync(filePath, "%PDF-1.4\n1 0 obj\n<<>>\nendobj\n");
        return prisma.document.create({
          data: {
            customerId: cust.id,
            uploadedById: custUser.id,
            fileName: name,
            storedName,
            filePath,
            mimeType: "application/pdf",
            fileSize: 28,
            category: "OTHER",
            deletedAt: new Date(Date.now() - deletedDaysAgo * 86400_000),
            deletedById: admin.id,
            deletedReason: reason,
            legalHold,
          },
        });
      };

      const dErasureOld = await makeDoc("erasure-10d.pdf", { deletedDaysAgo: 10, reason: "PRIVACY_ERASURE" });
      const dErasureHeld = await makeDoc("erasure-held-10d.pdf", { deletedDaysAgo: 10, reason: "PRIVACY_ERASURE", legalHold: true });
      const dNormal10d = await makeDoc("normal-10d.pdf", { deletedDaysAgo: 10, reason: "USER_DELETE" });

      await purgeSoftDeletedDocuments(new Date());

      const r1 = await prisma.document.findUnique({ where: { id: dErasureOld.id } });
      const r2 = await prisma.document.findUnique({ where: { id: dErasureHeld.id } });
      const r3 = await prisma.document.findUnique({ where: { id: dNormal10d.id } });

      assert.ok(r1.purgedAt, "Erasure doc past 7d MUST be purged");
      assert.equal(r2.purgedAt, null, "Legal-held erasure doc MUST NOT be purged");
      assert.equal(r3.purgedAt, null, "Normal soft-deleted doc (10d < 90d) MUST NOT be purged yet");
      void adminTok;
    });

    it("Stage I Check #1: forged token claiming another user's id counts against sender IP bucket, NOT victim user bucket", async () => {
      const jwt = require("jsonwebtoken");
      const prevFlag = process.env.ENABLE_PG_RATE_LIMIT_TEST;
      process.env.ENABLE_PG_RATE_LIMIT_TEST = "true";
      try {
        const limApp = require("../src/app").createApp();
        const limSrv = limApp.listen(0, "127.0.0.1");
        await new Promise((r) => limSrv.once("listening", r));
        const limUrl = `http://127.0.0.1:${limSrv.address().port}`;
        try {
          const attackerIp = "203.0.113.222";
          const victimKey = `api:user:${custUser.id}`;
          const ipKey = `api:ip:${attackerIp}`;

          await prisma.rateLimitBucket.deleteMany({ where: { key: { in: [victimKey, ipKey] } } });

          const forgedToken = jwt.sign(
            { sub: String(custUser.id), role: "CUSTOMER", typ: "access", sid: crypto.randomUUID(), passwordVersion: 1 },
            "completely-wrong-attacker-secret-not-server-key!",
            { algorithm: "HS256", expiresIn: "15m" }
          );

          for (let i = 0; i < 3; i += 1) {
            const res = await fetch(`${limUrl}/api/policies`, {
              headers: { Authorization: `Bearer ${forgedToken}`, "X-Forwarded-For": attackerIp },
            });
            assert.equal(res.status, 401);
          }

          const victimBucket = await prisma.rateLimitBucket.findUnique({ where: { key: victimKey } });
          const ipBucket = await prisma.rateLimitBucket.findUnique({ where: { key: ipKey } });
          assert.equal(victimBucket, null, "Forged token MUST NOT increment victim's user rate-limit bucket");
          assert.ok(ipBucket && ipBucket.count === 3, `Expected attacker IP bucket count=3, got ${ipBucket?.count}`);

          // Victim's legitimate request from a clean IP still succeeds (200) and uses victim's own bucket.
          const victimOk = await api("/api/policies", {
            targetBase: limUrl,
            token: custTok,
            ip: "198.51.100.88",
          });
          assert.equal(victimOk.status, 200);
          const victimAfter = await prisma.rateLimitBucket.findUnique({ where: { key: victimKey } });
          assert.ok(victimAfter && victimAfter.count === 1);
        } finally {
          await new Promise((r) => limSrv.close(r));
        }
      } finally {
        if (prevFlag === undefined) delete process.env.ENABLE_PG_RATE_LIMIT_TEST;
        else process.env.ENABLE_PG_RATE_LIMIT_TEST = prevFlag;
      }
    });

    it("Stage I Check #2: claim approved, paid & closed after cancellation cannot reactivate CANCELLED policy, and post-incident cancellation cannot refuse claim", async () => {
      const start = new Date(Date.now() - 45 * 86400_000);
      const incidentDate = new Date(Date.now() - 30 * 86400_000);
      const cancelledAt = new Date(Date.now() - 5 * 86400_000);
      const end = new Date(Date.now() + 320 * 86400_000);

      const pol = await prisma.policy.create({
        data: {
          customerId: cust.id,
          policyNumber: "POL-SI-NO-REACT",
          policyType: "Auto",
          premiumAmount: "10000.00",
          coverageAmount: "400000.00",
          billingCycle: "ANNUAL",
          startDate: start,
          endDate: end,
          issuedAt: start,
          cancelledAt,
          status: "CANCELLED",
        },
      });

      const created = await api("/api/claims", {
        method: "POST",
        token: custTok,
        body: {
          policyId: pol.id,
          claimAmount: 25000,
          incidentDate: incidentDate.toISOString().slice(0, 10),
          reason: "Incident occurred 25 days prior to cancellation",
        },
      });
      assert.equal(created.status, 201, `Post-incident cancellation must NOT refuse claim: ${JSON.stringify(created.json)}`);
      const claimId = created.json.data.id;

      const approved = await api(`/api/claims/${claimId}/review`, {
        method: "PATCH",
        token: co1Tok,
        body: { status: "APPROVED", approvedAmount: 22000, reviewNotes: "Covered before cancellation" },
      });
      assert.equal(approved.status, 200);
      assert.equal((await prisma.policy.findUnique({ where: { id: pol.id } })).status, "CANCELLED");

      const paid = await api(`/api/claims/${claimId}/payout`, {
        method: "POST",
        token: fin1Tok,
        body: { payoutRef: "UTR-SI-NOREACT-1", notes: "Paid post-cancellation covered claim" },
      });
      assert.equal(paid.status, 200);

      const closed = await api(`/api/claims/${claimId}/close`, {
        method: "POST",
        token: co1Tok,
        body: { note: "Closed after payout" },
      });
      assert.equal(closed.status, 200);

      const finalPol = await prisma.policy.findUnique({ where: { id: pol.id } });
      assert.equal(finalPol.status, "CANCELLED", "Claim approval/payout/close MUST NOT reactivate a CANCELLED policy");
      assert.equal(finalPol.cancelledAt.getTime(), cancelledAt.getTime(), "cancelledAt timestamp must remain unchanged");
    });
  }
);
