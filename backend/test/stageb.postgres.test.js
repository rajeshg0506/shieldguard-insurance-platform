const { issueSessionToken } = require("./helpers/testSession");
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

describe("Stage B: Payment correctness, webhook recovery, refund accumulation, commissions & cleanup scripts", { skip: !TEST_DB_URL }, () => {
  let prisma;
  let disconnectPrisma;
  let server;
  let baseUrl;
  let webhookSecret;
  let custUser;
  let cust;
  let agentUser;
  let uw1;
  let fin1;
  let fin2;
  let custTok;
  let uw1Tok;
  let fin1Tok;
  let fin2Tok;
  let healthPlan;
  let orderCounter = 1;

  function signWebhook(bodyStr) {
    return crypto.createHmac("sha256", webhookSecret).update(Buffer.from(bodyStr, "utf8")).digest("hex");
  }

  async function sendWebhook(payload, eventId) {
    const body = JSON.stringify(payload);
    const res = await fetch(`${baseUrl}/api/webhooks/razorpay`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Razorpay-Signature": signWebhook(body),
        "X-Razorpay-Event-Id": eventId,
      },
      body,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  }

  async function apiJson(pathname, { method = "GET", token, body } = {}) {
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
  }

  async function createPendingPolicyWithSchedule(suffix, amount = "10000.00") {
    const start = new Date();
    const end = new Date(start.getTime() + 365 * 86400_000);
    const period = `${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, "0")}`;
    const policy = await prisma.policy.create({
      data: {
        customerId: cust.id,
        planId: healthPlan.id,
        policyNumber: `POL-SB-${suffix}-${Date.now()}`,
        policyType: "Health",
        premiumAmount: amount,
        netPremium: amount,
        gstRateBps: 0,
        gstAmount: "0.00",
        coverageAmount: "500000.00",
        deductible: "5000.00",
        billingCycle: "ANNUAL",
        startDate: start,
        endDate: end,
        issuedAt: start,
        status: "PENDING_PAYMENT",
      },
    });
    const schedule = await prisma.premiumSchedule.create({
      data: {
        policyId: policy.id,
        installmentNo: 1,
        billingPeriod: period,
        dueDate: start,
        graceUntil: new Date(start.getTime() + 30 * 86400_000),
        amount,
        gstAmount: "0.00",
        status: "DUE",
      },
    });
    return { policy, schedule, period };
  }

  before(async () => {
    webhookSecret = "sb_whsec_" + crypto.randomBytes(16).toString("hex");
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = TEST_DB_URL;
    process.env.JWT_SECRET = "stageb-pg-test-secret-at-least-32-chars!";
    process.env.KYC_HMAC_KEY = "stageb-hmac-test-key-at-least-32-chars!";
    process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    process.env.BCRYPT_SALT_ROUNDS = "4";
    process.env.RAZORPAY_KEY_ID = "rzp_test_stageb_123";
    process.env.RAZORPAY_KEY_SECRET = "sb_rzp_secret_" + crypto.randomBytes(12).toString("hex");
    process.env.RAZORPAY_WEBHOOK_SECRET = webhookSecret;

    const envMod = require("../src/config/env");
    envMod.resetEnvCache();
    prisma = require("../src/config/prisma");
    disconnectPrisma = prisma.disconnectPrisma;
    const bcrypt = require("bcrypt");
    const { issueAccessToken } = require("../src/utils/session");
    const razorpayService = require("../src/services/razorpay.service");
    razorpayService.setOrderTransportForTesting(async (payload) => ({
      id: `order_sb_${orderCounter++}`,
      amount: payload.amount,
      currency: payload.currency,
      status: "created",
    }));

    const hash = await bcrypt.hash("StrongSBPass#99!", 4);
    agentUser = await prisma.user.create({
      data: { name: "SB Agent", email: "sb-agent@test.local", password: hash, role: "AGENT", isActive: true, totpEnabled: true, passwordVersion: 1 },
    });
    uw1 = await prisma.user.create({
      data: { name: "SB UW", email: "sb-uw1@test.local", password: hash, role: "UNDERWRITER", isActive: true, totpEnabled: true, passwordVersion: 1 },
    });
    fin1 = await prisma.user.create({
      data: { name: "SB Fin1", email: "sb-fin1@test.local", password: hash, role: "FINANCE", isActive: true, totpEnabled: true, passwordVersion: 1 },
    });
    fin2 = await prisma.user.create({
      data: { name: "SB Fin2", email: "sb-fin2@test.local", password: hash, role: "FINANCE", isActive: true, totpEnabled: true, passwordVersion: 1 },
    });
    custUser = await prisma.user.create({
      data: { name: "SB Cust", email: "sb-cust@test.local", password: hash, role: "CUSTOMER", isActive: true, passwordVersion: 1 },
    });
    cust = await prisma.customer.create({
      data: { userId: custUser.id, agentId: agentUser.id, phone: "9811100001", dob: new Date("1991-01-01"), address: "10 Test St" },
    });
    healthPlan = await prisma.policyPlan.create({
      data: {
        code: `SB-HLTH-${Date.now()}`,
        name: "Stage B Health",
        policyType: "Health",
        description: "Health plan",
        baseAnnualRate: "10000.00",
        minCoverage: "300000.00",
        maxCoverage: "1000000.00",
        defaultDeductible: "5000.00",
        durationMonths: 12,
        features: ["Test"],
        isActive: true,
      },
    });

    custTok = await issueSessionToken(prisma, custUser);
    uw1Tok = await issueSessionToken(prisma, uw1, { mfa: true });
    fin1Tok = await issueSessionToken(prisma, fin1, { mfa: true });
    fin2Tok = await issueSessionToken(prisma, fin2, { mfa: true });

    const { createApp } = require("../src/app");
    const app = createApp();
    await new Promise((r) => { server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; r(); }); });
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    if (disconnectPrisma) await disconnectPrisma();
  });

  it("B1: blocks legacy POST /api/payments without scheduleId and settlement reuses existing PENDING row without P2002", async () => {
    const { policy, schedule, period } = await createPendingPolicyWithSchedule("B1");

    // Activate temporarily to test legacy route rejection if ACTIVE
    await prisma.policy.update({ where: { id: policy.id }, data: { status: "ACTIVE" } });
    const legacyRes = await apiJson("/api/payments", {
      method: "POST",
      token: custTok,
      body: { policyId: policy.id, billingPeriod: period, paymentMethod: "BANK_TRANSFER" },
    });
    assert.equal(legacyRes.status, 400, `Legacy POST /api/payments without scheduleId must be blocked, got ${legacyRes.status}`);

    // Simulate pre-existing legacy PENDING row matching schedule's (policyId, billingPeriod)
    await prisma.policy.update({ where: { id: policy.id }, data: { status: "PENDING_PAYMENT" } });
    const existingLegacy = await prisma.premiumPayment.findFirst({ where: { policyId: policy.id, billingPeriod: period } })
      || await prisma.premiumPayment.create({
        data: {
          policyId: policy.id,
          scheduleId: null,
          receiptNumber: `RCP-LEG-${Date.now()}`,
          billingPeriod: period,
          amount: "10000.00",
          dueDate: new Date(),
          paymentDate: new Date(),
          paymentStatus: "PENDING",
          paymentMethod: "BANK_TRANSFER",
        },
      });

    const ord = await apiJson("/api/payments/razorpay/order", {
      method: "POST",
      token: custTok,
      body: { scheduleId: schedule.id },
    });
    assert.equal(ord.status, 201);

    const wh = await sendWebhook({
      event: "payment.captured",
      payload: {
        payment: {
          entity: { id: "pay_sb_b1", order_id: ord.json.data.razorpayOrderId, amount: 1000000, currency: "INR" },
        },
      },
    }, "evt_sb_b1_001");
    assert.equal(wh.status, 200, `Settlement must reuse PENDING row instead of failing P2002: ${JSON.stringify(wh)}`);

    const updated = await prisma.premiumPayment.findUnique({ where: { id: existingLegacy.id } });
    assert.equal(updated.paymentStatus, "PAID");
    assert.equal(updated.scheduleId, schedule.id);
    const totalRows = await prisma.premiumPayment.count({ where: { policyId: policy.id, billingPeriod: period } });
    assert.equal(totalRows, 1);
  });

  it("B2a: settles late payment.captured webhook on EXPIRED local attempt when amount/currency match & schedule unpaid", async () => {
    const { policy, schedule } = await createPendingPolicyWithSchedule("B2A");
    const att = await prisma.paymentAttempt.create({
      data: {
        attemptNumber: `ATT-SB-B2A-${Date.now()}`,
        policyId: policy.id,
        scheduleId: schedule.id,
        openScheduleId: null,
        status: "EXPIRED",
        amount: "10000.00",
        currency: "INR",
        razorpayOrderId: "order_sb_late_cap",
        receiptRef: "RCP-SB-B2A",
        expiresAt: new Date(Date.now() - 3600_000),
      },
    });

    const wh = await sendWebhook({
      event: "payment.captured",
      payload: {
        payment: {
          entity: { id: "pay_sb_late_1", order_id: att.razorpayOrderId, amount: 1000000, currency: "INR" },
        },
      },
    }, "evt_sb_b2a_001");
    assert.equal(wh.status, 200, `Late capture must settle when eligible: ${JSON.stringify(wh)}`);

    const polAfter = await prisma.policy.findUnique({ where: { id: policy.id } });
    assert.equal(polAfter.status, "ACTIVE");
    const schAfter = await prisma.premiumSchedule.findUnique({ where: { id: schedule.id } });
    assert.equal(schAfter.status, "PAID");
  });

  it("B2b: records CAPTURED_NOT_SETTLED mismatch, notifies FINANCE, and supports maker-checker resolution", async () => {
    const { policy, schedule } = await createPendingPolicyWithSchedule("B2B");
    await prisma.policy.update({ where: { id: policy.id }, data: { status: "CANCELLED", cancelledAt: new Date(), cancellationReason: "Test" } });
    const att = await prisma.paymentAttempt.create({
      data: {
        attemptNumber: `ATT-SB-B2B-${Date.now()}`,
        policyId: policy.id,
        scheduleId: schedule.id,
        openScheduleId: null,
        status: "EXPIRED",
        amount: "10000.00",
        currency: "INR",
        razorpayOrderId: "order_sb_cancelled_cap",
        receiptRef: "RCP-SB-B2B",
        expiresAt: new Date(Date.now() - 3600_000),
      },
    });

    const wh = await sendWebhook({
      event: "payment.captured",
      payload: {
        payment: {
          entity: { id: "pay_sb_cns_1", order_id: att.razorpayOrderId, amount: 1000000, currency: "INR" },
        },
      },
    }, "evt_sb_b2b_001");
    assert.equal(wh.status, 200);

    const mm = await prisma.reconciliationMismatch.findFirst({
      where: { reason: "CAPTURED_NOT_SETTLED", entityId: att.id },
    });
    assert.ok(mm, "Expected CAPTURED_NOT_SETTLED ReconciliationMismatch");

    const finNote = await prisma.notification.findFirst({
      where: { userId: fin1.id, title: { contains: "Captured", mode: "insensitive" } },
    });
    assert.ok(finNote, "Expected FINANCE notification for CAPTURED_NOT_SETTLED");

    // Maker-checker resolution: fin1 proposes REFUND, fin1 cannot self-approve, fin2 approves
    const prop = await apiJson(`/api/reconciliation/mismatches/${mm.id}/propose-resolution`, {
      method: "POST",
      token: fin1Tok,
      body: { action: "REFUND", note: "Refund captured amount for cancelled policy" },
    });
    assert.equal(prop.status, 200, `propose-resolution failed: ${JSON.stringify(prop)}`);

    const selfApprove = await apiJson(`/api/reconciliation/mismatches/${mm.id}/approve-resolution`, {
      method: "POST",
      token: fin1Tok,
      body: { decision: "APPROVE", note: "Self approve attempt" },
    });
    assert.equal(selfApprove.status, 403);

    const peerApprove = await apiJson(`/api/reconciliation/mismatches/${mm.id}/approve-resolution`, {
      method: "POST",
      token: fin2Tok,
      body: { decision: "APPROVE", note: "Approved refund resolution" },
    });
    assert.equal(peerApprove.status, 200);
    assert.equal(peerApprove.json.data.status, "RESOLVED");
  });

  it("B2c: treats unknown order_id as RETRYABLE so webhook retry succeeds once order appears", async () => {
    const unknownOrderId = "order_sb_delayed_01";
    const payload = {
      event: "payment.captured",
      payload: {
        payment: {
          entity: { id: "pay_sb_delayed_1", order_id: unknownOrderId, amount: 1000000, currency: "INR" },
        },
      },
    };
    const first = await sendWebhook(payload, "evt_sb_b2c_retry");
    assert.equal(first.status, 503, `Unknown order_id must return retryable 503, got ${first.status}`);

    // Now the order row commits
    const { policy, schedule } = await createPendingPolicyWithSchedule("B2C");
    await prisma.paymentAttempt.create({
      data: {
        attemptNumber: `ATT-SB-B2C-${Date.now()}`,
        policyId: policy.id,
        scheduleId: schedule.id,
        openScheduleId: schedule.id,
        status: "PENDING",
        amount: "10000.00",
        currency: "INR",
        razorpayOrderId: unknownOrderId,
        receiptRef: "RCP-SB-B2C",
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });

    const retry = await sendWebhook(payload, "evt_sb_b2c_retry");
    assert.equal(retry.status, 200, `Retry with same eventId must succeed once order appears: ${JSON.stringify(retry)}`);
    assert.equal(retry.json.data?.duplicate, false);
    const polAfter = await prisma.policy.findUnique({ where: { id: policy.id } });
    assert.equal(polAfter.status, "ACTIVE");
  });

  it("B3: refund.processed accumulates by unique refundId, ignores duplicate refundId, and caps at paidAmount", async () => {
    const { policy, schedule } = await createPendingPolicyWithSchedule("B3", "10000.00");
    await prisma.paymentAttempt.create({
      data: {
        attemptNumber: `ATT-SB-B3-${Date.now()}`,
        policyId: policy.id,
        scheduleId: schedule.id,
        openScheduleId: schedule.id,
        status: "PENDING",
        amount: "10000.00",
        currency: "INR",
        razorpayOrderId: "order_sb_b3",
        receiptRef: "RCP-SB-B3",
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });
    const cap = await sendWebhook({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_sb_b3", order_id: "order_sb_b3", amount: 1000000, currency: "INR" } } },
    }, "evt_sb_b3_cap");
    assert.equal(cap.status, 200);

    // Refund #1: ₹3,000
    await sendWebhook({
      event: "refund.processed",
      payload: { refund: { entity: { id: "rfnd_sb_1", payment_id: "pay_sb_b3", amount: 300000 } } },
    }, "evt_sb_b3_r1");
    // Refund #2: ₹4,000 -> total should be ₹7,000 (NOT overwritten to ₹4,000!)
    await sendWebhook({
      event: "refund.processed",
      payload: { refund: { entity: { id: "rfnd_sb_2", payment_id: "pay_sb_b3", amount: 400000 } } },
    }, "evt_sb_b3_r2");
    // Duplicate refund ID with new eventId -> must NOT double-count!
    await sendWebhook({
      event: "refund.processed",
      payload: { refund: { entity: { id: "rfnd_sb_2", payment_id: "pay_sb_b3", amount: 400000 } } },
    }, "evt_sb_b3_r2_dup");
    // Refund #3: ₹8,000 -> capped at ₹10,000 paid total!
    await sendWebhook({
      event: "refund.processed",
      payload: { refund: { entity: { id: "rfnd_sb_3", payment_id: "pay_sb_b3", amount: 800000 } } },
    }, "evt_sb_b3_r3");

    const pay = await prisma.premiumPayment.findFirst({ where: { transactionRef: "pay_sb_b3" } });
    assert.equal(Number(pay.refundedAmount), 10000);
    // Check intermediate refund table count = 3 (duplicate ignored)
    assert.ok(prisma.paymentRefund, "Expected PaymentRefund model");
    const refRows = await prisma.paymentRefund.findMany({ where: { paymentId: pay.id }, orderBy: { id: "asc" } });
    assert.equal(refRows.length, 3);
    assert.equal(Number(refRows[0].amount), 3000);
    assert.equal(Number(refRows[1].amount), 4000);
    assert.equal(Number(refRows[2].amount), 3000); // capped remaining!
  });

  it("B4: reverses agent commission on full refund / free-look cancellation & blocks UW cancel bypass inside free-look window", async () => {
    const { policy, schedule } = await createPendingPolicyWithSchedule("B4", "12000.00");
    await prisma.paymentAttempt.create({
      data: {
        attemptNumber: `ATT-SB-B4-${Date.now()}`,
        policyId: policy.id,
        scheduleId: schedule.id,
        openScheduleId: schedule.id,
        status: "PENDING",
        amount: "12000.00",
        currency: "INR",
        razorpayOrderId: "order_sb_b4",
        receiptRef: "RCP-SB-B4",
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });
    await sendWebhook({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_sb_b4", order_id: "order_sb_b4", amount: 1200000, currency: "INR" } } },
    }, "evt_sb_b4_cap");

    const commBefore = await prisma.commission.findFirst({ where: { policyId: policy.id } });
    assert.ok(commBefore && commBefore.status === "EARNED");

    // UW must NOT cancel an ACTIVE Health policy inside free-look window via /cancel to bypass refund review!
    const bypass = await apiJson(`/api/policies/${policy.id}/cancel`, {
      method: "POST",
      token: uw1Tok,
      body: { reason: "Trying to bypass free-look refund flow" },
    });
    assert.equal(bypass.status, 400, `UW cancel inside free-look must be blocked, got ${bypass.status}`);

    // Full free-look flow -> commission becomes REVERSED
    const req = await apiJson(`/api/policies/${policy.id}/freelook-cancel`, {
      method: "POST",
      token: custTok,
      body: { reason: "Free-look return within 30 days" },
    });
    assert.equal(req.status, 201);
    const rev = await apiJson(`/api/cancellations/${req.json.data.id}/review`, {
      method: "PATCH",
      token: uw1Tok,
      body: { status: "APPROVED_PENDING_PAYOUT", reviewNotes: "Eligible" },
    });
    assert.equal(rev.status, 200);
    const commHeld = await prisma.commission.findUnique({ where: { id: commBefore.id } });
    assert.equal(commHeld.status, "HELD");

    const paidOut = await apiJson(`/api/cancellations/${req.json.data.id}/payout`, {
      method: "POST",
      token: fin1Tok,
      body: { payoutRef: "UTR-SB-FL-001" },
    });
    assert.equal(paidOut.status, 200);
    const commAfter = await prisma.commission.findUnique({ where: { id: commBefore.id } });
    assert.equal(commAfter.status, "REVERSED");
  });

  it("Addition: legacy payment cleanup script (dry-run default, backup required) & legacy demo password reset script", async () => {
    const { cleanupLegacyPayments } = require("../scripts/cleanup-legacy-payments");
    const { checkLegacyDemoPasswords } = require("../scripts/check-legacy-demo-password");
    const bcrypt = require("bcrypt");

    const { policy, period } = await createPendingPolicyWithSchedule("CLN");
    const leg = await prisma.premiumPayment.create({
      data: {
        policyId: policy.id,
        scheduleId: null,
        receiptNumber: `RCP-CLN-${Date.now()}`,
        billingPeriod: period,
        amount: "10000.00",
        dueDate: new Date(),
        paymentDate: new Date(),
        paymentStatus: "PENDING",
        paymentMethod: "BANK_TRANSFER",
      },
    });
    const dry = await cleanupLegacyPayments({ apply: false }, prisma);
    assert.ok(dry.legacyIds.includes(leg.id));
    assert.equal(dry.voidedCount, 0);

    await assert.rejects(() => cleanupLegacyPayments({ apply: true, backupFile: null }, prisma), /backup-file/i);
    const tmpBackup = path.join(os.tmpdir(), `sg-sb-bk-${Date.now()}.dump`);
    fs.writeFileSync(tmpBackup, "dummy-verified-backup");
    try {
      const applied = await cleanupLegacyPayments({ apply: true, backupFile: tmpBackup, reason: "Legacy test void" }, prisma);
      assert.ok(applied.voidedCount >= 1);
    } finally {
      fs.unlinkSync(tmpBackup);
    }

    // Row must STILL exist as VOID (never deleted), with voidReason + voidedAt, and excluded from default list
    const voidedRow = await prisma.premiumPayment.findUnique({ where: { id: leg.id } });
    assert.ok(voidedRow, "Payment row must never be deleted");
    assert.equal(voidedRow.paymentStatus, "VOID");
    assert.equal(voidedRow.voidReason, "Legacy test void");
    assert.ok(voidedRow.voidedAt);
    const listRes = await apiJson("/api/payments?limit=100", { token: fin1Tok });
    assert.equal(listRes.status, 200);
    assert.equal((listRes.json.data?.items || []).some((p) => p.id === leg.id), false);

    // Legacy demo password audit/reset script
    const synthOldPw = ["Legacy", "Demo", "Pw!", "99"].join("");
    const oldHash = await bcrypt.hash(synthOldPw, 4);
    const victim = await prisma.user.create({
      data: { name: "Old Pw User", email: "sb-oldpw@test.local", password: oldHash, role: "CUSTOMER", isActive: true, passwordVersion: 1 },
    });
    await prisma.session.create({
      data: { familyId: crypto.randomUUID(), userId: victim.id, refreshTokenHash: crypto.randomBytes(32).toString("hex"), csrfTokenHash: crypto.randomBytes(32).toString("hex"), expiresAt: new Date(Date.now() + 86400_000) },
    });

    const dryPw = await checkLegacyDemoPasswords({ legacyPassword: synthOldPw, apply: false }, prisma);
    assert.ok(dryPw.matchingUserIds.includes(victim.id));

    const fixPw = await checkLegacyDemoPasswords({ legacyPassword: synthOldPw, apply: true }, prisma);
    assert.ok(fixPw.resetUserIds.includes(victim.id));

    const afterVictim = await prisma.user.findUnique({ where: { id: victim.id } });
    assert.equal(afterVictim.passwordVersion, 2);
    assert.equal(await bcrypt.compare(synthOldPw, afterVictim.password), false);
    const openSessions = await prisma.session.count({ where: { userId: victim.id, revokedAt: null } });
    assert.equal(openSessions, 0);
  });

  it("Follow-up #2: enforces mustResetPassword across API routes and supports two-ADMIN temporary password", async () => {
    const bcrypt = require("bcrypt");
    const { issueAccessToken } = require("../src/utils/session");
    const hash = await bcrypt.hash("StrongAdmin2Pass#99!", 4);
    const adm1 = await prisma.user.create({
      data: { name: "SB Adm1", email: "sb-adm1@test.local", password: hash, role: "ADMIN", isActive: true, totpEnabled: true, passwordVersion: 1 },
    });
    const adm2 = await prisma.user.create({
      data: { name: "SB Adm2", email: "sb-adm2@test.local", password: hash, role: "ADMIN", isActive: true, totpEnabled: true, passwordVersion: 1 },
    });
    const target = await prisma.user.create({
      data: { name: "SB Reset Target", email: "sb-reset@test.local", password: hash, role: "CUSTOMER", isActive: true, passwordVersion: 1 },
    });
    const adm1Tok = await issueSessionToken(prisma, adm1, { mfa: true });
    const adm2Tok = await issueSessionToken(prisma, adm2, { mfa: true });

    // Admin 1 requests temp password
    const reqRes = await apiJson(`/api/admin/users/${target.id}/temp-password/request`, {
      method: "POST",
      token: adm1Tok,
      body: { reason: "User locked out without email" },
    });
    assert.equal(reqRes.status, 201);

    // Admin 1 CANNOT self-approve
    assert.equal(
      (await apiJson(`/api/admin/users/${target.id}/temp-password/approve`, { method: "POST", token: adm1Tok })).status,
      403
    );

    // Admin 2 approves -> approver NEVER receives temporaryPassword; Admin 1 claims ONCE
    const appRes = await apiJson(`/api/admin/users/${target.id}/temp-password/approve`, { method: "POST", token: adm2Tok });
    assert.equal(appRes.status, 200);
    assert.equal(appRes.json.data.temporaryPassword, undefined);
    const claimRes = await apiJson(`/api/admin/users/${target.id}/temp-password/claim`, { method: "POST", token: adm1Tok });
    assert.equal(claimRes.status, 200);
    const tempPw = claimRes.json.data.temporaryPassword;
    assert.ok(tempPw && tempPw.length >= 14);

    // Login with temp password works, but app routes return 403 PASSWORD_RESET_REQUIRED
    const loginRes = await apiJson("/api/auth/login", {
      method: "POST",
      body: { email: target.email, password: tempPw },
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.json.data.user.mustResetPassword, true);

    const updatedTarget = await prisma.user.findUnique({ where: { id: target.id } });
    const restrictedTok = await issueSessionToken(prisma, updatedTarget);
    const blocked = await apiJson("/api/policies", { token: restrictedTok });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.json.code, "PASSWORD_RESET_REQUIRED");

    // Changing password clears mustResetPassword and unlocks app access
    const chg = await apiJson("/api/auth/change-password", {
      method: "POST",
      token: restrictedTok,
      body: { currentPassword: tempPw, newPassword: "BrandNewUserPass#2026!" },
    });
    assert.equal(chg.status, 200);
    const afterChange = await prisma.user.findUnique({ where: { id: target.id } });
    assert.equal(afterChange.mustResetPassword, false);
  });

  it("Follow-up #4: triple race (webhook + client callback + offline verify) produces 1 receipt, 1 commission & activates once", async () => {
    const razorpayService = require("../src/services/razorpay.service");
    const { policy, schedule } = await createPendingPolicyWithSchedule("RACE3", "10000.00");
    const proofDoc = await prisma.document.create({
      data: {
        customerId: cust.id,
        policyId: policy.id,
        fileName: "race-proof.pdf",
        storedName: `race-${Date.now()}.pdf`,
        filePath: "private/race.pdf",
        mimeType: "application/pdf",
        fileSize: 1024,
        category: "PAYMENT",
      },
    });
    const ord = await apiJson("/api/payments/razorpay/order", {
      method: "POST",
      token: custTok,
      body: { scheduleId: schedule.id },
    });
    assert.equal(ord.status, 201);
    const offline = await apiJson("/api/payments/offline", {
      method: "POST",
      token: fin1Tok,
      body: {
        policyId: policy.id,
        scheduleId: schedule.id,
        paymentMethod: "BANK_TRANSFER",
        transactionRef: "UTR-RACE3-001",
        proofDocumentId: proofDoc.id,
      },
    });
    assert.equal(offline.status, 201);

    const cbSig = razorpayService.computeCheckoutSignature(
      ord.json.data.razorpayOrderId,
      "pay_race3_001",
      process.env.RAZORPAY_KEY_SECRET
    );
    await Promise.all([
      sendWebhook({
        event: "payment.captured",
        payload: { payment: { entity: { id: "pay_race3_001", order_id: ord.json.data.razorpayOrderId, amount: 1000000, currency: "INR" } } },
      }, "evt_sb_race3_wh"),
      apiJson("/api/payments/razorpay/verify", {
        method: "POST",
        token: custTok,
        body: { razorpayOrderId: ord.json.data.razorpayOrderId, razorpayPaymentId: "pay_race3_001", razorpaySignature: cbSig },
      }),
      apiJson(`/api/payments/${offline.json.data.id}/verify-offline`, {
        method: "POST",
        token: fin2Tok,
        body: { notes: "Concurrent offline verify" },
      }),
    ]);

    const paidReceipts = await prisma.premiumPayment.count({ where: { policyId: policy.id, paymentStatus: "PAID" } });
    const commissions = await prisma.commission.count({ where: { policyId: policy.id } });
    const polAfter = await prisma.policy.findUnique({ where: { id: policy.id } });
    assert.equal(paidReceipts, 1);
    assert.equal(commissions, 1);
    assert.equal(polAfter.status, "ACTIVE");
  });

  it("Follow-up #5: underwriter-initiated cancel inside free-look for NON_DISCLOSURE requires 2nd UW & Finance refund", async () => {
    const bcrypt = require("bcrypt");
    const { issueAccessToken } = require("../src/utils/session");
    const hash = await bcrypt.hash("StrongUW2Pass#99!", 4);
    const uw2 = await prisma.user.create({
      data: { name: "SB UW2", email: "sb-uw2@test.local", password: hash, role: "UNDERWRITER", isActive: true, totpEnabled: true, passwordVersion: 1 },
    });
    const uw2Tok = await issueSessionToken(prisma, uw2, { mfa: true });

    const { policy, schedule } = await createPendingPolicyWithSchedule("UWCNX", "10000.00");
    await prisma.paymentAttempt.create({
      data: {
        attemptNumber: `ATT-SB-UWCNX-${Date.now()}`,
        policyId: policy.id,
        scheduleId: schedule.id,
        openScheduleId: schedule.id,
        status: "PENDING",
        amount: "10000.00",
        currency: "INR",
        razorpayOrderId: "order_sb_uwcnx",
        receiptRef: "RCP-SB-UWCNX",
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });
    await sendWebhook({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_sb_uwcnx", order_id: "order_sb_uwcnx", amount: 1000000, currency: "INR" } } },
    }, "evt_sb_uwcnx_cap");

    const req = await apiJson(`/api/policies/${policy.id}/underwriter-cancel`, {
      method: "POST",
      token: uw1Tok,
      body: { cancellationType: "NON_DISCLOSURE", reason: "Material medical history omitted on proposal" },
    });
    assert.equal(req.status, 201);
    const cancelId = req.json.data.id;

    // UW #1 cannot self-approve
    assert.equal(
      (await apiJson(`/api/cancellations/${cancelId}/review`, {
        method: "PATCH",
        token: uw1Tok,
        body: { status: "APPROVED_PENDING_PAYOUT", reviewNotes: "Self" },
      })).status,
      403
    );

    // UW #2 approves -> policy cancelled, commission HELD
    const rev = await apiJson(`/api/cancellations/${cancelId}/review`, {
      method: "PATCH",
      token: uw2Tok,
      body: { status: "APPROVED_PENDING_PAYOUT", reviewNotes: "Confirmed non-disclosure" },
    });
    assert.equal(rev.status, 200);
    const commHeld = await prisma.commission.findFirst({ where: { policyId: policy.id } });
    assert.equal(commHeld.status, "HELD");

    // Finance pays refund -> commission REVERSED
    const paid = await apiJson(`/api/cancellations/${cancelId}/payout`, {
      method: "POST",
      token: fin1Tok,
      body: { payoutRef: "UTR-UWCNX-001" },
    });
    assert.equal(paid.status, 200);
    const commAfter = await prisma.commission.findUnique({ where: { id: commHeld.id } });
    assert.equal(commAfter.status, "REVERSED");
  });
});
