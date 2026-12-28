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
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [acceptedUser, setAcceptedUser] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    if (form.password !== form.confirmPassword) {
      setError("Passwords do not match");
      return;
    }
    setSubmitting(true);
    try {
      const payload = {
        token: form.token.trim(),
        password: form.password,
      };
      if (form.name.trim()) payload.name = form.name.trim();
      const res = await api.post("/auth/accept-invitation", payload, { skipAuthRedirect: true });
      setAcceptedUser(res.data);
      showToast("Invitation accepted. You can now sign in.");
    } catch (err) {
      setError(err.message || "Unable to accept invitation");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-page" style={{ gridTemplateColumns: "1fr" }}>
      <section className="auth-form-pane">
        <div className="auth-card" style={{ maxWidth: 500 }}>
          <div className="brand-mark" style={{ marginBottom: 18 }}>
            <span className="brand-icon">
              <ShieldIcon size={18} />
            </span>
            <span>ShieldGuard Staff Onboarding</span>
          </div>

          {acceptedUser ? (
            <div>
              <h2>Account Activated</h2>
              <p className="auth-card-subtitle">
                Your <strong>{acceptedUser.role}</strong> account ({acceptedUser.email}) is ready.
              </p>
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
                Paste the one-time token provided by your administrator and choose a password.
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
                  <button type="submit" className="btn btn-primary" disabled={submitting} style={{ flex: 1 }}>
                    {submitting ? "Activating..." : "Activate Account"}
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
