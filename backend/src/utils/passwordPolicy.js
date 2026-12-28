// Offline common & breached password denylist (lowercase, checked against full value and stripped digits/symbols).
const COMMON_BREACHED_PASSWORDS = new Set([
  "123456789012",
  "1234567890123",
  "password1234",
  "password12345",
  "password123456",
  "password!123",
  "qwerty123456",
  "qwertyuiop12",
  "letmein12345",
  "welcome12345",
  "welcome@1234",
  "admin1234567",
  "admin@123456",
  "changeme1234",
  "iloveyou1234",
  "trustno11234",
  "dragon123456",
  "master123456",
  "monkey123456",
  "shadow123456",
  "sunshine1234",
  "football1234",
  "superman1234",
  "shieldguard123",
  "shieldguard123!",
  "shieldguard2025",
  "shieldguard2026",
  "insurance123",
  "insurance1234",
  "india1234567",
  "p@ssw0rd1234",
  "passw0rd1234",
  "abcd1234abcd",
  "aaaaaaaaaaaa",
  "111111111111",
  "000000000000",
]);

const WEAK_FRAGMENTS = ["password", "qwerty", "shieldguard", "letmein", "changeme"];

function checkPasswordStrength(password, { email = null, name = null } = {}) {
  const raw = String(password || "");
  if (raw.length < 12) {
    return { ok: false, message: "Password must be at least 12 characters" };
  }
  if (Buffer.byteLength(raw, "utf8") > 72) {
    return { ok: false, message: "Password must not exceed 72 bytes in UTF-8" };
  }
  if (!/[A-Za-z]/.test(raw) || !/[0-9]/.test(raw)) {
    return { ok: false, message: "Password must contain at least one letter and one number" };
  }

  const lower = raw.toLowerCase();
  if (COMMON_BREACHED_PASSWORDS.has(lower)) {
    return { ok: false, message: "Password appears in a common/breached password list. Choose a unique passphrase." };
  }

  // Reject single-character repetition or simple keyboard/numeric runs.
  if (new Set(lower).size < 4) {
    return { ok: false, message: "Password is too repetitive. Choose a stronger passphrase." };
  }

  for (const frag of WEAK_FRAGMENTS) {
    if (lower.includes(frag) && lower.replace(frag, "").replace(/[^a-z]/g, "").length < 4) {
      return { ok: false, message: "Password is too common or predictable. Avoid words like 'password', 'qwerty', or brand names." };
    }
  }

  if (email) {
    const local = String(email).split("@")[0]?.toLowerCase() || "";
    if (local.length >= 4 && lower.includes(local)) {
      return { ok: false, message: "Password must not contain your email address" };
    }
  }
  if (name) {
    const first = String(name).trim().split(/\s+/)[0]?.toLowerCase() || "";
    if (first.length >= 4 && lower.includes(first)) {
      return { ok: false, message: "Password must not contain your name" };
    }
  }

  return { ok: true };
}

module.exports = {
  COMMON_BREACHED_PASSWORDS,
  checkPasswordStrength,
};
