const crypto = require("crypto");
const path = require("path");

function generateReference(prefix) {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const randomPart = crypto.randomBytes(4).toString("hex").toUpperCase();
  return `${prefix}-${datePart}-${randomPart}`;
}

function generatePolicyNumber() {
  return generateReference("POL");
}

function generateClaimNumber() {
  return generateReference("CLM");
}

function generateReceiptNumber() {
  return generateReference("RCP");
}

function generateStoredFileName(originalName) {
  const rawExt = path.extname(String(originalName || "")).toLowerCase();
  const safeExt = /^\.[a-z0-9]{1,10}$/.test(rawExt) ? rawExt : "";
  return `${crypto.randomUUID()}${safeExt}`;
}

function sanitizeDisplayFileName(originalName) {
  const base = path.basename(String(originalName || "document"));
  const cleaned = base.replace(/[^\w.\-() ]+/g, "_").trim();
  return cleaned.slice(0, 180) || "document";
}

module.exports = {
  generateReference,
  generatePolicyNumber,
  generateClaimNumber,
  generateReceiptNumber,
  generateStoredFileName,
  sanitizeDisplayFileName,
};
