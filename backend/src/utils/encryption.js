const crypto = require("crypto");

// Lightweight AES-256-GCM envelope helper (v1) for TOTP secrets in 5A.
// Phase 5B extends this same envelope format to national ID and bank details with key rotation.
function deriveKey() {
  const raw = process.env.DATA_ENCRYPTION_KEY || "";
  if (raw && raw.length >= 32) {
    if (/^[a-f0-9]{64}$/i.test(raw)) {
      return Buffer.from(raw, "hex");
    }
    return crypto.createHash("sha256").update(raw).digest();
  }
  const fallback = process.env.JWT_SECRET || "";
  if (!fallback) {
    throw new Error("DATA_ENCRYPTION_KEY is required for field encryption");
  }
  return crypto.createHash("sha256").update(`sg-aes-v1:${fallback}`).digest();
}

function encryptSecret(plaintext, keyVersion = "v1") {
  const key = deriveKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${keyVersion}:${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`;
}

function decryptSecret(envelope) {
  const parts = String(envelope || "").split(":");
  if (parts.length !== 4) {
    throw new Error("Invalid encrypted envelope format");
  }
  const [, ivB64, tagB64, ctB64] = parts;
  const key = deriveKey();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64url"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  const plain = Buffer.concat([decipher.update(Buffer.from(ctB64, "base64url")), decipher.final()]);
  return plain.toString("utf8");
}

module.exports = {
  encryptSecret,
  decryptSecret,
};
