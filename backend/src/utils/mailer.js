const logger = require("./logger");

// Pluggable mail adapter. In development/test it records delivery metadata without logging
// secrets or raw tokens. Replace sendMail() with SMTP/SES/Resend in production deployments.
async function sendMail({ to, subject, template, metadata = {} }) {
  const maskedTo = maskEmail(to);
  logger.info("Mail queued via adapter", {
    to: maskedTo,
    subject,
    template,
    provider: process.env.MAIL_PROVIDER || "console-safe",
    metadata,
  });
  return { queued: true, provider: process.env.MAIL_PROVIDER || "console-safe" };
}

function maskEmail(email) {
  const str = String(email || "");
  const [local, domain] = str.split("@");
  if (!domain) return "[redacted]";
  const prefix = local.slice(0, 2);
  return `${prefix}***@${domain}`;
}

async function sendStaffInvitation({ to, name, role, expiresAt, inviteToken }) {
  const hasToken = Boolean(inviteToken);
  const provider = process.env.MAIL_PROVIDER || "console-safe";

  // When a real mail provider (SMTP/SES/Resend) is wired in, pass inviteToken strictly
  // to the transport layer here. NEVER include inviteToken in logger metadata or logs.
  void inviteToken;

  return sendMail({
    to,
    subject: `ShieldGuard staff invitation (${role})`,
    template: "staff-invitation",
    metadata: {
      name,
      role,
      expiresAt: expiresAt instanceof Date ? expiresAt.toISOString() : String(expiresAt),
      tokenAttachedForProvider: hasToken && provider !== "console-safe",
    },
  });
}

async function sendPremiumReminder({ to, policyNumber, billingPeriod, dueDate, graceUntil, amountInr, status }) {
  return sendMail({
    to,
    subject: `Premium ${status === "GRACE" ? "overdue (grace period)" : "reminder"} for ${policyNumber}`,
    template: "premium-reminder",
    metadata: {
      policyNumber,
      billingPeriod,
      status,
      dueDate: dueDate instanceof Date ? dueDate.toISOString().slice(0, 10) : String(dueDate),
      graceUntil: graceUntil instanceof Date ? graceUntil.toISOString().slice(0, 10) : String(graceUntil),
      amountInr,
    },
  });
}

async function sendPolicyStatusNotice({ to, policyNumber, status, reason }) {
  return sendMail({
    to,
    subject: `Policy ${policyNumber} status updated: ${status}`,
    template: "policy-status",
    metadata: { policyNumber, status, reason: reason || null },
  });
}

async function sendEmailVerification({ to, expiresAt, verifyToken }) {
  const provider = process.env.MAIL_PROVIDER || "console-safe";
  void verifyToken;
  return sendMail({
    to,
    subject: "Verify your ShieldGuard email address",
    template: "email-verification",
    metadata: {
      expiresAt: expiresAt instanceof Date ? expiresAt.toISOString() : String(expiresAt),
      tokenAttachedForProvider: Boolean(verifyToken) && provider !== "console-safe",
    },
  });
}

async function sendPasswordReset({ to, expiresAt, resetToken }) {
  const provider = process.env.MAIL_PROVIDER || "console-safe";
  void resetToken;
  return sendMail({
    to,
    subject: "Reset your ShieldGuard password",
    template: "password-reset",
    metadata: {
      expiresAt: expiresAt instanceof Date ? expiresAt.toISOString() : String(expiresAt),
      tokenAttachedForProvider: Boolean(resetToken) && provider !== "console-safe",
    },
  });
}

async function sendAccountLockedNotice({ to, unlockAt }) {
  return sendMail({
    to,
    subject: "Security alert: your ShieldGuard account was temporarily locked",
    template: "account-locked",
    metadata: {
      unlockAt: unlockAt instanceof Date ? unlockAt.toISOString() : String(unlockAt),
    },
  });
}

module.exports = {
  sendMail,
  sendStaffInvitation,
  sendPremiumReminder,
  sendPolicyStatusNotice,
  sendEmailVerification,
  sendPasswordReset,
  sendAccountLockedNotice,
  maskEmail,
};
