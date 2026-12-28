const { issueSessionToken } = require("./helpers/testSession");
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const TEST_DB_URL = process.env.TEST_DATABASE_URL;
const DAY_MS = 24 * 60 * 60 * 1000;

describe("Phase 4C-2 real-PostgreSQL free-look boundary, NCB renewals, endorsements, grievances, privacy & public pages", { skip: !TEST_DB_URL }, () => {
  let prisma;
  let disconnectPrisma;
  let server;
  let baseUrl;
  let issueAccessToken;
  let users = {};
  let tokens = {};
  let custA;
  let custB;
  let autoPlan;
  let healthPlan;
  let activeAutoPolicy;
  let claimPolicy;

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
    process.env.JWT_SECRET = "phase4c2-pg-test-secret-at-least-32-chars!";
    process.env.KYC_HMAC_KEY = "phase4c2-hmac-test-key-at-least-32-chars!";
    process.env.BCRYPT_SALT_ROUNDS = "4";

    const envMod = require("../src/config/env");
    envMod.resetEnvCache();
    prisma = require("../src/config/prisma");
    disconnectPrisma = prisma.disconnectPrisma;
    ({ issueAccessToken } = require("../src/utils/session"));
    const bcrypt = require("bcrypt");
    const { createApp } = require("../src/app");

    const passHash = await bcrypt.hash(crypto.randomBytes(18).toString("hex") + "A1!", 4);
    for (const [alias, role, email] of [
      ["admin", "ADMIN", "p4c2-admin@test.local"],
      ["agent", "AGENT", "p4c2-agent@test.local"],
      ["uw", "UNDERWRITER", "p4c2-uw@test.local"],
      ["co", "CLAIMS_OFFICER", "p4c2-co@test.local"],
      ["custA", "CUSTOMER", "p4c2-custa@test.local"],
      ["custB", "CUSTOMER", "p4c2-custb@test.local"],
      ["eraseUser", "CUSTOMER", "p4c2-erase@test.local"],
    ]) {
      const u = await prisma.user.create({
        data: { name: `P4C2 ${alias}`, email, password: passHash, role, isActive: true, passwordVersion: 1 },
      });
      users[alias] = u;
      tokens[alias] = await issueSessionToken(prisma, u);
    }

    custA = await prisma.customer.create({
      data: { userId: users.custA.id, agentId: users.agent.id, phone: "9200000001", dob: new Date("1990-01-01"), address: "10 MG Rd" },
    });
    custB = await prisma.customer.create({
      data: { userId: users.custB.id, phone: "9200000002", dob: new Date("1992-01-01"), address: "20 Park St" },
    });
    const custErase = await prisma.customer.create({
      data: { userId: users.eraseUser.id, phone: "9200000003", dob: new Date("1991-05-05"), address: "30 Lake Rd", emergencyContact: "Mom 9999999999" },
    });

    autoPlan = await prisma.policyPlan.create({
      data: {
        code: `AUTO-4C2-${Date.now()}`,
        name: "Auto 4C2 Comprehensive",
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
    healthPlan = await prisma.policyPlan.create({
      data: {
        code: `HLTH-4C2-${Date.now()}`,
        name: "Health 4C2 Shield",
        policyType: "Health",
        description: "Test Health",
        baseAnnualRate: "12000.00",
        minCoverage: "300000.00",
        maxCoverage: "2500000.00",
        defaultDeductible: "5000.00",
        durationMonths: 12,
        isActive: true,
      },
    });

    const now = new Date();
    activeAutoPolicy = await prisma.policy.create({
      data: {
        customerId: custA.id,
        planId: autoPlan.id,
        policyNumber: `POL-4C2-AUTO-${Date.now()}`,
        policyType: "Auto",
        premiumAmount: "11800.00",
        netPremium: "10000.00",
        gstRateBps: 1800,
        gstAmount: "1800.00",
        coverageAmount: "500000.00",
        deductible: "2000.00",
        billingCycle: "ANNUAL",
        startDate: new Date(now.getTime() - 340 * DAY_MS),
        endDate: new Date(now.getTime() + 25 * DAY_MS),
        issuedAt: new Date(now.getTime() - 340 * DAY_MS),
        status: "ACTIVE",
        ncbPercent: 10,
      },
    });
    await prisma.policyNominee.create({
      data: { policyId: activeAutoPolicy.id, name: "Riya", relationship: "Spouse", dob: new Date("1992-03-03"), sharePercent: 100 },
    });

    claimPolicy = await prisma.policy.create({
      data: {
        customerId: custA.id,
        planId: healthPlan.id,
        policyNumber: `POL-4C2-CLM-${Date.now()}`,
        policyType: "Health",
        premiumAmount: "12000.00",
        netPremium: "12000.00",
        gstRateBps: 0,
        gstAmount: "0.00",
        coverageAmount: "500000.00",
        deductible: "5000.00",
        billingCycle: "ANNUAL",
        startDate: new Date(now.getTime() - 350 * DAY_MS),
        endDate: new Date(now.getTime() + 15 * DAY_MS),
        issuedAt: new Date(now.getTime() - 350 * DAY_MS),
        status: "ACTIVE",
        ncbPercent: 20,
      },
    });
    await prisma.claim.create({
      data: {
        policyId: claimPolicy.id,
        claimNumber: `CLM-4C2-${Date.now()}`,
        claimAmount: "25000.00",
        approvedAmount: "20000.00",
        reason: "Hospitalization",
        status: "PAID",
      },
    });

    // Policy attached to eraseUser to prove erasure retains financial records.
    const erasePol = await prisma.policy.create({
      data: {
        customerId: custErase.id,
        planId: healthPlan.id,
        policyNumber: `POL-4C2-ERS-${Date.now()}`,
        policyType: "Health",
        premiumAmount: "12000.00",
        coverageAmount: "300000.00",
        deductible: "5000.00",
        billingCycle: "ANNUAL",
        startDate: now,
        endDate: new Date(now.getTime() + 365 * DAY_MS),
        issuedAt: now,
        status: "ACTIVE",
      },
    });
    await prisma.premiumPayment.create({
      data: {
        policyId: erasePol.id,
        receiptNumber: `RCP-4C2-ERS-${Date.now()}`,
        billingPeriod: "2026",
        amount: "12000.00",
        paymentDate: now,
        paymentStatus: "PAID",
        paymentMethod: "CARD",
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

  it("enforces configurable free-look start basis (ISSUE_DATE vs START_DATE) at the exact boundary day and blocks non-ACTIVE", async () => {
    const now = new Date();
    const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const day30Ago = new Date(todayUtc - 30 * DAY_MS);
    const day31Ago = new Date(todayUtc - 31 * DAY_MS);

    // 1. ISSUE_DATE basis: issued exactly 30 days ago -> ALLOWED (boundary inclusive)
    await prisma.systemConfig.update({ where: { key: "policy.freelook_start_basis" }, data: { value: "ISSUE_DATE" } });
    const issueOkPol = await prisma.policy.create({
      data: {
        customerId: custA.id,
        planId: healthPlan.id,
        policyNumber: `POL-FL-OK-ISS-${Date.now()}`,
        policyType: "Health",
        premiumAmount: "10000.00",
        coverageAmount: "300000.00",
        deductible: "5000.00",
        billingCycle: "ANNUAL",
        startDate: day31Ago,
        issuedAt: day30Ago,
        endDate: new Date(todayUtc + 335 * DAY_MS),
        status: "ACTIVE",
      },
    });
    const okIss = await api(`/api/policies/${issueOkPol.id}/freelook-cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ reason: "Boundary day 30 from issue date" }),
    });
    assert.equal(okIss.status, 201);
    const okIssData = (await okIss.json()).data;
    assert.equal(okIssData.anchorBasis, "ISSUE_DATE");

    // 2. ISSUE_DATE basis: issued 31 days ago -> EXPIRED
    const issueExpPol = await prisma.policy.create({
      data: {
        customerId: custA.id,
        planId: healthPlan.id,
        policyNumber: `POL-FL-EXP-ISS-${Date.now()}`,
        policyType: "Health",
        premiumAmount: "10000.00",
        coverageAmount: "300000.00",
        deductible: "5000.00",
        billingCycle: "ANNUAL",
        startDate: new Date(todayUtc - 10 * DAY_MS),
        issuedAt: day31Ago,
        endDate: new Date(todayUtc + 335 * DAY_MS),
        status: "ACTIVE",
      },
    });
    const expIss = await api(`/api/policies/${issueExpPol.id}/freelook-cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ reason: "Boundary day 31 from issue date" }),
    });
    assert.equal(expIss.status, 400);
    assert.equal((await expIss.json()).code, "FREELOOK_EXPIRED");

    // 3. Switch basis to START_DATE -> same policy with startDate 10 days ago is now ALLOWED!
    await prisma.systemConfig.update({ where: { key: "policy.freelook_start_basis" }, data: { value: "START_DATE" } });
    const startOk = await api(`/api/policies/${issueExpPol.id}/freelook-cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ reason: "Now within 30d of start date" }),
    });
    assert.equal(startOk.status, 201);
    assert.equal((await startOk.json()).data.anchorBasis, "START_DATE");

    // 4. START_DATE basis: startDate 31 days ago (even though issued today) -> EXPIRED
    const startExpPol = await prisma.policy.create({
      data: {
        customerId: custA.id,
        planId: healthPlan.id,
        policyNumber: `POL-FL-EXP-ST-${Date.now()}`,
        policyType: "Health",
        premiumAmount: "10000.00",
        coverageAmount: "300000.00",
        deductible: "5000.00",
        billingCycle: "ANNUAL",
        startDate: day31Ago,
        issuedAt: now,
        endDate: new Date(todayUtc + 335 * DAY_MS),
        status: "ACTIVE",
      },
    });
    const expSt = await api(`/api/policies/${startExpPol.id}/freelook-cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ reason: "Day 31 from start date" }),
    });
    assert.equal(expSt.status, 400);
    assert.equal((await expSt.json()).code, "FREELOOK_EXPIRED");

    // 5. PENDING_PAYMENT policy rejected for free-look
    const pendPol = await prisma.policy.create({
      data: {
        customerId: custA.id,
        planId: healthPlan.id,
        policyNumber: `POL-FL-PEND-${Date.now()}`,
        policyType: "Health",
        premiumAmount: "10000.00",
        coverageAmount: "300000.00",
        deductible: "5000.00",
        billingCycle: "ANNUAL",
        startDate: now,
        issuedAt: now,
        endDate: new Date(todayUtc + 365 * DAY_MS),
        status: "PENDING_PAYMENT",
      },
    });
    const pendRes = await api(`/api/policies/${pendPol.id}/freelook-cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ reason: "Cannot cancel unpaid policy via free-look" }),
    });
    assert.equal(pendRes.status, 400);
    assert.equal((await pendRes.json()).code, "FREELOOK_NOT_ACTIVE");

    // Restore default ISSUE_DATE
    await prisma.systemConfig.update({ where: { key: "policy.freelook_start_basis" }, data: { value: "ISSUE_DATE" } });
  });

  it("renews policies with server-calculated NCB (claim-free increments, claim resets to 0%) and PENDING_PAYMENT", async () => {
    // Client-supplied premiumAmount rejected by strict schema
    const badRenew = await api(`/api/policies/${activeAutoPolicy.id}/renew`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.uw}` },
      body: JSON.stringify({ durationMonths: 12, premiumAmount: 1 }),
    });
    assert.equal(badRenew.status, 400);

    // Preview claim-free Auto policy (previous NCB 10% -> next 20%)
    const prevOk = await api(`/api/policies/${activeAutoPolicy.id}/renewal-preview`, {
      headers: { Authorization: `Bearer ${tokens.custA}` },
    });
    assert.equal(prevOk.status, 200);
    const preview = (await prevOk.json()).data;
    assert.equal(preview.claimFree, true);
    assert.equal(preview.previousNcbPercent, 10);
    assert.equal(preview.ncbPercent, 20);
    assert.ok(preview.ncbDiscountAmount > 0);
    assert.equal(preview.gstRateBps, 1800);

    // Renew -> PENDING_PAYMENT, nominees copied, schedule generated
    const renRes = await api(`/api/policies/${activeAutoPolicy.id}/renew`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.uw}` },
      body: JSON.stringify({ durationMonths: 12 }),
    });
    assert.equal(renRes.status, 201);
    const renewed = (await renRes.json()).data;
    assert.equal(renewed.status, "PENDING_PAYMENT");
    assert.equal(renewed.ncbPercent, 20);
    assert.equal(renewed.renewalSequence, 1);
    const nominees = await prisma.policyNominee.findMany({ where: { policyId: renewed.id } });
    assert.equal(nominees.length, 1);
    const schedules = await prisma.premiumSchedule.findMany({ where: { policyId: renewed.id } });
    assert.ok(schedules.length >= 1);

    // Policy WITH claim resets NCB from 20% -> 0%
    const claimPrev = await api(`/api/policies/${claimPolicy.id}/renewal-preview`, {
      headers: { Authorization: `Bearer ${tokens.uw}` },
    });
    assert.equal(claimPrev.status, 200);
    const cp = (await claimPrev.json()).data;
    assert.equal(cp.claimFree, false);
    assert.equal(cp.previousNcbPercent, 20);
    assert.equal(cp.ncbPercent, 0);
    assert.equal(cp.ncbDiscountAmount, 0);
    assert.equal(cp.gstRateBps, 0);
  });

  it("handles non-financial and repriced endorsements with maker-checker enforcement", async () => {
    // Non-financial address change by customer
    const addrRes = await api("/api/endorsements", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({
        policyId: activeAutoPolicy.id,
        endorsementType: "ADDRESS_CHANGE",
        requestedChanges: { address: "99 Residency Road, Bengaluru" },
        reason: "Relocated home address",
      }),
    });
    assert.equal(addrRes.status, 201);
    const endAddr = (await addrRes.json()).data;
    assert.equal(endAddr.isFinancial, false);

    // Customer cannot review own endorsement
    const custRev = await api(`/api/endorsements/${endAddr.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ status: "APPROVED" }),
    });
    assert.equal(custRev.status, 403);

    // IDOR: custB cannot submit endorsement on custA policy
    const idorRes = await api("/api/endorsements", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custB}` },
      body: JSON.stringify({
        policyId: activeAutoPolicy.id,
        endorsementType: "PHONE_CHANGE",
        requestedChanges: { phone: "9000000000" },
        reason: "Unauthorized attempt",
      }),
    });
    assert.equal(idorRes.status, 403);

    // UW approves address endorsement -> Customer.address updated
    const uwApp = await api(`/api/endorsements/${endAddr.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.uw}` },
      body: JSON.stringify({ status: "APPROVED", reviewNotes: "Verified proof" }),
    });
    assert.equal(uwApp.status, 200);
    const updatedCust = await prisma.customer.findUnique({ where: { id: custA.id } });
    assert.equal(updatedCust.address, "99 Residency Road, Bengaluru");

    // Financial coverage increase endorsement -> server computes positive delta + GST
    const covRes = await api("/api/endorsements", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.agent}` },
      body: JSON.stringify({
        policyId: activeAutoPolicy.id,
        endorsementType: "COVERAGE_CHANGE",
        requestedChanges: { coverageAmount: 800000 },
        reason: "Added vehicle accessories",
      }),
    });
    assert.equal(covRes.status, 201);
    const covEnd = (await covRes.json()).data;
    assert.equal(covEnd.isFinancial, true);
    assert.ok(covEnd.totalDelta > 0);
    assert.ok(covEnd.gstDelta > 0);

    const uwCov = await api(`/api/endorsements/${covEnd.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.uw}` },
      body: JSON.stringify({ status: "APPROVED", reviewNotes: "Risk accepted" }),
    });
    assert.equal(uwCov.status, 200);
    const adjSchedule = await prisma.premiumSchedule.findFirst({
      where: { policyId: activeAutoPolicy.id, billingPeriod: `END-${covEnd.requestNumber}` },
    });
    assert.ok(adjSchedule);
  });

  it("tracks grievances with SLA, escalation, messages, and auto-escalation job", async () => {
    const grvRes = await api("/api/grievances", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({
        policyId: activeAutoPolicy.id,
        category: "PAYMENT_ISSUE",
        priority: "NORMAL",
        subject: "Receipt delayed after bank transfer",
        description: "Transferred premium two days ago and awaiting confirmation receipt.",
      }),
    });
    assert.equal(grvRes.status, 201);
    const ticket = (await grvRes.json()).data;
    assert.equal(ticket.status, "OPEN");
    assert.equal(ticket.slaHours, 336);

    // Cross-customer IDOR blocked
    const badGet = await api(`/api/grievances/${ticket.id}`, {
      headers: { Authorization: `Bearer ${tokens.custB}` },
    });
    assert.equal(badGet.status, 403);

    // Force SLA breach in DB -> scheduled escalation job escalates it
    await prisma.grievanceTicket.update({
      where: { id: ticket.id },
      data: { slaDueAt: new Date(Date.now() - 5 * 60 * 60 * 1000) },
    });
    const { escalateOverdueGrievances } = require("../src/services/grievance.service");
    const escOut = await escalateOverdueGrievances();
    assert.ok(escOut.escalatedGrievances >= 1);

    const afterEsc = await (await api(`/api/grievances/${ticket.id}`, {
      headers: { Authorization: `Bearer ${tokens.custA}` },
    })).json();
    assert.equal(afterEsc.data.status, "ESCALATED");
    assert.equal(afterEsc.data.slaBreached, true);
    assert.ok(afterEsc.data.slaHoursRemaining < 0);

    // Staff resolves -> resolutionSummary required, then closes
    const badRes = await api(`/api/grievances/${ticket.id}/status`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.co}` },
      body: JSON.stringify({ status: "RESOLVED" }),
    });
    assert.equal(badRes.status, 400);

    const okRes = await api(`/api/grievances/${ticket.id}/status`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.co}` },
      body: JSON.stringify({ status: "RESOLVED", resolutionSummary: "Reconciled UTR and emailed verified receipt." }),
    });
    assert.equal(okRes.status, 200);
    assert.equal((await okRes.json()).data.status, "RESOLVED");

    const closeRes = await api(`/api/grievances/${ticket.id}/status`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.co}` },
      body: JSON.stringify({ status: "CLOSED" }),
    });
    assert.equal(closeRes.status, 200);
    assert.equal((await closeRes.json()).data.status, "CLOSED");
  });

  it("handles privacy consents, masked data export, and erasure preserving legally required records", async () => {
    // Essential consent cannot be revoked
    const badConsent = await api("/api/privacy/consents", {
      method: "PUT",
      headers: { Authorization: `Bearer ${tokens.eraseUser}` },
      body: JSON.stringify({ purpose: "SERVICE_ESSENTIAL", granted: false }),
    });
    assert.equal(badConsent.status, 400);

    // Optional consent toggled ON
    const okConsent = await api("/api/privacy/consents", {
      method: "PUT",
      headers: { Authorization: `Bearer ${tokens.eraseUser}` },
      body: JSON.stringify({ purpose: "MARKETING_EMAIL", granted: true }),
    });
    assert.equal(okConsent.status, 200);

    // Data export omits password/HMAC
    const expRes = await api("/api/privacy/export", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.eraseUser}` },
      body: JSON.stringify({}),
    });
    assert.equal(expRes.status, 200);
    const expText = await expRes.text();
    const expData = JSON.parse(expText).data;
    assert.equal(expText.includes("documentNumberHmac"), false);
    assert.equal(expText.includes('"password"'), false);
    assert.equal(expText.includes("passwordVersion"), false);
    assert.equal("password" in expData.account, false);

    // Submit erasure request
    const erRes = await api("/api/privacy/erasure", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.eraseUser}` },
      body: JSON.stringify({ reason: "Please anonymize my profile and stop marketing" }),
    });
    assert.equal(erRes.status, 201);
    const erReq = (await erRes.json()).data;

    // Customer cannot self-approve own erasure request
    const selfRev = await api(`/api/privacy/requests/${erReq.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.eraseUser}` },
      body: JSON.stringify({ status: "PARTIALLY_COMPLETED", reviewNotes: "Self approve attempt" }),
    });
    assert.equal(selfRev.status, 403);

    // Admin completes erasure -> PII anonymized, session revoked, policy & payment RETAINED!
    const admRev = await api(`/api/privacy/requests/${erReq.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.admin}` },
      body: JSON.stringify({ status: "PARTIALLY_COMPLETED", reviewNotes: "Profile anonymized per retention policy" }),
    });
    assert.equal(admRev.status, 200);
    const done = (await admRev.json()).data;
    assert.equal(done.retainedSummary.retainedCounts.policies, 1);
    assert.equal(done.retainedSummary.retainedCounts.payments, 1);

    const erasedUserDb = await prisma.user.findUnique({ where: { id: users.eraseUser.id } });
    assert.equal(erasedUserDb.isActive, false);
    assert.equal(erasedUserDb.passwordVersion, 2);
    assert.match(erasedUserDb.email, /@anonymized\.invalid$/);

    // Old token for erased user is immediately rejected
    const revokedRes = await api("/api/privacy/consents", {
      headers: { Authorization: `Bearer ${tokens.eraseUser}` },
    });
    assert.equal(revokedRes.status, 401);
  });

  it("serves public demo plans, server-side quote estimator, privacy notice, sitemap.xml & robots.txt without auth", async () => {
    const plansRes = await api("/api/public/plans");
    assert.equal(plansRes.status, 200);
    const plansBody = await plansRes.json();
    assert.match(plansBody.demoDisclaimer, /DEMO/i);
    assert.ok(plansBody.data.length >= 2);

    const quoteRes = await api("/api/public/quote", {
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
    assert.equal(quoteRes.status, 200);
    const qBody = await quoteRes.json();
    assert.equal(qBody.data.gst.ratePercent, 18);
    assert.ok(qBody.data.totalTermPremium > 0);

    const sitemapRes = await fetch(`${baseUrl}/sitemap.xml`);
    assert.equal(sitemapRes.status, 200);
    const sitemapText = await sitemapRes.text();
    assert.match(sitemapText, /<urlset/);
    assert.match(sitemapText, /\/products<\/loc>/);
    assert.match(sitemapText, /\/quote<\/loc>/);

    const robotsRes = await fetch(`${baseUrl}/robots.txt`);
    assert.equal(robotsRes.status, 200);
    assert.equal(robotsRes.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.match(await robotsRes.text(), /Disallow: \//);
  });
});
