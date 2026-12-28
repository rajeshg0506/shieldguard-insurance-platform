const { issueSessionToken } = require("./helpers/testSession");
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

describe("Phase 4B real-PostgreSQL Razorpay TEST, webhooks, offline activation & reconciliation", { skip: !TEST_DB_URL }, () => {
  let prisma;
  let disconnectPrisma;
  let server;
  let baseUrl;
  let envMod;
  let issueAccessToken;
  let razorpayService;
  let reconciliationService;
  let toMinorUnits;
  let users = {};
  let tokens = {};
  let custA;
  let custB;
  let docA;
  let policyOnline;
  let scheduleOnline1;
  let scheduleOnline2;
  let policyOffline;
  let scheduleOffline1;
  let policyLapsed;
  let scheduleLapsed1;

  const KEY_ID = "rzp_test_synthetic_key_001";
  const KEY_SECRET = "synthetic_test_key_secret_987654321";
  const WEBHOOK_SECRET = "synthetic_webhook_secret_123456789";

  function api(pathname, options = {}) {
    return fetch(`${baseUrl}${pathname}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    });
  }

  function signWebhook(rawBody, secret = WEBHOOK_SECRET) {
    return crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  }

  function setRazorpayEnv(vals) {
    process.env.RAZORPAY_KEY_ID = vals.keyId ?? "";
    process.env.RAZORPAY_KEY_SECRET = vals.keySecret ?? "";
    process.env.RAZORPAY_WEBHOOK_SECRET = vals.webhookSecret ?? "";
    envMod.resetEnvCache();
  }

  before(async () => {
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = TEST_DB_URL;
    process.env.JWT_SECRET = "phase4b-pg-test-secret-at-least-32-chars!";
    process.env.BCRYPT_SALT_ROUNDS = "4";
    process.env.RAZORPAY_KEY_ID = "";
    process.env.RAZORPAY_KEY_SECRET = "";
    process.env.RAZORPAY_WEBHOOK_SECRET = "";

    envMod = require("../src/config/env");
    envMod.resetEnvCache();
    prisma = require("../src/config/prisma");
    disconnectPrisma = prisma.disconnectPrisma;
    ({ issueAccessToken } = require("../src/utils/session"));
    razorpayService = require("../src/services/razorpay.service");
    reconciliationService = require("../src/services/reconciliation.service");
    ({ toMinorUnits } = require("../src/utils/money"));
    const bcrypt = require("bcrypt");
    const { createApp } = require("../src/app");

    const passHash = await bcrypt.hash(crypto.randomBytes(18).toString("hex") + "A1!", 4);
    await prisma.systemConfig.upsert({
      where: { key: "agent.commission_rate_bps" },
      update: { value: "1000" },
      create: { key: "agent.commission_rate_bps", value: "1000", description: "10% commission" },
    });
    await prisma.systemConfig.upsert({
      where: { key: "payment.order_ttl_minutes" },
      update: { value: "30" },
      create: { key: "payment.order_ttl_minutes", value: "30", description: "Order TTL" },
    });

    for (const [alias, role, email] of [
      ["agent", "AGENT", "p4b-agent@test.local"],
      ["fin1", "FINANCE", "p4b-fin1@test.local"],
      ["fin2", "FINANCE", "p4b-fin2@test.local"],
      ["custA", "CUSTOMER", "p4b-custa@test.local"],
      ["custB", "CUSTOMER", "p4b-custb@test.local"],
    ]) {
      const u = await prisma.user.create({
        data: { name: `P4B ${alias}`, email, password: passHash, role, isActive: true, passwordVersion: 1 },
      });
      users[alias] = u;
      tokens[alias] = await issueSessionToken(prisma, u);
    }

    custA = await prisma.customer.create({
      data: { userId: users.custA.id, agentId: users.agent.id, phone: "9900000001", dob: new Date("1990-01-01"), address: "1 Test Lane" },
    });
    custB = await prisma.customer.create({
      data: { userId: users.custB.id, agentId: null, phone: "9900000002", dob: new Date("1991-01-01"), address: "2 Test Lane" },
    });

    const uploadDir = path.resolve(__dirname, "../uploads");
    fs.mkdirSync(uploadDir, { recursive: true });
    docA = await prisma.document.create({
      data: {
        customerId: custA.id,
        uploadedById: users.fin1.id,
        fileName: "slip-4b.pdf",
        storedName: `p4b-slip-${Date.now()}.pdf`,
        filePath: path.join(uploadDir, `p4b-slip-${Date.now()}.pdf`),
        mimeType: "application/pdf",
        fileSize: 100,
        category: "PAYMENT",
      },
    });

    const makePolicyWithSchedule = async (num, status) => {
      const pol = await prisma.policy.create({
        data: {
          customerId: custA.id,
          policyNumber: num,
          policyType: "Health",
          premiumAmount: "24000.00",
          coverageAmount: "500000.00",
          deductible: "0.00",
          billingCycle: "QUARTERLY",
          startDate: new Date("2026-01-01"),
          endDate: new Date("2027-01-01"),
          status,
        },
      });
      const s1 = await prisma.premiumSchedule.create({
        data: {
          policyId: pol.id,
          installmentNo: 1,
          billingPeriod: "2026-Q1",
          dueDate: new Date("2026-01-01"),
          graceUntil: new Date("2027-01-31"),
          amount: "6000.00",
          gstAmount: "0.00",
          status: "DUE",
        },
      });
      const s2 = await prisma.premiumSchedule.create({
        data: {
          policyId: pol.id,
          installmentNo: 2,
          billingPeriod: "2026-Q2",
          dueDate: new Date("2026-04-01"),
          graceUntil: new Date("2027-05-01"),
          amount: "6000.00",
          gstAmount: "0.00",
          status: "UPCOMING",
        },
      });
      return { pol, s1, s2 };
    };

    ({ pol: policyOnline, s1: scheduleOnline1, s2: scheduleOnline2 } = await makePolicyWithSchedule(`POL-P4B-ON-${Date.now()}`, "PENDING_PAYMENT"));
    ({ pol: policyOffline, s1: scheduleOffline1 } = await makePolicyWithSchedule(`POL-P4B-OFF-${Date.now()}`, "PENDING_PAYMENT"));
    ({ pol: policyLapsed, s1: scheduleLapsed1 } = await makePolicyWithSchedule(`POL-P4B-LAP-${Date.now()}`, "LAPSED"));

    let orderSeq = 1;
    razorpayService.setOrderTransportForTesting(async (payload) => ({
      id: `order_test_${orderSeq++}`,
      amount: payload.amount,
      currency: payload.currency,
      receipt: payload.receipt,
      status: "created",
    }));

    const app = createApp();
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    razorpayService.setOrderTransportForTesting(null);
    if (server) await new Promise((r) => server.close(r));
    if (disconnectPrisma) await disconnectPrisma();
  });

  it("stays disabled when Razorpay keys are missing and rejects live keys", async () => {
    const st = await api("/api/payments/gateway-status", { headers: { Authorization: `Bearer ${tokens.custA}` } });
    assert.equal(st.status, 200);
    assert.equal((await st.json()).data.onlinePaymentsEnabled, false);

    const ordDisabled = await api("/api/payments/razorpay/order", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ scheduleId: scheduleOnline1.id }),
    });
    assert.equal(ordDisabled.status, 503);

    // Fast rejection before body parser for malformed signature header
    const malformedSig = await api("/api/webhooks/razorpay", {
      method: "POST",
      headers: { "X-Razorpay-Event-Id": "evt_bad_hdr", "X-Razorpay-Signature": "not-64-hex" },
      body: JSON.stringify({ event: "payment.captured" }),
    });
    assert.equal(malformedSig.status, 401);

    const whDisabled = await api("/api/webhooks/razorpay", {
      method: "POST",
      headers: { "X-Razorpay-Event-Id": "evt_disabled", "X-Razorpay-Signature": "a".repeat(64) },
      body: JSON.stringify({ event: "payment.captured" }),
    });
    assert.equal(whDisabled.status, 503);

    setRazorpayEnv({ keyId: "rzp_live_forbidden", keySecret: "sec", webhookSecret: "whsec" });
    const liveBlocked = await api("/api/payments/razorpay/order", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ scheduleId: scheduleOnline1.id }),
    });
    assert.equal(liveBlocked.status, 503);
    assert.equal((await liveBlocked.json()).code, "LIVE_KEYS_BLOCKED");

    setRazorpayEnv({ keyId: KEY_ID, keySecret: KEY_SECRET, webhookSecret: WEBHOOK_SECRET });
  });

  it("blocks IDOR, future installment, LAPSED policy, handles gateway outage retry, expired order, forged sig, tampered amount, wrong currency, parallel double payment, replay, and out-of-order failure", async () => {
    // Another customer's schedule -> 403
    assert.equal(
      (await api("/api/payments/razorpay/order", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.custB}` },
        body: JSON.stringify({ scheduleId: scheduleOnline1.id }),
      })).status,
      403
    );

    // Future UPCOMING installment -> 400
    assert.equal(
      (await api("/api/payments/razorpay/order", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.custA}` },
        body: JSON.stringify({ scheduleId: scheduleOnline2.id }),
      })).status,
      400
    );

    // LAPSED policy -> 400 POLICY_LAPSED
    const lapsedRes = await api("/api/payments/razorpay/order", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ scheduleId: scheduleLapsed1.id }),
    });
    assert.equal(lapsedRes.status, 400);
    assert.equal((await lapsedRes.json()).code, "POLICY_LAPSED");

    // Client-sent amount rejected by .strict()
    assert.equal(
      (await api("/api/payments/razorpay/order", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.custA}` },
        body: JSON.stringify({ scheduleId: scheduleOnline1.id, amount: 1 }),
      })).status,
      400
    );

    // Gateway outage releases openScheduleId so retry succeeds
    const origTransport = async (p) => ({ id: `order_ok_${Date.now()}`, amount: p.amount, currency: p.currency });
    razorpayService.setOrderTransportForTesting(async () => {
      throw new Error("Simulated Razorpay timeout");
    });
    const outageRes = await api("/api/payments/razorpay/order", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ scheduleId: scheduleOnline1.id }),
    });
    assert.equal(outageRes.status, 500);

    // Restore mock gateway and verify retry succeeds
    razorpayService.setOrderTransportForTesting(origTransport);
    const ordRes1 = await api("/api/payments/razorpay/order", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ scheduleId: scheduleOnline1.id }),
    });
    assert.equal(ordRes1.status, 201);
    const ord1 = (await ordRes1.json()).data;

    // Duplicate open attempt on same schedule -> 409
    assert.equal(
      (await api("/api/payments/razorpay/order", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.custA}` },
        body: JSON.stringify({ scheduleId: scheduleOnline1.id }),
      })).status,
      409
    );

    // Expire ord1 -> client checkout callback rejects with ORDER_EXPIRED and retry works
    // (Late signed payment.captured webhooks settle instead of dropping money; covered in stageb.postgres.test.js B2a.)
    await prisma.paymentAttempt.update({
      where: { id: ord1.attemptId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const expSig = razorpayService.computeCheckoutSignature(ord1.razorpayOrderId, "pay_exp_1", KEY_SECRET);
    const expCb = await api("/api/payments/razorpay/verify", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({
        razorpayOrderId: ord1.razorpayOrderId,
        razorpayPaymentId: "pay_exp_1",
        razorpaySignature: expSig,
      }),
    });
    assert.equal(expCb.status, 400);
    assert.equal((await expCb.json()).code, "ORDER_EXPIRED");

    // Retry after expiry succeeds with a brand new order!
    const ordRes2 = await api("/api/payments/razorpay/order", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ scheduleId: scheduleOnline1.id }),
    });
    assert.equal(ordRes2.status, 201);
    const ord2 = (await ordRes2.json()).data;

    // Forged webhook signature -> 401
    const rawOk = JSON.stringify({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_live_syn_1",
            order_id: ord2.razorpayOrderId,
            amount: 600000,
            currency: "INR",
            email: "secret-pii@test.local",
          },
        },
      },
    });
    assert.equal(
      (await api("/api/webhooks/razorpay", {
        method: "POST",
        headers: { "X-Razorpay-Event-Id": "evt_forged_1", "X-Razorpay-Signature": "deadbeef".repeat(8) },
        body: rawOk,
      })).status,
      401
    );

    // Forged checkout callback signature -> 401
    assert.equal(
      (await api("/api/payments/razorpay/verify", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.custA}` },
        body: JSON.stringify({
          razorpayOrderId: ord2.razorpayOrderId,
          razorpayPaymentId: "pay_live_syn_1",
          razorpaySignature: "deadbeef".repeat(8),
        }),
      })).status,
      401
    );

    // Wrong currency -> 200 CAPTURED_NOT_SETTLED mismatch logged for FINANCE (never drops captured money!)
    const usdRaw = JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_usd_1", order_id: ord2.razorpayOrderId, amount: 600000, currency: "USD" } } },
    });
    const usdRes = await api("/api/webhooks/razorpay", {
      method: "POST",
      headers: { "X-Razorpay-Event-Id": "evt_usd_1", "X-Razorpay-Signature": signWebhook(usdRaw) },
      body: usdRaw,
    });
    assert.equal(usdRes.status, 200);
    assert.equal((await usdRes.json()).data.reasonCode, "CURRENCY_MISMATCH");

    // Tampered amount (partial 599999 instead of 600000 paise) -> 200 CAPTURED_NOT_SETTLED mismatch logged for FINANCE
    const shortRaw = JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_short_1", order_id: ord2.razorpayOrderId, amount: 599999, currency: "INR" } } },
    });
    const shortRes = await api("/api/webhooks/razorpay", {
      method: "POST",
      headers: { "X-Razorpay-Event-Id": "evt_short_1", "X-Razorpay-Signature": signWebhook(shortRaw) },
      body: shortRaw,
    });
    assert.equal(shortRes.status, 200);
    assert.equal((await shortRes.json()).data.reasonCode, "AMOUNT_MISMATCH");

    // Parallel double payment: simultaneous checkout verify + signed webhook -> ONE receipt, ONE commission, policy ACTIVE!
    const validSig = razorpayService.computeCheckoutSignature(ord2.razorpayOrderId, "pay_live_syn_1", KEY_SECRET);
    const [cbRes, whRes] = await Promise.all([
      api("/api/payments/razorpay/verify", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.custA}` },
        body: JSON.stringify({
          razorpayOrderId: ord2.razorpayOrderId,
          razorpayPaymentId: "pay_live_syn_1",
          razorpaySignature: validSig,
        }),
      }),
      api("/api/webhooks/razorpay", {
        method: "POST",
        headers: { "X-Razorpay-Event-Id": "evt_ok_1", "X-Razorpay-Signature": signWebhook(rawOk) },
        body: rawOk,
      }),
    ]);
    assert.equal(cbRes.status, 200);
    assert.equal(whRes.status, 200);

    const payments = await prisma.premiumPayment.findMany({ where: { policyId: policyOnline.id } });
    assert.equal(payments.length, 1);
    assert.equal(payments[0].paymentStatus, "PAID");
    assert.equal(toMinorUnits(payments[0].amount), 600000n);

    const commissions = await prisma.commission.findMany({ where: { policyId: policyOnline.id } });
    assert.equal(commissions.length, 1);
    assert.equal(toMinorUnits(commissions[0].amount), 60000n); // 10% of 6000.00

    const activatedPol = await prisma.policy.findUnique({ where: { id: policyOnline.id } });
    assert.equal(activatedPol.status, "ACTIVE");
    assert.ok(activatedPol.paymentConfirmedAt);

    // Replayed webhook (same event ID) -> 200 duplicate: true
    const replay = await api("/api/webhooks/razorpay", {
      method: "POST",
      headers: { "X-Razorpay-Event-Id": "evt_ok_1", "X-Razorpay-Signature": signWebhook(rawOk) },
      body: rawOk,
    });
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).data.duplicate, true);

    // Out-of-order payment.failed after PAID -> ignored cleanly, stays PAID
    const lateFailRaw = JSON.stringify({
      event: "payment.failed",
      payload: { payment: { entity: { id: "pay_live_syn_1", order_id: ord2.razorpayOrderId, error_description: "Late fail" } } },
    });
    const lateFail = await api("/api/webhooks/razorpay", {
      method: "POST",
      headers: { "X-Razorpay-Event-Id": "evt_fail_late_1", "X-Razorpay-Signature": signWebhook(lateFailRaw) },
      body: lateFailRaw,
    });
    assert.equal(lateFail.status, 200);
    assert.equal((await prisma.paymentAttempt.findUnique({ where: { id: ord2.attemptId } })).status, "PAID");

    // Raw PII absent from WebhookEvent table
    const whRows = await prisma.webhookEvent.findMany();
    assert.equal(JSON.stringify(whRows).includes("secret-pii@test.local"), false);
  });

  it("activates PENDING_PAYMENT policy through unified two-person FINANCE offline path, enforces receipts only for PAID, and runs reconciliation alerts", async () => {
    // Record offline payment tied to installment #1 of PENDING_PAYMENT policy
    const recRes = await api("/api/payments/offline", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.fin1}` },
      body: JSON.stringify({
        policyId: policyOffline.id,
        scheduleId: scheduleOffline1.id,
        paymentMethod: "BANK_TRANSFER",
        transactionRef: "NEFT-P4B-001",
        proofDocumentId: docA.id,
      }),
    });
    assert.equal(recRes.status, 201);
    const pendingPay = (await recRes.json()).data;

    // Receipt MUST be blocked while PENDING
    const unPaidReceipt = await api(`/api/payments/${pendingPay.id}/receipt`, {
      headers: { Authorization: `Bearer ${tokens.custA}` },
    });
    assert.equal(unPaidReceipt.status, 400);
    assert.equal((await unPaidReceipt.json()).code, "RECEIPT_NOT_AVAILABLE");

    // Same finance user cannot verify
    assert.equal(
      (await api(`/api/payments/${pendingPay.id}/verify-offline`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.fin1}` },
        body: JSON.stringify({}),
      })).status,
      403
    );

    // Different finance user verifies -> PAID, schedule PAID, policy ACTIVE, commission created
    const verRes = await api(`/api/payments/${pendingPay.id}/verify-offline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.fin2}` },
      body: JSON.stringify({ notes: "Bank credited" }),
    });
    assert.equal(verRes.status, 200);
    assert.equal((await prisma.policy.findUnique({ where: { id: policyOffline.id } })).status, "ACTIVE");
    assert.equal((await prisma.premiumSchedule.findUnique({ where: { id: scheduleOffline1.id } })).status, "PAID");

    // Receipt now succeeds (%PDF-)
    const paidReceipt = await api(`/api/payments/${pendingPay.id}/receipt`, {
      headers: { Authorization: `Bearer ${tokens.custA}` },
    });
    assert.equal(paidReceipt.status, 200);
    const pdfBuf = Buffer.from(await paidReceipt.arrayBuffer());
    assert.equal(pdfBuf.subarray(0, 5).toString(), "%PDF-");

    // Create an anomalous PAID payment missing transactionRef to prove reconciliation catches it
    await prisma.premiumPayment.create({
      data: {
        policyId: policyOffline.id,
        receiptNumber: `RCP-ANOM-${Date.now()}`,
        billingPeriod: "2026-Q4",
        amount: "1000.00",
        paymentDate: new Date(),
        paymentStatus: "PAID",
        paymentMethod: "BANK_TRANSFER",
        transactionRef: null,
      },
    });

    // 4B Check #1: Force mid-settlement failure inside webhook tx -> WebhookEvent rolls back & retry succeeds!
    const paymentService = require("../src/services/payment.service");
    const policyAtom = await prisma.policy.create({
      data: {
        customerId: custA.id,
        policyNumber: `POL-P4B-ATOM-${Date.now()}`,
        policyType: "Health",
        premiumAmount: "6000.00",
        coverageAmount: "200000.00",
        deductible: "0.00",
        billingCycle: "ANNUAL",
        startDate: new Date("2026-01-01"),
        endDate: new Date("2027-01-01"),
        status: "PENDING_PAYMENT",
      },
    });
    const schedAtom = await prisma.premiumSchedule.create({
      data: {
        policyId: policyAtom.id,
        installmentNo: 1,
        billingPeriod: "2026",
        dueDate: new Date("2026-01-01"),
        graceUntil: new Date("2027-01-31"),
        amount: "6000.00",
        gstAmount: "0.00",
        status: "DUE",
      },
    });
    const atomOrdRes = await api("/api/payments/razorpay/order", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ scheduleId: schedAtom.id }),
    });
    const atomOrd = (await atomOrdRes.json()).data;
    const atomRaw = JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_atom_1", order_id: atomOrd.razorpayOrderId, amount: 600000, currency: "INR" } } },
    });
    const atomEvtId = "evt_atom_retry_1";

    paymentService.setBeforeWebhookCommitHookForTesting(() => {
      throw new Error("Simulated mid-settlement DB failure");
    });
    try {
      const failWh = await api("/api/webhooks/razorpay", {
        method: "POST",
        headers: { "X-Razorpay-Event-Id": atomEvtId, "X-Razorpay-Signature": signWebhook(atomRaw) },
        body: atomRaw,
      });
      assert.equal(failWh.status, 500);
    } finally {
      paymentService.setBeforeWebhookCommitHookForTesting(null);
    }

    // MUST leave NO WebhookEvent row and keep policy/schedule unchanged
    assert.equal(await prisma.webhookEvent.findUnique({ where: { eventId: atomEvtId } }), null);
    assert.equal((await prisma.policy.findUnique({ where: { id: policyAtom.id } })).status, "PENDING_PAYMENT");
    assert.equal((await prisma.premiumSchedule.findUnique({ where: { id: schedAtom.id } })).status, "DUE");

    // Retrying the EXACT SAME eventId succeeds atomically!
    const retryWh = await api("/api/webhooks/razorpay", {
      method: "POST",
      headers: { "X-Razorpay-Event-Id": atomEvtId, "X-Razorpay-Signature": signWebhook(atomRaw) },
      body: atomRaw,
    });
    assert.equal(retryWh.status, 200);
    const retryData = (await retryWh.json()).data;
    assert.equal(retryData.duplicate, false);
    assert.equal(retryData.status, "PROCESSED");
    assert.equal((await prisma.policy.findUnique({ where: { id: policyAtom.id } })).status, "ACTIVE");

    // 4B Check #4: Reconciliation catches RECEIPT_WITHOUT_PAID_SOURCE & PAID_ATTEMPT_POLICY_NOT_ACTIVE
    await prisma.policy.update({ where: { id: policyAtom.id }, data: { status: "PENDING_PAYMENT" } });

    const runRes = await api("/api/reconciliation/run", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.fin1}` },
      body: JSON.stringify({}),
    });
    assert.equal(runRes.status, 201);
    const run = (await runRes.json()).data;
    assert.equal(run.status, "MISMATCHES_FOUND");
    assert.ok(run.mismatchCount >= 1);
    const reasons = new Set(run.mismatches.map((m) => m.reason));
    assert.ok(reasons.has("MISSING_TRANSACTION_REF"));
    assert.ok(reasons.has("RECEIPT_WITHOUT_PAID_SOURCE"));
    assert.ok(reasons.has("PAID_ATTEMPT_POLICY_NOT_ACTIVE"));

    // Finance dashboard surfaces the mismatch alert
    const dashRes = await api("/api/dashboard/finance", {
      headers: { Authorization: `Bearer ${tokens.fin1}` },
    });
    assert.equal(dashRes.status, 200);
    const dash = (await dashRes.json()).data;
    assert.ok(dash.reconciliationMismatches.some((m) => m.reason === "MISSING_TRANSACTION_REF"));

    // Resolve mismatch cleanly
    const mm = run.mismatches[0];
    const resolveRes = await api(`/api/reconciliation/mismatches/${mm.id}/resolve`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.fin2}` },
      body: JSON.stringify({ resolutionNote: "Confirmed manual entry ref" }),
    });
    assert.equal(resolveRes.status, 200);
  });
});
