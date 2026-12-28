process.env.NODE_ENV = "test";
process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test_db";
process.env.JWT_SECRET = "test-secret-key-at-least-32-characters-long!";

const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { getEnv, resetEnvCache } = require("../src/config/env");
const { canTransitionClaim, canTransitionPolicy, canTransitionProposal, assertCustomerAccess } = require("../src/utils/access");
const { hasPermission, assertNotSelfApproval } = require("../src/auth/permissions");
const { sanitizeCsvCell, toCsv } = require("../src/utils/csv");
const { roundMoney, toNumber, toMinorUnits, fromMinorUnits, divideMinorUnitsRoundHalfUp } = require("../src/utils/money");
const { issueAccessToken, verifyAccessToken } = require("../src/utils/session");
const { lockPolicyRow } = require("../src/utils/lock");
const { strongPasswordSchema, loginSchema } = require("../src/validators/auth.validator");
const { computeUsedCoverageUnits, assertIncidentDateInPolicyPeriod } = require("../src/services/claim.service");
const { deriveBillingPeriod, computeInstallmentAmountString, assertBillingPeriodInPolicyTerm } = require("../src/services/payment.service");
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
const { validateConfigValue } = require("../src/services/config.service");
const { maskEmail, sendStaffInvitation } = require("../src/utils/mailer");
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

  it("parses valid env configuration with secure defaults", () => {
    const prevRounds = process.env.BCRYPT_SALT_ROUNDS;
    const prevExp = process.env.JWT_EXPIRES_IN;
    delete process.env.BCRYPT_SALT_ROUNDS;
    delete process.env.JWT_EXPIRES_IN;
    resetEnvCache();
    try {
      const env = getEnv();
      assert.equal(env.NODE_ENV, "test");
      assert.equal(env.PORT, 5000);
      assert.equal(env.JWT_EXPIRES_IN, "15m");
      assert.equal(env.BCRYPT_SALT_ROUNDS, 12);
      assert.ok(env.corsOrigins.includes("http://localhost:5173"));
      assert.equal(env.maxUploadBytes, 5 * 1024 * 1024);
    } finally {
      if (prevRounds !== undefined) process.env.BCRYPT_SALT_ROUNDS = prevRounds;
      if (prevExp !== undefined) process.env.JWT_EXPIRES_IN = prevExp;
      resetEnvCache();
    }
  });

  it("enforces bcrypt cost >= 12 outside test mode and 72-byte password cap", async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevRounds = process.env.BCRYPT_SALT_ROUNDS;
    const prevSecret = process.env.JWT_SECRET;
    const prevHmac = process.env.KYC_HMAC_KEY;
    try {
      process.env.NODE_ENV = "development";
      process.env.BCRYPT_SALT_ROUNDS = "10";
      process.env.JWT_SECRET = "x9K!mP2$vL8@nR4#wQ7&yT1^zB5*cD3%eF6+gH0=jM";
      process.env.KYC_HMAC_KEY = "k7L#pQ9$rS2@tU4&vW6^xY8*zA1!bC3%dE5+fG7=hJ";
      resetEnvCache();
      assert.throws(() => getEnv(), /at least 12/);

      assert.equal(strongPasswordSchema.safeParse("A1" + "a".repeat(71)).success, false);
      assert.equal(strongPasswordSchema.safeParse("A1" + "🔑".repeat(18)).success, false); // 74 UTF-8 bytes
      assert.equal(loginSchema.safeParse({ email: "u@example.com", password: "a".repeat(73) }).success, false);

      // lockPolicyRow fails closed outside test mode when $queryRaw is unavailable
      await assert.rejects(() => lockPolicyRow({}, 1), /row locking/i);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevRounds !== undefined) process.env.BCRYPT_SALT_ROUNDS = prevRounds;
      else delete process.env.BCRYPT_SALT_ROUNDS;
      process.env.JWT_SECRET = prevSecret;
      if (prevHmac !== undefined) process.env.KYC_HMAC_KEY = prevHmac;
      else delete process.env.KYC_HMAC_KEY;
      resetEnvCache();
    }
  });

  it("rejects short or known weak JWT secrets and missing/weak KYC_HMAC_KEY outside test", () => {
    const prevEnv = process.env.NODE_ENV;
    const prevSecret = process.env.JWT_SECRET;
    const prevHmac = process.env.KYC_HMAC_KEY;
    const prevDataKey = process.env.DATA_ENCRYPTION_KEY;
    const prevDataKeys = process.env.DATA_ENCRYPTION_KEYS;
    try {
      for (const envName of ["development", "production"]) {
        process.env.NODE_ENV = envName;
        process.env.KYC_HMAC_KEY = "k7L#pQ9$rS2@tU4&vW6^xY8*zA1!bC3%dE5+fG7=hJ";
        process.env.DATA_ENCRYPTION_KEY = "";
        process.env.DATA_ENCRYPTION_KEYS = "";

        process.env.JWT_SECRET = "too-short-secret-31-characters!";
        resetEnvCache();
        assert.throws(() => getEnv(), /at least 32 characters/);

        process.env.JWT_SECRET = "replace-with-a-strong-random-secret-key-at-least-32-chars";
        resetEnvCache();
        assert.throws(() => getEnv(), /too weak|placeholder/i);

        process.env.JWT_SECRET = "a".repeat(64);
        resetEnvCache();
        assert.throws(() => getEnv(), /too weak|placeholder/i);

        process.env.JWT_SECRET = "x9K!mP2$vL8@nR4#wQ7&yT1^zB5*cD3%eF6+gH0=jM";
        process.env.KYC_HMAC_KEY = "";
        resetEnvCache();
        assert.throws(() => getEnv(), /KYC_HMAC_KEY/i);

        process.env.KYC_HMAC_KEY = "replace-with-placeholder-hmac-key-long-enough-123";
        resetEnvCache();
        assert.throws(() => getEnv(), /KYC_HMAC_KEY.*weak|placeholder/i);

        process.env.KYC_HMAC_KEY = "k7L#pQ9$rS2@tU4&vW6^xY8*zA1!bC3%dE5+fG7=hJ";
        if (envName === "production") {
          resetEnvCache();
          assert.throws(() => getEnv(), /DATA_ENCRYPTION_KEY/i);
          process.env.DATA_ENCRYPTION_KEY = "m4N$qR8@tV1#wX5&yZ9^aB2*cD6%eF0+gH3=jK7!lP";
        }
        resetEnvCache();
        assert.doesNotThrow(() => getEnv());
      }
    } finally {
      process.env.NODE_ENV = prevEnv;
      process.env.JWT_SECRET = prevSecret;
      if (prevHmac !== undefined) process.env.KYC_HMAC_KEY = prevHmac;
      else delete process.env.KYC_HMAC_KEY;
      if (prevDataKey !== undefined) process.env.DATA_ENCRYPTION_KEY = prevDataKey;
      else delete process.env.DATA_ENCRYPTION_KEY;
      if (prevDataKeys !== undefined) process.env.DATA_ENCRYPTION_KEYS = prevDataKeys;
      else delete process.env.DATA_ENCRYPTION_KEYS;
      resetEnvCache();
    }
  });
});

