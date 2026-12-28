import { useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { CheckIcon, ShieldIcon } from "../components/Icons";
import { useSeoMeta } from "../utils/seo";

const PUBLIC_NAV_LINKS = [
  { id: "home", path: "/", label: "Home" },
  { id: "products", path: "/products", label: "Products" },
  { id: "quote", path: "/quote", label: "Quote Estimator" },
  { id: "claim-help", path: "/claim-help", label: "Claim Help" },
  { id: "faq", path: "/faq", label: "FAQ" },
  { id: "contact", path: "/contact", label: "Contact" },
  { id: "privacy", path: "/privacy", label: "Privacy" },
  { id: "terms", path: "/terms", label: "Terms" },
];

export default function AuthPage({ onAcceptInvite, onPublicNavigate, onForgotPassword }) {
  useSeoMeta(
    "Sign In — ShieldGuard Demo Insurance Platform",
    "Sign in or register for the ShieldGuard DEMO insurance portal (not a real insurer, test payments only).",
    "/login"
  );
  const { login, completeMfaLogin, register } = useAuth();
  const { showToast } = useToast();
  const [mode, setMode] = useState("login");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  // MFA challenge states
  const [mfaStep, setMfaStep] = useState(null); // null | "verify" | "enroll" | "codes"
  const [challengeToken, setChallengeToken] = useState("");
  const [mfaSecret, setMfaSecret] = useState("");
  const [mfaUri, setMfaUri] = useState("");
  const [mfaCode, setMfaCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState([]);
  const [pendingUser, setPendingUser] = useState(null);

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
        const result = await login(form.email, form.password);
        if (result?.mfaEnrollmentRequired) {
          setChallengeToken(result.challengeToken);
          const enroll = await api.post(
            "/auth/mfa/enroll/start",
            { challengeToken: result.challengeToken },
            { skipAuthRedirect: true }
          );
          setMfaSecret(enroll.data.secret);
          setMfaUri(enroll.data.otpAuthUri);
          setMfaStep("enroll");
          setMfaCode("");
          return;
        }
        if (result?.mfaRequired) {
          setChallengeToken(result.challengeToken);
          setMfaStep("verify");
          setMfaCode("");
          return;
        }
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

  const handleMfaVerify = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const res = await api.post(
        "/auth/mfa/verify",
        { challengeToken, code: mfaCode.trim() },
        { skipAuthRedirect: true }
      );
      completeMfaLogin(res.data.user);
      showToast(res.data.usedRecoveryCode ? "Signed in with recovery code" : "MFA verified!");
    } catch (err) {
      setError(err.message || "Invalid MFA code");
    } finally {
      setSubmitting(false);
    }
  };

  const handleMfaEnrollConfirm = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const res = await api.post(
        "/auth/mfa/enroll/confirm",
        { challengeToken, code: mfaCode.trim() },
        { skipAuthRedirect: true }
      );
      setRecoveryCodes(res.data.recoveryCodes || []);
      setPendingUser(res.data.user);
      setMfaStep("codes");
    } catch (err) {
      setError(err.message || "Invalid verification code");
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
              "HttpOnly rotating session cookies, CSRF protection, mandatory staff TOTP MFA, account lockout & breached-password checks",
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
                <a
                  key={link.id}
                  href={link.path}
                  onClick={(e) => {
                    e.preventDefault();
                    onPublicNavigate(link.id);
                  }}
                  style={{ color: "#cbd5e1", textDecoration: "underline" }}
                >
                  {link.label}
                </a>
              ))}
            </div>
          )}
          <div style={{ fontSize: 12.5, color: "#94a3b8" }}>
            Protected with bcrypt cost-12 hashing, HttpOnly rotating sessions, CSRF tokens, TOTP MFA, and PostgreSQL rate limits.
          </div>
        </div>
      </section>

      <section className="auth-form-pane">
        <div className="auth-card">
          {mfaStep === "codes" ? (
            <div>
              <h2>Save Your Recovery Codes</h2>
              <p className="auth-card-subtitle">
                MFA is now active. Store these 10 single-use recovery codes somewhere safe — they will not be shown again.
              </p>
              <div
                className="mono"
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: 6,
                  padding: 12,
                  background: "var(--bg-subtle)",
                  borderRadius: 8,
                  marginBottom: 14,
                  fontSize: 13,
                }}
              >
                {recoveryCodes.map((c) => <div key={c}>{c}</div>)}
              </div>
              <button
                type="button"
                className="btn btn-primary"
                style={{ width: "100%" }}
                onClick={() => completeMfaLogin(pendingUser)}
              >
                I Saved These Codes — Continue
              </button>
            </div>
          ) : mfaStep === "enroll" ? (
            <div>
              <h2>Enroll Mandatory Staff MFA</h2>
              <p className="auth-card-subtitle">
                All non-customer accounts require TOTP MFA. Add this key to your authenticator app and enter the 6-digit code.
              </p>
              {error && <div className="form-error">{error}</div>}
              <div style={{ padding: 10, background: "var(--bg-subtle)", borderRadius: 8, marginBottom: 12, fontSize: 12 }}>
                <div style={{ marginBottom: 6 }}><strong>Manual Key:</strong> <span className="mono">{mfaSecret}</span></div>
                <div style={{ wordBreak: "break-all" }}><strong>URI:</strong> <span className="mono">{mfaUri}</span></div>
              </div>
              <form onSubmit={handleMfaEnrollConfirm} className="form-grid">
                <div className="form-field full">
                  <label htmlFor="mfa-enroll-code">6-Digit Authenticator Code</label>
                  <input
                    id="mfa-enroll-code"
                    required
                    inputMode="numeric"
                    placeholder="123456"
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value)}
                  />
                </div>
                <div className="form-field full">
                  <button type="submit" className="btn btn-primary" disabled={submitting}>
                    {submitting ? "Verifying..." : "Verify & Enable MFA"}
                  </button>
                </div>
              </form>
            </div>
          ) : mfaStep === "verify" ? (
            <div>
              <h2>Two-Factor Verification</h2>
              <p className="auth-card-subtitle">
                Enter the 6-digit code from your authenticator app or a single-use recovery code.
              </p>
              {error && <div className="form-error">{error}</div>}
              <form onSubmit={handleMfaVerify} className="form-grid">
                <div className="form-field full">
                  <label htmlFor="mfa-code">TOTP or Recovery Code</label>
                  <input
                    id="mfa-code"
                    required
                    autoComplete="one-time-code"
                    placeholder="123456 or XXXX-XXXX-XXXX"
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value)}
                  />
                </div>
                <div className="form-field full" style={{ display: "flex", gap: 8 }}>
                  <button type="submit" className="btn btn-primary" style={{ flex: 1 }} disabled={submitting}>
                    {submitting ? "Verifying..." : "Verify Code"}
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={() => setMfaStep(null)}>
                    Back
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <>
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
                    placeholder={mode === "login" ? "Enter your password" : "Min 12 chars, letters & numbers (max 72 bytes)"}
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
                        placeholder="+91-98000-00000"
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
                        placeholder="12 MG Road, Bengaluru"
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

              <div style={{ marginTop: 14, display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, fontSize: 12.5 }}>
                {onForgotPassword && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={onForgotPassword}>
                    Forgot password?
                  </button>
                )}
                {onAcceptInvite && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={onAcceptInvite}>
                    Staff invitation token?
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
