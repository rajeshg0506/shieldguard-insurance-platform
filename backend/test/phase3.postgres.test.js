const { issueSessionToken } = require("./helpers/testSession");
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

describe("Phase 2 checks + Phase 3 real-PostgreSQL integration", { skip: !TEST_DB_URL }, () => {
  let prisma;
  let disconnectPrisma;
  let server;
  let baseUrl;
  let issueAccessToken;
  let users = {};
  let tokens = {};
  let customerA;
  let customerB;
  let policyA;
  let policyB;
  let docA;
  let docB;

  const expectedKeysByRole = {
    CUSTOMER: new Set([
      "role",
      "activeCover",
      "activePoliciesCount",
      "nextPremiumDue",
      "claimTimeline",
      "upcomingRenewals",
      "documents",
      "supportSummary",
      "unreadNotifications",
    ]),
    AGENT: new Set([
      "role",
      "myCustomersCount",
      "pendingProposals",
      "renewalsToFollowUp",
      "lapsedPolicies",
      "commissionSummary",
      "unreadNotifications",
    ]),
    UNDERWRITER: new Set([
      "role",
      "proposalQueue",
      "totalPending",
      "infoRequestedCount",
      "activePoliciesCount",
      "unreadNotifications",
    ]),
    CLAIMS_OFFICER: new Set([
      "role",
      "claimQueue",
      "singleApprovalLimit",
      "awaitingSecondApprovalCount",
      "pendingCount",
      "unreadNotifications",
    ]),
    FINANCE: new Set([
      "role",
      "collectionsTotal",
      "pendingVerificationQueue",
      "approvedUnpaidClaims",
      "refundsSummary",
      "reconciliationMismatches",
      "unreconciledPaidCount",
      "unreadNotifications",
    ]),
    ADMIN: new Set([
      "role",
      "businessTotals",
      "lossRatio",
      "usersSummary",
      "pendingInvitationsCount",
      "unassignedCustomersCount",
      "securityAlerts",
      "unreadNotifications",
    ]),
  };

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
    process.env.JWT_SECRET = "phase3-pg-test-secret-at-least-32-chars!!";
    process.env.BCRYPT_SALT_ROUNDS = "4";

    const envMod = require("../src/config/env");
    envMod.resetEnvCache();
    prisma = require("../src/config/prisma");
    disconnectPrisma = prisma.disconnectPrisma;
    ({ issueAccessToken } = require("../src/utils/session"));
    const bcrypt = require("bcrypt");
    const { createApp } = require("../src/app");

    const passHash = await bcrypt.hash(crypto.randomBytes(18).toString("hex") + "A1!", 4);

    await prisma.systemConfig.upsert({
      where: { key: "claims.single_approval_limit_inr" },
      update: { value: "50000" },
      create: {
        key: "claims.single_approval_limit_inr",
        value: "50000",
        description: "Claims above this INR amount require second approval",
      },
    });

    const roleDefs = [
      ["admin1", "ADMIN", "p3-admin1@test.local"],
      ["agent1", "AGENT", "p3-agent1@test.local"],
      ["uw1", "UNDERWRITER", "p3-uw1@test.local"],
      ["co1", "CLAIMS_OFFICER", "p3-co1@test.local"],
      ["co2", "CLAIMS_OFFICER", "p3-co2@test.local"],
      ["co3", "CLAIMS_OFFICER", "p3-co3@test.local"],
      ["fin1", "FINANCE", "p3-fin1@test.local"],
      ["fin2", "FINANCE", "p3-fin2@test.local"],
      ["custA", "CUSTOMER", "p3-custa@test.local"],
      ["custB", "CUSTOMER", "p3-custb@test.local"],
    ];

    for (const [alias, role, email] of roleDefs) {
      const u = await prisma.user.create({
        data: { name: `P3 ${alias}`, email, password: passHash, role, isActive: true, passwordVersion: 1 },
      });
      users[alias] = u;
      tokens[alias] = await issueSessionToken(prisma, u);
    }

    customerA = await prisma.customer.create({
      data: {
        userId: users.custA.id,
        agentId: users.agent1.id,
        phone: "9000000001",
        dob: new Date("1990-01-01"),
        address: "10 MG Road, Bengaluru",
      },
    });
    customerB = await prisma.customer.create({
      data: {
        userId: users.custB.id,
        agentId: users.agent1.id,
        phone: "9000000002",
        dob: new Date("1958-01-01"),
        address: "20 Park Street, Kolkata",
      },
    });

    policyA = await prisma.policy.create({
      data: {
        customerId: customerA.id,
        policyNumber: `POL-P3A-${Date.now()}`,
        policyType: "Health",
        premiumAmount: "24000.00",
        coverageAmount: "500000.00",
        deductible: "1000.00",
        billingCycle: "ANNUAL",
        startDate: new Date("2026-01-01"),
        endDate: new Date("2027-12-31"),
        status: "ACTIVE",
        createdById: users.uw1.id,
      },
    });
    policyB = await prisma.policy.create({
      data: {
        customerId: customerB.id,
        policyNumber: `POL-P3B-${Date.now()}`,
        policyType: "Auto",
        premiumAmount: "18000.00",
        coverageAmount: "300000.00",
        deductible: "2000.00",
        billingCycle: "ANNUAL",
        startDate: new Date("2026-01-01"),
        endDate: new Date("2027-12-31"),
        status: "ACTIVE",
        createdById: users.uw1.id,
      },
    });

    const uploadDir = path.resolve(__dirname, "../uploads");
    fs.mkdirSync(uploadDir, { recursive: true });
    docA = await prisma.document.create({
      data: {
        customerId: customerA.id,
        policyId: policyA.id,
        uploadedById: users.fin1.id,
        fileName: "proof-a.pdf",
        storedName: `p3-proof-a-${Date.now()}.pdf`,
        filePath: path.join(uploadDir, `p3-proof-a-${Date.now()}.pdf`),
        mimeType: "application/pdf",
        fileSize: 128,
        category: "PAYMENT",
      },
    });
    docB = await prisma.document.create({
      data: {
        customerId: customerB.id,
        policyId: policyB.id,
        uploadedById: users.fin1.id,
        fileName: "proof-b.pdf",
        storedName: `p3-proof-b-${Date.now()}.pdf`,
        filePath: path.join(uploadDir, `p3-proof-b-${Date.now()}.pdf`),
        mimeType: "application/pdf",
        fileSize: 128,
        category: "PAYMENT",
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

  it("isolates all 6 role dashboard endpoints and returns 403 for cross-role access", async () => {
    const endpoints = [
      ["CUSTOMER", "custA", "/api/dashboard/customer"],
      ["AGENT", "agent1", "/api/dashboard/agent"],
      ["UNDERWRITER", "uw1", "/api/dashboard/underwriter"],
      ["CLAIMS_OFFICER", "co1", "/api/dashboard/claims-officer"],
      ["FINANCE", "fin1", "/api/dashboard/finance"],
      ["ADMIN", "admin1", "/api/dashboard/admin"],
    ];

    for (const [role, alias, route] of endpoints) {
      // Allowed own route + dispatcher match exact key set
      const own = await api(route, { headers: { Authorization: `Bearer ${tokens[alias]}` } });
      assert.equal(own.status, 200, `${role} should access ${route}`);
      const ownData = (await own.json()).data;
      assert.equal(ownData.role, role);
      const actualKeys = Object.keys(ownData).sort();
      const expectedKeys = [...expectedKeysByRole[role]].sort();
      assert.deepEqual(actualKeys, expectedKeys, `Key mismatch for ${role} dashboard`);

      const dispatched = await api("/api/dashboard", { headers: { Authorization: `Bearer ${tokens[alias]}` } });
      assert.equal(dispatched.status, 200);
      assert.deepEqual(Object.keys((await dispatched.json()).data).sort(), expectedKeys);

      // Every other role's dashboard route MUST return 403
      for (const [otherRole, , otherRoute] of endpoints) {
        if (otherRole === role) continue;
        const denied = await api(otherRoute, { headers: { Authorization: `Bearer ${tokens[alias]}` } });
        assert.equal(denied.status, 403, `${role} must receive 403 on ${otherRoute}`);
      }
    }
  });

  it("blocks deactivating or demoting the last active ADMIN account", async () => {
    const selfDeact = await api(`/api/admin/users/${users.admin1.id}/status`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.admin1}` },
      body: JSON.stringify({ isActive: false }),
    });
    assert.equal(selfDeact.status, 400);

    const demote = await api(`/api/admin/users/${users.admin1.id}/role`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.admin1}` },
      body: JSON.stringify({ role: "AGENT" }),
    });
    assert.equal(demote.status, 400);
    assert.match((await demote.json()).message, /last active ADMIN/i);
  });

  it("validates SystemConfig bounds, audits updates, and snapshots claim approval limit at creation", async () => {
    // Reject invalid values
    const badRange = await api("/api/admin/config/claims.single_approval_limit_inr", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.admin1}` },
      body: JSON.stringify({ value: "10" }),
    });
    assert.equal(badRange.status, 400);

    const badInt = await api("/api/admin/config/policy.grace_days_monthly", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.admin1}` },
      body: JSON.stringify({ value: "15.5" }),
    });
    assert.equal(badInt.status, 400);

    const unknownKey = await api("/api/admin/config/does.not.exist", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.admin1}` },
      body: JSON.stringify({ value: "1" }),
    });
    assert.equal(unknownKey.status, 404);

    // Create Claim 1 while limit is 50000
    const c1Res = await api("/api/claims", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({
        policyId: policyA.id,
        claimAmount: 60000,
        incidentDate: "2026-06-15",
        reason: "Hospitalization claim created under 50k limit",
      }),
    });
    assert.equal(c1Res.status, 201);
    const c1 = (await c1Res.json()).data;
    assert.equal(c1.approvalLimitSnapshot, 50000);

    // Raise config limit to 100000 -> MUST NOT alter existing claim's snapshot
    const raiseRes = await api("/api/admin/config/claims.single_approval_limit_inr", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.admin1}` },
      body: JSON.stringify({ value: "100000" }),
    });
    assert.equal(raiseRes.status, 200);

    const cfgAudit = await prisma.auditLog.findFirst({
      where: { action: "CONFIG_UPDATED", entityType: "SystemConfig" },
      orderBy: { createdAt: "desc" },
    });
    assert.ok(cfgAudit);

    // Claim 2 created AFTER config change gets 100000 snapshot
    const c2Res = await api("/api/claims", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.custA}` },
      body: JSON.stringify({
        policyId: policyA.id,
        claimAmount: 60000,
        incidentDate: "2026-07-01",
        reason: "Second claim created under 100k limit",
      }),
    });
    assert.equal(c2Res.status, 201);
    const c2 = (await c2Res.json()).data;
    assert.equal(c2.approvalLimitSnapshot, 100000);

    // c1 (60k > 50k snapshot) still requires second approval
    const c1Rev1 = await api(`/api/claims/${c1.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.co1}` },
      body: JSON.stringify({ status: "APPROVED", approvedAmount: 60000 }),
    });
    assert.equal(c1Rev1.status, 200);
    assert.equal((await c1Rev1.json()).data.status, "SECOND_APPROVAL_REQUIRED");

    // c2 (60k <= 100k snapshot) approves in one step
    const c2Rev = await api(`/api/claims/${c2.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.co1}` },
      body: JSON.stringify({ status: "APPROVED", approvedAmount: 60000 }),
    });
    assert.equal(c2Rev.status, 200);
    assert.equal((await c2Rev.json()).data.status, "APPROVED");

    // If second approver (co2) changes c1's approved amount -> approval restarts with co2 as firstApprover
    const c1Restart = await api(`/api/claims/${c1.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.co2}` },
      body: JSON.stringify({ status: "APPROVED", approvedAmount: 55000, reviewNotes: "Revised down" }),
    });
    assert.equal(c1Restart.status, 200);
    const restartedBody = (await c1Restart.json()).data;
    assert.equal(restartedBody.approvalRestarted, true);
    assert.equal(restartedBody.status, "SECOND_APPROVAL_REQUIRED");
    assert.equal(restartedBody.firstApproverId, users.co2.id);
    assert.equal(restartedBody.firstApprovedAmount, 55000);
    assert.equal(restartedBody.secondApproverId, null);

    // co2 cannot confirm their own restarted amount
    const selfConfirm = await api(`/api/claims/${c1.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.co2}` },
      body: JSON.stringify({ status: "APPROVED", approvedAmount: 55000 }),
    });
    assert.equal(selfConfirm.status, 403);

    // co3 confirms the exact 55000 amount -> APPROVED with both amounts persisted
    const finalApp = await api(`/api/claims/${c1.id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.co3}` },
      body: JSON.stringify({ status: "APPROVED", approvedAmount: 55000 }),
    });
    assert.equal(finalApp.status, 200);
    const finalData = (await finalApp.json()).data;
    assert.equal(finalData.status, "APPROVED");
    assert.equal(finalData.firstApproverId, users.co2.id);
    assert.equal(finalData.firstApprovedAmount, 55000);
    assert.equal(finalData.secondApproverId, users.co3.id);
    assert.equal(finalData.secondApprovedAmount, 55000);
  });

  it("rejects offline payment proof documents belonging to a different customer", async () => {
    const crossDoc = await api("/api/payments/offline", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.fin1}` },
      body: JSON.stringify({
        policyId: policyA.id,
        billingPeriod: "2026",
        paymentMethod: "BANK_TRANSFER",
        transactionRef: "UTR-CROSS-001",
        proofDocumentId: docB.id, // belongs to Customer B, NOT Customer A!
      }),
    });
    assert.equal(crossDoc.status, 400);
    assert.match((await crossDoc.json()).message, /belong to this policyholder/i);

    const sameDoc = await api("/api/payments/offline", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.fin1}` },
      body: JSON.stringify({
        policyId: policyA.id,
        billingPeriod: "2026",
        paymentMethod: "BANK_TRANSFER",
        transactionRef: "UTR-VALID-001",
        proofDocumentId: docA.id,
      }),
    });
    assert.equal(sameDoc.status, 201);
    const paymentId = (await sameDoc.json()).data.id;

    // Different FINANCE user verifies -> PAID
    const verify = await api(`/api/payments/${paymentId}/verify-offline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.fin2}` },
      body: JSON.stringify({ notes: "Matched bank statement" }),
    });
    assert.equal(verify.status, 200);
    assert.equal((await verify.json()).data.paymentStatus, "PAID");
  });
});
