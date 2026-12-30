import { useState } from "react";
import { api } from "../api/client";
import { useToast } from "../context/ToastContext";
import { ShieldIcon } from "../components/Icons";

function extractInitialToken() {
  const hash = window.location.hash || "";
  const hashQueryIdx = hash.indexOf("?");
  if (hashQueryIdx !== -1) {
    const t = new URLSearchParams(hash.slice(hashQueryIdx + 1)).get("token");
    if (t) return t;
  }
  return new URLSearchParams(window.location.search).get("token") || "";
}

export default function AcceptInvitationPage({ onDone }) {
  const { showToast } = useToast();
  const [form, setForm] = useState({
    token: extractInitialToken,
    name: "",
    password: "",
    confirmPassword: "",
    totpCode: "",
  });
  const [mfaSetup, setMfaSetup] = useState(null);
  const [startingMfa, setStartingMfa] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [acceptedUser, setAcceptedUser] = useState(null);

  const handleStartMfa = async () => {
    setError("");
    const tok = form.token.trim();
    if (tok.length < 32) {
      setError("Paste your invitation token before starting authenticator setup");
      return;
    }
    setStartingMfa(true);
    try {
      const res = await api.post(
        "/auth/accept-invitation/mfa-start",
        { token: tok },
        { skipAuthRedirect: true }
      );
      setMfaSetup(res.data);
      showToast("Authenticator key generated (valid for 15 minutes).");
    } catch (err) {
      setError(err.message || "Unable to start MFA setup");
    } finally {
      setStartingMfa(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    if (form.password !== form.confirmPassword) {
      setError("Passwords do not match");
      return;
    }
    if (!mfaSetup || !/^\d{6}$/.test(form.totpCode.trim())) {
      setError("Start MFA setup and enter the 6-digit code from your authenticator app");
      return;
    }
    setSubmitting(true);
    try {
      const payload = {
        token: form.token.trim(),
        password: form.password,
        totpCode: form.totpCode.trim(),
      };
      if (form.name.trim()) payload.name = form.name.trim();
      const res = await api.post("/auth/accept-invitation", payload, { skipAuthRedirect: true });
      setAcceptedUser(res.data);
      showToast("Invitation accepted with MFA enabled. Save your recovery codes.");
    } catch (err) {
      setError(err.message || "Unable to accept invitation");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-page" style={{ gridTemplateColumns: "1fr" }}>
      <section className="auth-form-pane">
        <div className="auth-card" style={{ maxWidth: 520 }}>
          <div className="brand-mark" style={{ marginBottom: 18 }}>
            <span className="brand-icon">
              <ShieldIcon size={18} />
            </span>
            <span>ShieldGuard Staff Onboarding</span>
          </div>

          {acceptedUser ? (
            <div>
              <h2>Account Activated with MFA</h2>
              <p className="auth-card-subtitle">
                Your <strong>{acceptedUser.role}</strong> account ({acceptedUser.email}) is active with TOTP MFA enabled.
              </p>
              {Array.isArray(acceptedUser.recoveryCodes) && acceptedUser.recoveryCodes.length > 0 && (
                <div style={{ marginBottom: 16 }}>
                  <p style={{ fontSize: "0.85rem", fontWeight: 600, marginBottom: 8 }}>
                    Save these 10 single-use recovery codes now — they will not be shown again:
                  </p>
                  <div
                    className="mono"
                    style={{
                      display: "grid",
                      gridTemplateColumns: "1fr 1fr",
                      gap: 6,
                      padding: 12,
                      background: "var(--surface-muted)",
                      borderRadius: 8,
                      fontSize: "0.82rem",
                    }}
                  >
                    {acceptedUser.recoveryCodes.map((c) => (
                      <span key={c}>{c}</span>
                    ))}
                  </div>
                </div>
              )}
              <button
                type="button"
                className="btn btn-primary"
                style={{ width: "100%" }}
                onClick={onDone}
              >
                Continue to Sign In
              </button>
            </div>
          ) : (
            <>
              <h2>Accept Staff Invitation</h2>
              <p className="auth-card-subtitle">
                MFA enrollment is mandatory for all staff accounts. Paste your one-time token, set up your authenticator app, choose a password, and confirm with a 6-digit code.
              </p>

              {error && <div className="form-error">{error}</div>}

              <form onSubmit={handleSubmit} className="form-grid">
                <div className="form-field full">
                  <label htmlFor="invite-token">Invitation Token</label>
                  <input
                    id="invite-token"
                    required
                    minLength={32}
                    autoComplete="off"
                    className="mono"
                    value={form.token}
                    onChange={(e) => setForm((p) => ({ ...p, token: e.target.value }))}
                    placeholder="Paste 64-character invitation token"
                  />
                </div>
                <div className="form-field full">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={startingMfa}
                    onClick={handleStartMfa}
                    style={{ width: "100%" }}
                  >
                    {startingMfa ? "Generating key..." : mfaSetup ? "Regenerate Authenticator Key" : "1. Start MFA Setup (Required)"}
                  </button>
                  {mfaSetup && (
                    <div
                      style={{
                        marginTop: 8,
                        padding: 10,
                        borderRadius: 8,
                        border: "1px solid var(--border)",
                        background: "var(--surface-muted)",
                        fontSize: "0.82rem",
                      }}
                    >
                      <div>Add this secret to your authenticator app (expires in 15 min):</div>
                      <div className="mono" style={{ fontWeight: 700, marginTop: 4, wordBreak: "break-all" }}>
                        {mfaSetup.secret}
                      </div>
                    </div>
                  )}
                </div>
                <div className="form-field full">
                  <label htmlFor="invite-totp">2. 6-Digit Authenticator Code</label>
                  <input
                    id="invite-totp"
                    required
                    inputMode="numeric"
                    maxLength={6}
                    autoComplete="one-time-code"
                    className="mono"
                    value={form.totpCode}
                    onChange={(e) => setForm((p) => ({ ...p, totpCode: e.target.value.replace(/\D/g, "").slice(0, 6) }))}
                    placeholder="000000"
                  />
                </div>
                <div className="form-field full">
                  <label htmlFor="invite-name">Display Name (optional)</label>
                  <input
                    id="invite-name"
                    minLength={2}
                    value={form.name}
                    onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                    placeholder="Keep invited name if blank"
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="invite-password">New Password</label>
                  <input
                    id="invite-password"
                    type="password"
                    required
                    minLength={12}
                    autoComplete="new-password"
                    value={form.password}
                    onChange={(e) => setForm((p) => ({ ...p, password: e.target.value }))}
                    placeholder="Min 12 chars, letters & numbers"
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="invite-confirm">Confirm Password</label>
                  <input
                    id="invite-confirm"
                    type="password"
                    required
                    minLength={12}
                    autoComplete="new-password"
                    value={form.confirmPassword}
                    onChange={(e) => setForm((p) => ({ ...p, confirmPassword: e.target.value }))}
                    placeholder="Re-enter password"
                  />
                </div>
                <div className="form-field full" style={{ display: "flex", gap: 10, marginTop: 6 }}>
                  <button type="submit" className="btn btn-primary" disabled={submitting || !mfaSetup} style={{ flex: 1 }}>
                    {submitting ? "Activating..." : "Activate Account with MFA"}
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={onDone}>
                    Back to Sign In
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
