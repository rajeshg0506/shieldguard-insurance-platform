import { useEffect, useState } from "react";
import { api } from "../api/client";
import { formatCurrency } from "../utils/format";
import { useSeoMeta } from "../utils/seo";
import { CheckIcon, ShieldIcon } from "../components/Icons";

const NAV_ITEMS = [
  { id: "home", path: "/", label: "Home" },
  { id: "products", path: "/products", label: "Products" },
  { id: "quote", path: "/quote", label: "Quote Estimator" },
  { id: "claim-help", path: "/claim-help", label: "Claim Help" },
  { id: "faq", path: "/faq", label: "FAQ" },
  { id: "contact", path: "/contact", label: "Contact" },
  { id: "privacy", path: "/privacy", label: "Privacy" },
  { id: "terms", path: "/terms", label: "Terms" },
];

const SEO_BY_PAGE = {
  home: [
    "ShieldGuard Insurance — DEMO Portal (Test Payments Only)",
    "DEMO insurance management platform showcasing Health, Life, Auto, Home, and Travel workflows with server-side INR pricing and role-based maker-checker governance.",
  ],
  products: [
    "Insurance Products & GST Rates — ShieldGuard DEMO",
    "Browse ShieldGuard DEMO insurance plans with configurable GST (0% exempt individual Health & Life since 22 Sep 2025, 18% Auto/Home/Travel).",
  ],
  quote: [
    "Instant INR Quote Estimator — ShieldGuard DEMO",
    "Estimate Health, Life, Auto, Home, or Travel premiums with exact server-calculated add-ons, deductible discounts, and GST breakdown.",
  ],
  "claim-help": [
    "Claim Filing Help & Turnaround Steps — ShieldGuard DEMO",
    "Step-by-step guide to intimating claims, uploading supporting documents, deductible calculation, dual approval, and payout tracking.",
  ],
  faq: [
    "Frequently Asked Questions — ShieldGuard DEMO",
    "Answers covering GST exemptions, free-look cancellations, no-claim bonus renewals, KYC masking, and grievance escalation.",
  ],
  contact: [
    "Contact & Grievance Desk — ShieldGuard DEMO",
    "Contact details and SLA escalation workflow for the ShieldGuard demonstration insurance portal.",
  ],
  privacy: [
    "Privacy Notice & Data Retention — ShieldGuard DEMO",
    "Draft privacy notice covering masked KYC storage, optional consent toggles, JSON data exports, and erasure requests with statutory retention.",
  ],
  terms: [
    "Terms of Use (Demo Sandbox) — ShieldGuard DEMO",
    "Demonstration terms clarifying ShieldGuard is not a licensed insurer and accepts test payments only.",
  ],
};

