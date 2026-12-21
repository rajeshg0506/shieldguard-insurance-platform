process.env.NODE_ENV = "test";
process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test_db";
process.env.JWT_SECRET = "test-secret-key-at-least-32-characters-long!";

const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { getEnv, resetEnvCache } = require("../src/config/env");
const { canTransitionClaim, canTransitionPolicy, assertCustomerAccess } = require("../src/utils/access");
const { sanitizeCsvCell, toCsv } = require("../src/utils/csv");
const { roundMoney, toNumber } = require("../src/utils/money");
const {
  generatePolicyNumber,
  generateClaimNumber,
  generateReceiptNumber,
  generateStoredFileName,
  sanitizeDisplayFileName,
} = require("../src/utils/generators");
const { resolveSafeUploadPath, UPLOAD_DIR } = require("../src/middleware/upload.middleware");
const { mapPrismaError } = require("../src/middleware/error.middleware");
const { calculateQuoteBreakdown } = require("../src/services/plan.service");
const { redact } = require("../src/utils/logger");
const {
  generatePolicyCertificatePdf,
  generatePaymentReceiptPdf,
  generateClaimSummaryPdf,
} = require("../src/utils/pdf");

describe("Environment validation", () => {
  beforeEach(() => {
    resetEnvCache();
  });

  it("parses valid env configuration", () => {
    const env = getEnv();
    assert.equal(env.NODE_ENV, "test");
    assert.equal(env.PORT, 5000);
    assert.ok(env.corsOrigins.includes("http://localhost:5173"));
    assert.equal(env.maxUploadBytes, 5 * 1024 * 1024);
  });

  it("rejects weak JWT secret in production", () => {
    const prevEnv = process.env.NODE_ENV;
    const prevSecret = process.env.JWT_SECRET;
    process.env.NODE_ENV = "production";
    process.env.JWT_SECRET = "too-short-secret-20";
    try {
      assert.throws(() => getEnv(), /32 characters in production/);
    } finally {
      process.env.NODE_ENV = prevEnv;
      process.env.JWT_SECRET = prevSecret;
      resetEnvCache();
    }
  });
});

describe("State machines & access control", () => {
  it("enforces claim status transitions", () => {
    assert.equal(canTransitionClaim("PENDING", "UNDER_REVIEW"), true);
    assert.equal(canTransitionClaim("PENDING", "APPROVED"), true);
    assert.equal(canTransitionClaim("PENDING", "REJECTED"), true);
    assert.equal(canTransitionClaim("UNDER_REVIEW", "APPROVED"), true);
    assert.equal(canTransitionClaim("UNDER_REVIEW", "REJECTED"), true);
    assert.equal(canTransitionClaim("APPROVED", "REJECTED"), false);
    assert.equal(canTransitionClaim("REJECTED", "APPROVED"), false);
    assert.equal(canTransitionClaim("PENDING", "PENDING"), false);
  });

  it("enforces policy status transitions", () => {
    assert.equal(canTransitionPolicy("ACTIVE", "CANCELLED"), true);
    assert.equal(canTransitionPolicy("ACTIVE", "EXPIRED"), true);
    assert.equal(canTransitionPolicy("CANCELLED", "ACTIVE"), false);
    assert.equal(canTransitionPolicy("EXPIRED", "CANCELLED"), false);
  });

  it("enforces customer ownership access rules", () => {
    assert.doesNotThrow(() => assertCustomerAccess({ id: 1, role: "ADMIN" }, { userId: 99, agentId: 5 }));
    assert.doesNotThrow(() => assertCustomerAccess({ id: 5, role: "AGENT" }, { userId: 99, agentId: 5 }));
    assert.doesNotThrow(() => assertCustomerAccess({ id: 5, role: "AGENT" }, { userId: 99, agentId: null }));
    assert.throws(() => assertCustomerAccess({ id: 5, role: "AGENT" }, { userId: 99, agentId: 8 }));
    assert.doesNotThrow(() => assertCustomerAccess({ id: 99, role: "CUSTOMER" }, { userId: 99, agentId: 5 }));
    assert.throws(() => assertCustomerAccess({ id: 100, role: "CUSTOMER" }, { userId: 99, agentId: 5 }));
  });
});

