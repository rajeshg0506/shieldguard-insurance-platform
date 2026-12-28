import { useState } from "react";
import { api } from "../api/client";
import { useToast } from "../context/ToastContext";
import { ShieldIcon } from "../components/Icons";
import { useSeoMeta } from "../utils/seo";

function extractQueryToken() {
  return new URLSearchParams(window.location.search).get("token") || "";
}

export default function PasswordResetPage({ mode, onBackToLogin }) {
  const isReset = mode === "reset-password";
  const isVerify = mode === "verify-email";
  useSeoMeta(
    isVerify
      ? "Verify Email — ShieldGuard DEMO"
      : isReset
        ? "Reset Password — ShieldGuard DEMO"
        : "Forgot Password — ShieldGuard DEMO",
    "Account verification and single-use password reset for the ShieldGuard DEMO portal."
  );

  const { showToast } = useToast();
  const [email, setEmail] = useState("");
  const [token, setToken] = useState(extractQueryToken);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setMessage("");
    if (isReset && newPassword !== confirmPassword) {
      setError("Passwords do not match");
      return;
    }
    setSubmitting(true);
    try {
      if (isVerify) {
        const res = await api.post("/auth/verify-email/confirm", { token: token.trim() }, { skipAuthRedirect: true });
        setMessage(res.message);
      } else if (isReset) {
        const res = await api.post(
          "/auth/reset-password",
          { token: token.trim(), newPassword },
          { skipAuthRedirect: true }
        );
        setMessage(res.message);
      } else {
        const res = await api.post("/auth/forgot-password", { email: email.trim() }, { skipAuthRedirect: true });
        setMessage(res.message);
      }
      showToast("Request completed", "info");
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-page" style={{ gridTemplateColumns: "1fr" }}>
      <section className="auth-form-pane">
        <div className="auth-card" style={{ maxWidth: 460 }}>
          <div className="brand-mark" style={{ marginBottom: 16 }}>
            <span className="brand-icon"><ShieldIcon size={18} /></span>
            <span>ShieldGuard Account Security</span>
          </div>
          <h2>
            {isVerify ? "Verify Email Address" : isReset ? "Reset Your Password" : "Forgot Password"}
          </h2>
          <p className="auth-card-subtitle">
            {isVerify
              ? "Paste the single-use verification token sent to your email."
              : isReset
                ? "Enter your reset token and choose a strong 12+ character password."
                : "Enter your email address to request a single-use expiring reset link."}
          </p>

          {error && <div className="form-error">{error}</div>}
          {message && <div className="alert-banner" style={{ marginBottom: 12 }}>{message}</div>}

          <form onSubmit={handleSubmit} className="form-grid">
            {!isReset && !isVerify && (
              <div className="form-field full">
                <label>Email Address</label>
                <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
            )}
            {(isReset || isVerify) && (
              <div className="form-field full">
                <label>One-Time Token</label>
                <input required minLength={32} className="mono" value={token} onChange={(e) => setToken(e.target.value)} />
              </div>
            )}
            {isReset && (
              <>
                <div className="form-field full">
                  <label>New Password (min 12 chars)</label>
                  <input type="password" required minLength={12} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
                </div>
                <div className="form-field full">
                  <label>Confirm Password</label>
                  <input type="password" required minLength={12} value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} />
                </div>
              </>
            )}
            <div className="form-field full" style={{ display: "flex", gap: 8 }}>
              <button type="submit" className="btn btn-primary" style={{ flex: 1 }} disabled={submitting}>
                {submitting ? "Submitting..." : isVerify ? "Verify Email" : isReset ? "Reset Password" : "Send Instructions"}
              </button>
              <button type="button" className="btn btn-secondary" onClick={onBackToLogin}>
                Back to Sign In
              </button>
            </div>
          </form>
        </div>
      </section>
    </div>
  );
}
