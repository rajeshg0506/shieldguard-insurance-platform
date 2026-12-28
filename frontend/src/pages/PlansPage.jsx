import { useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { formatCurrency } from "../utils/format";
import { CheckIcon, CalculatorIcon, PlusIcon } from "../components/Icons";
import { EmptyState, LoadingState } from "../components/UI";

export default function PlansPage({ onNavigate }) {
  const { user } = useAuth();
  const { showToast } = useToast();
  const canSaveQuote = user?.role === "CUSTOMER" || user?.role === "AGENT";

  const [plans, setPlans] = useState([]);
  const [addOns, setAddOns] = useState([]);
  const [selectedAddOns, setSelectedAddOns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedPlan, setSelectedPlan] = useState(null);
  const [quoteForm, setQuoteForm] = useState({
    coverageAmount: 100000,
    age: 32,
    billingCycle: "ANNUAL",
    durationMonths: 12,
    deductible: 500,
  });
  const [quoteResult, setQuoteResult] = useState(null);
  const [savedQuote, setSavedQuote] = useState(null);
  const [quoting, setQuoting] = useState(false);
  const [savingQuote, setSavingQuote] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.get("/plans"), api.get("/quotes/add-ons")])
      .then(([res, addRes]) => {
        if (cancelled) return;
        const list = res.data || [];
        setPlans(list);
        setAddOns(addRes.data || []);
        if (list.length > 0) {
          const first = list[0];
          setSelectedPlan((cur) => cur || first);
          setQuoteForm((prev) => ({
            ...prev,
            coverageAmount:
              Math.round((first.minCoverage + first.maxCoverage) / 4 / 1000) * 1000 ||
              first.minCoverage,
            deductible: first.defaultDeductible,
          }));
        }
      })
      .catch((err) => {
        if (!cancelled) showToast(err.message, "error");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [showToast]);

  const selectPlan = (plan) => {
    setSelectedPlan(plan);
    setQuoteResult(null);
    setSavedQuote(null);
    setSelectedAddOns([]);
    setQuoteForm((prev) => ({
      ...prev,
      coverageAmount: Math.max(plan.minCoverage, Math.min(prev.coverageAmount, plan.maxCoverage)),
      deductible: plan.defaultDeductible,
    }));
  };

  const handleCalculate = async (e) => {
    e.preventDefault();
    if (!selectedPlan) return;
    setQuoting(true);
    setSavedQuote(null);
    try {
      const res = await api.post("/plans/quote", {
        planId: selectedPlan.id,
        coverageAmount: Number(quoteForm.coverageAmount),
        age: Number(quoteForm.age),
        billingCycle: quoteForm.billingCycle,
        durationMonths: Number(quoteForm.durationMonths),
        deductible: Number(quoteForm.deductible),
        addOnCodes: selectedAddOns,
      });
      setQuoteResult(res.data);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setQuoting(false);
    }
  };

  const handleSaveQuote = async () => {
    if (!selectedPlan) return;
    setSavingQuote(true);
    try {
      const res = await api.post("/quotes", {
        planId: selectedPlan.id,
        coverageAmount: Number(quoteForm.coverageAmount),
        age: Number(quoteForm.age),
        billingCycle: quoteForm.billingCycle,
        durationMonths: Number(quoteForm.durationMonths),
        deductible: Number(quoteForm.deductible),
        addOnCodes: selectedAddOns,
      });
      setSavedQuote(res.data);
      showToast(`Quote ${res.data?.quoteNumber} saved with locked server pricing & GST`);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSavingQuote(false);
    }
  };

  if (loading) return <LoadingState label="Loading insurance plans..." />;

  if (!plans.length) {
    return (
      <EmptyState
        icon={<CalculatorIcon size={32} />}
        title="No active plans configured"
        description="Run the backend seed script or ask an administrator to add policy plans."
      />
    );
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>Plans & Quote Calculator</h2>
          <p className="page-subtitle">
            Compare coverage tiers and generate deterministic server-verified premium estimates.
          </p>
        </div>
      </div>

      <div className="grid-3" style={{ marginBottom: 24 }}>
        {plans.map((plan) => {
          const active = selectedPlan?.id === plan.id;
          return (
            <div
              key={plan.id}
              className="plan-card"
              style={{
                borderColor: active ? "var(--brand)" : undefined,
                boxShadow: active ? "0 0 0 2px rgba(5,150,105,0.16)" : undefined,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span className="badge badge-info">{plan.policyType}</span>
                <span className="mono" style={{ color: "var(--text-muted)" }}>{plan.code}</span>
              </div>
              <h3 style={{ fontSize: 18 }}>{plan.name}</h3>
              <p style={{ fontSize: 13.5, color: "var(--text-muted)", lineHeight: 1.5 }}>
                {plan.description}
              </p>
              <div className="plan-price">
                {formatCurrency(plan.baseAnnualRate)} <span>/ yr base</span>
              </div>
              <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                Coverage: <strong>{formatCurrency(plan.minCoverage)}</strong> –{" "}
                <strong>{formatCurrency(plan.maxCoverage)}</strong>
              </div>
              <ul className="feature-list">
                {(plan.features || []).map((feat) => (
                  <li key={feat}>
                    <span style={{ color: "var(--brand)" }}>
                      <CheckIcon size={14} />
                    </span>
                    <span>{feat}</span>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className={`btn ${active ? "btn-primary" : "btn-secondary"}`}
                style={{ marginTop: "auto" }}
                onClick={() => selectPlan(plan)}
              >
                {active ? "Selected for Quote" : "Estimate Quote"}
              </button>
            </div>
          );
        })}
      </div>

      {selectedPlan && (
        <div className="card">
          <div className="card-header">
            <h3>Instant Quote Estimator — {selectedPlan.name}</h3>
            <span className="badge badge-success">{selectedPlan.policyType}</span>
          </div>
          <div className="card-body grid-2" style={{ marginBottom: 0 }}>
            <form onSubmit={handleCalculate} className="form-grid">
              <div className="form-field">
                <label htmlFor="quote-cov">
                  Coverage Amount ({formatCurrency(selectedPlan.minCoverage)} – {formatCurrency(selectedPlan.maxCoverage)})
                </label>
                <input
                  id="quote-cov"
                  type="number"
                  min={selectedPlan.minCoverage}
                  max={selectedPlan.maxCoverage}
                  step="1000"
                  required
                  value={quoteForm.coverageAmount}
                  onChange={(e) => setQuoteForm((p) => ({ ...p, coverageAmount: e.target.value }))}
                />
              </div>

              <div className="form-field">
                <label htmlFor="quote-deductible">Deductible (INR)</label>
                <input
                  id="quote-deductible"
                  type="number"
                  min="0"
                  step="100"
                  required
                  value={quoteForm.deductible}
                  onChange={(e) => setQuoteForm((p) => ({ ...p, deductible: e.target.value }))}
                />
              </div>

              <div className="form-field">
                <label htmlFor="quote-age">Insured Age</label>
                <input
                  id="quote-age"
                  type="number"
                  min="18"
                  max="95"
                  required
                  value={quoteForm.age}
                  onChange={(e) => setQuoteForm((p) => ({ ...p, age: e.target.value }))}
                />
              </div>

              <div className="form-field">
                <label htmlFor="quote-duration">Term Duration (months)</label>
                <input
                  id="quote-duration"
                  type="number"
                  min="1"
                  max="60"
                  required
                  value={quoteForm.durationMonths}
                  onChange={(e) => setQuoteForm((p) => ({ ...p, durationMonths: e.target.value }))}
                />
              </div>

              <div className="form-field full">
                <label htmlFor="quote-cycle">Billing Cycle</label>
                <select
                  id="quote-cycle"
                  value={quoteForm.billingCycle}
                  onChange={(e) => setQuoteForm((p) => ({ ...p, billingCycle: e.target.value }))}
                >
                  <option value="ANNUAL">Annual (best value — no installment fee)</option>
                  <option value="QUARTERLY">Quarterly (+2% admin factor)</option>
                  <option value="MONTHLY">Monthly (+4% admin factor)</option>
                </select>
              </div>

              <div className="form-field full">
                <label>Optional Add-ons (server-priced)</label>
                <div style={{ display: "grid", gap: 6, fontSize: 13 }}>
                  {addOns
                    .filter((a) => a.types.includes(selectedPlan.policyType))
                    .map((a) => {
                      const checked = selectedAddOns.includes(a.code);
                      return (
                        <label key={a.code} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedAddOns((prev) =>
                                checked ? prev.filter((c) => c !== a.code) : [...prev, a.code]
                              )
                            }
                          />
                          <span>{a.label} (+{(a.rateBps / 100).toFixed(2)}% of base)</span>
                        </label>
                      );
                    })}
                </div>
              </div>

              <div className="form-field full">
                <button type="submit" className="btn btn-primary" disabled={quoting}>
                  <CalculatorIcon /> {quoting ? "Calculating..." : "Calculate Premium"}
                </button>
              </div>
            </form>

            <div className="quote-summary-box">
              <div style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: "0.08em", color: "#34d399", fontWeight: 700 }}>
                Server Quote Breakdown (INR)
              </div>
              {!quoteResult ? (
                <p style={{ color: "#cbd5e1", fontSize: 14, lineHeight: 1.6, marginTop: 12 }}>
                  Adjust coverage, age, deductible, add-ons, and billing cycle, then click{" "}
                  <strong>Calculate Premium</strong> to see exact server-computed pricing and configurable GST.
                </p>
              ) : (
                <>
                  <div className="quote-row">
                    <span>Base Premium</span>
                    <span>{formatCurrency(quoteResult.basePremium)}</span>
                  </div>
                  <div className="quote-row">
                    <span>Add-ons</span>
                    <span>{formatCurrency(quoteResult.addOnsTotal || 0)}</span>
                  </div>
                  <div className="quote-row">
                    <span>Deductible Discount</span>
                    <span>-{formatCurrency(quoteResult.discountTotal || 0)}</span>
                  </div>
                  <div className="quote-row">
                    <span>Taxable Net Premium</span>
                    <span>{formatCurrency(quoteResult.taxableAmount ?? quoteResult.annualPremium)}</span>
                  </div>
                  <div className="quote-row">
                    <span>
                      GST ({quoteResult.gst?.ratePercent ?? 0}%{quoteResult.gst?.exempt ? " Exempt" : ""})
                    </span>
                    <span>{formatCurrency(quoteResult.gstAmount || 0)}</span>
                  </div>
                  <div className="quote-row">
                    <span>Installments ({quoteResult.inputs.billingCycle})</span>
                    <span>
                      {quoteResult.installments} × {formatCurrency(quoteResult.perInstallmentAmount)}
                    </span>
                  </div>
                  <div className="quote-total">
                    <span>Total Term Premium</span>
                    <strong>{formatCurrency(quoteResult.totalTermPremium)}</strong>
                  </div>
                  {canSaveQuote && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ marginTop: 8, background: "#10b981", color: "#052e16" }}
                      disabled={savingQuote}
                      onClick={handleSaveQuote}
                    >
                      <PlusIcon /> {savingQuote ? "Saving..." : "Save Quote for Proposal"}
                    </button>
                  )}
                  {savedQuote && (
                    <div style={{ marginTop: 10, fontSize: 12.5, color: "#a7f3d0" }}>
                      Saved <strong className="mono">{savedQuote.quoteNumber}</strong>.{" "}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ color: "#34d399", padding: "0 4px" }}
                        onClick={() => onNavigate("proposals")}
                      >
                        Go to Proposals →
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
