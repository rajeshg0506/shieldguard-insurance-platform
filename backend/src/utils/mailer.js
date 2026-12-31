const logger = require("./logger");

function maskEmail(email) {
  const str = String(email || "");
  const [local, domain] = str.split("@");
  if (!domain) return "[redacted]";
  return `${local.slice(0, 2)}***@${domain}`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderTemplate(template, metadata = {}) {
  const footerText = "\n\n--\nShieldGuard Insurance (DEMO — not a real insurer, test payments only)";
  const footerHtml =
    '<hr/><p style="font-size:12px;color:#64748b">ShieldGuard Insurance — DEMO (not a real insurer, test payments only)</p>';

  switch (template) {
    case "staff-invitation": {
      const text = `Hello ${metadata.name || "Team"},\n\nYou have been invited as ${metadata.role}. Invitation expires: ${metadata.expiresAt}.${metadata.token ? `\n\nOne-time token: ${metadata.token}` : ""}${footerText}`;
      const html = `<p>Hello ${escapeHtml(metadata.name || "Team")},</p><p>You have been invited as <strong>${escapeHtml(metadata.role)}</strong>.</p><p>Expires: ${escapeHtml(metadata.expiresAt)}</p>${metadata.token ? `<p>One-time token: <code>${escapeHtml(metadata.token)}</code></p>` : ""}${footerHtml}`;
      return { text, html };
    }
    case "email-verification": {
      const text = `Please verify your email address before ${metadata.expiresAt}.${metadata.token ? `\n\nVerification token: ${metadata.token}` : ""}${footerText}`;
      const html = `<p>Please verify your email address before ${escapeHtml(metadata.expiresAt)}.</p>${metadata.token ? `<p>Verification token: <code>${escapeHtml(metadata.token)}</code></p>` : ""}${footerHtml}`;
      return { text, html };
    }
    case "password-reset": {
      const text = `A password reset was requested (expires ${metadata.expiresAt}).${metadata.token ? `\n\nReset token: ${metadata.token}` : ""}\nIf you did not request this, ignore this email.${footerText}`;
      const html = `<p>A password reset was requested (expires ${escapeHtml(metadata.expiresAt)}).</p>${metadata.token ? `<p>Reset token: <code>${escapeHtml(metadata.token)}</code></p>` : ""}<p>If you did not request this, ignore this email.</p>${footerHtml}`;
      return { text, html };
    }
    case "account-locked": {
      const text = `Your account was temporarily locked after repeated failed sign-in attempts until ${metadata.unlockAt}.${footerText}`;
      const html = `<p>Your account was temporarily locked after repeated failed sign-in attempts until <strong>${escapeHtml(metadata.unlockAt)}</strong>.</p>${footerHtml}`;
      return { text, html };
    }
    case "mfa-reset": {
      const text = `Your two-factor authentication (MFA) was reset by two Administrators. All active sessions have been revoked. Enroll a new authenticator device at your next sign-in.${footerText}`;
      const html = `<p>Your two-factor authentication (MFA) was reset by two Administrators. All active sessions have been revoked. Enroll a new authenticator device at your next sign-in.</p>${footerHtml}`;
      return { text, html };
    }
    case "mfa-enrolled": {
      const text = `Two-factor authentication (TOTP MFA) was enrolled on your ShieldGuard account. If you did not do this, contact an Administrator immediately.${footerText}`;
      const html = `<p>Two-factor authentication (TOTP MFA) was enrolled on your ShieldGuard account. If you did not do this, contact an Administrator immediately.</p>${footerHtml}`;
      return { text, html };
    }
    case "mfa-recovery-used": {
      const text = `A single-use MFA recovery code was used to sign in to your ShieldGuard account. If you did not do this, rotate your password and recovery codes immediately.${footerText}`;
      const html = `<p>A single-use MFA recovery code was used to sign in to your ShieldGuard account. If you did not do this, rotate your password and recovery codes immediately.</p>${footerHtml}`;
      return { text, html };
    }
    case "temp-password-issued": {
      const text = `A temporary password was issued for your ShieldGuard account by two Administrators. It expires in 24 hours and must be changed immediately at first sign-in. Contact support for delivery.${footerText}`;
      const html = `<p>A temporary password was issued for your ShieldGuard account by two Administrators. It expires in <strong>24 hours</strong> and must be changed immediately at first sign-in.</p>${footerHtml}`;
      return { text, html };
    }
    case "premium-reminder": {
      const text = `Premium installment ${metadata.billingPeriod} for policy ${metadata.policyNumber} (INR ${metadata.amountInr}) is due ${metadata.dueDate} (grace until ${metadata.graceUntil}).${footerText}`;
      const html = `<p>Installment <strong>${escapeHtml(metadata.billingPeriod)}</strong> for policy <code>${escapeHtml(metadata.policyNumber)}</code> (INR ${escapeHtml(metadata.amountInr)}) is due <strong>${escapeHtml(metadata.dueDate)}</strong> (grace until ${escapeHtml(metadata.graceUntil)}).</p>${footerHtml}`;
      return { text, html };
    }
    case "policy-status": {
      const text = `Policy ${metadata.policyNumber} status changed to ${metadata.status}.${metadata.reason ? ` Reason: ${metadata.reason}` : ""}${footerText}`;
      const html = `<p>Policy <code>${escapeHtml(metadata.policyNumber)}</code> status changed to <strong>${escapeHtml(metadata.status)}</strong>.</p>${metadata.reason ? `<p>Reason: ${escapeHtml(metadata.reason)}</p>` : ""}${footerHtml}`;
      return { text, html };
    }
    default: {
      const text = `ShieldGuard notification.${footerText}`;
      return { text, html: `<p>ShieldGuard notification.</p>${footerHtml}` };
    }
  }
}

async function sendViaHttpApi({ to, subject, text, html }) {
  const apiUrl = String(process.env.MAIL_API_URL || "").trim();
  const apiKey = String(process.env.MAIL_API_KEY || "").trim();
  const from = String(process.env.MAIL_FROM || "").trim();

  if (!apiUrl || !apiKey || !from) {
    throw new Error("MAIL_PROVIDER=http requires MAIL_API_URL, MAIL_API_KEY, and MAIL_FROM");
  }

  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(apiUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ from, to: [to], subject, text, html }),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Mail provider returned HTTP ${res.status}`);
      }
      return { delivered: true, provider: "http", status: res.status };
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error("Mail provider request failed");
}

let testMailTransport = null;
function setMailTransportForTesting(fn) {
  testMailTransport = typeof fn === "function" ? fn : null;
}

// Pluggable mail adapter:
// - MAIL_PROVIDER=disabled or console-safe (default): safe no-op, NEVER logs tokens or raw email.
// - MAIL_PROVIDER=http: sends rendered HTML+text email via REST provider API (e.g. Resend/Postmark) with timeout & retry.
async function sendMail({ to, subject, template, metadata = {}, sensitiveMetadata = {} }) {
  const provider = String(process.env.MAIL_PROVIDER || "disabled").trim().toLowerCase();
  const maskedTo = maskEmail(to);

  if (testMailTransport) {
    const rendered = renderTemplate(template, { ...metadata, ...sensitiveMetadata });
    await testMailTransport({ to, maskedTo, subject, template, metadata, sensitiveMetadata, ...rendered });
    return { queued: true, delivered: true, provider: "test-hook" };
  }

  if (provider === "disabled" || provider === "console-safe" || process.env.NODE_ENV === "test") {
    logger.info("Mail queued via safe disabled adapter", {
      to: maskedTo,
      subject,
      template,
      provider: provider === "http" ? "test-suppressed" : provider,
      metadata,
    });
    return { queued: true, delivered: false, provider };
  }

  if (provider === "http") {
    const rendered = renderTemplate(template, { ...metadata, ...sensitiveMetadata });
    try {
      const out = await sendViaHttpApi({ to, subject, ...rendered });
      logger.info("Mail delivered via HTTP provider", {
        to: maskedTo,
        template,
        provider: "http",
        status: out.status,
      });
      return out;
    } catch (err) {
      logger.error("Mail provider delivery failed", {
        to: maskedTo,
        template,
        provider: "http",
        error: err.message,
      });
      return { queued: false, delivered: false, provider: "http", error: "DELIVERY_FAILED" };
    }
  }

  logger.warn("Unknown MAIL_PROVIDER configured; falling back to disabled safe mode", { provider });
  return { queued: false, delivered: false, provider: "disabled" };
}

async function sendStaffInvitation({ to, name, role, expiresAt, inviteToken }) {
  return sendMail({
    to,
    subject: `ShieldGuard staff invitation (${role})`,
    template: "staff-invitation",
    metadata: {
      name,
      role,
      expiresAt: expiresAt instanceof Date ? expiresAt.toISOString() : String(expiresAt),
    },
    sensitiveMetadata: { token: inviteToken },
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
  return sendMail({
    to,
    subject: "Verify your ShieldGuard email address",
    template: "email-verification",
    metadata: {
      expiresAt: expiresAt instanceof Date ? expiresAt.toISOString() : String(expiresAt),
    },
    sensitiveMetadata: { token: verifyToken },
  });
}

async function sendPasswordReset({ to, expiresAt, resetToken }) {
  return sendMail({
    to,
    subject: "Reset your ShieldGuard password",
    template: "password-reset",
    metadata: {
      expiresAt: expiresAt instanceof Date ? expiresAt.toISOString() : String(expiresAt),
    },
    sensitiveMetadata: { token: resetToken },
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

async function sendMfaResetNotice({ to }) {
  return sendMail({
    to,
    subject: "Security alert: your ShieldGuard MFA was reset",
    template: "mfa-reset",
    metadata: {},
  });
}

async function sendMfaEnrolledNotice({ to }) {
  return sendMail({
    to,
    subject: "Security alert: MFA was enabled on your ShieldGuard account",
    template: "mfa-enrolled",
    metadata: {},
  });
}

async function sendMfaRecoveryUsedNotice({ to }) {
  return sendMail({
    to,
    subject: "Security alert: an MFA recovery code was used on your account",
    template: "mfa-recovery-used",
    metadata: {},
  });
}

async function sendTempPasswordNotice({ to }) {
  return sendMail({
    to,
    subject: "Security alert: a 24-hour temporary password was issued",
    template: "temp-password-issued",
    metadata: {},
  });
}

module.exports = {
  sendMail,
  renderTemplate,
  sendStaffInvitation,
  sendPremiumReminder,
  sendPolicyStatusNotice,
  sendEmailVerification,
  sendPasswordReset,
  sendAccountLockedNotice,
  sendMfaResetNotice,
  sendMfaEnrolledNotice,
  sendMfaRecoveryUsedNotice,
  sendTempPasswordNotice,
  maskEmail,
  setMailTransportForTesting,
};
