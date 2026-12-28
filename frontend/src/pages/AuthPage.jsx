import { useState } from "react";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { CheckIcon, ShieldIcon } from "../components/Icons";
import { useSeoMeta } from "../utils/seo";

const PUBLIC_NAV_LINKS = [
  { id: "home", label: "Home" },
  { id: "products", label: "Products" },
  { id: "quote", label: "Quote Estimator" },
  { id: "claim-help", label: "Claim Help" },
  { id: "faq", label: "FAQ" },
  { id: "contact", label: "Contact" },
  { id: "privacy", label: "Privacy" },
  { id: "terms", label: "Terms" },
];

export default function AuthPage({ onAcceptInvite, onPublicNavigate }) {
  useSeoMeta(
    "Sign In — ShieldGuard Demo Insurance Platform",
    "Sign in or register for the ShieldGuard DEMO insurance portal (not a real insurer, test payments only)."
  );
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
        const res = await register({
          name: form.name,
          email: form.email,
          password: form.password,
          phone: form.phone,
          dob: form.dob,
          address: form.address,
          emergencyContact: form.emergencyContact || null,
        });
        showToast(
          res?.message || "If this email can be registered, you can now sign in.",
          "info"
        );
        setMode("login");
        setForm((prev) => ({ ...prev, password: "" }));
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
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              padding: "6px 12px",
              marginBottom: 14,
              borderRadius: 999,
              background: "rgba(245, 158, 11, 0.16)",
              border: "1px solid rgba(245, 158, 11, 0.4)",
              color: "#fcd34d",
              fontSize: 12,
              fontWeight: 600,
              letterSpacing: "0.02em",
            }}
          >
            DEMO — not a real insurer, test payments only
          </div>
          <p className="auth-hero-sub">
            Manage policyholders, issue and renew policies with no-claim bonus, process claims with
            dual approval and audit trails, verify payments, and download INR PDF certificates from one secure workspace.
          </p>

          <div className="auth-features">
            {[
              "Six isolated roles: Admin, Agent, Underwriter, Claims Officer, Finance, and Customer",
              "Server-calculated INR pricing with product-specific GST (0% exempt Health/Life, 18% Auto/Home/Travel)",
              "Maker-checker controls on KYC, proposals, endorsements, dual claim approvals, free-look refunds, and offline payments",
              "Public catalog, quote estimator, Customer Information Sheet PDFs, grievances with SLA & privacy controls",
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

        <div style={{ display: "grid", gap: 10 }}>
          {onPublicNavigate && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 14px", fontSize: 12.5 }}>
              {PUBLIC_NAV_LINKS.map((link) => (
                <button
                  key={link.id}
                  type="button"
                  onClick={() => onPublicNavigate(link.id)}
                  style={{
                    background: "none",
                    border: 0,
                    padding: 0,
                    color: "#cbd5e1",
                    cursor: "pointer",
                    textDecoration: "underline",
                  }}
                >
                  {link.label}
                </button>
              ))}
            </div>
          )}
          <div style={{ fontSize: 12.5, color: "#94a3b8" }}>
            Protected with bcrypt cost-12 hashing, JWT auth, Zod strict validation, and rate limiting.
          </div>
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

          {onAcceptInvite && (
            <div style={{ marginTop: 16, textAlign: "center", fontSize: 13 }}>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={onAcceptInvite}
              >
                Have a staff invitation token? Activate account
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
