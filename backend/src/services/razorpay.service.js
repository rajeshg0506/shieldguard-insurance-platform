const crypto = require("crypto");
const { getEnv } = require("../config/env");
const { AppError } = require("../utils/errors");
const logger = require("../utils/logger");

let customOrderTransport = null;

function setOrderTransportForTesting(fn) {
  customOrderTransport = typeof fn === "function" ? fn : null;
}

function getRazorpayConfig() {
  const env = getEnv();
  const keyId = String(env.RAZORPAY_KEY_ID || "").trim();
  const keySecret = String(env.RAZORPAY_KEY_SECRET || "").trim();
  const webhookSecret = String(env.RAZORPAY_WEBHOOK_SECRET || "").trim();

  if (keyId && keyId.startsWith("rzp_live_")) {
    throw new AppError(
      "Live Razorpay keys are blocked in this DEMO platform. Use rzp_test_ keys only.",
      503,
      "LIVE_KEYS_BLOCKED"
    );
  }

  return {
    keyId,
    keySecret,
    webhookSecret,
    enabled: Boolean(keyId && keySecret),
    webhookEnabled: Boolean(webhookSecret),
  };
}

function getPublicGatewayStatus() {
  try {
    const cfg = getRazorpayConfig();
    return {
      provider: "RAZORPAY",
      mode: "TEST",
      onlinePaymentsEnabled: cfg.enabled,
      webhooksEnabled: cfg.webhookEnabled,
      keyId: cfg.enabled ? cfg.keyId : null,
      message: cfg.enabled
        ? "Razorpay TEST mode enabled."
        : "Online payments are disabled until Razorpay TEST keys are added to .env.",
    };
  } catch (err) {
    return {
      provider: "RAZORPAY",
      mode: "TEST",
      onlinePaymentsEnabled: false,
      webhooksEnabled: false,
      keyId: null,
      message: err.message,
    };
  }
}

function assertRazorpayEnabled() {
  const cfg = getRazorpayConfig();
  if (!cfg.enabled) {
    throw new AppError(
      "Online payments are disabled until Razorpay TEST keys are configured.",
      503,
      "PAYMENT_GATEWAY_DISABLED"
    );
  }
  return cfg;
}

function assertWebhookEnabled() {
  const cfg = getRazorpayConfig();
  if (!cfg.webhookEnabled) {
    throw new AppError(
      "Razorpay webhook verification is disabled until RAZORPAY_WEBHOOK_SECRET is configured.",
      503,
      "WEBHOOK_SECRET_MISSING"
    );
  }
  return cfg;
}

function timingSafeEqualHex(actualHex, expectedHex) {
  if (typeof actualHex !== "string" || typeof expectedHex !== "string") return false;
  const a = actualHex.trim().toLowerCase();
  const b = expectedHex.trim().toLowerCase();
  if (!/^[a-f0-9]+$/.test(a) || !/^[a-f0-9]+$/.test(b)) return false;
  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function computeCheckoutSignature(orderId, paymentId, keySecret) {
  return crypto
    .createHmac("sha256", keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
}

function verifyCheckoutSignature(orderId, paymentId, signature) {
  const cfg = assertRazorpayEnabled();
  const expected = computeCheckoutSignature(orderId, paymentId, cfg.keySecret);
  return timingSafeEqualHex(String(signature || ""), expected);
}

function verifyWebhookSignature(rawBodyBuffer, signature) {
  const cfg = assertWebhookEnabled();
  if (!Buffer.isBuffer(rawBodyBuffer) || rawBodyBuffer.length === 0) return false;
  const expected = crypto
    .createHmac("sha256", cfg.webhookSecret)
    .update(rawBodyBuffer)
    .digest("hex");
  return timingSafeEqualHex(String(signature || ""), expected);
}

async function createGatewayOrder({ amountPaise, currency = "INR", receipt, notes = {} }) {
  const cfg = assertRazorpayEnabled();
  const payload = {
    amount: Number(amountPaise),
    currency,
    receipt,
    notes,
  };

  if (customOrderTransport) {
    return customOrderTransport(payload, { keyId: cfg.keyId });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const basicAuth = Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString("base64");
    const res = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Basic ${basicAuth}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) {
      logger.warn("Razorpay order creation rejected by gateway", {
        status: res.status,
        receipt,
      });
      throw new AppError(
        "Payment gateway could not create order. Please retry shortly.",
        502,
        "PAYMENT_GATEWAY_ERROR"
      );
    }
    const order = await res.json();
    if (!order?.id) {
      throw new AppError(
        "Payment gateway returned an invalid order response.",
        502,
        "PAYMENT_GATEWAY_ERROR"
      );
    }
    return order;
  } catch (err) {
    if (err instanceof AppError) throw err;
    logger.warn("Razorpay gateway unavailable", { receipt, errorName: err.name });
    throw new AppError(
      "Payment gateway is temporarily unavailable. No payment was charged; please retry later.",
      503,
      "PAYMENT_GATEWAY_UNAVAILABLE"
    );
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  setOrderTransportForTesting,
  getRazorpayConfig,
  getPublicGatewayStatus,
  assertRazorpayEnabled,
  assertWebhookEnabled,
  timingSafeEqualHex,
  computeCheckoutSignature,
  verifyCheckoutSignature,
  verifyWebhookSignature,
  createGatewayOrder,
};
