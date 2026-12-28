const { issueSessionToken } = require("./helpers/testSession");
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

describe("Phase 4C-1 real-PostgreSQL claim lifecycle, dedup, free-look & CIS PDF", { skip: !TEST_DB_URL }, () => {
  let prisma;
  let disconnectPrisma;
  let server;
  let baseUrl;
  let issueAccessToken;
  let pdfUtils;
  let users = {};
  let tokens = {};
  let custA;
  let custB;
  let docA;
  let docB;
  let healthPolicy;
  let autoPolicy;
  let expiredFreelookPolicy;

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
    process.env.JWT_SECRET = "phase4c1-pg-test-secret-at-least-32-chars!";
    process.env.KYC_HMAC_KEY = "phase4c1-hmac-test-key-at-least-32-chars!";
    process.env.BCRYPT_SALT_ROUNDS = "4";

    const envMod = require("../src/config/env");
    envMod.resetEnvCache();
    prisma = require("../src/config/prisma");
    disconnectPrisma = prisma.disconnectPrisma;
    ({ issueAccessToken } = require("../src/utils/session"));
    pdfUtils = require("../src/utils/pdf");
    const bcrypt = require("bcrypt");
    const { createApp } = require("../src/app");

    const passHash = await bcrypt.hash(crypto.randomBytes(18).toString("hex") + "A1!", 4);
    await prisma.systemConfig.upsert({
      where: { key: "claims.single_approval_limit_inr" },
      update: { value: "50000" },
      create: { key: "claims.single_approval_limit_inr", value: "50000", description: "50k limit" },
    });
    await prisma.systemConfig.upsert({
      where: { key: "policy.freelook_days_life_health" },
      update: { value: "30" },
      create: { key: "policy.freelook_days_life_health", value: "30", description: "30d free-look" },
    });

    for (const [alias, role, email] of [
      ["uw", "UNDERWRITER", "p4c1-uw@test.local"],
      ["co", "CLAIMS_OFFICER", "p4c1-co@test.local"],
      ["fin", "FINANCE", "p4c1-fin@test.local"],
      ["custA", "CUSTOMER", "p4c1-custa@test.local"],
      ["custB", "CUSTOMER", "p4c1-custb@test.local"],
    ]) {
      const u = await prisma.user.create({
        data: { name: `P4C1 ${alias}`, email, password: passHash, role, isActive: true, passwordVersion: 1 },
      });
      users[alias] = u;
      tokens[alias] = await issueSessionToken(prisma, u);
    }

    custA = await prisma.customer.create({
      data: { userId: users.custA.id, phone: "9100000001", dob: new Date("1990-01-01"), address: "10 MG Rd" },
    });
    custB = await prisma.customer.create({
      data: { userId: users.custB.id, phone: "9100000002", dob: new Date("1992-01-01"), address: "20 Park St" },
    });

    const uploadDir = path.resolve(__dirname, "../uploads");
    fs.mkdirSync(uploadDir, { recursive: true });
    docA = await prisma.document.create({
      data: {
        customerId: custA.id,
        uploadedById: users.custA.id,
        fileName: "discharge.pdf",
        storedName: `p4c1-doc-a-${Date.now()}.pdf`,
        filePath: path.join(uploadDir, `p4c1-doc-a-${Date.now()}.pdf`),
        mimeType: "application/pdf",
        fileSize: 200,
        category: "CLAIM",
      },
    });
    docB = await prisma.document.create({
      data: {
        customerId: custB.id,
        uploadedById: users.custB.id,
        fileName: "other.pdf",
        storedName: `p4c1-doc-b-${Date.now()}.pdf`,
        filePath: path.join(uploadDir, `p4c1-doc-b-${Date.now()}.pdf`),
        mimeType: "application/pdf",
        fileSize: 200,
        category: "CLAIM",
      },
    });

    const now = new Date();
    healthPolicy = await prisma.policy.create({
      data: {
        customerId: custA.id,
        policyNumber: `POL-4C1-HLTH-${Date.now()}`,
        policyType: "Health",
        premiumAmount: "20000.00",
        netPremium: "20000.00",
        gstRateBps: 0,
        gstAmount: "0.00",
        coverageAmount: "500000.00",
        deductible: "5000.00",
        billingCycle: "ANNUAL",
        startDate: new Date("2026-01-01"),
        endDate: new Date("2027-12-31"),
        status: "ACTIVE",
        paymentConfirmedAt: now,
      },
    });
    await prisma.policyNominee.create({
      data: { policyId: healthPolicy.id, name: "Meera", relationship: "Spouse", dob: new Date("1991-01-01"), sharePercent: 100 },
    });
    await prisma.premiumPayment.create({
      data: {
        policyId: healthPolicy.id,
        receiptNumber: `RCP-4C1-${Date.now()}`,
        billingPeriod: "2026",
        amount: "20000.00",
        paymentDate: now,
        paymentStatus: "PAID",
        paymentMethod: "CARD",
        transactionRef: "pay_4c1_paid_1",
      },
    });

    autoPolicy = await prisma.policy.create({
      data: {
        customerId: custA.id,
        policyNumber: `POL-4C1-AUTO-${Date.now()}`,
        policyType: "Auto",
        premiumAmount: "11800.00",
        gstRateBps: 1800,
        gstAmount: "1800.00",
        coverageAmount: "300000.00",
        deductible: "2000.00",
        billingCycle: "ANNUAL",
        startDate: new Date("2026-01-01"),
        endDate: new Date("2027-12-31"),
        status: "ACTIVE",
        paymentConfirmedAt: now,
      },
    });

    expiredFreelookPolicy = await prisma.policy.create({
      data: {
        customerId: custA.id,
        policyNumber: `POL-4C1-OLD-${Date.now()}`,
        policyType: "Health",
        premiumAmount: "15000.00",
        coverageAmount: "300000.00",
        deductible: "5000.00",
        billingCycle: "ANNUAL",
        startDate: new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000),
        endDate: new Date(now.getTime() + 300 * 24 * 60 * 60 * 1000),
        issuedAt: new Date(now.getTime() - 45 * 24 * 60 * 60 * 1000),
        status: "ACTIVE",
        paymentConfirmedAt: new Date(now.getTime() - 45 * 24 * 60 * 60 * 1000),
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

  it("runs full claim lifecycle INTIMATED -> DOCUMENTS_PENDING -> ASSESSMENT -> PARTIALLY_APPROVED (deductible applied) -> PAYOUT_PENDING -> PAID -> CLOSED with duplicate detection", async () => {
    // Intimate Claim 1 (50,000)
    const c1Res = await api("/api/claims", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({
        policyId: healthPolicy.id,
        claimAmount: 50000,
        incidentDate: "2026-06-15",
        reason: "Emergency appendectomy surgery hospitalization",
      }),
    });
    assert.equal(c1Res.status, 201);
    const c1 = (await c1Res.json()).data;
    assert.equal(c1.status, "INTIMATED");
    assert.equal(c1.isPotentialDuplicate, false);

    // Intimate duplicate Claim 2 (same policy, same incidentDate, same amount) -> flagged duplicate!
    const c2Res = await api("/api/claims", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({
        policyId: healthPolicy.id,
        claimAmount: 50000,
        incidentDate: "2026-06-15",
        reason: "Emergency appendectomy surgery hospitalization",
      }),
    });
    assert.equal(c2Res.status, 201);
    const c2 = (await c2Res.json()).data;
    assert.equal(c2.isPotentialDuplicate, true);
    assert.equal(c2.duplicateOfClaimId, c1.id);

    // Claims officer dashboard surfaces POTENTIAL_DUPLICATE_CLAIM
    const coDash = await api("/api/dashboard/claims-officer", {
      headers: { Authorization: `Bearer ${tokens.co}` },
    });
    const coRow = (await coDash.json()).data.claimQueue.find((q) => q.id === c2.id);
    assert.ok(coRow.fraudFlags.includes("POTENTIAL_DUPLICATE_CLAIM"));

    // Request document -> moves c1 to DOCUMENTS_PENDING
    const reqDocRes = await api(`/api/claims/${c1.id}/document-requests`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.co}` },
      body: JSON.stringify({ title: "Discharge Summary" }),
    });
    assert.equal(reqDocRes.status, 201);
    const reqDocBody = (await reqDocRes.json()).data;
    assert.equal(reqDocBody.status, "DOCUMENTS_PENDING");
    const docReqId = reqDocBody.documentRequests[0].id;

    // Cross-customer document rejected when fulfilling
    const badFulfill = await api(`/api/claims/${c1.id}/document-requests/${docReqId}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ documentId: docB.id }),
    });
    assert.equal(badFulfill.status, 400);

    // Valid fulfill with same-customer doc
    const okFulfill = await api(`/api/claims/${c1.id}/document-requests/${docReqId}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ documentId: docA.id }),
    });
    assert.equal(okFulfill.status, 200);
    assert.equal((await okFulfill.json()).data.documentRequests[0].status, "SUBMITTED");

    // Move to ASSESSMENT
    const assessRes = await api(`/api/claims/${c1.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.co}` },
      body: JSON.stringify({ status: "ASSESSMENT", reviewNotes: "Reviewing bills" }),
    });
    assert.equal(assessRes.status, 200);

    // PARTIALLY_APPROVED requires written reason
    const noReason = await api(`/api/claims/${c1.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.co}` },
      body: JSON.stringify({ status: "PARTIALLY_APPROVED", approvedAmount: 40000 }),
    });
    assert.equal(noReason.status, 400);

    // Below deductible (4000 <= 5000 deductible) rejected
    const belowDed = await api(`/api/claims/${c1.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.co}` },
      body: JSON.stringify({ status: "PARTIALLY_APPROVED", approvedAmount: 4000, reviewNotes: "Under deductible" }),
    });
    assert.equal(belowDed.status, 400);
    assert.equal((await belowDed.json()).code, "BELOW_DEDUCTIBLE");

    // Valid PARTIALLY_APPROVED 40000 gross -> deductible 5000 -> netApprovedAmount 35000!
    const partRes = await api(`/api/claims/${c1.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.co}` },
      body: JSON.stringify({
        status: "PARTIALLY_APPROVED",
        approvedAmount: 40000,
        reviewNotes: "Non-payable consumables excluded",
      }),
    });
    assert.equal(partRes.status, 200);
    const part = (await partRes.json()).data;
    assert.equal(part.status, "PARTIALLY_APPROVED");
    assert.equal(part.approvedAmount, 40000);
    assert.equal(part.deductibleApplied, 5000);
    assert.equal(part.netApprovedAmount, 35000);

    // Move to PAYOUT_PENDING
    const pendPay = await api(`/api/claims/${c1.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.co}` },
      body: JSON.stringify({ status: "PAYOUT_PENDING" }),
    });
    assert.equal(pendPay.status, 200);

    // FINANCE pays out -> status becomes PAID
    const payRes = await api(`/api/claims/${c1.id}/payout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.fin}` },
      body: JSON.stringify({ payoutRef: "UTR-CLM-4C1-001" }),
    });
    assert.equal(payRes.status, 200);
    assert.equal((await payRes.json()).data.status, "PAID");

    // Close claim -> CLOSED
    const closeRes = await api(`/api/claims/${c1.id}/close`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.co}` },
      body: JSON.stringify({ note: "Settlement confirmed with claimant" }),
    });
    assert.equal(closeRes.status, 200);
    assert.equal((await closeRes.json()).data.status, "CLOSED");

    // History records every stage transition in order
    const histRes = await api(`/api/claims/${c1.id}/history`, {
      headers: { Authorization: `Bearer ${tokens.custA}` },
    });
    assert.equal(histRes.status, 200);
    const statuses = (await histRes.json()).data.history.map((h) => h.toStatus);
    assert.deepEqual(statuses, [
      "INTIMATED",
      "DOCUMENTS_PENDING",
      "ASSESSMENT",
      "PARTIALLY_APPROVED",
      "PAYOUT_PENDING",
      "PAID",
      "CLOSED",
    ]);
  });

  it("handles free-look cancellation window, server refund calculation, Underwriter approval, and Finance refund payout", async () => {
    // Auto policy not eligible for free-look
    const autoFl = await api(`/api/policies/${autoPolicy.id}/freelook-cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ reason: "Changed mind about vehicle cover" }),
    });
    assert.equal(autoFl.status, 400);
    assert.equal((await autoFl.json()).code, "FREELOOK_NOT_APPLICABLE");

    // Expired free-look window rejected
    const oldFl = await api(`/api/policies/${expiredFreelookPolicy.id}/freelook-cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ reason: "Too late cancellation attempt" }),
    });
    assert.equal(oldFl.status, 400);
    assert.equal((await oldFl.json()).code, "FREELOOK_EXPIRED");

    // Valid Health free-look request
    const flRes = await api(`/api/policies/${healthPolicy.id}/freelook-cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ reason: "Not satisfied with waiting period terms" }),
    });
    assert.equal(flRes.status, 201);
    const reqRow = (await flRes.json()).data;
    assert.equal(reqRow.refundAmount, 20000);
    assert.equal(reqRow.status, "PENDING_REVIEW");

    // UNDERWRITER approves -> policy CANCELLED, request APPROVED_PENDING_PAYOUT
    const revRes = await api(`/api/cancellations/${reqRow.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.uw}` },
      body: JSON.stringify({ status: "APPROVED_PENDING_PAYOUT", reviewNotes: "Within 30-day free-look" }),
    });
    assert.equal(revRes.status, 200);
    assert.equal((await prisma.policy.findUnique({ where: { id: healthPolicy.id } })).status, "CANCELLED");

    // FINANCE disburses refund -> REFUND_PAID & updates PremiumPayment.refundedAmount
    const payRef = await api(`/api/cancellations/${reqRow.id}/payout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.fin}` },
      body: JSON.stringify({ payoutRef: "UTR-FL-REF-001" }),
    });
    assert.equal(payRef.status, 200);
    assert.equal((await payRef.json()).data.status, "REFUND_PAID");
    const payRow = await prisma.premiumPayment.findFirst({ where: { policyId: healthPolicy.id } });
    assert.equal(Number(payRow.refundedAmount), 20000);
  });

  it("generates Customer Information Sheet JSON and PDF with embedded rupee glyph", async () => {
    const cisRes = await api(`/api/policies/${healthPolicy.id}/cis`, {
      headers: { Authorization: `Bearer ${tokens.custA}` },
    });
    assert.equal(cisRes.status, 200);
    const cis = (await cisRes.json()).data;
    assert.match(cis.demoNotice, /DEMO/i);
    assert.equal(cis.cover.gstRatePercent, 0);
    assert.equal(cis.terms.freeLookDays, 30);
    assert.equal(cis.nominees.length, 1);
    assert.ok(cis.exclusions.length > 0);
    assert.ok(cis.waitingPeriods.length > 0);
    assert.ok(cis.claimSteps.length > 0);

    const fonts = pdfUtils.getRupeeFonts();
    assert.equal(fonts.hasRupeeGlyph, true);
    assert.equal(pdfUtils.formatPdfInr(150000), "₹1,50,000.00");

    const pdfRes = await api(`/api/policies/${healthPolicy.id}/cis/pdf`, {
      headers: { Authorization: `Bearer ${tokens.custA}` },
    });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get("content-type"), "application/pdf");
    const buf = Buffer.from(await pdfRes.arrayBuffer());
    assert.equal(buf.subarray(0, 5).toString(), "%PDF-");
    assert.ok(buf.length > 2000);
  });
});
