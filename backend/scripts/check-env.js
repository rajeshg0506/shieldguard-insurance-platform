/*
 * Non-secret environment hygiene checker for ShieldGuard.
 * NEVER prints secret values, substrings, or hashes — reports only key names,
 * status, character length, reason, and whether distinct purposes reuse the same value.
 *
 * USAGE:
 *   node scripts/check-env.js [path-to-.env]
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { isWeakJwtSecret } = require("../src/config/env");

const COMMON_WEAK_PASSWORDS = new Set([
  "1234",
  "12345",
  "123456",
  "12345678",
  "postgres",
  "password",
  "admin",
  "root",
  "secret",
  "test",
  "qwerty",
  "shieldguard",
]);

function parseEnvText(text) {
  const map = {};
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    map[key] = val;
  }
  return map;
}

function fingerprint(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function checkSecretKey(key, value, { minLen = 32, required = true } = {}) {
  const val = String(value || "").trim();
  if (!val) {
    return {
      key,
      status: required ? "FAIL" : "WARN",
      length: 0,
      reason: required ? "Missing or empty" : "Not configured",
    };
  }
  if (val.length < minLen) {
    return {
      key,
      status: "FAIL",
      length: val.length,
      reason: `Too short (${val.length} chars; require >= ${minLen})`,
    };
  }
  if (isWeakJwtSecret(val)) {
    return {
      key,
      status: "FAIL",
      length: val.length,
      reason: "Weak or known placeholder value",
    };
  }
  return {
    key,
    status: "PASS",
    length: val.length,
    reason: "Length and entropy heuristics OK",
  };
}

function checkDatabaseUrl(rawUrl) {
  const val = String(rawUrl || "").trim();
  if (!val) {
    return { key: "DATABASE_URL", status: "FAIL", length: 0, reason: "Missing or empty", dbPassword: "" };
  }
  let parsed;
  try {
    parsed = new URL(val);
  } catch {
    return { key: "DATABASE_URL", status: "FAIL", length: val.length, reason: "Invalid URL syntax", dbPassword: "" };
  }
  const dbPass = decodeURIComponent(parsed.password || "");
  if (!dbPass) {
    return { key: "DATABASE_URL", status: "FAIL", length: 0, reason: "Database password is empty", dbPassword: "" };
  }
  if (COMMON_WEAK_PASSWORDS.has(dbPass.toLowerCase())) {
    return { key: "DATABASE_URL", status: "FAIL", length: dbPass.length, reason: "Database password is a common weak password", dbPassword: dbPass };
  }
  if (dbPass.length < 16) {
    return { key: "DATABASE_URL", status: "FAIL", length: dbPass.length, reason: `Database password too short (${dbPass.length} chars; recommend >= 16, ideally 32+)`, dbPassword: dbPass };
  }
  return { key: "DATABASE_URL", status: "PASS", length: dbPass.length, reason: "Database URL valid and password length OK", dbPassword: dbPass };
}

function checkDataEncryptionKeys(envMap) {
  const multi = String(envMap.DATA_ENCRYPTION_KEYS || "").trim();
  const single = String(envMap.DATA_ENCRYPTION_KEY || "").trim();
  if (multi) {
    const entries = multi.split(",").map((s) => s.trim()).filter(Boolean);
    if (entries.length === 0) {
      return { check: { key: "DATA_ENCRYPTION_KEYS", status: "FAIL", length: 0, reason: "Empty list" }, values: [] };
    }
    const values = [];
    for (const entry of entries) {
      const idx = entry.indexOf(":");
      if (idx === -1) {
        return { check: { key: "DATA_ENCRYPTION_KEYS", status: "FAIL", length: entry.length, reason: "Entries must use version:key format" }, values: [] };
      }
      const keyVal = entry.slice(idx + 1).trim();
      const chk = checkSecretKey("DATA_ENCRYPTION_KEYS", keyVal, { minLen: 32, required: true });
      if (chk.status !== "PASS") return { check: chk, values: [] };
      values.push(keyVal);
    }
    return {
      check: { key: "DATA_ENCRYPTION_KEYS", status: "PASS", length: values.length, reason: `${values.length} versioned key(s) OK` },
      values,
    };
  }
  const chk = checkSecretKey("DATA_ENCRYPTION_KEY", single, { minLen: 32, required: true });
  return { check: chk, values: single ? [single] : [] };
}

function checkEnvMap(envMap) {
  const checks = [];
  const dbRes = checkDatabaseUrl(envMap.DATABASE_URL);
  checks.push({ key: dbRes.key, status: dbRes.status, length: dbRes.length, reason: dbRes.reason });

  checks.push(checkSecretKey("JWT_SECRET", envMap.JWT_SECRET, { minLen: 32, required: true }));
  checks.push(checkSecretKey("KYC_HMAC_KEY", envMap.KYC_HMAC_KEY, { minLen: 32, required: true }));

  const encRes = checkDataEncryptionKeys(envMap);
  checks.push(encRes.check);

  checks.push(checkSecretKey("BACKUP_ENCRYPTION_KEY", envMap.BACKUP_ENCRYPTION_KEY, { minLen: 32, required: true }));

  const cors = String(envMap.CORS_ORIGIN || "").trim();
  if (!cors) {
    checks.push({ key: "CORS_ORIGIN", status: "WARN", length: 0, reason: "Not set (defaults to http://localhost:5173)" });
  } else if (cors.split(",").map((s) => s.trim()).includes("*")) {
    checks.push({ key: "CORS_ORIGIN", status: "FAIL", length: cors.length, reason: "Wildcard '*' is forbidden with credentialed cookies" });
  } else {
    checks.push({ key: "CORS_ORIGIN", status: "PASS", length: cors.length, reason: "Explicit origin allowlist configured" });
  }

  const rzpKey = String(envMap.RAZORPAY_KEY_ID || "").trim();
  if (!rzpKey) {
    checks.push({ key: "RAZORPAY_KEY_ID", status: "PASS", length: 0, reason: "Unset (online payments safely disabled)" });
  } else if (rzpKey.startsWith("rzp_live_")) {
    checks.push({ key: "RAZORPAY_KEY_ID", status: "FAIL", length: rzpKey.length, reason: "LIVE key detected — demo must use rzp_test_ only" });
  } else {
    checks.push({ key: "RAZORPAY_KEY_ID", status: "PASS", length: rzpKey.length, reason: "TEST key format OK" });
  }

  // Detect duplicate secrets reused across distinct security purposes (via in-memory SHA-256 only).
  const purposeEntries = [];
  if (dbRes.dbPassword) purposeEntries.push({ key: "DATABASE_URL(password)", fp: fingerprint(dbRes.dbPassword) });
  if (String(envMap.JWT_SECRET || "").trim()) purposeEntries.push({ key: "JWT_SECRET", fp: fingerprint(envMap.JWT_SECRET.trim()) });
  if (String(envMap.KYC_HMAC_KEY || "").trim()) purposeEntries.push({ key: "KYC_HMAC_KEY", fp: fingerprint(envMap.KYC_HMAC_KEY.trim()) });
  for (let i = 0; i < encRes.values.length; i += 1) {
    const label = encRes.values.length > 1 ? `DATA_ENCRYPTION_KEYS[${i}]` : "DATA_ENCRYPTION_KEY";
    purposeEntries.push({ key: label, fp: fingerprint(encRes.values[i]) });
  }
  if (String(envMap.BACKUP_ENCRYPTION_KEY || "").trim()) {
    purposeEntries.push({ key: "BACKUP_ENCRYPTION_KEY", fp: fingerprint(envMap.BACKUP_ENCRYPTION_KEY.trim()) });
  }

  const seen = new Map();
  const duplicates = [];
  for (const entry of purposeEntries) {
    if (seen.has(entry.fp)) {
      duplicates.push(`${seen.get(entry.fp)} === ${entry.key}`);
    } else {
      seen.set(entry.fp, entry.key);
    }
  }

  const ok = checks.every((c) => c.status !== "FAIL") && duplicates.length === 0;
  return { ok, checks, duplicates };
}

function formatEnvReport(result) {
  const lines = ["Environment Check (values NEVER printed):"];
  for (const c of result.checks) {
    lines.push(`  [${c.status}] ${c.key} (len=${c.length}): ${c.reason}`);
  }
  if (result.duplicates.length > 0) {
    lines.push("  [FAIL] Duplicate secret values reused across distinct purposes:");
    for (const d of result.duplicates) {
      lines.push(`         - ${d}`);
    }
  } else {
    lines.push("  [PASS] All configured secret purposes use distinct values");
  }
  lines.push(`Overall: ${result.ok ? "PASS" : "FAIL"}`);
  return lines.join("\n");
}

if (require.main === module) {
  const target = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.resolve(__dirname, "../.env");
  if (!fs.existsSync(target)) {
    console.error(`[FAIL] File not found: ${target}`);
    process.exit(1);
  }
  const envMap = parseEnvText(fs.readFileSync(target, "utf8"));
  const result = checkEnvMap(envMap);
  console.log(formatEnvReport(result));
  if (!result.ok) process.exit(1);
}

module.exports = {
  parseEnvText,
  checkEnvMap,
  formatEnvReport,
};
