const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const { issueSessionToken } = require("./helpers/testSession");

const TEST_DB_URL = process.env.TEST_DATABASE_URL || "";
const shouldRun = /_test(\?|$)/i.test(TEST_DB_URL);

describe(
  "Stage H: webhook unknown-order bound, non-finite amount guard, offline collision guard, cancellation side effects & pro-rata refunds",
  { skip: !shouldRun },
  () => {
    let app;
    let prisma;
    let server;
    let baseUrl;
    let webhookSecret;
    let custUser;
    let cust;
    let agentUser;
    let uw1;
    let uw2;
    let fin1;
    let fin2;
    let custTok;
    let uw1Tok;
    let uw2Tok;
    let fin1Tok;
    let fin2Tok;

    function signWebhook(bodyStr) {
      return crypto
        .createHmac("sha256", webhookSecret)
        .update(Buffer.from(bodyStr, "utf8"))
        .digest("hex");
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

    async function api(urlPath, { method = "GET", token, body } = {}) {
      const res = await fetch(`${baseUrl}${urlPath}`, {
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

    async function createPolicyWithSchedule({ number, type = "Auto", status = "ACTIVE", premium = "12000.00", withPaid = false, daysAgoStart = 100 }) {
      const start = new Date(Date.now() - daysAgoStart * 86400_000);
      const end = new Date(start.getTime() + 365 * 86400_000);
      const pol = await prisma.policy.create({
        data: {
          customerId: cust.id,
          policyNumber: number,
          policyType: type,
          premiumAmount: premium,
          coverageAmount: "500000.00",
          billingCycle: "ANNUAL",
          startDate: start,
          endDate: end,
          issuedAt: start,
          status,
        },
      });
      const s1 = await prisma.premiumSchedule.create({
        data: {
          policyId: pol.id,
          installmentNo: 1,
          billingPeriod: `${start.getUTCFullYear()}`,
          dueDate: start,
          graceUntil: new Date(start.getTime() + 30 * 86400_000),
          amount: premium,
          status: withPaid ? "PAID" : "DUE",
          paidAt: withPaid ? start : null,
        },
      });
      let payment = null;
      let commission = null;
      if (withPaid) {
        payment = await prisma.premiumPayment.create({
          data: {
            policyId: pol.id,
            scheduleId: s1.id,
            receiptNumber: `RCP-${number}-1`,
            billingPeriod: s1.billingPeriod,
            amount: premium,
            dueDate: start,
            paymentDate: start,
            paymentStatus: "PAID",
            paymentMethod: "CARD",
            transactionRef: `pay_${number}`,
          },
        });
        await prisma.premiumSchedule.update({ where: { id: s1.id }, data: { paidPaymentId: payment.id } });
        commission = await prisma.commission.create({
          data: {
            agentId: agentUser.id,
            policyId: pol.id,
            paymentId: payment.id,
            rateBps: 1000,
            amount: "1200.00",
            status: "EARNED",
          },
        });
      }
      return { pol, s1, payment, commission };
    }

    before(async () => {
      webhookSecret = "whsec_stageh_" + crypto.randomBytes(16).toString("hex");
      process.env.DATABASE_URL = TEST_DB_URL;
      process.env.NODE_ENV = "test";
      process.env.JWT_SECRET = crypto.randomBytes(48).toString("hex");
      process.env.KYC_HMAC_KEY = crypto.randomBytes(32).toString("hex");
      process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
      process.env.BCRYPT_SALT_ROUNDS = "4";
      process.env.RAZORPAY_KEY_ID = "rzp_test_stageh_123";
      process.env.RAZORPAY_KEY_SECRET = "rzp_sec_stageh_456";
      process.env.RAZORPAY_WEBHOOK_SECRET = webhookSecret;

      require("../src/config/env").resetEnvCache();
      prisma = require("../src/config/prisma");
      app = require("../src/app").createApp();

      const pwHash = await bcrypt.hash("StageHStrong#2026!", 4);
      agentUser = await prisma.user.create({
        data: { name: "SH Agent", email: "sh-agent@test.local", password: pwHash, role: "AGENT", totpEnabled: true },
      });
      custUser = await prisma.user.create({
        data: { name: "SH Cust", email: "sh-cust@test.local", password: pwHash, role: "CUSTOMER" },
      });
      cust = await prisma.customer.create({
        data: {
          userId: custUser.id,
          agentId: agentUser.id,
          phone: "9900012345",
          dob: new Date("1990-01-01"),
          address: "1 Stage H Way",
        },
      });
      uw1 = await prisma.user.create({
        data: { name: "SH UW1", email: "sh-uw1@test.local", password: pwHash, role: "UNDERWRITER", totpEnabled: true },
      });
      uw2 = await prisma.user.create({
        data: { name: "SH UW2", email: "sh-uw2@test.local", password: pwHash, role: "UNDERWRITER", totpEnabled: true },
      });
      fin1 = await prisma.user.create({
        data: { name: "SH Fin1", email: "sh-fin1@test.local", password: pwHash, role: "FINANCE", totpEnabled: true },
      });
      fin2 = await prisma.user.create({
        data: { name: "SH Fin2", email: "sh-fin2@test.local", password: pwHash, role: "FINANCE", totpEnabled: true },
      });

      custTok = await issueSessionToken(prisma, custUser);
      uw1Tok = await issueSessionToken(prisma, uw1, { mfa: true });
      uw2Tok = await issueSessionToken(prisma, uw2, { mfa: true });
      fin1Tok = await issueSessionToken(prisma, fin1, { mfa: true });
      fin2Tok = await issueSessionToken(prisma, fin2, { mfa: true });

      server = app.listen(0, "127.0.0.1");
      await new Promise((r) => server.once("listening", r));
      baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
      if (server) await new Promise((r) => server.close(r));
      if (prisma) await prisma.$disconnect();
    });

    it("H1: unknown order_id retries with 503 inside 15m window, then returns 200 IGNORED_UNKNOWN_ORDER + audit after window expires", async () => {
      const orderId = "order_unknown_never_exists";
      const payload = {
        event: "payment.captured",
        payload: { payment: { entity: { id: "pay_unk_1", order_id: orderId, amount: 1200000, currency: "INR" } } },
      };

      const first = await sendWebhook(payload, "evt_h1_unknown_1");
      assert.equal(first.status, 503, `First unknown order should return 503, got ${first.status}`);

      // Backdate firstSeenAt past 15-minute window
      const retryRow = await prisma.webhookRetryState.findUnique({ where: { orderId } });
      assert.ok(retryRow, "WebhookRetryState row must track firstSeenAt per unknown orderId");
      await prisma.webhookRetryState.update({
        where: { orderId },
        data: { firstSeenAt: new Date(Date.now() - 20 * 60_000) },
      });

      const expired = await sendWebhook(payload, "evt_h1_unknown_1");
      assert.equal(expired.status, 200, `Past 15m window must return 200, got ${expired.status}`);
      assert.equal(expired.json.data.status, "IGNORED_UNKNOWN_ORDER");

      const evt = await prisma.webhookEvent.findUnique({ where: { eventId: "evt_h1_unknown_1" } });
      assert.equal(evt.status, "IGNORED_UNKNOWN_ORDER");
      const audit = await prisma.auditLog.findFirst({ where: { action: "WEBHOOK_IGNORED_UNKNOWN_ORDER" } });
      assert.ok(audit);
    });

    it("H2: missing or non-finite entity.amount records CAPTURED_NOT_SETTLED and returns 200 instead of RangeError 500", async () => {
      const { pol, s1 } = await createPolicyWithSchedule({ number: "POL-SH-H2", status: "PENDING_PAYMENT" });
      await prisma.paymentAttempt.create({
        data: {
          attemptNumber: "ATT-SH-H2",
          policyId: pol.id,
          scheduleId: s1.id,
          openScheduleId: s1.id,
          gateway: "RAZORPAY",
          status: "PENDING",
          amount: "12000.00",
          currency: "INR",
          razorpayOrderId: "order_sh_h2",
          receiptRef: "ATT-SH-H2",
          expiresAt: new Date(Date.now() + 30 * 60_000),
        },
      });

      const res = await sendWebhook(
        {
          event: "payment.captured",
          payload: { payment: { entity: { id: "pay_sh_h2", order_id: "order_sh_h2", currency: "INR" } } },
        },
        "evt_h2_missing_amt"
      );
      assert.equal(res.status, 200, `Missing amount must NOT crash with 500, got ${res.status}: ${JSON.stringify(res.json)}`);
      assert.equal(res.json.data.reasonCode, "INVALID_AMOUNT");
      const mm = await prisma.reconciliationMismatch.findFirst({ where: { id: res.json.data.mismatchId } });
      assert.equal(mm.reason, "CAPTURED_NOT_SETTLED");
    });

    it("H3: gateway capture colliding with an offline-recorded PENDING payment MUST NOT overwrite isOffline/recordedById and routes to CAPTURED_NOT_SETTLED", async () => {
      const { pol, s1 } = await createPolicyWithSchedule({ number: "POL-SH-H3", status: "ACTIVE" });
      const offRow = await prisma.premiumPayment.create({
        data: {
          policyId: pol.id,
          scheduleId: s1.id,
          receiptNumber: "RCP-SH-OFF-1",
          billingPeriod: s1.billingPeriod,
          amount: "12000.00",
          dueDate: new Date(),
          paymentDate: new Date(),
          paymentStatus: "PENDING",
          paymentMethod: "CHECK",
          isOffline: true,
          recordedById: fin1.id,
          transactionRef: "CHQ-12345",
        },
      });
      await prisma.paymentAttempt.create({
        data: {
          attemptNumber: "ATT-SH-H3",
          policyId: pol.id,
          scheduleId: s1.id,
          openScheduleId: s1.id,
          gateway: "RAZORPAY",
          status: "PENDING",
          amount: "12000.00",
          currency: "INR",
          razorpayOrderId: "order_sh_h3",
          receiptRef: "ATT-SH-H3",
          expiresAt: new Date(Date.now() + 30 * 60_000),
        },
      });

      const res = await sendWebhook(
        {
          event: "payment.captured",
          payload: { payment: { entity: { id: "pay_sh_h3", order_id: "order_sh_h3", amount: 1200000, currency: "INR" } } },
        },
        "evt_h3_offline_collision"
      );
      assert.equal(res.status, 200);
      assert.equal(res.json.data.reasonCode, "OFFLINE_PAYMENT_COLLISION");

      const afterOff = await prisma.premiumPayment.findUnique({ where: { id: offRow.id } });
      assert.equal(afterOff.isOffline, true, "Offline flag must NOT be overwritten");
      assert.equal(afterOff.recordedById, fin1.id, "recordedById must NOT be overwritten");
      assert.equal(afterOff.paymentStatus, "PENDING", "Offline pending row must remain untouched for Finance review");
    });

    it("H4: cancellation blocks while claim is APPROVED/PAYOUT_PENDING, voids unpaid schedules, expires open attempts & holds commissions", async () => {
      const { pol, s1 } = await createPolicyWithSchedule({ number: "POL-SH-H4-BLK", status: "ACTIVE", withPaid: true });
      await prisma.claim.create({
        data: {
          policyId: pol.id,
          claimNumber: "CLM-SH-H4-1",
          claimAmount: "50000.00",
          approvedAmount: "45000.00",
          incidentDate: pol.startDate,
          reason: "Collision damage awaiting payout",
          status: "PAYOUT_PENDING",
        },
      });

      const cReq = await api(`/api/policies/${pol.id}/cancel`, {
        method: "POST",
        token: uw1Tok,
        body: { reason: "Attempt cancel while claim payout pending" },
      });
      assert.equal(cReq.status, 202);
      const revBlk = await api(`/api/policies/change-requests/${cReq.json.data.changeRequest.id}/review`, {
        method: "POST",
        token: uw2Tok,
        body: { decision: "APPROVED", reviewNotes: "Try approving" },
      });
      assert.equal(revBlk.status, 409, `Cancel must be blocked when claim is PAYOUT_PENDING, got ${revBlk.status}`);
      assert.equal(revBlk.json.code, "CLAIM_IN_PAYOUT");

      // Clean policy cancellation -> voids unpaid schedule, expires open attempt, holds commission
      const { pol: pol2, s1: s2 } = await createPolicyWithSchedule({ number: "POL-SH-H4-OK", status: "ACTIVE", withPaid: true });
      const unpaidSched = await prisma.premiumSchedule.create({
        data: {
          policyId: pol2.id,
          installmentNo: 2,
          billingPeriod: `${new Date().getUTCFullYear() + 1}`,
          dueDate: new Date(Date.now() + 90 * 86400_000),
          graceUntil: new Date(Date.now() + 120 * 86400_000),
          amount: "6000.00",
          status: "UPCOMING",
        },
      });
      const openAtt = await prisma.paymentAttempt.create({
        data: {
          attemptNumber: "ATT-SH-H4",
          policyId: pol2.id,
          scheduleId: unpaidSched.id,
          openScheduleId: unpaidSched.id,
          gateway: "RAZORPAY",
          status: "PENDING",
          amount: "6000.00",
          currency: "INR",
          razorpayOrderId: "order_sh_h4",
          receiptRef: "ATT-SH-H4",
          expiresAt: new Date(Date.now() + 30 * 60_000),
        },
      });

      const c2 = await api(`/api/policies/${pol2.id}/cancel`, {
        method: "POST",
        token: uw1Tok,
        body: { reason: "Customer requested cancellation after term" },
      });
      assert.equal(c2.status, 202);
      const revOk = await api(`/api/policies/change-requests/${c2.json.data.changeRequest.id}/review`, {
        method: "POST",
        token: uw2Tok,
        body: { decision: "APPROVED", reviewNotes: "Verified clean policy" },
      });
      assert.equal(revOk.status, 200);
      assert.equal((await prisma.premiumSchedule.findUnique({ where: { id: unpaidSched.id } })).status, "VOID");
      assert.equal((await prisma.paymentAttempt.findUnique({ where: { id: openAtt.id } })).status, "EXPIRED");
      const comms = await prisma.commission.findMany({ where: { policyId: pol2.id } });
      assert.ok(comms.every((c) => c.status === "HELD"), "Earned commissions must be held on cancellation");
      void s1;
      void s2;
    });

    it("H5: pro-rata refund is OFF by default, and when enabled computes server-side refund queued for FINANCE payout + reverses commission", async () => {
      // Default OFF: no CancellationRequest created
      const { pol: polOff } = await createPolicyWithSchedule({ number: "POL-SH-H5-OFF", status: "ACTIVE", withPaid: true, daysAgoStart: 100 });
      const rOff = await api(`/api/policies/${polOff.id}/cancel`, {
        method: "POST",
        token: uw1Tok,
        body: { reason: "Cancel with pro-rata OFF" },
      });
      await api(`/api/policies/change-requests/${rOff.json.data.changeRequest.id}/review`, {
        method: "POST",
        token: uw2Tok,
        body: { decision: "APPROVED", reviewNotes: "Approved" },
      });
      assert.equal(await prisma.cancellationRequest.count({ where: { policyId: polOff.id } }), 0);

      // Enable pro-rata config
      await prisma.systemConfig.upsert({
        where: { key: "policy.cancellation_prorata_refund_enabled" },
        update: { value: "true" },
        create: {
          key: "policy.cancellation_prorata_refund_enabled",
          value: "true",
          valueType: "boolean",
          description: "Enable server-side pro-rata refund on non-free-look cancellations",
        },
      });

      const { pol: polOn } = await createPolicyWithSchedule({ number: "POL-SH-H5-ON", status: "ACTIVE", withPaid: true, daysAgoStart: 100 });
      const rOn = await api(`/api/policies/${polOn.id}/cancel`, {
        method: "POST",
        token: uw1Tok,
        body: { reason: "Cancel with pro-rata ON" },
      });
      const revOn = await api(`/api/policies/change-requests/${rOn.json.data.changeRequest.id}/review`, {
        method: "POST",
        token: uw2Tok,
        body: { decision: "APPROVED", reviewNotes: "Approved with pro-rata" },
      });
      assert.equal(revOn.status, 200);

      const cnx = await prisma.cancellationRequest.findFirst({ where: { policyId: polOn.id } });
      assert.ok(cnx, "Pro-rata CancellationRequest must be created when config enabled");
      assert.equal(cnx.cancellationType, "PRO_RATA");
      assert.equal(cnx.status, "APPROVED_PENDING_PAYOUT");
      assert.ok(Number(cnx.refundAmount) > 0 && Number(cnx.refundAmount) < 12000, `Expected pro-rata between 0 and 12000, got ${cnx.refundAmount}`);

      // Finance pays out pro-rata refund -> reverses commission
      const payout = await api(`/api/cancellations/${cnx.id}/payout`, {
        method: "POST",
        token: fin1Tok,
        body: { payoutRef: "UTR-PRORATA-001", notes: "Paid pro-rata refund" },
      });
      assert.equal(payout.status, 200);
      const comms = await prisma.commission.findMany({ where: { policyId: polOn.id } });
      assert.ok(comms.every((c) => c.status === "REVERSED"));
      void custTok;
      void fin2Tok;
    });
  }
);
