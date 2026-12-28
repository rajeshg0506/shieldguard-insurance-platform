const crypto = require("crypto");

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(str) {
  const clean = String(str || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotpSecret(byteLength = 20) {
  return base32Encode(crypto.randomBytes(byteLength));
}

function computeTotpAtStep(base32Secret, step, digits = 6) {
  const key = base32Decode(base32Secret);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = crypto.createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const codeInt =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(codeInt % 10 ** digits).padStart(digits, "0");
}

function verifyTotpCode(base32Secret, code, { window = 1, lastStep = null, nowMs = Date.now(), stepSeconds = 30 } = {}) {
  const normalized = String(code || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(normalized)) {
    return { valid: false, step: null };
  }
  const currentStep = Math.floor(nowMs / 1000 / stepSeconds);
  const providedBuf = Buffer.from(normalized, "utf8");

  for (let delta = -window; delta <= window; delta += 1) {
    const candidateStep = currentStep + delta;
    if (lastStep !== null && lastStep !== undefined && candidateStep <= Number(lastStep)) {
      continue;
    }
    const expected = computeTotpAtStep(base32Secret, candidateStep);
    const expectedBuf = Buffer.from(expected, "utf8");
    if (expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf)) {
      return { valid: true, step: candidateStep };
    }
  }

  return { valid: false, step: null };
}

function buildOtpAuthUri({ secret, email, issuer = "ShieldGuard Demo" }) {
  const label = encodeURIComponent(`${issuer}:${email}`);
  const iss = encodeURIComponent(issuer);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${iss}&algorithm=SHA1&digits=6&period=30`;
}

function generateRecoveryCodes(count = 10) {
  const codes = [];
  for (let i = 0; i < count; i += 1) {
    const raw = crypto.randomBytes(6).toString("hex").toUpperCase();
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`);
  }
  return codes;
}

function hashRecoveryCode(rawCode, saltHex = null) {
  const normalized = String(rawCode || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const salt = saltHex || crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(normalized, salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

function computeRecoveryCodePrefix(rawCode) {
  const normalized = String(rawCode || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const keyMaterial = process.env.KYC_HMAC_KEY || process.env.JWT_SECRET || "recovery-prefix-key";
  return crypto
    .createHmac("sha256", String(keyMaterial))
    .update(`sg-rc:${normalized}`)
    .digest("hex")
    .slice(0, 16);
}

function verifyRecoveryCodeHash(rawCode, storedHash) {
  const parts = String(storedHash || "").split(":");
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const normalized = String(rawCode || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const actualBuf = crypto.scryptSync(normalized, salt, 32);
  const expectedBuf = Buffer.from(expectedHex, "hex");
  return actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf);
}

module.exports = {
  base32Encode,
  base32Decode,
  generateTotpSecret,
  computeTotpAtStep,
  verifyTotpCode,
  buildOtpAuthUri,
  generateRecoveryCodes,
  computeRecoveryCodePrefix,
  hashRecoveryCode,
  verifyRecoveryCodeHash,
};
