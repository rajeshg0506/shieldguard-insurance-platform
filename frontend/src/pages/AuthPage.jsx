import { useState } from "react";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { CheckIcon, ShieldIcon } from "../components/Icons";

export default function AuthPage() {
  const { login, register } = useAuth();
  const { showToast } = useToast();
  const [mode, setMode] = useState("login");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const [form, setForm] = useState({
    name: "",
    email: "",
    password: "",
    phone: "",
    dob: "1992-01-01",
    address: "",
    emergencyContact: "",
  });

  const updateField = (field) => (e) => {
    setForm((prev) => ({ ...prev, [field]: e.target.value }));
    if (error) setError("");
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      if (mode === "login") {
        await login(form.email, form.password);
        showToast("Welcome back!");
      } else {
        await register({
          name: form.name,
          email: form.email,
          password: form.password,
          phone: form.phone,
          dob: form.dob,
          address: form.address,
          emergencyContact: form.emergencyContact || null,
        });
        showToast("Account created successfully!");
      }
    } catch (err) {
      setError(err.message || "Authentication failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-page">
      <section className="auth-hero">
        <div className="brand-mark">
          <span className="brand-icon">
            <ShieldIcon size={20} />
          </span>
          <span>ShieldGuard Insurance</span>
        </div>

        <div>
          <h1>Modern Insurance Operations, Built for Reliability.</h1>
          <p className="auth-hero-sub">
            Manage policyholders, issue and renew policies, process claims with full audit
            trails, collect premiums, and download verified PDF certificates from one secure workspace.
          </p>

          <div className="auth-features">
            {[
              "Role-based access for Admins, Agents, and Policyholders",
              "Instant premium quote estimator & plan catalog",
              "Verified PDF certificates, claim summaries & payment receipts",
              "Strict claim state machine, overdue tracking & full audit logs",
            ].map((text) => (
              <div key={text} className="auth-feature">
                <span className="auth-feature-dot">
                  <CheckIcon size={13} />
                </span>
                <span>{text}</span>
              </div>
            ))}
          </div>
        </div>

        <div style={{ fontSize: 12.5, color: "#94a3b8" }}>
          Protected with bcrypt hashing, JWT auth, Zod validation, and rate limiting.
        </div>
      </section>

      <section className="auth-form-pane">
        <div className="auth-card">
          <h2>{mode === "login" ? "Sign in to your account" : "Create customer account"}</h2>
          <p className="auth-card-subtitle">
            {mode === "login"
              ? "Access your policies, claims, payments, and documents."
              : "Self-registration creates a Policyholder account."}
          </p>

          <div className="auth-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "login"}
              className={`auth-tab ${mode === "login" ? "active" : ""}`}
              onClick={() => {
                setMode("login");
                setError("");
              }}
            >
              Sign In
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "register"}
              className={`auth-tab ${mode === "register" ? "active" : ""}`}
              onClick={() => {
                setMode("register");
                setError("");
              }}
            >
              Register
            </button>
          </div>

          {error && <div className="form-error">{error}</div>}

          <form onSubmit={handleSubmit} className="form-grid">
            {mode === "register" && (
              <div className="form-field full">
                <label htmlFor="auth-name">Full Name</label>
                <input
                  id="auth-name"
                  required
                  value={form.name}
                  onChange={updateField("name")}
                  placeholder="Rohan Verma"
                />
              </div>
            )}

            <div className="form-field full">
              <label htmlFor="auth-email">Email Address</label>
              <input
                id="auth-email"
                type="email"
                required
                autoComplete="email"
                value={form.email}
                onChange={updateField("email")}
                placeholder="you@example.com"
              />
            </div>

            <div className="form-field full">
              <label htmlFor="auth-password">Password</label>
              <input
                id="auth-password"
                type="password"
                required
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                value={form.password}
                onChange={updateField("password")}
                placeholder={mode === "login" ? "Enter your password" : "Min 8 chars, letters & numbers"}
              />
            </div>

            {mode === "register" && (
              <>
                <div className="form-field">
                  <label htmlFor="auth-phone">Phone Number</label>
                  <input
                    id="auth-phone"
                    required
                    value={form.phone}
                    onChange={updateField("phone")}
                    placeholder="+1-555-0100"
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="auth-dob">Date of Birth</label>
                  <input
                    id="auth-dob"
                    type="date"
                    required
                    value={form.dob}
                    onChange={updateField("dob")}
                  />
                </div>
                <div className="form-field full">
                  <label htmlFor="auth-address">Address</label>
                  <input
                    id="auth-address"
                    required
                    value={form.address}
                    onChange={updateField("address")}
                    placeholder="420 Market Street, San Francisco, CA"
                  />
                </div>
                <div className="form-field full">
                  <label htmlFor="auth-emergency">Emergency Contact (optional)</label>
                  <input
                    id="auth-emergency"
                    value={form.emergencyContact}
                    onChange={updateField("emergencyContact")}
                    placeholder="Name and phone number"
                  />
                </div>
              </>
            )}

            <div className="form-field full" style={{ marginTop: 6 }}>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting
                  ? mode === "login"
                    ? "Signing in..."
                    : "Creating account..."
                  : mode === "login"
                    ? "Sign In"
                    : "Create Account"}
              </button>
            </div>
          </form>

          {mode === "login" && (
            <div
              style={{
                marginTop: 20,
                paddingTop: 16,
                borderTop: "1px solid var(--border)",
                fontSize: 12.5,
                color: "var(--text-muted)",
                lineHeight: 1.6,
              }}
            >
              <strong>Demo seed accounts</strong> (after running <code>npm run seed</code>):
              <div>admin@shieldguard.demo • agent@shieldguard.demo • customer@shieldguard.demo</div>
              <div>Default password: <code>ShieldGuard123!</code></div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
