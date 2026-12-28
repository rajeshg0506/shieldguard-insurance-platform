const crypto = require("crypto");

// Key-versioned AES-256-GCM envelope helper.
// Format: "<version>:<iv_b64url>:<authTag_b64url>:<ciphertext_b64url>"
// Supports zero-downtime key rotation via DATA_ENCRYPTION_KEYS="v2:<hex>,v1:<hex>"
// and DATA_ENCRYPTION_ACTIVE_VERSION="v2".
function normalizeKeyMaterial(raw) {
  if (/^[a-f0-9]{64}$/i.test(raw)) {
    return Buffer.from(raw, "hex");
  }
  return crypto.createHash("sha256").update(raw).digest();
}

function loadKeyRing() {
  const ring = new Map();
  const multi = String(process.env.DATA_ENCRYPTION_KEYS || "").trim();
  if (multi) {
    for (const entry of multi.split(",")) {
      const idx = entry.indexOf(":");
      if (idx === -1) continue;
      const version = entry.slice(0, idx).trim();
      const rawKey = entry.slice(idx + 1).trim();
      if (version && rawKey.length >= 32) {
        ring.set(version, normalizeKeyMaterial(rawKey));
      }
    }
  }

  const single = String(process.env.DATA_ENCRYPTION_KEY || "").trim();
  if (single && single.length >= 32 && !ring.has("v1")) {
    ring.set("v1", normalizeKeyMaterial(single));
  }

  if (ring.size === 0) {
    // Allow fallback strictly in test/development when no dedicated key is configured yet.
    const fallback = process.env.JWT_SECRET || "";
    if (!fallback || process.env.NODE_ENV === "production") {
      throw new Error("DATA_ENCRYPTION_KEY or DATA_ENCRYPTION_KEYS is required for field encryption");
    }
    ring.set("v1", crypto.createHash("sha256").update(`sg-aes-v1:${fallback}`).digest());
  }

  return ring;
}

function getActiveKeyVersion(ring = loadKeyRing()) {
  const configured = String(process.env.DATA_ENCRYPTION_ACTIVE_VERSION || "").trim();
  if (configured && ring.has(configured)) return configured;
  if (configured && !ring.has(configured)) {
    throw new Error(`Configured DATA_ENCRYPTION_ACTIVE_VERSION '${configured}' is missing from key ring`);
  }
  const versions = [...ring.keys()].sort();
  return versions[versions.length - 1];
}

function encryptSecret(plaintext, keyVersion = null) {
  const ring = loadKeyRing();
  const version = keyVersion || getActiveKeyVersion(ring);
  const key = ring.get(version);
  if (!key) {
    throw new Error(`Encryption key version '${version}' is not available`);
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(version, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${version}:${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`;
}

function decryptSecret(envelope) {
  const parts = String(envelope || "").split(":");
  if (parts.length !== 4) {
    throw new Error("Invalid encrypted envelope format");
  }
  const [version, ivB64, tagB64, ctB64] = parts;
  const ring = loadKeyRing();
  const key = ring.get(version);
  if (!key) {
    throw new Error(`Decryption key version '${version}' is not loaded`);
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64url"));
  decipher.setAAD(Buffer.from(version, "utf8"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  const plain = Buffer.concat([decipher.update(Buffer.from(ctB64, "base64url")), decipher.final()]);
  return plain.toString("utf8");
}

function getEnvelopeVersion(envelope) {
  const idx = String(envelope || "").indexOf(":");
  return idx > 0 ? envelope.slice(0, idx) : null;
}

function isEncryptedEnvelope(value) {
  return /^v\d+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/.test(String(value || ""));
}

function maskSensitiveTail(value, visibleTail = 4) {
  const str = String(value || "").replace(/\s+/g, "");
  if (!str) return null;
  if (str.length <= visibleTail) return "X".repeat(str.length);
  return `${"X".repeat(Math.max(4, str.length - visibleTail))}${str.slice(-visibleTail)}`;
}

// Note: Phase 5A stored TOTP secrets without AAD; support seamless fallback decrypt once on read.
function decryptLegacyOrCurrent(envelope) {
  try {
    return decryptSecret(envelope);
  } catch {
    const parts = String(envelope || "").split(":");
    if (parts.length !== 4) throw new Error("Invalid encrypted envelope format");
    const [version, ivB64, tagB64, ctB64] = parts;
    const ring = loadKeyRing();
    const key = ring.get(version);
    if (!key) throw new Error(`Decryption key version '${version}' is not loaded`);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64url"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
    const plain = Buffer.concat([decipher.update(Buffer.from(ctB64, "base64url")), decipher.final()]);
    return plain.toString("utf8");
  }
}

module.exports = {
  loadKeyRing,
  getActiveKeyVersion,
  encryptSecret,
  decryptSecret: decryptLegacyOrCurrent,
  getEnvelopeVersion,
  isEncryptedEnvelope,
  maskSensitiveTail,
};
