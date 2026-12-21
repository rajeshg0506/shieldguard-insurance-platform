process.env.NODE_ENV = "test";
process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test_db";
process.env.JWT_SECRET = "test-secret-key-at-least-32-characters-long!";
process.env.BCRYPT_SALT_ROUNDS = "4";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");

const { createApp } = require("../src/app");
const prisma = require("../src/config/prisma");

describe("End-to-end domain workflows (mocked Prisma)", () => {
  let server;
  let baseUrl;
  let agentToken;
  let customerToken;
  let state;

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
    const hash = await bcrypt.hash("Pass1234!", 4);
    state = {
      nextUserId: 3,
      nextCustomerId: 11,
      nextPolicyId: 102,
      nextClaimId: 201,
      nextPaymentId: 301,
      users: [
        { id: 1, name: "Agent Maya", email: "agent@test.local", password: hash, role: "AGENT", isActive: true, customer: null },
        { id: 2, name: "Rohan", email: "rohan@test.local", password: hash, role: "CUSTOMER", isActive: true, customer: { id: 10, userId: 2, agentId: 1, phone: "555-0100", dob: new Date("1991-01-01"), address: "1 Main St" } },
      ],
      policies: [
        {
          id: 101,
          customerId: 10,
          planId: null,
          policyNumber: "POL-WF-101",
          policyType: "Health",
          premiumAmount: 1000,
          coverageAmount: 50000,
          deductible: 500,
          billingCycle: "ANNUAL",
          startDate: new Date("2026-01-01"),
          endDate: new Date("2027-06-01"),
          status: "ACTIVE",
        },
      ],
      claims: [],
      payments: [],
      notifications: [],
      audits: [],
    };

    const attachCustomer = (p) => {
      const owner = state.users.find((u) => u.customer?.id === p.customerId);
      return {
        ...p,
        customer: owner
          ? { ...owner.customer, user: { id: owner.id, name: owner.name, email: owner.email } }
          : null,
        plan: null,
      };
    };

    const mockClient = {
      $queryRaw: async () => [{ ok: 1 }],
      $disconnect: async () => {},
      $transaction: async (fn) => fn(mockClient),
      user: {
        findUnique: async ({ where }) => {
          const u = state.users.find((x) => (where.id ? x.id === where.id : x.email === where.email));
          return u ? { ...u } : null;
        },
        findMany: async () => state.users.filter((u) => u.role !== "CUSTOMER"),
        create: async ({ data }) => {
          const user = {
            id: state.nextUserId++,
            name: data.name,
            email: data.email,
            password: data.password,
            role: data.role,
            isActive: true,
            lastLoginAt: null,
            createdAt: new Date(),
            customer: {
              id: state.nextCustomerId++,
              userId: state.nextUserId - 1,
              agentId: null,
              ...data.customer.create,
            },
          };
          state.users.push(user);
          return user;
        },
        update: async ({ where, data }) => {
          const u = state.users.find((x) => x.id === where.id);
          Object.assign(u, data);
          return { ...u };
        },
      },
      policy: {
        updateMany: async () => ({ count: 0 }),
        findMany: async () => state.policies.map(attachCustomer),
        count: async () => state.policies.length,
        findUnique: async ({ where }) => {
          const p = state.policies.find((x) => x.id === where.id);
          return p ? attachCustomer(p) : null;
        },
        create: async ({ data }) => {
          const p = { id: state.nextPolicyId++, ...data };
          state.policies.push(p);
          return attachCustomer(p);
        },
        update: async ({ where, data }) => {
          const p = state.policies.find((x) => x.id === where.id);
          Object.assign(p, data);
          return attachCustomer(p);
        },
      },
      claim: {
        findMany: async () =>
          state.claims.map((c) => ({
            ...c,
            policy: attachCustomer(state.policies.find((p) => p.id === c.policyId)),
            reviewedBy: c.reviewedById ? state.users.find((u) => u.id === c.reviewedById) : null,
          })),
        count: async () => state.claims.length,
        findUnique: async ({ where }) => {
          const c = state.claims.find((x) => x.id === where.id);
          if (!c) return null;
          return {
            ...c,
            policy: attachCustomer(state.policies.find((p) => p.id === c.policyId)),
          };
        },
        create: async ({ data }) => {
          const c = { id: state.nextClaimId++, submissionDate: new Date(), ...data };
          state.claims.push(c);
          return {
            ...c,
            policy: attachCustomer(state.policies.find((p) => p.id === c.policyId)),
          };
        },
        update: async ({ where, data }) => {
          const c = state.claims.find((x) => x.id === where.id);
          Object.assign(c, data);
          return {
            ...c,
            policy: attachCustomer(state.policies.find((p) => p.id === c.policyId)),
            reviewedBy: c.reviewedById ? { id: c.reviewedById, name: "Agent Maya", email: "agent@test.local" } : null,
          };
        },
      },
      premiumPayment: {
        updateMany: async () => ({ count: 0 }),
        findMany: async () =>
          state.payments.map((pay) => ({
            ...pay,
            policy: attachCustomer(state.policies.find((p) => p.id === pay.policyId)),
          })),
        count: async () => state.payments.length,
        findUnique: async ({ where }) => {
          const pay = state.payments.find((x) => x.id === where.id);
          if (!pay) return null;
          return {
            ...pay,
            policy: attachCustomer(state.policies.find((p) => p.id === pay.policyId)),
          };
        },
        create: async ({ data }) => {
          const pay = { id: state.nextPaymentId++, ...data };
          state.payments.push(pay);
          return {
            ...pay,
            policy: attachCustomer(state.policies.find((p) => p.id === pay.policyId)),
          };
        },
        update: async ({ where, data }) => {
          const pay = state.payments.find((x) => x.id === where.id);
          Object.assign(pay, data);
          return {
            ...pay,
            policy: attachCustomer(state.policies.find((p) => p.id === pay.policyId)),
          };
        },
      },
      customer: {
        count: async () => state.users.filter((u) => u.customer).length,
      },
      notification: {
        create: async ({ data }) => {
          state.notifications.push(data);
          return { id: state.notifications.length, ...data };
        },
        createMany: async ({ data }) => {
          state.notifications.push(...data);
          return { count: data.length };
        },
        count: async () => state.notifications.length,
      },
      auditLog: {
        create: async ({ data }) => {
          state.audits.push(data);
          return { id: state.audits.length, ...data };
        },
      },
    };

    prisma.setPrismaForTesting(mockClient);
    agentToken = jwt.sign({ sub: "1", role: "AGENT" }, process.env.JWT_SECRET, { expiresIn: "1h" });
    customerToken = jwt.sign({ sub: "2", role: "CUSTOMER" }, process.env.JWT_SECRET, { expiresIn: "1h" });

    server = http.createServer(createApp());
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await prisma.disconnectPrisma();
  });

  it("forces CUSTOMER role on public registration and hashes password", async () => {
    const res = await api("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({
        name: "New User",
        email: "new@test.local",
        password: "StrongPassword9",
        role: "ADMIN", // attempted privilege escalation must be ignored
        phone: "555-9999",
        dob: "1995-05-05",
        address: "99 Oak Street, Austin",
      }),
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.data.user.role, "CUSTOMER");
    assert.ok(body.data.token);
    const stored = state.users.find((u) => u.email === "new@test.local");
    assert.notEqual(stored.password, "StrongPassword9");
    assert.ok(stored.password.startsWith("$2"));
  });

  it("logs in with valid credentials and rejects wrong password", async () => {
    const ok = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "rohan@test.local", password: "Pass1234!" }),
    });
    assert.equal(ok.status, 200);
    const okBody = await ok.json();
    assert.ok(okBody.data.token);

    const bad = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "rohan@test.local", password: "WrongPassword" }),
    });
    assert.equal(bad.status, 401);
  });

  it("runs claim submit -> review -> approve workflow and blocks terminal re-transitions", async () => {
    // Excessive claim blocked by coverage limit
    const tooHigh = await api("/api/claims", {
      method: "POST",
      headers: { Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify({
        policyId: 101,
        claimAmount: 999999,
        reason: "Exceeded policy coverage test claim",
      }),
    });
    assert.equal(tooHigh.status, 400);

    // Valid claim created
    const created = await api("/api/claims", {
      method: "POST",
      headers: { Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify({
        policyId: 101,
        claimAmount: 2500,
        reason: "Outpatient MRI diagnostics and consultation",
      }),
    });
    assert.equal(created.status, 201);
    const claimId = (await created.json()).data.id;

    // Customer cannot review own claim
    const customerReview = await api(`/api/claims/${claimId}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify({ status: "APPROVED" }),
    });
    assert.equal(customerReview.status, 403);

    // Agent approves partial amount
    const approved = await api(`/api/claims/${claimId}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${agentToken}` },
      body: JSON.stringify({
        status: "APPROVED",
        approvedAmount: 2000,
        reviewNotes: "Approved after $500 deductible",
      }),
    });
    assert.equal(approved.status, 200);
    assert.equal((await approved.json()).data.approvedAmount, 2000);

    // Terminal state cannot transition to REJECTED
    const illegal = await api(`/api/claims/${claimId}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${agentToken}` },
      body: JSON.stringify({
        status: "REJECTED",
        reviewNotes: "Trying to reopen closed claim",
      }),
    });
    assert.equal(illegal.status, 400);
  });

  it("handles payment recording, mark paid, policy renewal, cancel, and dashboard KPIs", async () => {
    const payRes = await api("/api/payments", {
      method: "POST",
      headers: { Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify({
        policyId: 101,
        amount: 1000,
        paymentStatus: "PENDING",
        paymentMethod: "UPI",
      }),
    });
    assert.equal(payRes.status, 201);
    const paymentId = (await payRes.json()).data.id;

    const markRes = await api(`/api/payments/${paymentId}/pay`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify({ transactionRef: "UPI-991122" }),
    });
    assert.equal(markRes.status, 200);
    assert.equal((await markRes.json()).data.paymentStatus, "PAID");

    const renewRes = await api("/api/policies/101/renew", {
      method: "POST",
      headers: { Authorization: `Bearer ${agentToken}` },
      body: JSON.stringify({ durationMonths: 12 }),
    });
    assert.equal(renewRes.status, 201);
    const renewedId = (await renewRes.json()).data.id;
    assert.notEqual(renewedId, 101);

    const cancelRes = await api(`/api/policies/${renewedId}/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${agentToken}` },
      body: JSON.stringify({ reason: "Customer requested plan upgrade instead" }),
    });
    assert.equal(cancelRes.status, 200);
    assert.equal((await cancelRes.json()).data.status, "CANCELLED");

    const dashRes = await api("/api/dashboard", {
      headers: { Authorization: `Bearer ${agentToken}` },
    });
    assert.equal(dashRes.status, 200);
    const dash = (await dashRes.json()).data;
    assert.equal(dash.summary.collectedRevenue, 1000);
    assert.equal(dash.summary.totalApprovedPayout, 2000);
    assert.equal(dash.summary.lossRatio, 200);
    assert.equal(dash.monthlySeries.length, 6);
  });
});
