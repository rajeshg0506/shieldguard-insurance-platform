const { issueSessionToken } = require("./helpers/testSession");
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");

const testDbUrl = process.env.TEST_DATABASE_URL;
const shouldRun = Boolean(testDbUrl);

if (shouldRun) {
  if (testDbUrl === process.env.DATABASE_URL) {
    throw new Error("Refusing to run integration tests against DATABASE_URL");
  }
  const parsed = new URL(testDbUrl);
  const dbName = parsed.pathname.replace(/^\//, "");
  if (!dbName.endsWith("_test")) {
    throw new Error(`TEST_DATABASE_URL database name must end with '_test' (got '${dbName}')`);
  }

  process.env.NODE_ENV = "test";
  process.env.DATABASE_URL = testDbUrl;
  process.env.JWT_SECRET = process.env.JWT_SECRET || "integration-test-secret-32-chars-min!";
  process.env.BCRYPT_SALT_ROUNDS = "4";
}

describe(
  "Real PostgreSQL HTTP concurrency & security tests",
  { skip: !shouldRun ? "Set TEST_DATABASE_URL ending in _test to run" : false },
  () => {
    let server;
    let baseUrl;
    let prisma;
    let issueAccessToken;
    let hash;
    let adminToken;
    let agentToken;
    let customerToken;
    let assignedCustomerId;
    let unassignedCustomerId;
    let activePolicyId;
    let expiredPolicyId;
    let reviewClaimId;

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
      prisma = require("../src/config/prisma");
      ({ issueAccessToken } = require("../src/utils/session"));
      const { createApp } = require("../src/app");

      hash = await bcrypt.hash("TestPass1234!", 4);

      const admin = await prisma.user.create({
        data: {
          name: "PG Admin",
          email: "pg-admin@test.local",
          password: hash,
          role: "ADMIN",
        },
      });

      const agent = await prisma.user.create({
        data: {
          name: "PG Agent",
          email: "pg-agent@test.local",
          password: hash,
          role: "AGENT",
        },
      });

      const assignedUser = await prisma.user.create({
        data: {
          name: "PG Assigned Customer",
          email: "pg-cust1@test.local",
          password: hash,
          role: "CUSTOMER",
          customer: {
            create: {
              agentId: agent.id,
              phone: "555-1001",
              dob: new Date("1990-01-01"),
              address: "10 Test Road",
            },
          },
        },
        include: { customer: true },
      });

      const unassignedUser = await prisma.user.create({
        data: {
          name: "PG Unassigned Customer",
          email: "pg-cust2@test.local",
          password: hash,
          role: "CUSTOMER",
          customer: {
            create: {
              agentId: null,
              phone: "555-1002",
              dob: new Date("1992-02-02"),
              address: "20 Test Road",
            },
          },
        },
        include: { customer: true },
      });

      assignedCustomerId = assignedUser.customer.id;
      unassignedCustomerId = unassignedUser.customer.id;

      const activePolicy = await prisma.policy.create({
        data: {
          customerId: assignedCustomerId,
          policyNumber: "POL-PG-ACTIVE-1",
          policyType: "Health",
          premiumAmount: "1200.00",
          coverageAmount: "50000.00",
          deductible: "500.00",
          billingCycle: "QUARTERLY",
          startDate: new Date("2026-01-01"),
          endDate: new Date("2027-06-30"),
          status: "ACTIVE",
        },
      });

      const expiredPolicy = await prisma.policy.create({
        data: {
          customerId: assignedCustomerId,
          policyNumber: "POL-PG-EXP-1",
          policyType: "Auto",
          premiumAmount: "900.00",
          coverageAmount: "30000.00",
          deductible: "500.00",
          billingCycle: "ANNUAL",
          startDate: new Date("2025-01-01"),
          endDate: new Date("2025-12-31"),
          status: "EXPIRED",
        },
      });

      activePolicyId = activePolicy.id;
      expiredPolicyId = expiredPolicy.id;

      // Seed a PAID record for 2026-Q1 and PremiumSchedule rows to verify schedule-bound payment creation + DB unique index
      const paidQ1 = await prisma.premiumPayment.create({
        data: {
          policyId: activePolicyId,
          receiptNumber: "RCP-PG-PAID-Q1",
          billingPeriod: "2026-Q1",
          amount: "300.00",
          paymentDate: new Date("2026-01-10"),
          dueDate: new Date("2026-01-25"),
          paymentStatus: "PAID",
          paymentMethod: "CARD",
        },
      });
      await prisma.premiumSchedule.create({
        data: {
          policyId: activePolicyId,
          installmentNo: 1,
          billingPeriod: "2026-Q1",
          dueDate: new Date("2026-01-01"),
          graceUntil: new Date("2026-01-31"),
          amount: "300.00",
          status: "PAID",
          paidPaymentId: paidQ1.id,
          paidAt: new Date("2026-01-10"),
        },
      });
      await prisma.premiumSchedule.create({
        data: {
          policyId: activePolicyId,
          installmentNo: 2,
          billingPeriod: "2026-Q4",
          dueDate: new Date("2026-10-01"),
          graceUntil: new Date("2026-10-31"),
          amount: "300.00",
          status: "DUE",
        },
      });

      // Seed a claim for AGENT review-denied + parallel approval tests
      const claim = await prisma.claim.create({
        data: {
          policyId: activePolicyId,
          claimNumber: "CLM-PG-REV-1",
          claimAmount: "5000.00",
          reason: "Seeded claim for authorization and race tests",
          incidentDate: new Date("2026-03-10"),
          status: "PENDING",
        },
      });
      reviewClaimId = claim.id;

      adminToken = await issueSessionToken(prisma, admin);
      agentToken = await issueSessionToken(prisma, agent);
      customerToken = await issueSessionToken(prisma, assignedUser);

      server = http.createServer(createApp());
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
      if (server) await new Promise((resolve) => server.close(resolve));
      if (prisma) await prisma.disconnectPrisma();
    });

    it("blocks parallel duplicate payments for the same policy and billing period", async () => {
      const q4Sched = await prisma.premiumSchedule.findFirst({
        where: { policyId: activePolicyId, billingPeriod: "2026-Q4" },
      });
      const calls = Array.from({ length: 5 }, () =>
        api("/api/payments", {
          method: "POST",
          headers: { Authorization: `Bearer ${customerToken}` },
          body: JSON.stringify({
            policyId: activePolicyId,
            scheduleId: q4Sched.id,
            paymentMethod: "UPI",
          }),
        })
      );

      const responses = await Promise.all(calls);
      const statuses = responses.map((r) => r.status).sort();
      const createdCount = statuses.filter((s) => s === 201).length;
      const conflictCount = statuses.filter((s) => s === 409).length;
      assert.equal(createdCount, 1, `Expected 1 created payment, got statuses: ${statuses}`);
      assert.equal(conflictCount, 4, `Expected 4 conflicts, got statuses: ${statuses}`);

      const rows = await prisma.premiumPayment.findMany({
        where: { policyId: activePolicyId, billingPeriod: "2026-Q4" },
      });
      assert.equal(rows.length, 1);
      assert.equal(rows[0].paymentStatus, "PENDING");
      assert.equal(rows[0].amount.toString(), "300");
    });

    it("blocks payments for already-PAID periods and billing periods outside the policy term", async () => {
      const q1Sched = await prisma.premiumSchedule.findFirst({
        where: { policyId: activePolicyId, billingPeriod: "2026-Q1" },
      });
      const paidDup = await api("/api/payments", {
        method: "POST",
        headers: { Authorization: `Bearer ${customerToken}` },
        body: JSON.stringify({
          policyId: activePolicyId,
          scheduleId: q1Sched.id,
          paymentMethod: "CARD",
        }),
      });
      assert.equal(paidDup.status, 409);
      assert.equal((await paidDup.json()).code, "PERIOD_ALREADY_PAID");

      // Legacy free-text billingPeriod without scheduleId is rejected
      const legacyNoSched = await api("/api/payments", {
        method: "POST",
        headers: { Authorization: `Bearer ${customerToken}` },
        body: JSON.stringify({
          policyId: activePolicyId,
          billingPeriod: "2025-Q4",
          paymentMethod: "CARD",
        }),
      });
      assert.equal(legacyNoSched.status, 400);

      // Direct DB insert into same PAID period must also be rejected by unique index
      await assert.rejects(
        () =>
          prisma.premiumPayment.create({
            data: {
              policyId: activePolicyId,
              receiptNumber: "RCP-PG-DB-DUP",
              billingPeriod: "2026-Q1",
              amount: "300.00",
              paymentDate: new Date("2026-01-12"),
              paymentStatus: "PENDING",
              paymentMethod: "CARD",
            },
          }),
        (err) => err?.code === "P2002"
      );
    });

    it("blocks parallel claims that together exceed remaining coverage via row locking", async () => {
      // Coverage is 50000; reviewClaimId uses 5000 -> remaining is 45000.
      // Two parallel claims of 30000 each total 60000 > 45000. Exactly ONE must succeed.
      const calls = [1, 2].map((i) =>
        api("/api/claims", {
          method: "POST",
          headers: { Authorization: `Bearer ${customerToken}` },
          body: JSON.stringify({
            policyId: activePolicyId,
            claimAmount: 30000,
            incidentDate: "2026-05-15",
            reason: `Concurrent claim attempt number ${i} exceeding combined limit`,
          }),
        })
      );

      const responses = await Promise.all(calls);
      const statuses = responses.map((r) => r.status).sort();
      assert.deepEqual(statuses, [201, 400], `Expected [201, 400], got ${statuses}`);

      const claimsOnPolicy = await prisma.claim.findMany({
        where: { policyId: activePolicyId, status: { in: ["PENDING", "INTIMATED", "UNDER_REVIEW", "APPROVED"] } },
      });
      assert.equal(claimsOnPolicy.length, 2); // seeded 5000 + exactly 1 of the 30000 claims
    });

    it("blocks AGENT from claim review, policy mutations, and unassigned customers", async () => {
      const checks = [
        {
          name: "claim review",
          res: await api(`/api/claims/${reviewClaimId}/review`, {
            method: "PATCH",
            headers: { Authorization: `Bearer ${agentToken}` },
            body: JSON.stringify({ status: "APPROVED", approvedAmount: 1000 }),
          }),
        },
        {
          name: "policy create",
          res: await api("/api/policies", {
            method: "POST",
            headers: { Authorization: `Bearer ${agentToken}` },
            body: JSON.stringify({
              customerId: assignedCustomerId,
              policyType: "Health",
              premiumAmount: 1000,
              coverageAmount: 50000,
              startDate: "2026-01-01",
              endDate: "2027-01-01",
            }),
          }),
        },
        {
          name: "policy update",
          res: await api(`/api/policies/${activePolicyId}`, {
            method: "PATCH",
            headers: { Authorization: `Bearer ${agentToken}` },
            body: JSON.stringify({ notes: "agent edit attempt" }),
          }),
        },
        {
          name: "policy renew",
          res: await api(`/api/policies/${activePolicyId}/renew`, {
            method: "POST",
            headers: { Authorization: `Bearer ${agentToken}` },
            body: JSON.stringify({ durationMonths: 12 }),
          }),
        },
        {
          name: "policy cancel",
          res: await api(`/api/policies/${activePolicyId}/cancel`, {
            method: "POST",
            headers: { Authorization: `Bearer ${agentToken}` },
            body: JSON.stringify({ reason: "Agent unauthorized cancellation" }),
          }),
        },
        {
          name: "unassigned customer queue",
          res: await api("/api/customers/unassigned", {
            headers: { Authorization: `Bearer ${agentToken}` },
          }),
        },
        {
          name: "unassigned customer detail",
          res: await api(`/api/customers/${unassignedCustomerId}`, {
            headers: { Authorization: `Bearer ${agentToken}` },
          }),
        },
      ];

      for (const c of checks) {
        assert.equal(c.res.status, 403, `Expected 403 for AGENT ${c.name}, got ${c.res.status}`);
      }

      // Sanity: ADMIN can still list unassigned queue and cannot silently reactivate expired policy
      const adminQueue = await api("/api/customers/unassigned", {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(adminQueue.status, 200);
      assert.equal((await adminQueue.json()).data.items[0].id, unassignedCustomerId);

      const uw = await prisma.user.create({
        data: {
          name: "PG Underwriter",
          email: "pg-uw@test.local",
          password: hash,
          role: "UNDERWRITER",
        },
      });
      const uwToken = await issueSessionToken(prisma, uw);
      const reactivate = await api(`/api/policies/${expiredPolicyId}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${uwToken}` },
        body: JSON.stringify({ endDate: "2028-01-01" }),
      });
      assert.equal(reactivate.status, 400);
    });

    it("rejects old tokens and legacy unversioned tokens after password change", async () => {
      const parseSetCookies = (res) => {
        const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
        const map = {};
        for (const line of list) {
          const kv = line.split(";")[0];
          const idx = kv.indexOf("=");
          if (idx !== -1) map[kv.slice(0, idx).trim()] = kv.slice(idx + 1).trim();
        }
        return map;
      };
      const cookieHeader = (jar) =>
        Object.entries(jar)
          .map(([k, v]) => `${k}=${v}`)
          .join("; ");

      const loginBefore = await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: "pg-cust1@test.local", password: "TestPass1234!" }),
      });
      assert.equal(loginBefore.status, 200);
      const loginBody = await loginBefore.json();
      assert.equal(loginBody.data.token, undefined); // No raw JWT returned in JSON body!
      const jar1 = parseSetCookies(loginBefore);
      assert.ok(jar1.sg_access && jar1.sg_refresh && jar1.sg_csrf);

      const legacyToken = jwt.sign(
        { sub: String(assignedCustomerId), role: "CUSTOMER" },
        process.env.JWT_SECRET,
        { expiresIn: "1h" }
      );
      assert.equal(
        (await api("/api/auth/me", { headers: { Authorization: `Bearer ${legacyToken}` } })).status,
        401
      );

      assert.equal(
        (await api("/api/auth/me", { headers: { Cookie: cookieHeader(jar1) } })).status,
        200
      );

      const ch = await api("/api/auth/change-password", {
        method: "POST",
        headers: {
          Cookie: cookieHeader(jar1),
          "X-CSRF-Token": jar1.sg_csrf,
        },
        body: JSON.stringify({
          currentPassword: "TestPass1234!",
          newPassword: "NewTestPass9876!",
        }),
      });
      assert.equal(ch.status, 200);

      const afterRes = await api("/api/auth/me", {
        headers: { Cookie: cookieHeader(jar1) },
      });
      assert.equal(afterRes.status, 401);
      assert.equal((await afterRes.json()).code, "TOKEN_REVOKED");

      // Re-login with new password succeeds
      const loginAfter = await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: "pg-cust1@test.local", password: "NewTestPass9876!" }),
      });
      assert.equal(loginAfter.status, 200);
      const jar2 = parseSetCookies(loginAfter);

      // Logout revokes session immediately
      const out = await api("/api/auth/logout", {
        method: "POST",
        headers: {
          Cookie: cookieHeader(jar2),
          "X-CSRF-Token": jar2.sg_csrf,
        },
      });
      assert.equal(out.status, 200);
      assert.equal(
        (await api("/api/auth/me", { headers: { Cookie: cookieHeader(jar2) } })).status,
        401
      );
    });

    it("prevents cascade deletion (ON DELETE RESTRICT), enforces anti-enumeration, and keeps GET read-only", async () => {
      // Hard delete of customer with policies must fail at DB level (ON DELETE RESTRICT)
      await assert.rejects(
        () => prisma.customer.delete({ where: { id: assignedCustomerId } }),
        (err) => err?.code === "P2003" || /23001|RESTRICT/i.test(String(err?.message || ""))
      );

      // Hard delete of policy with claims/payments must fail at DB level (ON DELETE RESTRICT)
      await assert.rejects(
        () => prisma.policy.delete({ where: { id: activePolicyId } }),
        (err) => err?.code === "P2003" || /23001|RESTRICT/i.test(String(err?.message || ""))
      );

      // Insert a past-due PENDING payment and an expired-date ACTIVE policy, then call GET endpoints
      const pastDuePayment = await prisma.premiumPayment.create({
        data: {
          policyId: activePolicyId,
          receiptNumber: "RCP-PG-GET-RO",
          billingPeriod: "2026-Q2",
          amount: "300.00",
          paymentDate: new Date("2026-04-01"),
          dueDate: new Date("2026-04-15"),
          paymentStatus: "PENDING",
          paymentMethod: "CARD",
        },
      });
      await api("/api/payments", { headers: { Authorization: `Bearer ${adminToken}` } });
      await api("/api/policies", { headers: { Authorization: `Bearer ${adminToken}` } });
      await api("/api/dashboard", { headers: { Authorization: `Bearer ${adminToken}` } });

      // Stored status MUST remain PENDING (GETs never write to DB)
      const reloaded = await prisma.premiumPayment.findUnique({ where: { id: pastDuePayment.id } });
      assert.equal(reloaded.paymentStatus, "PENDING");

      // Deactivating unassigned customer preserves record and revokes token
      const unassignedLogin = await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: "pg-cust2@test.local", password: "TestPass1234!" }),
      });
      const unassignedTok = (await unassignedLogin.json()).data.token;

      const deact = await api(`/api/customers/${unassignedCustomerId}/deactivate`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(deact.status, 200);
      assert.equal(
        (await api("/api/auth/me", { headers: { Authorization: `Bearer ${unassignedTok}` } })).status,
        401
      );

      // Deactivated account returns identical login error as unknown email
      const unknownRes = await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: "does-not-exist@test.local", password: "TestPass1234!" }),
      });
      const deactRes = await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: "pg-cust2@test.local", password: "TestPass1234!" }),
      });
      assert.equal(unknownRes.status, 401);
      assert.equal(deactRes.status, 401);
      assert.equal((await deactRes.json()).message, (await unknownRes.json()).message);

      // Duplicate register returns same 202 response
      const dupReg = await api("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({
          name: "Duplicate User",
          email: "pg-cust1@test.local",
          password: "AnotherStrongPassword1",
          phone: "555-3030",
          dob: "1994-04-04",
          address: "30 Test Road",
        }),
      });
      assert.equal(dupReg.status, 202);
    });
  }
);