describe("Security & data integrity utilities", () => {
  it("neutralizes CSV formula injection and escapes quotes", () => {
    assert.equal(sanitizeCsvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
    assert.equal(sanitizeCsvCell("+SUM(A1:A2)"), "'+SUM(A1:A2)");
    assert.equal(sanitizeCsvCell("-100"), "'-100");
    assert.equal(sanitizeCsvCell("@mention"), "'@mention");
    assert.equal(sanitizeCsvCell('Hello, "World"'), '"Hello, ""World"""');

    const csv = toCsv([{ name: "=BAD", amount: 42 }], [
      { label: "Name", key: "name" },
      { label: "Amount", key: "amount" },
    ]);
    assert.equal(csv, "Name,Amount\r\n'=BAD,42");
  });

  it("blocks path traversal in upload resolution", () => {
    const safe = resolveSafeUploadPath("abc-123.pdf");
    assert.equal(safe, path.resolve(UPLOAD_DIR, "abc-123.pdf"));
    assert.throws(() => resolveSafeUploadPath("../.env"));
    assert.throws(() => resolveSafeUploadPath("..\\secret.txt"));
    assert.throws(() => resolveSafeUploadPath("/etc/passwd"));
  });

  it("redacts sensitive keys in structured logs", () => {
    const out = redact({
      email: "user@example.com",
      password: "secretPassword",
      nested: { authorization: "Bearer token", ok: true },
    });
    assert.equal(out.email, "user@example.com");
    assert.equal(out.password, "[REDACTED]");
    assert.equal(out.nested.authorization, "[REDACTED]");
    assert.equal(out.nested.ok, true);
  });

  it("generates unique collision-resistant references and safe filenames", () => {
    const p1 = generatePolicyNumber();
    const p2 = generatePolicyNumber();
    assert.match(p1, /^POL-\d{8}-[A-F0-9]{8}$/);
    assert.notEqual(p1, p2);
    assert.match(generateClaimNumber(), /^CLM-\d{8}-[A-F0-9]{8}$/);
    assert.match(generateReceiptNumber(), /^RCP-\d{8}-[A-F0-9]{8}$/);
    assert.match(generateStoredFileName("../../../evil.PDF"), /^[a-f0-9-]+\.pdf$/);
    assert.equal(sanitizeDisplayFileName("my/../invoice?.pdf"), "invoice_.pdf");
  });

  it("rounds monetary values accurately", () => {
    assert.equal(roundMoney(0.1 + 0.2), 0.3);
    assert.equal(toNumber("123.456"), 123.46);
    assert.equal(toNumber({ toNumber: () => 99.99 }), 99.99);
  });

  it("maps Prisma error codes to safe HTTP statuses", () => {
    assert.equal(mapPrismaError({ code: "P2002", meta: { target: ["email"] } }).statusCode, 409);
    assert.equal(mapPrismaError({ code: "P2025" }).statusCode, 404);
    assert.equal(mapPrismaError({ code: "P2003" }).statusCode, 400);
    assert.equal(mapPrismaError({ code: "P2999" }), null);
  });
});

describe("Quote calculator & PDF generation", () => {
  const samplePlan = {
    id: 1,
    code: "HLTH-FAM",
    name: "Family Shield Plus",
    policyType: "Health",
    description: "Family plan",
    baseAnnualRate: 1200,
    minCoverage: 50000,
    maxCoverage: 500000,
    defaultDeductible: 1000,
    durationMonths: 12,
    features: [],
    isActive: true,
  };

  it("calculates deterministic quote breakdown", () => {
    const quote = calculateQuoteBreakdown(samplePlan, {
      coverageAmount: 150000,
      age: 35,
      billingCycle: "QUARTERLY",
      durationMonths: 12,
      deductible: 1500,
    });
    assert.equal(quote.installments, 4);
    assert.ok(quote.annualPremium > 0);
    assert.equal(quote.totalTermPremium, quote.annualPremium);
    assert.ok(quote.perInstallmentAmount > 0);
  });

  it("rejects out-of-range coverage amounts", () => {
    assert.throws(() =>
      calculateQuoteBreakdown(samplePlan, {
        coverageAmount: 5000,
        age: 35,
        billingCycle: "ANNUAL",
        durationMonths: 12,
      })
    );
  });

  it("generates real PDF buffers for certificates, receipts, and claim summaries", async () => {
    const policyPdf = await generatePolicyCertificatePdf({
      policyNumber: "POL-TEST-1",
      policyType: "Health",
      status: "ACTIVE",
      coverageAmount: 150000,
      premiumAmount: 1450,
      deductible: 1000,
      billingCycle: "ANNUAL",
      startDate: new Date("2026-01-01"),
      endDate: new Date("2027-01-01"),
      customer: { phone: "555-0100", address: "123 Main", user: { name: "Jane Doe", email: "jane@example.com" } },
      plan: { name: "Family Shield Plus" },
    });
    assert.equal(policyPdf.subarray(0, 5).toString(), "%PDF-");

    const receiptPdf = await generatePaymentReceiptPdf({
      receiptNumber: "RCP-TEST-1",
      amount: 1450,
      paymentStatus: "PAID",
      paymentMethod: "CARD",
      paymentDate: new Date("2026-01-01"),
      dueDate: new Date("2026-01-01"),
      policy: {
        policyNumber: "POL-TEST-1",
        policyType: "Health",
        customer: { user: { name: "Jane Doe", email: "jane@example.com" } },
      },
    });
    assert.equal(receiptPdf.subarray(0, 5).toString(), "%PDF-");

    const claimPdf = await generateClaimSummaryPdf({
      claimNumber: "CLM-TEST-1",
      claimAmount: 2000,
      approvedAmount: 1800,
      status: "APPROVED",
      reason: "Hospital outpatient treatment",
      incidentDate: new Date("2026-02-01"),
      submissionDate: new Date("2026-02-02"),
      reviewedAt: new Date("2026-02-05"),
      reviewNotes: "Verified invoice",
      reviewedBy: { name: "Agent Smith" },
      policy: {
        policyNumber: "POL-TEST-1",
        policyType: "Health",
        coverageAmount: 150000,
        customer: { user: { name: "Jane Doe", email: "jane@example.com" } },
      },
    });
    assert.equal(claimPdf.subarray(0, 5).toString(), "%PDF-");
  });
});
