const { issueSessionToken } = require("./helpers/testSession");
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

describe("Phase 4A real-PostgreSQL workflows & Check #1 separation", { skip: !TEST_DB_URL }, () => {
  let prisma;
  let disconnectPrisma;
  let server;
  let baseUrl;
  let issueAccessToken;
  let syncPremiumSchedules;
  let sendPremiumReminders;
  let toMinorUnits;
  let users = {};
  let tokens = {};
  let custA;
  let custB;
  let healthPlan;
  let autoPlan;
  let docA;
  let docB;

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
    process.env.JWT_SECRET = "phase4a-pg-test-secret-at-least-32-chars!";
    process.env.BCRYPT_SALT_ROUNDS = "4";

    const envMod = require("../src/config/env");
    envMod.resetEnvCache();
    prisma = require("../src/config/prisma");
    disconnectPrisma = prisma.disconnectPrisma;
    ({ issueAccessToken } = require("../src/utils/session"));
    ({ syncPremiumSchedules, sendPremiumReminders } = require("../src/services/schedule.service"));
    ({ toMinorUnits } = require("../src/utils/money"));
    const bcrypt = require("bcrypt");
    const { createApp } = require("../src/app");

    const passHash = await bcrypt.hash(crypto.randomBytes(18).toString("hex") + "A1!", 4);

    // Ensure GST & 4A SystemConfig keys match defaults (0% Health/Life, 18% Auto)
    const configs = [
      ["gst.health_individual_bps", "0", "Health GST 0% exempt"],
      ["gst.life_individual_bps", "0", "Life GST 0% exempt"],
      ["gst.auto_bps", "1800", "Auto GST 18%"],
      ["quote.expiry_days", "7", "Quote expiry days"],
      ["policy.grace_days_monthly", "15", "Monthly grace days"],
      ["policy.grace_days_other", "30", "Other grace days"],
      ["policy.reminder_days_before_due", "7", "Reminder days before due"],
      ["policy.revival_window_days", "180", "Revival window days"],
    ];
    for (const [key, value, description] of configs) {
      await prisma.systemConfig.upsert({
        where: { key },
        update: { value },
        create: { key, value, description },
      });
    }

    const roleDefs = [
      ["admin", "ADMIN", "p4a-admin@test.local"],
      ["agent", "AGENT", "p4a-agent@test.local"],
      ["uw1", "UNDERWRITER", "p4a-uw1@test.local"],
      ["uw2", "UNDERWRITER", "p4a-uw2@test.local"],
      ["custA", "CUSTOMER", "p4a-custa@test.local"],
      ["custB", "CUSTOMER", "p4a-custb@test.local"],
    ];

    for (const [alias, role, email] of roleDefs) {
      const u = await prisma.user.create({
        data: { name: `P4A ${alias}`, email, password: passHash, role, isActive: true, passwordVersion: 1 },
      });
      users[alias] = u;
      tokens[alias] = await issueSessionToken(prisma, u);
    }

    custA = await prisma.customer.create({
      data: {
        userId: users.custA.id,
        agentId: users.agent.id,
        phone: "9800000001",
        dob: new Date("1990-05-10"),
        address: "100 Indiranagar, Bengaluru",
      },
    });
    custB = await prisma.customer.create({
      data: {
        userId: users.custB.id,
        agentId: users.agent.id,
        phone: "9800000002",
        dob: new Date("1988-02-15"),
        address: "200 Bandra, Mumbai",
      },
    });

    healthPlan = await prisma.policyPlan.create({
      data: {
        code: `HLTH-P4A-${Date.now()}`,
        name: "Health Care Demo",
        policyType: "Health",
        description: "Individual health plan (0% GST exempt)",
        baseAnnualRate: "10000.00",
        minCoverage: "200000.00",
        maxCoverage: "2000000.00",
        defaultDeductible: "5000.00",
        durationMonths: 12,
        isActive: true,
      },
    });
    autoPlan = await prisma.policyPlan.create({
      data: {
        code: `AUTO-P4A-${Date.now()}`,
        name: "Auto Shield Demo",
        policyType: "Auto",
        description: "Motor plan (18% GST)",
        baseAnnualRate: "8000.00",
        minCoverage: "100000.00",
        maxCoverage: "1500000.00",
        defaultDeductible: "2000.00",
        durationMonths: 12,
        isActive: true,
      },
    });

    const uploadDir = path.resolve(__dirname, "../uploads");
    fs.mkdirSync(uploadDir, { recursive: true });
    docA = await prisma.document.create({
      data: {
        customerId: custA.id,
        uploadedById: users.custA.id,
        fileName: "pan-a.pdf",
        storedName: `p4a-doc-a-${Date.now()}.pdf`,
        filePath: path.join(uploadDir, `p4a-doc-a-${Date.now()}.pdf`),
        mimeType: "application/pdf",
        fileSize: 256,
        category: "KYC",
      },
    });
    docB = await prisma.document.create({
      data: {
        customerId: custB.id,
        uploadedById: users.custB.id,
        fileName: "pan-b.pdf",
        storedName: `p4a-doc-b-${Date.now()}.pdf`,
        filePath: path.join(uploadDir, `p4a-doc-b-${Date.now()}.pdf`),
        mimeType: "application/pdf",
        fileSize: 256,
        category: "KYC",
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

  it("prices quotes server-side with configurable GST (Health 0% vs Auto 18%) and blocks client price fields", async () => {
    // Reject client-supplied price/premium fields via .strict()
    const tampered = await api("/api/quotes", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({
        planId: healthPlan.id,
        coverageAmount: 500000,
        age: 34,
        billingCycle: "MONTHLY",
        durationMonths: 12,
        totalTermPremium: 1,
      }),
    });
    assert.equal(tampered.status, 400);

    // Health quote -> 0% GST (exempt since 22 Sep 2025)
    const healthRes = await api("/api/quotes", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({
        planId: healthPlan.id,
        coverageAmount: 500000,
        age: 34,
        billingCycle: "MONTHLY",
        durationMonths: 12,
        deductible: 5000,
        addOnCodes: ["CRITICAL_ILLNESS"],
      }),
    });
    assert.equal(healthRes.status, 201);
    const hq = (await healthRes.json()).data;
    assert.equal(hq.gstRateBps, 0);
    assert.equal(hq.gstAmount, 0);
    assert.equal(hq.taxableAmount, hq.totalTermPremium);
    assert.equal(hq.installments, 12);

    // Auto quote -> 18% GST
    const autoRes = await api("/api/quotes", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({
        planId: autoPlan.id,
        coverageAmount: 500000,
        age: 34,
        billingCycle: "QUARTERLY",
        durationMonths: 12,
        addOnCodes: ["ZERO_DEPRECIATION"],
      }),
    });
    assert.equal(autoRes.status, 201);
    const aq = (await autoRes.json()).data;
    assert.equal(aq.gstRateBps, 1800);
    assert.ok(aq.gstAmount > 0);
    assert.equal(
      toMinorUnits(aq.taxableAmount) + toMinorUnits(aq.gstAmount),
      toMinorUnits(aq.totalTermPremium)
    );
  });

  it("enforces full 4A flow: Quote -> KYC -> Proposal + Nominees -> Underwriting -> Different-UW Issuance (PENDING_PAYMENT) -> Schedule -> Lapse -> Revival -> Reminders", async () => {
    // 1. Save a Health quote
    const qRes = await api("/api/quotes", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({
        planId: healthPlan.id,
        coverageAmount: 400000,
        age: 36,
        billingCycle: "MONTHLY",
        durationMonths: 12,
      }),
    });
    assert.equal(qRes.status, 201);
    const quote = (await qRes.json()).data;

    // 2. Nominee validations (sum !== 100 rejected, minor without guardian rejected)
    const badShare = await api("/api/proposals", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({
        quoteId: quote.id,
        nominees: [{ name: "Meera", relationship: "Spouse", dob: "1992-01-01", sharePercent: 60 }],
      }),
    });
    assert.equal(badShare.status, 400);

    const minorNoGuardian = await api("/api/proposals", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({
        quoteId: quote.id,
        nominees: [{ name: "Kid", relationship: "Child", dob: "2018-01-01", sharePercent: 100 }],
      }),
    });
    assert.equal(minorNoGuardian.status, 400);

    // 3. Valid proposal from quote with declarations & valid nominees totaling 100%
    const propRes = await api("/api/proposals", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({
        quoteId: quote.id,
        declarations: {
          preExistingConditions: false,
          smoker: false,
          hospitalizedLast5Years: false,
          existingPoliciesCount: 1,
          assetCondition: "NA",
        },
        nominees: [
          { name: "Meera", relationship: "Spouse", dob: "1992-01-01", sharePercent: 60 },
          { name: "Aarav Jr", relationship: "Child", dob: "2018-01-01", sharePercent: 40, guardianName: "Meera" },
        ],
      }),
    });
    assert.equal(propRes.status, 201);
    const proposal = (await propRes.json()).data;
    assert.equal(proposal.nominees.length, 2);

    // Quote cannot be converted twice
    const dupQuote = await api("/api/proposals", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ quoteId: quote.id }),
    });
    assert.equal(dupQuote.status, 409);

    // 4. Proposal approval BLOCKED before KYC is VERIFIED
    const noKycApprove = await api(`/api/proposals/${proposal.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.uw1}` },
      body: JSON.stringify({ status: "APPROVED" }),
    });
    assert.equal(noKycApprove.status, 400);
    assert.equal((await noKycApprove.json()).code, "KYC_REQUIRED");

    // 5. KYC cross-customer document rejected
    const badKycDoc = await api("/api/kyc", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({
        documentType: "PAN",
        documentNumber: "ABCDE1234F",
        documentId: docB.id,
      }),
    });
    assert.equal(badKycDoc.status, 400);

    // Valid KYC submission (number MUST be masked in DB & response)
    const kycSubRes = await api("/api/kyc", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({
        documentType: "PAN",
        documentNumber: "ABCDE1234F",
        documentId: docA.id,
      }),
    });
    assert.equal(kycSubRes.status, 201);
    const kyc = (await kycSubRes.json()).data;
    assert.equal(kyc.status, "SUBMITTED");
    assert.equal(kyc.documentNumberMasked.includes("ABCDE1234F"), false);
    assert.equal(kyc.documentNumberMasked, "ABXXXX234F");

    // UNDERWRITER verifies KYC
    const kycVerRes = await api(`/api/kyc/${kyc.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.uw1}` },
      body: JSON.stringify({ status: "VERIFIED" }),
    });
    assert.equal(kycVerRes.status, 200);
    assert.equal((await kycVerRes.json()).data.status, "VERIFIED");

    // 6. Now uw1 approves the proposal
    const approveRes = await api(`/api/proposals/${proposal.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.uw1}` },
      body: JSON.stringify({ status: "APPROVED", reviewNotes: "Clean declarations & KYC verified" }),
    });
    assert.equal(approveRes.status, 200);

    // 7. CHECK #1: The SAME UNDERWRITER (uw1) who approved the proposal CANNOT issue its policy!
    const sameUwIssue = await api(`/api/proposals/${proposal.id}/issue-policy`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.uw1}` },
      body: JSON.stringify({}),
    });
    assert.equal(sameUwIssue.status, 403);
    assert.equal((await sameUwIssue.json()).code, "SELF_APPROVAL_BLOCKED");

    const sameUwDirect = await api("/api/policies", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.uw1}` },
      body: JSON.stringify({ proposalId: proposal.id }),
    });
    assert.equal(sameUwDirect.status, 403);

    // ADMIN and AGENT also blocked
    assert.equal(
      (await api(`/api/proposals/${proposal.id}/issue-policy`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.admin}` },
        body: JSON.stringify({}),
      })).status,
      403
    );
    assert.equal(
      (await api(`/api/proposals/${proposal.id}/issue-policy`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.agent}` },
        body: JSON.stringify({}),
      })).status,
      403
    );

    // A DIFFERENT UNDERWRITER (uw2) succeeds -> status MUST be PENDING_PAYMENT (never ACTIVE!)
    const issueRes = await api(`/api/proposals/${proposal.id}/issue-policy`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.uw2}` },
      body: JSON.stringify({}),
    });
    assert.equal(issueRes.status, 201);
    const policy = (await issueRes.json()).data;
    assert.equal(policy.status, "PENDING_PAYMENT");
    assert.equal(policy.proposalId, proposal.id);
    assert.equal(policy.approvedById, users.uw1.id);
    assert.equal(policy.createdById, users.uw2.id);

    // Nominees copied to PolicyNominee
    const nomRes = await api(`/api/policies/${policy.id}/nominees`, {
      headers: { Authorization: `Bearer ${tokens.custA}` },
    });
    assert.equal(nomRes.status, 200);
    assert.equal((await nomRes.json()).data.length, 2);

    // Update nominees (must still total 100%)
    const badNomPut = await api(`/api/policies/${policy.id}/nominees`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({
        nominees: [{ name: "Solo", relationship: "Spouse", dob: "1991-01-01", sharePercent: 50 }],
      }),
    });
    assert.equal(badNomPut.status, 400);

    // PremiumSchedule rows sum to EXACT policy.premiumAmount (BigInt minor units)
    const schedRes = await api(`/api/policies/${policy.id}/schedule`, {
      headers: { Authorization: `Bearer ${tokens.custA}` },
    });
    assert.equal(schedRes.status, 200);
    const schedule = (await schedRes.json()).data;
    assert.equal(schedule.length, 12);
    const sumUnits = schedule.reduce((s, r) => s + toMinorUnits(r.amount), 0n);
    assert.equal(sumUnits, toMinorUnits(policy.premiumAmount));
    assert.equal(schedule[0].status, "DUE");
    assert.equal(schedule[1].status, "UPCOMING");

    // Reminder job queues email & increments reminderCount
    const rem = await sendPremiumReminders(new Date());
    assert.ok(rem.remindersSent >= 1);
    const firstAfterRem = await prisma.premiumSchedule.findUnique({ where: { id: schedule[0].id } });
    assert.equal(firstAfterRem.reminderCount, 1);

    // Grace -> Lapse transition
    const afterDue = new Date(new Date(schedule[0].dueDate).getTime() + 2 * 24 * 60 * 60 * 1000);
    const graceRun = await syncPremiumSchedules(afterDue);
    assert.ok(graceRun.movedToGrace >= 1);
    const inGrace = await prisma.premiumSchedule.findUnique({ where: { id: schedule[0].id } });
    assert.equal(inGrace.status, "GRACE");

    const afterGrace = new Date(new Date(schedule[0].graceUntil).getTime() + 2 * 24 * 60 * 60 * 1000);
    const lapseRun = await syncPremiumSchedules(afterGrace);
    assert.ok(lapseRun.lapsedPolicies >= 1);
    const lapsedPolicy = await prisma.policy.findUnique({ where: { id: policy.id } });
    assert.equal(lapsedPolicy.status, "LAPSED");

    // Revival by UNDERWRITER moves LAPSED -> PENDING_PAYMENT (never straight to ACTIVE)
    const reviveRes = await api(`/api/policies/${policy.id}/revive`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.uw2}` },
      body: JSON.stringify({ notes: "Customer requested revival within window" }),
    });
    assert.equal(reviveRes.status, 200);
    assert.equal((await reviveRes.json()).data.status, "PENDING_PAYMENT");

    // 8. 4A Follow-up: Revival AFTER the revival window is rejected
    await prisma.policy.update({
      where: { id: policy.id },
      data: {
        status: "LAPSED",
        lapsedAt: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
      },
    });
    const lateRevive = await api(`/api/policies/${policy.id}/revive`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.uw2}` },
      body: JSON.stringify({ notes: "Attempted revival past window" }),
    });
    assert.equal(lateRevive.status, 400);
    assert.match((await lateRevive.json()).message, /window.*expired/i);

    // 9. 4A Follow-up: Expired quote & cross-customer quote rejected
    const expQuote = await prisma.quote.create({
      data: {
        quoteNumber: `QTE-EXP-${Date.now()}`,
        customerId: custA.id,
        planId: healthPlan.id,
        createdById: users.custA.id,
        policyType: "Health",
        coverageAmount: "400000.00",
        deductible: "5000.00",
        insuredAge: 35,
        billingCycle: "ANNUAL",
        durationMonths: 12,
        gstRateBps: 0,
        basePremium: "10000.00",
        taxableAmount: "10000.00",
        gstAmount: "0.00",
        annualPremium: "10000.00",
        totalTermPremium: "10000.00",
        installments: 1,
        perInstallmentAmount: "10000.00",
        breakdown: {},
        status: "ACTIVE",
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    const useExp = await api("/api/proposals", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ quoteId: expQuote.id }),
    });
    assert.equal(useExp.status, 400);
    assert.match((await useExp.json()).message, /expired/i);
    assert.equal((await prisma.quote.findUnique({ where: { id: expQuote.id } })).status, "EXPIRED");

    // Active quote belonging to custA cannot be used by custB
    const custAQuoteRes = await api("/api/quotes", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ planId: healthPlan.id, coverageAmount: 300000, age: 30, billingCycle: "ANNUAL", durationMonths: 12 }),
    });
    const custAQuote = (await custAQuoteRes.json()).data;
    const stealQuote = await api("/api/proposals", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custB}` },
      body: JSON.stringify({ quoteId: custAQuote.id }),
    });
    assert.equal(stealQuote.status, 400);

    // 10. 4A Follow-up: Full KYC document number ABSENT from DB, AuditLog, Notification & logs;
    // keyed HMAC blocks duplicate PAN on another customer!
    const rawPan = "ABCDE1234F";
    const storedKyc = await prisma.kycRecord.findUnique({ where: { customerId: custA.id } });
    assert.ok(storedKyc.documentNumberHmac);
    assert.equal(storedKyc.documentNumberHmac.length, 64);
    assert.equal(JSON.stringify(storedKyc).includes(rawPan), false);

    const allAudits = await prisma.auditLog.findMany({ where: { entityType: "KycRecord" } });
    assert.equal(JSON.stringify(allAudits).includes(rawPan), false);

    const allNotifs = await prisma.notification.findMany({ where: { entityType: "KycRecord" } });
    assert.equal(JSON.stringify(allNotifs).includes(rawPan), false);

    const logLines = [];
    const origLog = console.log;
    console.log = (m) => logLines.push(String(m));
    let dupStatus;
    try {
      const dupKyc = await api("/api/kyc", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.custB}` },
        body: JSON.stringify({ documentType: "PAN", documentNumber: rawPan, documentId: docB.id }),
      });
      dupStatus = dupKyc.status;
    } finally {
      console.log = origLog;
    }
    assert.equal(dupStatus, 409);
    assert.equal(logLines.join("\n").includes(rawPan), false);

    // 11. 4A Follow-up: GST per product type (Life 0%, Home 18%, Travel 18%, unknown type fails closed)
    for (const [k, v] of [
      ["gst.life_individual_bps", "0"],
      ["gst.home_bps", "1800"],
      ["gst.travel_bps", "1800"],
    ]) {
      await prisma.systemConfig.upsert({ where: { key: k }, update: { value: v }, create: { key: k, value: v, description: k } });
    }
    for (const [type, expectedBps] of [
      ["Life", 0],
      ["Home", 1800],
      ["Travel", 1800],
    ]) {
      const pl = await prisma.policyPlan.create({
        data: {
          code: `${type.toUpperCase()}-P4A-${Date.now()}`,
          name: `${type} Demo`,
          policyType: type,
          description: `${type} plan`,
          baseAnnualRate: "10000.00",
          minCoverage: "100000.00",
          maxCoverage: "1000000.00",
          defaultDeductible: "0.00",
          durationMonths: 12,
          isActive: true,
        },
      });
      const r = await api("/api/quotes", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.custA}` },
        body: JSON.stringify({ planId: pl.id, coverageAmount: 200000, age: 30, billingCycle: "ANNUAL", durationMonths: 12 }),
      });
      assert.equal(r.status, 201);
      assert.equal((await r.json()).data.gstRateBps, expectedBps);
    }

    const unknownPlan = await prisma.policyPlan.create({
      data: {
        code: `PET-P4A-${Date.now()}`,
        name: "Pet Demo",
        policyType: "Pet",
        description: "Unmapped GST type",
        baseAnnualRate: "5000.00",
        minCoverage: "50000.00",
        maxCoverage: "200000.00",
        defaultDeductible: "0.00",
        durationMonths: 12,
        isActive: true,
      },
    });
    const unknownRes = await api("/api/quotes", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({ planId: unknownPlan.id, coverageAmount: 50000, age: 30, billingCycle: "ANNUAL", durationMonths: 12 }),
    });
    assert.equal(unknownRes.status, 400);
  });
});