describe("State machines & access control", () => {
  it("enforces claim status transitions", () => {
    assert.equal(canTransitionClaim("PENDING", "UNDER_REVIEW"), true);
    assert.equal(canTransitionClaim("PENDING", "SECOND_APPROVAL_REQUIRED"), true);
    assert.equal(canTransitionClaim("SECOND_APPROVAL_REQUIRED", "APPROVED"), true);
    assert.equal(canTransitionClaim("SECOND_APPROVAL_REQUIRED", "REJECTED"), true);
    assert.equal(canTransitionProposal("PENDING", "INFO_REQUESTED"), true);
    assert.equal(canTransitionProposal("INFO_REQUESTED", "APPROVED"), true);
    assert.equal(canTransitionProposal("APPROVED", "REJECTED"), false);
    assert.equal(hasPermission("AGENT", "claim:review"), false);
    assert.equal(hasPermission("AGENT", "policy:create"), false);
    assert.equal(hasPermission("ADMIN", "claim:review"), false);
    assert.equal(hasPermission("ADMIN", "proposal:review"), false);
    assert.equal(hasPermission("ADMIN", "payment:verify_offline"), false);
    assert.equal(hasPermission("UNDERWRITER", "proposal:review"), true);
    assert.equal(hasPermission("CLAIMS_OFFICER", "claim:review"), true);
    assert.equal(hasPermission("FINANCE", "payment:verify_offline"), true);
    assert.throws(() => assertNotSelfApproval(5, 5, "test"), /self-approval/i);
    assert.doesNotThrow(() => assertNotSelfApproval(5, 6, "test"));
    assert.equal(canTransitionClaim("PENDING", "APPROVED"), true);
    assert.equal(canTransitionClaim("PENDING", "REJECTED"), true);
    assert.equal(canTransitionClaim("UNDER_REVIEW", "APPROVED"), true);
    assert.equal(canTransitionClaim("UNDER_REVIEW", "REJECTED"), true);
    assert.equal(canTransitionClaim("APPROVED", "REJECTED"), false);
    assert.equal(canTransitionClaim("REJECTED", "APPROVED"), false);
    assert.equal(canTransitionClaim("PENDING", "PENDING"), false);
  });

  it("enforces policy status transitions", () => {
    assert.equal(canTransitionPolicy("PENDING_PAYMENT", "ACTIVE"), true);
    assert.equal(canTransitionPolicy("PENDING_PAYMENT", "LAPSED"), true);
    assert.equal(canTransitionPolicy("ACTIVE", "LAPSED"), true);
    assert.equal(canTransitionPolicy("LAPSED", "PENDING_PAYMENT"), true);
    assert.equal(canTransitionPolicy("LAPSED", "ACTIVE"), false);
    assert.equal(canTransitionPolicy("ACTIVE", "CANCELLED"), true);
    assert.equal(canTransitionPolicy("ACTIVE", "EXPIRED"), true);
    assert.equal(canTransitionPolicy("CANCELLED", "ACTIVE"), false);
    assert.equal(canTransitionPolicy("EXPIRED", "CANCELLED"), false);
  });

  it("enforces customer ownership access rules (agents cannot access unassigned customers)", () => {
    assert.doesNotThrow(() => assertCustomerAccess({ id: 1, role: "ADMIN" }, { userId: 99, agentId: 5 }));
    assert.doesNotThrow(() => assertCustomerAccess({ id: 1, role: "ADMIN" }, { userId: 99, agentId: null }));
    assert.doesNotThrow(() => assertCustomerAccess({ id: 5, role: "AGENT" }, { userId: 99, agentId: 5 }));
    assert.throws(() => assertCustomerAccess({ id: 5, role: "AGENT" }, { userId: 99, agentId: null }));
    assert.throws(() => assertCustomerAccess({ id: 5, role: "AGENT" }, { userId: 99, agentId: 8 }));
    assert.doesNotThrow(() => assertCustomerAccess({ id: 99, role: "CUSTOMER" }, { userId: 99, agentId: 5 }));
    assert.throws(() => assertCustomerAccess({ id: 100, role: "CUSTOMER" }, { userId: 99, agentId: 5 }));
  });

  it("issues versioned tokens and rejects legacy tokens lacking passwordVersion", () => {
    const jwt = require("jsonwebtoken");
    const token = issueAccessToken({ id: 7, role: "CUSTOMER", email: "a@b.co", passwordVersion: 2 });
    const decoded = verifyAccessToken(token);
    assert.equal(decoded.userId, 7);
    assert.equal(decoded.passwordVersion, 2);

    const legacyToken = jwt.sign({ sub: "7", role: "CUSTOMER", typ: "access" }, process.env.JWT_SECRET, { expiresIn: "1h" });
    assert.throws(() => verifyAccessToken(legacyToken), /no longer valid/i);
  });

  it("counts each claim once using exact minor units and enforces incident date window", () => {
    const used = computeUsedCoverageUnits([
      { id: 1, status: "APPROVED", claimAmount: "5000.00", approvedAmount: "3200.50" },
      { id: 2, status: "PENDING", claimAmount: "1000.25", approvedAmount: null },
      { id: 3, status: "UNDER_REVIEW", claimAmount: "799.25", approvedAmount: null },
      { id: 4, status: "REJECTED", claimAmount: "20000.00", approvedAmount: null },
    ]);
    assert.equal(used, 500000n); // 3200.50 + 1000.25 + 799.25 = 5000.00 exactly; rejected = 0

    const usedExcludingPending = computeUsedCoverageUnits(
      [
        { id: 1, status: "APPROVED", claimAmount: "5000.00", approvedAmount: "3200.50" },
        { id: 2, status: "PENDING", claimAmount: "1000.25", approvedAmount: null },
      ],
      2
    );
    assert.equal(usedExcludingPending, 320050n);

    const policy = { startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31") };
    assert.doesNotThrow(() => assertIncidentDateInPolicyPeriod(new Date("2026-06-15"), policy));
    assert.throws(() => assertIncidentDateInPolicyPeriod(new Date("2025-12-31"), policy));
    assert.throws(() => assertIncidentDateInPolicyPeriod(new Date("2027-01-01"), policy));
  });

  it("derives exact server-side billing periods and installment amounts", () => {
    assert.equal(deriveBillingPeriod("ANNUAL", new Date("2026-11-15")), "2026");
    assert.equal(deriveBillingPeriod("QUARTERLY", new Date("2026-11-15")), "2026-Q4");
    assert.equal(deriveBillingPeriod("MONTHLY", new Date("2026-03-15")), "2026-03");
    assert.equal(computeInstallmentAmountString({ premiumAmount: "1000.00", billingCycle: "QUARTERLY" }), "250.00");
    assert.equal(computeInstallmentAmountString({ premiumAmount: "100.00", billingCycle: "MONTHLY" }), "8.33");
    assert.equal(fromMinorUnits(divideMinorUnitsRoundHalfUp(toMinorUnits("100.00"), 3)), 33.33);

    const termPolicy = {
      billingCycle: "QUARTERLY",
      startDate: new Date("2026-04-01"),
      endDate: new Date("2027-03-31"),
    };
    assert.doesNotThrow(() => assertBillingPeriodInPolicyTerm("2026-Q2", termPolicy));
    assert.doesNotThrow(() => assertBillingPeriodInPolicyTerm("2027-Q1", termPolicy));
    assert.throws(() => assertBillingPeriodInPolicyTerm("2026-Q1", termPolicy));
    assert.throws(() => assertBillingPeriodInPolicyTerm("2027-Q2", termPolicy));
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
      inviteToken: "abc123secret",
      nested: { authorization: "Bearer token", inviteUrl: "https://x?token=1", ok: true },
    });
    assert.equal(out.email, "user@example.com");
    assert.equal(out.password, "[REDACTED]");
    assert.equal(out.inviteToken, "[REDACTED]");
    assert.equal(out.nested.authorization, "[REDACTED]");
    assert.equal(out.nested.inviteUrl, "[REDACTED]");
    assert.equal(out.nested.ok, true);
  });

  it("validates SystemConfig bounds, types, integers, and TTLs", () => {
    assert.equal(validateConfigValue("claims.single_approval_limit_inr", "75000"), "75000");
    assert.throws(() => validateConfigValue("claims.single_approval_limit_inr", "50"), /between/);
    assert.throws(() => validateConfigValue("claims.single_approval_limit_inr", "abc"), /valid number/);
    assert.throws(() => validateConfigValue("policy.grace_days_monthly", "12.5"), /whole integer/);
    assert.equal(validateConfigValue("auth.access_token_ttl", "15m"), "15m");
    assert.throws(() => validateConfigValue("auth.access_token_ttl", "99h"), /duration/);
    assert.throws(() => validateConfigValue("unknown.config.key", "1"), /not recognized/);
  });

  it("masks recipient emails and never logs raw staff invitation tokens", async () => {
    assert.equal(maskEmail("alice.smith@example.com"), "al***@example.com");
    assert.equal(maskEmail("invalid"), "[redacted]");

    const secretToken = "deadbeef".repeat(8);
    const lines = [];
    const origLog = console.log;
    console.log = (msg) => lines.push(String(msg));
    try {
      const res = await sendStaffInvitation({
        to: "new.staff@example.com",
        name: "New Staff",
        role: "UNDERWRITER",
        expiresAt: new Date("2027-01-01T00:00:00Z"),
        inviteToken: secretToken,
      });
      assert.equal(res.queued, true);
    } finally {
      console.log = origLog;
    }
    const combined = lines.join("\n");
    assert.equal(combined.includes(secretToken), false);
    assert.equal(combined.includes("new.staff@example.com"), false);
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