export default function PublicPortalPage({ activePage, onNavigate, onLogin }) {
  const pageKey = SEO_BY_PAGE[activePage] ? activePage : "home";
  const [title, desc] = SEO_BY_PAGE[pageKey];
  const canonicalPath = pageKey === "home" ? "/" : `/${pageKey}`;
  useSeoMeta(title, desc, canonicalPath);

  const [plans, setPlans] = useState([]);
  const [addOns, setAddOns] = useState([]);
  const [notice, setNotice] = useState(null);
  const [selectedPlanId, setSelectedPlanId] = useState("");
  const [quoteInput, setQuoteInput] = useState({
    coverageAmount: 500000,
    deductible: 5000,
    age: 32,
    billingCycle: "ANNUAL",
    durationMonths: 12,
    addOnCodes: [],
  });
  const [quoteResult, setQuoteResult] = useState(null);
  const [quoteError, setQuoteError] = useState("");

  useEffect(() => {
    if (pageKey === "products" || pageKey === "quote" || pageKey === "home") {
      api
        .get("/public/plans", undefined, { skipAuthRedirect: true })
        .then((res) => {
          const list = res.data || [];
          setPlans(list);
          if (list.length > 0 && !selectedPlanId) {
            setSelectedPlanId(String(list[0].id));
            setQuoteInput((prev) => ({
              ...prev,
              coverageAmount: list[0].minCoverage,
              deductible: list[0].defaultDeductible,
            }));
          }
        })
        .catch(() => {});
    }
    if (pageKey === "privacy") {
      api
        .get("/public/privacy-notice", undefined, { skipAuthRedirect: true })
        .then((res) => setNotice(res.data || null))
        .catch(() => {});
    }
  }, [pageKey, selectedPlanId]);

  const selectedPlan = plans.find((p) => String(p.id) === String(selectedPlanId)) || plans[0];

  useEffect(() => {
    if (pageKey !== "quote" || !selectedPlan) return;
    api
      .get("/public/add-ons", { policyType: selectedPlan.policyType }, { skipAuthRedirect: true })
      .then((res) => setAddOns(res.data || []))
      .catch(() => setAddOns([]));
  }, [pageKey, selectedPlan]);

  const handleEstimate = async (e) => {
    e.preventDefault();
    if (!selectedPlan) return;
    setQuoteError("");
    try {
      const res = await api.post(
        "/public/quote",
        {
          planId: selectedPlan.id,
          coverageAmount: Number(quoteInput.coverageAmount),
          deductible: Number(quoteInput.deductible),
          age: Number(quoteInput.age),
          billingCycle: quoteInput.billingCycle,
          durationMonths: Number(quoteInput.durationMonths),
          addOnCodes: quoteInput.addOnCodes,
        },
        { skipAuthRedirect: true }
      );
      setQuoteResult(res.data);
    } catch (err) {
      setQuoteError(err.message);
    }
  };

  return (
    <div style={{ minHeight: "100vh", background: "#f8fafc", display: "flex", flexDirection: "column" }}>
      <div
        style={{
          background: "#78350f",
          color: "#fef3c7",
          textAlign: "center",
          fontSize: 12.5,
          fontWeight: 600,
          padding: "8px 16px",
        }}
      >
        DEMO — not a real insurer, test payments only. Do not enter real PAN, Aadhaar, or card numbers.
      </div>

      <header
        style={{
          background: "#0f172a",
          color: "#fff",
          padding: "14px 24px",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <button
          type="button"
          onClick={() => onNavigate("home")}
          style={{ display: "inline-flex", alignItems: "center", gap: 10, background: "none", border: 0, color: "#fff", cursor: "pointer", fontWeight: 700, fontSize: 16 }}
        >
          <span className="brand-icon"><ShieldIcon size={18} /></span>
          <span>ShieldGuard Insurance</span>
        </button>

        <nav style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }} aria-label="Public navigation">
          {NAV_ITEMS.map((item) => (
            <a
              key={item.id}
              href={item.path}
              onClick={(e) => {
                e.preventDefault();
                onNavigate(item.id);
              }}
              style={{
                color: pageKey === item.id ? "#34d399" : "#cbd5e1",
                fontWeight: pageKey === item.id ? 600 : 400,
                fontSize: 13.5,
                textDecoration: "none",
              }}
            >
              {item.label}
            </a>
          ))}
          <button type="button" className="btn btn-primary btn-sm" onClick={onLogin}>
            Sign In / Register
          </button>
        </nav>
      </header>

      <main style={{ flex: 1, width: "100%", maxWidth: 1160, margin: "0 auto", padding: "36px 24px" }}>
        {pageKey === "home" && (
          <div>
            <section
              style={{
                background: "linear-gradient(135deg, #0f172a 0%, #064e3b 100%)",
                color: "#fff",
                borderRadius: 16,
                padding: "48px 36px",
                marginBottom: 28,
              }}
            >
              <div className="badge badge-warn" style={{ marginBottom: 14 }}>DEMO • INR • Test Payments Only</div>
              <h1 style={{ fontSize: 38, lineHeight: 1.15, marginBottom: 14, maxWidth: 720 }}>
                Transparent Insurance Operations with Server-Verified Security
              </h1>
              <p style={{ fontSize: 16, color: "#cbd5e1", maxWidth: 680, marginBottom: 24 }}>
                Explore realistic end-to-end insurance workflows modeled on Indian insurer practices:
                product-specific GST pricing, masked KYC, underwriting maker-checker, No-Claim Bonus renewals,
                dual-approval claims, free-look refunds, endorsements, and SLA-tracked grievances.
              </p>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                <button type="button" className="btn btn-primary" onClick={() => onNavigate("quote")}>
                  Try Quote Estimator
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => onNavigate("products")}>
                  View Plans & GST
                </button>
                <button type="button" className="btn btn-ghost" style={{ color: "#fff" }} onClick={onLogin}>
                  Portal Sign In →
                </button>
              </div>
            </section>

            <div className="grid-3" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 18 }}>
              {[
                {
                  title: "6 Isolated Roles",
                  body: "Separate dashboards & default-deny API permissions for Admin, Agent, Underwriter, Claims Officer, Finance, and Customer.",
                },
                {
                  title: "Server-Only INR Pricing",
                  body: "Exact minor-unit premium calculations with configurable GST (0% exempt Health/Life since 22 Sep 2025; 18% Auto/Home/Travel).",
                },
                {
                  title: "Maker-Checker Everywhere",
                  body: "No single user can approve their own KYC, proposal, endorsement, high-value claim, free-look refund, or offline payment.",
                },
              ].map((card) => (
                <div key={card.title} className="card" style={{ padding: 20 }}>
                  <h3 style={{ marginBottom: 8 }}>{card.title}</h3>
                  <p style={{ color: "var(--text-secondary)", fontSize: 14, margin: 0 }}>{card.body}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {pageKey === "products" && (
          <div>
            <h2>Insurance Products & GST Rates</h2>
            <p className="page-subtitle" style={{ marginBottom: 20 }}>
              Live read-only catalog from the server. Individual Health and Life carry 0% GST (configurable).
            </p>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 18 }}>
              {plans.map((plan) => (
                <div key={plan.id} className="card" style={{ padding: 22 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 10 }}>
                    <span className="badge badge-info">{plan.policyType}</span>
                    <span className={`badge ${plan.gstExempt ? "badge-success" : "badge-warn"}`}>
                      {plan.gstExempt ? "0% GST (Exempt)" : `${plan.gstRatePercent}% GST`}
                    </span>
                  </div>
                  <h3>{plan.name}</h3>
                  <p style={{ fontSize: 13.5, color: "var(--text-secondary)" }}>{plan.description}</p>
                  <div style={{ fontSize: 22, fontWeight: 700, margin: "12px 0" }}>
                    {formatCurrency(plan.baseAnnualRate)} <span style={{ fontSize: 13, fontWeight: 400 }}>/ yr base</span>
                  </div>
                  <div style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 12 }}>
                    Cover: {formatCurrency(plan.minCoverage)} – {formatCurrency(plan.maxCoverage)}
                  </div>
                  <ul style={{ paddingLeft: 0, listStyle: "none", display: "grid", gap: 6, fontSize: 13, marginBottom: 16 }}>
                    {(plan.features || []).map((f) => (
                      <li key={f} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <CheckIcon size={13} /> {f}
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      setSelectedPlanId(String(plan.id));
                      setQuoteInput((prev) => ({
                        ...prev,
                        coverageAmount: plan.minCoverage,
                        deductible: plan.defaultDeductible,
                        addOnCodes: [],
                      }));
                      onNavigate("quote");
                    }}
                  >
                    Estimate Quote
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {pageKey === "quote" && (
          <div>
            <h2>Public Quote Estimator (INR)</h2>
            <p className="page-subtitle" style={{ marginBottom: 20 }}>
              Prices are computed strictly by the server using exact minor-unit arithmetic. No account required to estimate.
            </p>
            <div className="grid-2">
              <form className="card" style={{ padding: 22 }} onSubmit={handleEstimate}>
                <div className="form-grid">
                  <div className="form-field full">
                    <label htmlFor="quote-plan">Select Plan</label>
                    <select
                      id="quote-plan"
                      value={selectedPlanId}
                      onChange={(e) => {
                        const next = plans.find((p) => String(p.id) === e.target.value);
                        setSelectedPlanId(e.target.value);
                        if (next) {
                          setQuoteInput((prev) => ({
                            ...prev,
                            coverageAmount: next.minCoverage,
                            deductible: next.defaultDeductible,
                            addOnCodes: [],
                          }));
                        }
                      }}
                    >
                      {plans.map((p) => (
                        <option key={p.id} value={p.id}>{p.name} ({p.policyType})</option>
                      ))}
                    </select>
                  </div>
                  <div className="form-field">
                    <label htmlFor="quote-coverage">Sum Insured (INR)</label>
                    <input id="quote-coverage" type="number" required value={quoteInput.coverageAmount} onChange={(e) => setQuoteInput((p) => ({ ...p, coverageAmount: e.target.value }))} />
                  </div>
                  <div className="form-field">
                    <label htmlFor="quote-deductible">Deductible (INR)</label>
                    <input id="quote-deductible" type="number" min="0" required value={quoteInput.deductible} onChange={(e) => setQuoteInput((p) => ({ ...p, deductible: e.target.value }))} />
                  </div>
                  <div className="form-field">
                    <label htmlFor="quote-age">Insured Age</label>
                    <input id="quote-age" type="number" min="18" max="99" required value={quoteInput.age} onChange={(e) => setQuoteInput((p) => ({ ...p, age: e.target.value }))} />
                  </div>
                  <div className="form-field">
                    <label htmlFor="quote-cycle">Billing Cycle</label>
                    <select id="quote-cycle" value={quoteInput.billingCycle} onChange={(e) => setQuoteInput((p) => ({ ...p, billingCycle: e.target.value }))}>
                      <option value="ANNUAL">Annual</option>
                      <option value="QUARTERLY">Quarterly</option>
                      <option value="MONTHLY">Monthly</option>
                    </select>
                  </div>
                  {addOns.length > 0 && (
                    <div className="form-field full">
                      <label>Optional Add-ons (server-priced)</label>
                      <div style={{ display: "grid", gap: 6 }}>
                        {addOns.map((a) => (
                          <label key={a.code} style={{ display: "flex", gap: 8, fontSize: 13, fontWeight: 400 }}>
                            <input
                              type="checkbox"
                              checked={quoteInput.addOnCodes.includes(a.code)}
                              onChange={(e) =>
                                setQuoteInput((p) => ({
                                  ...p,
                                  addOnCodes: e.target.checked
                                    ? [...p.addOnCodes, a.code]
                                    : p.addOnCodes.filter((c) => c !== a.code),
                                }))
                              }
                            />
                            {a.label}
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                  {quoteError && <div className="form-error full">{quoteError}</div>}
                  <div className="form-field full">
                    <button type="submit" className="btn btn-primary">Calculate Server Premium</button>
                  </div>
                </div>
              </form>

              <div className="card" style={{ padding: 22, background: "#0f172a", color: "#fff" }}>
                <div style={{ fontSize: 12, color: "#34d399", fontWeight: 700, marginBottom: 12 }}>
                  SERVER QUOTE BREAKDOWN (INR)
                </div>
                {!quoteResult ? (
                  <p style={{ color: "#94a3b8", fontSize: 14 }}>
                    Enter coverage details and click Calculate Server Premium to inspect the exact GST and installment breakdown.
                  </p>
                ) : (
                  <div style={{ display: "grid", gap: 10, fontSize: 14 }}>
                    <div style={{ display: "flex", justifyContent: "space-between" }}><span>Base Premium</span><strong>{formatCurrency(quoteResult.basePremium)}</strong></div>
                    <div style={{ display: "flex", justifyContent: "space-between" }}><span>Add-ons</span><strong>{formatCurrency(quoteResult.addOnsTotal)}</strong></div>
                    <div style={{ display: "flex", justifyContent: "space-between" }}><span>Deductible Discount</span><strong>-{formatCurrency(quoteResult.discountTotal)}</strong></div>
                    <div style={{ display: "flex", justifyContent: "space-between" }}><span>Taxable Net</span><strong>{formatCurrency(quoteResult.taxableAmount)}</strong></div>
                    <div style={{ display: "flex", justifyContent: "space-between" }}><span>GST ({quoteResult.gst.ratePercent}%)</span><strong>{formatCurrency(quoteResult.gstAmount)}</strong></div>
                    <div style={{ display: "flex", justifyContent: "space-between", borderTop: "1px solid #334155", paddingTop: 10, fontSize: 18 }}>
                      <span>Total Term Premium</span><strong style={{ color: "#34d399" }}>{formatCurrency(quoteResult.totalTermPremium)}</strong>
                    </div>
                    <div style={{ fontSize: 12.5, color: "#cbd5e1" }}>
                      {quoteResult.installments} × {formatCurrency(quoteResult.perInstallmentAmount)} ({quoteResult.inputs.billingCycle})
                    </div>
                    <button type="button" className="btn btn-primary" style={{ marginTop: 8 }} onClick={onLogin}>
                      Sign In to Save & Convert Quote
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {pageKey === "claim-help" && (
          <div className="card" style={{ padding: 28 }}>
            <h2>Claim Help & Lifecycle</h2>
            <p className="page-subtitle" style={{ marginBottom: 18 }}>Every stage is timestamped with turnaround tracking and full history.</p>
            <ol style={{ display: "grid", gap: 12, fontSize: 14.5, paddingLeft: 20 }}>
              <li><strong>Intimation:</strong> Submit claim with incident date inside the active policy term.</li>
              <li><strong>Documents Pending:</strong> Upload bills, diagnostic reports, or FIR if requested by the Claims Officer.</li>
              <li><strong>Assessment & Duplicate Check:</strong> Eligibility and remaining sum insured are verified with row locking.</li>
              <li><strong>Approval (with Deductible):</strong> Net payout equals approved amount minus deductible; high-value claims require a second different officer.</li>
              <li><strong>Payout & Closure:</strong> Finance disburses net payout with UTR reference, then claim closes cleanly.</li>
            </ol>
          </div>
        )}

        {pageKey === "faq" && (
          <div className="card" style={{ padding: 28 }}>
            <h2>Frequently Asked Questions</h2>
            <div style={{ display: "grid", gap: 16, marginTop: 16 }}>
              {[
                ["Are real policies sold here?", "No. ShieldGuard is a demonstration portal using synthetic data and test payments only."],
                ["Why is GST 0% on Health and Life?", "Individual life and health policies are configured as 0% GST (exempt since 22 Sep 2025). Auto, Home, and Travel default to 18%. All rates live in Admin SystemConfig."],
                ["When does free-look cancellation apply?", "ACTIVE Health and Life policies qualify within the configured free-look window (30 days default), counted from either policy issue date or policy start date per Admin configuration."],
                ["How does No-Claim Bonus (NCB) work on renewal?", "Non-life claim-free renewals earn the configured NCB step up to the configured cap. Any approved or open claim resets NCB to 0%. Life renewals stay at 0% NCB."],
                ["Are PAN or Aadhaar numbers stored in plaintext?", "Never. Only a masked display string and a keyed HMAC digest for duplicate detection are stored."],
              ].map(([q, a]) => (
                <div key={q} style={{ borderBottom: "1px solid var(--border)", paddingBottom: 12 }}>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>{q}</div>
                  <div style={{ color: "var(--text-secondary)", fontSize: 14 }}>{a}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {pageKey === "contact" && (
          <div className="card" style={{ padding: 28 }}>
            <h2>Contact & Grievance Desk (DEMO)</h2>
            <p style={{ fontSize: 14.5, color: "var(--text-secondary)" }}>
              Support Email: <strong>support@shieldguard.demo</strong> • Hours: Mon–Sat, 9:00 AM – 6:00 PM IST
            </p>
            <p style={{ fontSize: 14.5, color: "var(--text-secondary)" }}>
              Registered policyholders can raise complaints under <strong>Grievances</strong> after signing in. Tickets track a configurable SLA (default 336 hours / 14 days reference) and auto-escalate if breached.
            </p>
          </div>
        )}

        {pageKey === "privacy" && (
          <div className="card" style={{ padding: 28 }}>
            <h2>Privacy Notice (Draft for Legal Review)</h2>
            <p className="page-subtitle" style={{ marginBottom: 16 }}>
              Version {notice?.version || "1.0"} • Minimum statutory retention: {notice?.retentionYears || 7} years
            </p>
            <ul style={{ display: "grid", gap: 10, fontSize: 14.5, paddingLeft: 20 }}>
              {(notice?.retentionPolicy || [
                "Policies, claims, payments, and audit logs are retained for the configured statutory period.",
                "KYC stores masked identifiers plus a keyed HMAC digest — raw numbers are never persisted.",
                "Erasure requests anonymize profile PII while preserving legally required financial and audit records.",
              ]).map((line) => <li key={line}>{line}</li>)}
            </ul>
          </div>
        )}

        {pageKey === "terms" && (
          <div className="card" style={{ padding: 28 }}>
            <h2>Terms of Use (DEMO Sandbox)</h2>
            <p style={{ fontSize: 14.5, color: "var(--text-secondary)" }}>
              ShieldGuard Insurance is a software demonstration platform. It is not a licensed insurer, does not underwrite real risk, does not accept live payments, and is not a compliance certification. Verify all configurable periods, limits, GST rates, and retention rules against current IRDAI, GST, and DPDP requirements before any real-world deployment.
            </p>
          </div>
        )}
      </main>

      <footer style={{ background: "#0f172a", color: "#94a3b8", padding: "20px 24px", fontSize: 13 }}>
        <div style={{ maxWidth: 1160, margin: "0 auto", display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
          <span>DEMO — not a real insurer, test payments only • ShieldGuard</span>
          <div style={{ display: "flex", gap: 16 }}>
            <a href="/sitemap.xml" style={{ color: "#cbd5e1" }}>sitemap.xml</a>
            <button type="button" onClick={() => onNavigate("privacy")} style={{ background: "none", border: 0, color: "#cbd5e1", cursor: "pointer" }}>Privacy</button>
            <button type="button" onClick={() => onNavigate("terms")} style={{ background: "none", border: 0, color: "#cbd5e1", cursor: "pointer" }}>Terms</button>
          </div>
        </div>
      </footer>
    </div>
  );
}
