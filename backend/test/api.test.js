process.env.NODE_ENV = "test";
process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test_db";
process.env.JWT_SECRET = "test-secret-key-at-least-32-characters-long!";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { issueAccessToken } = require("../src/utils/session");

const { createApp } = require("../src/app");
const prisma = require("../src/config/prisma");

let server;
let baseUrl;
let adminToken;
let customerToken;

function request(pathname, options = {}) {
  return fetch(`${baseUrl}${pathname}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
}

describe("API integration tests (mocked Prisma)", () => {
  before(async () => {
    const mockUsers = {
      1: {
        id: 1,
        name: "Admin User",
        email: "admin@test.local",
        role: "ADMIN",
        isActive: true,
        totpEnabled: true,
        passwordVersion: 1,
        customer: null,
      },
      2: {
        id: 2,
        name: "Customer User",
        email: "customer@test.local",
        role: "CUSTOMER",
        isActive: true,
        passwordVersion: 1,
        customer: { id: 10, agentId: 1 },
      },
    };

    const mockPolicies = [
      {
        id: 101,
        customerId: 10,
        planId: 1,
        policyNumber: "POL-TEST-101",
        policyType: "Health",
        premiumAmount: 1200,
        coverageAmount: 150000,
        deductible: 500,
        billingCycle: "ANNUAL",
        startDate: new Date("2026-01-01"),
        endDate: new Date("2027-12-31"),
        status: "ACTIVE",
        customer: {
          id: 10,
          userId: 2,
          agentId: 1,
          phone: "+1-555-0100",
          address: "100 Main St",
          user: { id: 2, name: "Customer User", email: "customer@test.local" },
        },
        plan: { id: 1, code: "HLTH-FAM", name: "Family Shield", policyType: "Health" },
        claims: [],
        premiumPayments: [],
        documents: [],
        renewals: [],
        renewedFrom: null,
      },
    ];

    prisma.setPrismaForTesting({
      $queryRaw: async () => [{ ok: 1 }],
      $disconnect: async () => {},
      $transaction: async (fn) => fn(prisma.getPrisma()),
      user: {
        findUnique: async ({ where }) => mockUsers[where.id] || null,
      },
      policy: {
        updateMany: async () => ({ count: 0 }),
        findMany: async () => mockPolicies,
        count: async () => mockPolicies.length,
        findUnique: async ({ where }) => mockPolicies.find((p) => p.id === where.id) || null,
      },
      policyPlan: {
        findMany: async () => [
          {
            id: 1,
            code: "HLTH-FAM",
            name: "Family Shield",
            policyType: "Health",
            description: "Family plan",
            baseAnnualRate: 1200,
            minCoverage: 50000,
            maxCoverage: 500000,
            defaultDeductible: 1000,
            durationMonths: 12,
            features: ["Cashless network"],
            isActive: true,
          },
        ],
        findUnique: async ({ where }) =>
          where.id === 1
            ? {
                id: 1,
                code: "HLTH-FAM",
                name: "Family Shield",
                policyType: "Health",
                description: "Family plan",
                baseAnnualRate: 1200,
                minCoverage: 50000,
                maxCoverage: 500000,
                defaultDeductible: 1000,
                durationMonths: 12,
                features: ["Cashless network"],
                isActive: true,
              }
            : null,
      },
      auditLog: {
        create: async () => ({ id: 1 }),
        findMany: async () => [],
        count: async () => 0,
      },
    });

    adminToken = issueAccessToken(mockUsers[1], { sessionId: "mock-sess-admin-1", mfa: true });
    customerToken = issueAccessToken(mockUsers[2], { sessionId: "mock-sess-cust-1" });

    const app = createApp();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await prisma.disconnectPrisma();
  });

  it("responds to health live & ready endpoints with X-Request-Id", async () => {
    const live = await request("/api/health/live");
    assert.equal(live.status, 200);
    assert.ok(live.headers.get("x-request-id"));
    const liveBody = await live.json();
    assert.equal(liveBody.status, "ok");

    const ready = await request("/api/health/ready");
    assert.equal(ready.status, 200);
    const readyBody = await ready.json();
    assert.equal(readyBody.database.status, "up");
  });

  it("returns 404 JSON for unknown routes", async () => {
    const res = await request("/api/does-not-exist");
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.success, false);
    assert.equal(body.code, "NOT_FOUND");
  });

  it("rejects malformed JSON cleanly with 400", async () => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad json",
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.code, "INVALID_JSON");
  });

  it("validates request body with Zod and returns structured field errors", async () => {
    const res = await request("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ email: "not-an-email", password: "123" }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.code, "VALIDATION_ERROR");
    assert.ok(Array.isArray(body.details) && body.details.length > 0);
  });

  it("requires authentication for protected routes", async () => {
    const res = await request("/api/policies");
    assert.equal(res.status, 401);
  });

  it("blocks CUSTOMER from ADMIN-only endpoints with 403", async () => {
    const res = await request("/api/audit-logs", {
      headers: { Authorization: `Bearer ${customerToken}` },
    });
    assert.equal(res.status, 403);
  });

  it("allows ADMIN to access audit logs", async () => {
    const res = await request("/api/audit-logs", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
  });

  it("lists policies, exports CSV, and downloads PDF certificate", async () => {
    const listRes = await request("/api/policies", {
      headers: { Authorization: `Bearer ${customerToken}` },
    });
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.data.items.length, 1);
    assert.equal(listBody.data.items[0].policyNumber, "POL-TEST-101");

    // CUSTOMER cannot bulk-export CSV (staff-only permission); ADMIN can
    const custCsvRes = await request("/api/policies/export", {
      headers: { Authorization: `Bearer ${customerToken}` },
    });
    assert.equal(custCsvRes.status, 403);

    const csvRes = await request("/api/policies/export", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get("content-type"), /text\/csv/);
    const csvText = await csvRes.text();
    assert.match(csvText, /POL-TEST-101/);

    const pdfRes = await request("/api/policies/101/certificate", {
      headers: { Authorization: `Bearer ${customerToken}` },
    });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get("content-type"), "application/pdf");
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.equal(pdfBuf.subarray(0, 5).toString(), "%PDF-");
  });

  it("calculates quote via POST /api/plans/quote", async () => {
    const res = await request("/api/plans/quote", {
      method: "POST",
      headers: { Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify({
        planId: 1,
        coverageAmount: 100000,
        age: 30,
        billingCycle: "ANNUAL",
        durationMonths: 12,
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.ok(body.data.annualPremium > 0);
  });
});
