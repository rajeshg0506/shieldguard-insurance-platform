import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { formatCurrency, formatDate } from "../utils/format";
import { FileTextIcon, PlusIcon, SearchIcon } from "../components/Icons";
import { EmptyState, LoadingState, Modal, Pagination, StatusBadge } from "../components/UI";

const EMPTY_NOMINEE = { name: "", relationship: "Spouse", dob: "1992-01-01", sharePercent: 100, guardianName: "", phone: "" };

export default function ProposalsPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const canCreate = user?.role === "CUSTOMER" || user?.role === "AGENT";
  const canReview = user?.role === "UNDERWRITER";
  const canIssue = user?.role === "UNDERWRITER";

  const [data, setData] = useState({ items: [], pagination: null });
  const [customers, setCustomers] = useState([]);
  const [plans, setPlans] = useState([]);
  const [quotes, setQuotes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState({ search: "", status: "" });
  const [page, setPage] = useState(1);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    customerId: "",
    quoteId: "",
    planId: "",
    policyType: "Health",
    requestedCoverage: 500000,
    billingCycle: "ANNUAL",
    notes: "",
    preExistingConditions: false,
    smoker: false,
    hospitalizedLast5Years: false,
    existingPoliciesCount: 0,
    assetCondition: "NA",
  });
  const [nominees, setNominees] = useState([{ ...EMPTY_NOMINEE }]);

  const [reviewTarget, setReviewTarget] = useState(null);
  const [reviewForm, setReviewForm] = useState({ status: "APPROVED", reviewNotes: "" });
  const [saving, setSaving] = useState(false);

  const [reloadKey, setReloadKey] = useState(0);
  const loadProposals = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const reqs = [
      api.get("/proposals", {
        page,
        limit: 15,
        search: filters.search,
        status: filters.status,
      }),
      api.get("/plans"),
    ];
    if (canCreate) reqs.push(api.get("/quotes", { status: "ACTIVE", limit: 50 }));
    if (user?.role === "AGENT") reqs.push(api.get("/customers", { limit: 100 }));

    Promise.all(reqs)
      .then((results) => {
        if (cancelled) return;
        setData(results[0].data);
        setPlans(results[1].data || []);
        let idx = 2;
        if (canCreate) {
          setQuotes(results[idx]?.data?.items || []);
          idx += 1;
        }
        if (user?.role === "AGENT") {
          setCustomers(results[idx]?.data?.items || []);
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
  }, [canCreate, filters, page, reloadKey, showToast, user?.role]);

  const nomineeShareTotal = nominees.reduce((sum, n) => sum + Number(n.sharePercent || 0), 0);

  const handleCreate = async (e) => {
    e.preventDefault();
    if (nomineeShareTotal !== 100) {
      showToast(`Nominee shares must total 100% (currently ${nomineeShareTotal}%)`, "error");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        notes: createForm.notes || null,
        declarations: {
          preExistingConditions: createForm.preExistingConditions,
          smoker: createForm.smoker,
          hospitalizedLast5Years: createForm.hospitalizedLast5Years,
          existingPoliciesCount: Number(createForm.existingPoliciesCount || 0),
          assetCondition: createForm.assetCondition,
        },
        nominees: nominees.map((n) => ({
          name: n.name.trim(),
          relationship: n.relationship.trim(),
          dob: n.dob,
          sharePercent: Number(n.sharePercent),
          guardianName: n.guardianName.trim() || null,
          phone: n.phone.trim() || null,
        })),
      };
      if (user?.role === "AGENT" && createForm.customerId) {
        payload.customerId = Number(createForm.customerId);
      }
      if (createForm.quoteId) {
        payload.quoteId = Number(createForm.quoteId);
      } else {
        payload.policyType = createForm.policyType;
        payload.requestedCoverage = Number(createForm.requestedCoverage);
        payload.billingCycle = createForm.billingCycle;
        if (createForm.planId) payload.planId = Number(createForm.planId);
      }

      await api.post("/proposals", payload);
      showToast("Proposal submitted for underwriting review");
      setCreateOpen(false);
      setNominees([{ ...EMPTY_NOMINEE }]);
      loadProposals();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleReview = async (e) => {
    e.preventDefault();
    if (!reviewTarget) return;
    setSaving(true);
    try {
      await api.patch(`/proposals/${reviewTarget.id}/review`, {
        status: reviewForm.status,
        reviewNotes: reviewForm.reviewNotes || null,
      });
      showToast(`Proposal updated to ${reviewForm.status}`);
      setReviewTarget(null);
      loadProposals();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleIssuePolicy = async (proposal) => {
    setSaving(true);
    try {
      const res = await api.post(`/proposals/${proposal.id}/issue-policy`, {});
      showToast(`Policy ${res.data?.policyNumber} issued in PENDING_PAYMENT status`);
      loadProposals();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const updateNominee = (idx, field, val) => {
    setNominees((prev) => prev.map((n, i) => (i === idx ? { ...n, [field]: val } : n)));
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>Proposals</h2>
          <p className="page-subtitle">
            Quote → KYC → Underwriting → Policy Issued (PENDING_PAYMENT) by a different Underwriter.
          </p>
        </div>
        {canCreate && (
          <div className="page-actions">
            <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>
              <PlusIcon /> New Proposal
            </button>
          </div>
        )}
      </div>

      <div className="card">
        <div className="toolbar">
          <div className="search-box">
            <SearchIcon />
            <input
              placeholder="Search proposal #, policy type, customer..."
              value={filters.search}
              onChange={(e) => {
                setFilters((p) => ({ ...p, search: e.target.value }));
                setPage(1);
              }}
            />
          </div>
          <select
            value={filters.status}
            onChange={(e) => {
              setFilters((p) => ({ ...p, status: e.target.value }));
              setPage(1);
            }}
          >
            <option value="">All Statuses</option>
            <option value="PENDING">Pending</option>
            <option value="INFO_REQUESTED">Info Requested</option>
            <option value="APPROVED">Approved</option>
            <option value="REJECTED">Rejected</option>
          </select>
        </div>

        {loading ? (
          <LoadingState label="Loading proposals..." />
        ) : data.items.length === 0 ? (
          <EmptyState
            icon={<FileTextIcon size={32} />}
            title="No proposals found"
            description="Submit a proposal from a saved quote or plan."
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Proposal #</th>
                  <th>Customer / KYC</th>
                  <th>Coverage</th>
                  <th>Total (incl. GST)</th>
                  <th>Nominees</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((p) => {
                  const reviewable =
                    canReview && (p.status === "PENDING" || p.status === "INFO_REQUESTED");
                  const canIssueThis = canIssue && p.status === "APPROVED" && !p.policy;
                  const sameApprover = p.reviewedById === user?.id || p.createdById === user?.id;
                  const kycStatus = p.customer?.kycRecord?.status || "PENDING";
                  return (
                    <tr key={p.id}>
                      <td>
                        <div className="cell-primary mono">{p.proposalNumber}</div>
                        <div className="cell-sub">{p.policyType} • {p.billingCycle} • {formatDate(p.createdAt)}</div>
                      </td>
                      <td>
                        <div className="cell-primary">{p.customer?.user?.name}</div>
                        <div className="cell-sub">KYC: <StatusBadge status={kycStatus} /></div>
                      </td>
                      <td>{formatCurrency(p.requestedCoverage)}</td>
                      <td>
                        <div>{formatCurrency(p.estimatedPremium)}</div>
                        <div className="cell-sub">GST {(p.gstRateBps || 0) / 100}% ({formatCurrency(p.gstAmount || 0)})</div>
                      </td>
                      <td>{p.nominees?.length || 0}</td>
                      <td>
                        <StatusBadge status={p.status} />
                        {p.policy && <div className="cell-sub mono">{p.policy.policyNumber}</div>}
                        {p.reviewNotes && <div className="cell-sub" style={{ maxWidth: 180 }}>{p.reviewNotes}</div>}
                      </td>
                      <td>
                        <div className="row-actions">
                          {reviewable && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => {
                                setReviewTarget(p);
                                setReviewForm({ status: "APPROVED", reviewNotes: "" });
                              }}
                            >
                              Review
                            </button>
                          )}
                          {canIssueThis && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={sameApprover || saving}
                              title={
                                sameApprover
                                  ? "A different UNDERWRITER must issue the policy"
                                  : "Issue policy in PENDING_PAYMENT status"
                              }
                              onClick={() => handleIssuePolicy(p)}
                            >
                              Issue Policy
                            </button>
                          )}
                          {!reviewable && !canIssueThis && (
                            <span className="cell-sub">{p.reviewedBy?.name || "—"}</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <Pagination pagination={data.pagination} onPageChange={setPage} />
      </div>

      {createOpen && (
        <Modal
          title="Submit Insurance Proposal"
          size="lg"
          onClose={() => setCreateOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setCreateOpen(false)}>
                Cancel
              </button>
              <button type="submit" form="proposal-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Submitting..." : "Submit Proposal"}
              </button>
            </>
          }
        >
          <form id="proposal-form" onSubmit={handleCreate} className="form-grid">
            {user?.role === "AGENT" && (
              <div className="form-field full">
                <label>Assigned Customer</label>
                <select
                  required
                  value={createForm.customerId}
                  onChange={(e) => setCreateForm((p) => ({ ...p, customerId: e.target.value }))}
                >
                  <option value="">Select customer...</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.user?.name} ({c.user?.email})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="form-field full">
              <label>Convert Saved Quote (recommended — locks server pricing & GST)</label>
              <select
                value={createForm.quoteId}
                onChange={(e) => setCreateForm((p) => ({ ...p, quoteId: e.target.value }))}
              >
                <option value="">Or choose plan manually below...</option>
                {quotes.map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.quoteNumber} — {q.plan?.name} • {formatCurrency(q.totalTermPremium)} (GST {q.gstRateBps / 100}%)
                  </option>
                ))}
              </select>
            </div>

            {!createForm.quoteId && (
              <>
                <div className="form-field">
                  <label>Plan (optional)</label>
                  <select
                    value={createForm.planId}
                    onChange={(e) => {
                      const plan = plans.find((pl) => String(pl.id) === e.target.value);
                      setCreateForm((p) => ({
                        ...p,
                        planId: e.target.value,
                        policyType: plan ? plan.policyType : p.policyType,
                      }));
                    }}
                  >
                    <option value="">Custom coverage</option>
                    {plans.map((pl) => (
                      <option key={pl.id} value={pl.id}>
                        {pl.name} ({pl.policyType})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-field">
                  <label>Policy Type</label>
                  <select
                    value={createForm.policyType}
                    onChange={(e) => setCreateForm((p) => ({ ...p, policyType: e.target.value }))}
                  >
                    <option>Health</option>
                    <option>Life</option>
                    <option>Auto</option>
                    <option>Home</option>
                    <option>Travel</option>
                  </select>
                </div>
                <div className="form-field">
                  <label>Requested Coverage (INR)</label>
                  <input
                    type="number"
                    required
                    min="1000"
                    step="100"
                    value={createForm.requestedCoverage}
                    onChange={(e) => setCreateForm((p) => ({ ...p, requestedCoverage: e.target.value }))}
                  />
                </div>
                <div className="form-field">
                  <label>Billing Cycle</label>
                  <select
                    value={createForm.billingCycle}
                    onChange={(e) => setCreateForm((p) => ({ ...p, billingCycle: e.target.value }))}
                  >
                    <option value="ANNUAL">Annual</option>
                    <option value="QUARTERLY">Quarterly</option>
                    <option value="MONTHLY">Monthly</option>
                  </select>
                </div>
              </>
            )}

            <div className="form-field full" style={{ borderTop: "1px solid var(--border)", paddingTop: 10 }}>
              <label>Declarations</label>
              <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 13 }}>
                <label><input type="checkbox" checked={createForm.preExistingConditions} onChange={(e) => setCreateForm((p) => ({ ...p, preExistingConditions: e.target.checked }))} /> Pre-existing condition</label>
                <label><input type="checkbox" checked={createForm.smoker} onChange={(e) => setCreateForm((p) => ({ ...p, smoker: e.target.checked }))} /> Smoker / tobacco</label>
                <label><input type="checkbox" checked={createForm.hospitalizedLast5Years} onChange={(e) => setCreateForm((p) => ({ ...p, hospitalizedLast5Years: e.target.checked }))} /> Hospitalized (last 5 yrs)</label>
              </div>
            </div>

            <div className="form-field full" style={{ borderTop: "1px solid var(--border)", paddingTop: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <label>Nominees (total shares must equal 100% — current: {nomineeShareTotal}%)</label>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setNominees((p) => [...p, { ...EMPTY_NOMINEE, sharePercent: 0 }])}
                >
                  Add Nominee
                </button>
              </div>
              {nominees.map((nom, idx) => (
                <div key={idx} className="form-grid" style={{ marginTop: 8, padding: 10, background: "var(--bg-subtle)", borderRadius: 8 }}>
                  <input required placeholder="Full name" value={nom.name} onChange={(e) => updateNominee(idx, "name", e.target.value)} />
                  <input required placeholder="Relationship" value={nom.relationship} onChange={(e) => updateNominee(idx, "relationship", e.target.value)} />
                  <input type="date" required value={nom.dob} onChange={(e) => updateNominee(idx, "dob", e.target.value)} />
                  <input type="number" min="1" max="100" required placeholder="Share %" value={nom.sharePercent} onChange={(e) => updateNominee(idx, "sharePercent", e.target.value)} />
                  <input placeholder="Guardian name (if under 18)" value={nom.guardianName} onChange={(e) => updateNominee(idx, "guardianName", e.target.value)} />
                  {nominees.length > 1 && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setNominees((p) => p.filter((_, i) => i !== idx))}>
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div className="form-field full">
              <label>Notes (optional)</label>
              <textarea
                value={createForm.notes}
                onChange={(e) => setCreateForm((p) => ({ ...p, notes: e.target.value }))}
                placeholder="Any underwriting notes..."
              />
            </div>
          </form>
        </Modal>
      )}

      {reviewTarget && (
        <Modal
          title={`Review Proposal ${reviewTarget.proposalNumber}`}
          onClose={() => setReviewTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setReviewTarget(null)}>
                Cancel
              </button>
              <button
                type="submit"
                form="proposal-review-form"
                className={`btn ${reviewForm.status === "REJECTED" ? "btn-danger" : "btn-primary"}`}
                disabled={saving}
              >
                {saving ? "Saving..." : "Save Decision"}
              </button>
            </>
          }
        >
          <p className="form-hint" style={{ marginBottom: 14 }}>
            Applicant: <strong>{reviewTarget.customer?.user?.name}</strong> • KYC:{" "}
            <strong>{reviewTarget.customer?.kycRecord?.status || "PENDING"}</strong> • Coverage:{" "}
            <strong>{formatCurrency(reviewTarget.requestedCoverage)}</strong>. A different UNDERWRITER
            will be required to issue the policy after approval.
          </p>
          <form id="proposal-review-form" onSubmit={handleReview} className="form-grid">
            <div className="form-field full">
              <label>Underwriting Decision</label>
              <select
                value={reviewForm.status}
                onChange={(e) => setReviewForm((p) => ({ ...p, status: e.target.value }))}
              >
                <option value="APPROVED">Approve (requires verified KYC)</option>
                <option value="INFO_REQUESTED">Request More Information</option>
                <option value="REJECTED">Reject</option>
              </select>
            </div>
            <div className="form-field full">
              <label>
                Notes {reviewForm.status !== "APPROVED" ? "(required, min 5 chars)" : "(optional)"}
              </label>
              <textarea
                required={reviewForm.status !== "APPROVED"}
                minLength={reviewForm.status !== "APPROVED" ? 5 : 0}
                value={reviewForm.reviewNotes}
                onChange={(e) => setReviewForm((p) => ({ ...p, reviewNotes: e.target.value }))}
                placeholder="Provide clear underwriting rationale..."
              />
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
