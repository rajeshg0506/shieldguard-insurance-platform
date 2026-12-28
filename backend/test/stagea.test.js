const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const { checkEnvMap, formatEnvReport, parseEnvText } = require("../scripts/check-env");
const { classifyHistoryPath, scanBlobText } = require("../scripts/git-history-scan");

describe("Stage A: .env hygiene checker & git history scanner", () => {
  it("flags missing, short, weak, short-DB-password, and duplicated keys without ever printing secret values", () => {
    const shared = "x9K!mP2$vL8@nR4#wQ7&yT1^zB5*cD3%eF6+gH0=jM";
    const parsed = parseEnvText([
      "NODE_ENV=development",
      "DATABASE_URL=postgresql://postgres:1234@localhost:5433/insurance_management",
      `JWT_SECRET=${shared}`,
      `KYC_HMAC_KEY=${shared}`,
      "DATA_ENCRYPTION_KEY=too-short",
      "BACKUP_ENCRYPTION_KEY=",
    ].join("\n"));

    const res = checkEnvMap(parsed);
    assert.equal(res.ok, false);

    const byKey = Object.fromEntries(res.checks.map((c) => [c.key, c]));
    assert.equal(byKey.DATABASE_URL.status, "FAIL");
    assert.match(byKey.DATABASE_URL.reason, /password.*short|weak/i);
    assert.equal(byKey.DATA_ENCRYPTION_KEY.status, "FAIL");
    assert.match(byKey.DATA_ENCRYPTION_KEY.reason, /short|32/i);
    assert.equal(byKey.BACKUP_ENCRYPTION_KEY.status, "FAIL");
    assert.match(byKey.BACKUP_ENCRYPTION_KEY.reason, /missing/i);
    assert.ok(res.duplicates.length >= 1, "Expected duplicate secret pair detection");

    const text = formatEnvReport(res);
    assert.equal(text.includes(shared), false, "Report must NEVER print secret values");
    assert.equal(text.includes("1234"), false, "Report must NEVER print DB password");
    assert.equal(text.includes("too-short"), false, "Report must NEVER print short secret");
  });

  it("passes when every required key is strong, long, and unique across purposes", () => {
    const gen = () => crypto.randomBytes(32).toString("hex");
    const envMap = {
      NODE_ENV: "production",
      DATABASE_URL: `postgresql://sg_app:${gen()}@localhost:5433/insurance_management`,
      JWT_SECRET: crypto.randomBytes(48).toString("hex"),
      KYC_HMAC_KEY: gen(),
      DATA_ENCRYPTION_KEY: gen(),
      BACKUP_ENCRYPTION_KEY: gen(),
      CORS_ORIGIN: "https://portal.example.test",
      PUBLIC_BASE_URL: "https://portal.example.test",
    };

    const res = checkEnvMap(envMap);
    assert.equal(res.ok, true, JSON.stringify(res, null, 2));
    assert.equal(res.duplicates.length, 0);
  });

  it("detects forbidden paths and secret patterns in git history without echoing matched text", () => {
    assert.ok(classifyHistoryPath("backend/.env").length > 0);
    assert.ok(classifyHistoryPath("backups/pre_phase1.dump").length > 0);
    assert.ok(classifyHistoryPath("backend/private_uploads/abc.pdf").length > 0);
    assert.equal(classifyHistoryPath("backend/.env.example").length, 0);

    const fakeLive = ["rzp", "live", "ABCDEF123456"].join("_");
    const hits = scanBlobText(`key=${fakeLive}`);
    assert.deepEqual(hits, ["Razorpay LIVE key"]);
  });
});
