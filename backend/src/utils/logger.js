const SENSITIVE_KEYS = new Set([
  "password",
  "currentpassword",
  "newpassword",
  "token",
  "invitetoken",
  "inviteurl",
  "authorization",
  "secret",
  "jwt_secret",
  "documentnumber",
  "documentnumberhmac",
  "kyc_hmac_key",
  "signature",
  "razorpay_signature",
  "x-razorpay-signature",
  "razorpay_key_id",
  "razorpay_key_secret",
  "razorpay_webhook_secret",
  "key_secret",
  "webhook_secret",
  "data_encryption_key",
  "data_encryption_keys",
  "backup_encryption_key",
  "mail_api_key",
  "refreshtoken",
  "csrftoken",
  "cookie",
  "set-cookie",
  "totpsecretenc",
  "nationalidenc",
  "bankaccountenc",
]);

function redact(value) {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(redact);

  const output = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_KEYS.has(key.toLowerCase())) {
      output[key] = "[REDACTED]";
    } else if (val && typeof val === "object") {
      output[key] = redact(val);
    } else {
      output[key] = val;
    }
  }
  return output;
}

function log(level, message, meta) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
  };
  if (meta !== undefined) {
    entry.meta = redact(meta);
  }
  const line = JSON.stringify(entry);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else if (process.env.NODE_ENV !== "test") {
    console.log(line);
  }
}

module.exports = {
  info: (msg, meta) => log("info", msg, meta),
  warn: (msg, meta) => log("warn", msg, meta),
  error: (msg, meta) => log("error", msg, meta),
  redact,
};
