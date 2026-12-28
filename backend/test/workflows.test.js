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
const { issueAccessToken } = require("../src/utils/session");

describe("Phase 1 security & domain workflows (mocked Prisma)", () => {
  let server;
  let baseUrl;
  let adminToken;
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
      nextUserId: 7,
      nextCustomerId: 13,
      nextPolicyId: 103,
      nextClaimId: 201,
      nextPaymentId: 301,
      users: [
        { id: 1, name: "Admin Aarav", email: "admin@test.local", password: hash, role: "ADMIN", isActive: true, totpEnabled: true, passwordVersion: 1, customer: null },
        { id: 2, name: "Agent Maya", email: "agent@test.local", password: hash, role: "AGENT", isActive: true, totpEnabled: true, passwordVersion: 1, customer: null },
        { id: 3, name: "Rohan", email: "rohan@test.local", password: hash, role: "CUSTOMER", isActive: true, passwordVersion: 1, customer: { id: 10, userId: 3, agentId: 2, phone: "555-0100", dob: new Date("1991-01-01"), address: "1 Main St" } },
        { id: 4, name: "Unassigned Priya", email: "priya@test.local", password: hash, role: "CUSTOMER", isActive: true, passwordVersion: 1, customer: { id: 11, userId: 4, agentId: null, phone: "555-0101", dob: new Date("1993-01-01"), address: "2 Main St" } },
        { id: 5, name: "Underwriter Uma", email: "uw@test.local", password: hash, role: "UNDERWRITER", isActive: true, totpEnabled: true, passwordVersion: 1, customer: null },
        { id: 6, name: "Officer Omar", email: "co@test.local", password: hash, role: "CLAIMS_OFFICER", isActive: true, totpEnabled: true, passwordVersion: 1, customer: null },
      ],
      policies: [
        {
          id: 101,
          customerId: 10,
          planId: null,
          policyNumber: "POL-WF-101",
          policyType: "Health",
          premiumAmount: 1200,
          coverageAmount: 50000,
          deductible: 500,
          billingCycle: "QUARTERLY",
          startDate: new Date("2026-01-01"),
          endDate: new Date("2027-06-01"),
          status: "ACTIVE",
        },
        {
          id: 102,
          customerId: 10,
          planId: null,
          policyNumber: "POL-WF-EXP",
          policyType: "Auto",
          premiumAmount: 900,
          coverageAmount: 30000,
          deductible: 500,
          billingCycle: "ANNUAL",
          startDate: new Date("2025-01-01"),
          endDate: new Date("2025-12-31"),
          status: "EXPIRED",
        },
      ],
      claims: [],
      payments: [],
      notifications: [],
      audits: [],
      sessions: [],
      emailTokens: [],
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
      $queryRaw: async () => [{ id: 101 }],
      $disconnect: async () => {},
      $transaction: async (fn) => fn(mockClient),
      user: {
        findUnique: async ({ where }) => {
          const u = state.users.find((x) => (where.id ? x.id === where.id : x.email === where.email));
          return u ? { ...u } : null;
        },
        findFirst: async ({ where }) => {
          const u = state.users.find(
            (x) =>
              x.id === where.id &&
              x.isActive === where.isActive &&
              (!where.role?.in || where.role.in.includes(x.role))
          );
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
            passwordVersion: 1,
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
          if (data.passwordVersion?.increment) {
            u.passwordVersion += data.passwordVersion.increment;
          }
          const copy = { ...data };
          delete copy.passwordVersion;
          Object.assign(u, copy);
          return { ...u };
        },
      },
      customer: {
        count: async () => state.users.filter((u) => u.customer).length,
        findUnique: async ({ where }) => {
          const u = state.users.find((x) => x.customer?.id === where.id);
          return u
            ? {
                ...u.customer,
                user: { id: u.id, name: u.name, email: u.email, role: u.role, isActive: u.isActive },
                agent: u.customer.agentId ? { id: u.customer.agentId, name: "Agent Maya", email: "agent@test.local" } : null,
                policies: [],
                documents: [],
              }
            : null;
        },
        count: async ({ where } = {}) => {
          let list = state.users.filter((u) => u.customer);
          if (where?.agentId === null) list = list.filter((u) => u.customer.agentId === null);
          return list.length;
        },
        findMany: async ({ where }) => {
          let list = state.users.filter((u) => u.customer);
          if (where?.agentId === null) list = list.filter((u) => u.customer.agentId === null);
          else if (typeof where?.agentId === "number") list = list.filter((u) => u.customer.agentId === where.agentId);
          return list.map((u) => ({
            ...u.customer,
            user: { id: u.id, name: u.name, email: u.email, role: u.role, isActive: u.isActive },
            agent: u.customer.agentId ? { id: u.customer.agentId, name: "Agent Maya", email: "agent@test.local" } : null,
            _count: { policies: 0, documents: 0 },
          }));
        },
        update: async ({ where, data }) => {
          const u = state.users.find((x) => x.customer?.id === where.id);
          Object.assign(u.customer, data);
          return {
            ...u.customer,
            user: { id: u.id, name: u.name, email: u.email, role: u.role, isActive: u.isActive },
            agent: u.customer.agentId ? { id: u.customer.agentId, name: "Agent Maya", email: "agent@test.local" } : null,
          };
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
        findMany: async ({ where } = {}) => {
          let list = state.claims;
          if (where?.policyId) list = list.filter((c) => c.policyId === where.policyId);
          if (where?.status) list = list.filter((c) => c.status === where.status);
          return list.map((c) => ({
            ...c,
            policy: attachCustomer(state.policies.find((p) => p.id === c.policyId)),
            reviewedBy: c.reviewedById ? state.users.find((u) => u.id === c.reviewedById) : null,
          }));
        },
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
            reviewedBy: c.reviewedById ? { id: c.reviewedById, name: "Admin Aarav", email: "admin@test.local" } : null,
          };
        },
      },
      premiumSchedule: {
        findUnique: async ({ where }) => (state.schedules || []).find((s) => s.id === where.id) || null,
      },
      premiumPayment: {
        updateMany: async () => ({ count: 0 }),
        findFirst: async ({ where }) => {
          const matchCond = (pay, cond) =>
            (cond.scheduleId !== undefined ? pay.scheduleId === cond.scheduleId : true) &&
            (cond.policyId !== undefined ? pay.policyId === cond.policyId : true) &&
            (cond.billingPeriod !== undefined ? pay.billingPeriod === cond.billingPeriod : true) &&
            (!cond.paymentStatus?.in || cond.paymentStatus.in.includes(pay.paymentStatus));
          return (
            state.payments.find((pay) =>
              Array.isArray(where.OR) ? where.OR.some((c) => matchCond(pay, c)) : matchCond(pay, where)
            ) || null
          );
        },
        findUnique: async ({ where }) => {
          const pay = state.payments.find((x) => x.id === where.id);
          if (!pay) return null;
          return {
            ...pay,
            policy: attachCustomer(state.policies.find((p) => p.id === pay.policyId)),
          };
        },
        findMany: async ({ where } = {}) => {
          let list = state.payments;
          if (where?.paymentStatus) list = list.filter((pay) => pay.paymentStatus === where.paymentStatus);
          return list.map((pay) => ({
            ...pay,
            policy: attachCustomer(state.policies.find((p) => p.id === pay.policyId)),
          }));
        },
        count: async () => state.payments.length,
        create: async ({ data }) => {
          const pay = { id: state.nextPaymentId++, ...data };
          state.payments.push(pay);
          return {
            ...pay,
            policy: attachCustomer(state.policies.find((p) => p.id === pay.policyId)),
          };
        },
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
      staffInvitation: {
        count: async () => 0,
      },
      auditLog: {
        create: async ({ data }) => {
          state.audits.push(data);
          return { id: state.audits.length, ...data };
        },
        findMany: async () => state.audits,
      },
      emailVerificationToken: {
        create: async ({ data }) => {
          const rec = { id: state.emailTokens.length + 1, ...data };
          state.emailTokens.push(rec);
          return rec;
        },
      },
      session: {
        create: async ({ data }) => {
          const rec = { id: `sess-${state.sessions.length + 1}`, revokedAt: null, ...data };
          state.sessions.push(rec);
          return rec;
        },
        findUnique: async ({ where }) => {
          return (
            state.sessions.find((s) => (where.id ? s.id === where.id : s.refreshTokenHash === where.refreshTokenHash)) ||
            null
          );
        },
        updateMany: async ({ where, data }) => {
          let count = 0;
          for (const s of state.sessions) {
            if (
              (!where.id || s.id === where.id) &&
              (!where.userId || s.userId === where.userId) &&
              (where.revokedAt !== null || s.revokedAt === null)
            ) {
              Object.assign(s, data);
              count += 1;
            }
          }
          return { count };
        },
      },
    };

    prisma.setPrismaForTesting(mockClient);
    const makeMockToken = (user) => {
      const sid = `mock-sess-${user.id}`;
      state.sessions.push({
        id: sid,
        familyId: `fam-${user.id}`,
        userId: user.id,
        refreshTokenHash: `rt-${sid}`,
        csrfTokenHash: `csrf-${sid}`,
        mfaVerified: user.role !== "CUSTOMER",
        expiresAt: new Date(Date.now() + 86400_000),
        revokedAt: null,
      });
      return issueAccessToken(user, { sessionId: sid, mfa: user.role !== "CUSTOMER" });
    };
    adminToken = makeMockToken(state.users[0]);
    agentToken = makeMockToken(state.users[1]);
    customerToken = makeMockToken(state.users[2]);
    state.uwToken = makeMockToken(state.users[4]);
    state.coToken = makeMockToken(state.users[5]);

    server = http.createServer(createApp());
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await prisma.disconnectPrisma();
  });

  it("forces CUSTOMER role on anti-enumeration register, revokes on password change/logout, and hides login failure reasons", async () => {
    const parseJar = (res) => {
      const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
      const jar = {};
      for (const line of list) {
        const kv = line.split(";")[0];
        const idx = kv.indexOf("=");
        if (idx !== -1) jar[kv.slice(0, idx).trim()] = kv.slice(idx + 1).trim();
      }
      return jar;
    };
    const toCookie = (jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");

    const payload = {
      name: "Revoke Test",
      email: "revoke@test.local",
      password: "CedarTrail#9124",
      phone: "555-9999",
      dob: "1995-05-05",
      address: "99 Oak Street, Austin",
    };

    const reg = await api("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    assert.equal(reg.status, 202);
    const regBody = await reg.json();
    assert.equal(regBody.data.token, undefined);
    assert.equal(regBody.data.user, undefined);

    // Duplicate registration returns the EXACT same status and message (no email enumeration)
    const dupReg = await api("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    assert.equal(dupReg.status, 202);
    assert.equal((await dupReg.json()).message, regBody.message);

    // Role injection field is rejected by strict schema
    const roleInject = await api("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ ...payload, email: "evil@test.local", role: "ADMIN" }),
    });
    assert.equal(roleInject.status, 400);

    // Unknown email vs wrong password return identical error message
    const unknownLogin = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "nobody@test.local", password: "WrongPassword1" }),
    });
    assert.equal(unknownLogin.status, 401);
    const unknownMsg = (await unknownLogin.json()).message;

    const badPassLogin = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "revoke@test.local", password: "WrongPassword1" }),
    });
    assert.equal(badPassLogin.status, 401);
    assert.equal((await badPassLogin.json()).message, unknownMsg);

    // Sign in to obtain HttpOnly session cookies (no raw JWT in JSON body)
    const loginRes = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "revoke@test.local", password: "CedarTrail#9124" }),
    });
    assert.equal(loginRes.status, 200);
    const loginBody = await loginRes.json();
    assert.equal(loginBody.data.user.role, "CUSTOMER");
    assert.equal(loginBody.data.token, undefined);
    const jar1 = parseJar(loginRes);

    // Legacy token without pv is rejected immediately
    const legacy = jwt.sign({ sub: "1", role: "ADMIN" }, process.env.JWT_SECRET, { expiresIn: "1h" });
    const legacyRes = await api("/api/auth/me", { headers: { Authorization: `Bearer ${legacy}` } });
    assert.equal(legacyRes.status, 401);

    // Change password revokes session and bumps passwordVersion
    const ch = await api("/api/auth/change-password", {
      method: "POST",
      headers: { Cookie: toCookie(jar1), "X-CSRF-Token": jar1.sg_csrf },
      body: JSON.stringify({
        currentPassword: "CedarTrail#9124",
        newPassword: "MapleRiver#8821",
      }),
    });
    assert.equal(ch.status, 200);
    assert.equal((await api("/api/auth/me", { headers: { Cookie: toCookie(jar1) } })).status, 401);

    // Re-login and logout -> logout revokes the session immediately
    const relogin = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "revoke@test.local", password: "MapleRiver#8821" }),
    });
    const jar2 = parseJar(relogin);
    assert.equal(
      (
        await api("/api/auth/logout", {
          method: "POST",
          headers: { Cookie: toCookie(jar2), "X-CSRF-Token": jar2.sg_csrf },
        })
      ).status,
      200
    );
    const afterLogout = await api("/api/auth/me", { headers: { Cookie: toCookie(jar2) } });
    assert.equal(afterLogout.status, 401);
    assert.equal((await afterLogout.json()).code, "TOKEN_REVOKED");
  });

  it("blocks AGENT from unassigned customers; ADMIN sees unassigned queue and assigns", async () => {
    const agentGet = await api("/api/customers/11", {
      headers: { Authorization: `Bearer ${agentToken}` },
    });
    assert.equal(agentGet.status, 403);

    const agentQueue = await api("/api/customers/unassigned", {
      headers: { Authorization: `Bearer ${agentToken}` },
    });
    assert.equal(agentQueue.status, 403);

    const adminQueue = await api("/api/customers/unassigned", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminQueue.status, 200);
    assert.equal((await adminQueue.json()).data.items[0].id, 11);

    const assign = await api("/api/customers/11/assign-agent", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ agentId: 2 }),
    });
    assert.equal(assign.status, 200);

    // Now assigned agent can view customer 11
    const agentNow = await api("/api/customers/11", {
      headers: { Authorization: `Bearer ${agentToken}` },
    });
    assert.equal(agentNow.status, 200);
  });

  it("blocks AGENT from creating/updating/renewing/cancelling policies and reviewing claims", async () => {
    assert.equal(
      (await api("/api/policies", {
        method: "POST",
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({
          customerId: 10,
          policyType: "Health",
          premiumAmount: 1000,
          coverageAmount: 50000,
          startDate: "2026-01-01",
          endDate: "2027-01-01",
        }),
      })).status,
      403
    );

    assert.equal(
      (await api("/api/policies/101/renew", {
        method: "POST",
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ durationMonths: 12 }),
      })).status,
      403
    );

    assert.equal(
      (await api("/api/policies/101/cancel", {
        method: "POST",
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ reason: "Unauthorized cancel attempt" }),
      })).status,
      403
    );

    assert.equal(
      (await api("/api/policies/101", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ notes: "agent edit attempt" }),
      })).status,
      403
    );

    // Underwriter cannot reactivate expired policy or mutate money fields via PATCH
    const badReactivate = await api("/api/policies/102", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${state.uwToken}` },
      body: JSON.stringify({ endDate: "2028-01-01" }),
    });
    assert.equal(badReactivate.status, 400);

    const badMoneyEdit = await api("/api/policies/101", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${state.uwToken}` },
      body: JSON.stringify({ premiumAmount: 1 }),
    });
    assert.equal(badMoneyEdit.status, 400);

    const okNotes = await api("/api/policies/101", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${state.uwToken}` },
      body: JSON.stringify({ notes: "Verified nominee details" }),
    });
    assert.equal(okNotes.status, 200);
    assert.equal((await okNotes.json()).data.notes, "Verified nominee details");
  });

  it("enforces payment hardening: no client amount/status, no PAID creation, ADMIN excluded, no duplicate pending, no /pay route", async () => {
    state.schedules = [
      { id: 501, policyId: 101, billingPeriod: "2026-Q4", amount: "300.00", dueDate: new Date("2026-10-15"), status: "DUE" },
      { id: 502, policyId: 101, billingPeriod: "2026-Q1", amount: "300.00", dueDate: new Date("2026-01-15"), status: "DUE" },
      { id: 503, policyId: 101, billingPeriod: "2026-Q2", amount: "300.00", dueDate: new Date("2026-04-15"), status: "UPCOMING" },
    ];

    // ADMIN is out of day-to-day payment creation
    const adminCreate = await api("/api/payments", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ policyId: 101, scheduleId: 501, paymentMethod: "UPI" }),
    });
    assert.equal(adminCreate.status, 403);

    // Reject spoofed amount / status / missing scheduleId for CUSTOMER and AGENT
    for (const tok of [customerToken, agentToken]) {
      const spoofAmount = await api("/api/payments", {
        method: "POST",
        headers: { Authorization: `Bearer ${tok}` },
        body: JSON.stringify({ policyId: 101, scheduleId: 501, amount: 1 }),
      });
      assert.equal(spoofAmount.status, 400);

      const spoofPaid = await api("/api/payments", {
        method: "POST",
        headers: { Authorization: `Bearer ${tok}` },
        body: JSON.stringify({ policyId: 101, scheduleId: 501, paymentStatus: "PAID" }),
      });
      assert.equal(spoofPaid.status, 400);

      const legacyNoSched = await api("/api/payments", {
        method: "POST",
        headers: { Authorization: `Bearer ${tok}` },
        body: JSON.stringify({ policyId: 101, billingPeriod: "2026-Q4", paymentMethod: "UPI" }),
      });
      assert.equal(legacyNoSched.status, 400);
    }

    // Valid AGENT payment creation is STILL PENDING with server-calculated schedule amount (300)
    const created = await api("/api/payments", {
      method: "POST",
      headers: { Authorization: `Bearer ${agentToken}` },
      body: JSON.stringify({ policyId: 101, scheduleId: 501, paymentMethod: "UPI" }),
    });
    assert.equal(created.status, 201);
    const pay = (await created.json()).data;
    assert.equal(pay.paymentStatus, "PENDING");
    assert.equal(pay.amount, 300);

    // Duplicate open payment for same schedule/period blocked
    const dup = await api("/api/payments", {
      method: "POST",
      headers: { Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify({ policyId: 101, scheduleId: 501, paymentMethod: "CARD" }),
    });
    assert.equal(dup.status, 409);
    assert.equal((await dup.json()).code, "DUPLICATE_PENDING_PAYMENT");

    // UPCOMING (future) installment rejected
    const futureSched = await api("/api/payments", {
      method: "POST",
      headers: { Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify({ policyId: 101, scheduleId: 503, paymentMethod: "CARD" }),
    });
    assert.equal(futureSched.status, 400);

    // Billing period that already has a PAID record is blocked
    state.payments.push({
      id: state.nextPaymentId++,
      policyId: 101,
      scheduleId: 502,
      receiptNumber: "RCP-PAID-Q1",
      billingPeriod: "2026-Q1",
      amount: 300,
      paymentDate: new Date("2026-01-15"),
      paymentStatus: "PAID",
      paymentMethod: "CARD",
    });
    const paidDup = await api("/api/payments", {
      method: "POST",
      headers: { Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify({ policyId: 101, scheduleId: 502, paymentMethod: "CARD" }),
    });
    assert.equal(paidDup.status, 409);
    assert.equal((await paidDup.json()).code, "PERIOD_ALREADY_PAID");

    // PATCH /api/payments/:id/pay is completely removed (404)
    const removed = await api(`/api/payments/${pay.id}/pay`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({}),
    });
    assert.equal(removed.status, 404);
  });

  it("enforces claim incident date window, once-per-claim coverage math, and ADMIN-only review", async () => {
    // Missing incidentDate rejected
    assert.equal(
      (await api("/api/claims", {
        method: "POST",
        headers: { Authorization: `Bearer ${customerToken}` },
        body: JSON.stringify({ policyId: 101, claimAmount: 1000, reason: "Missing date test case" }),
      })).status,
      400
    );

    // Incident date outside policy period rejected
    assert.equal(
      (await api("/api/claims", {
        method: "POST",
        headers: { Authorization: `Bearer ${customerToken}` },
        body: JSON.stringify({
          policyId: 101,
          claimAmount: 1000,
          incidentDate: "2025-12-15",
          reason: "Incident before policy started",
        }),
      })).status,
      400
    );

    // First claim: 30000
    const c1 = await api("/api/claims", {
      method: "POST",
      headers: { Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify({
        policyId: 101,
        claimAmount: 30000,
        incidentDate: "2026-06-15",
        reason: "Major inpatient surgery claim one",
      }),
    });
    assert.equal(c1.status, 201);
    const c1Id = (await c1.json()).data.id;

    // AGENT cannot review claim
    assert.equal(
      (await api(`/api/claims/${c1Id}/review`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ status: "APPROVED", approvedAmount: 20000 }),
      })).status,
      403
    );

    // CLAIMS_OFFICER approves 20000 -> frees 10000 back into remaining coverage (remaining = 30000)
    const app1 = await api(`/api/claims/${c1Id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${state.coToken}` },
      body: JSON.stringify({ status: "APPROVED", approvedAmount: 20000, reviewNotes: "Partial approval" }),
    });
    assert.equal(app1.status, 200);

    // Claim for 35000 exceeds remaining 30000
    const over = await api("/api/claims", {
      method: "POST",
      headers: { Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify({
        policyId: 101,
        claimAmount: 35000,
        incidentDate: "2026-07-01",
        reason: "Second claim exceeding remaining limit",
      }),
    });
    assert.equal(over.status, 400);

    // Claim for exact remaining 30000 succeeds
    const c2 = await api("/api/claims", {
      method: "POST",
      headers: { Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify({
        policyId: 101,
        claimAmount: 30000,
        incidentDate: "2026-07-01",
        reason: "Second claim fitting remaining limit",
      }),
    });
    assert.equal(c2.status, 201);
    const c2Id = (await c2.json()).data.id;

    // Rejecting c2 releases 30000 back into remaining coverage
    const rej2 = await api(`/api/claims/${c2Id}/review`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${state.coToken}` },
      body: JSON.stringify({ status: "REJECTED", reviewNotes: "Not covered under policy terms" }),
    });
    assert.equal(rej2.status, 200);

    // Third claim for 25000 now succeeds because rejected claim counts 0
    const c3 = await api("/api/claims", {
      method: "POST",
      headers: { Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify({
        policyId: 101,
        claimAmount: 25000,
        incidentDate: "2026-08-01",
        reason: "Third claim after rejected claim",
      }),
    });
    assert.equal(c3.status, 201);

    // Verify role-specific ADMIN dashboard returns only admin fields (no cross-role fields)
    const dash = await api("/api/dashboard", { headers: { Authorization: `Bearer ${adminToken}` } });
    assert.equal(dash.status, 200);
    const dashData = (await dash.json()).data;
    assert.equal(dashData.role, "ADMIN");
    assert.equal(dashData.businessTotals.approvedPayouts, 20000);
    assert.equal("claimQueue" in dashData, false);
    assert.equal("proposalQueue" in dashData, false);
    assert.equal("pendingVerificationQueue" in dashData, false);
  });
});
