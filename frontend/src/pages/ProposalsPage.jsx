import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { formatCurrency, formatDate } from "../utils/format";
import { FileTextIcon, PlusIcon, SearchIcon } from "../components/Icons";
import { EmptyState, LoadingState, Modal, Pagination, StatusBadge } from "../components/UI";

export default function ProposalsPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const canCreate = user?.role === "CUSTOMER" || user?.role === "AGENT";
  const canReview = user?.role === "UNDERWRITER";

  const [data, setData] = useState({ items: [], pagination: null });
  const [customers, setCustomers] = useState([]);
  const [plans, setPlans] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState({ search: "", status: "" });
  const [page, setPage] = useState(1);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    customerId: "",
    planId: "",
    policyType: "Health",
    requestedCoverage: 500000,
    billingCycle: "ANNUAL",
    notes: "",
  });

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
    if (user?.role === "AGENT") {
      reqs.push(api.get("/customers", { limit: 100 }));
    }
    Promise.all(reqs)
      .then(([res, planRes, custRes]) => {
        if (cancelled) return;
        setData(res.data);
        setPlans(planRes.data || []);
        if (custRes) setCustomers(custRes.data?.items || []);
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
  }, [filters, page, reloadKey, showToast, user?.role]);

  const handleCreate = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        policyType: createForm.policyType,
        requestedCoverage: Number(createForm.requestedCoverage),
        billingCycle: createForm.billingCycle,
        notes: createForm.notes || null,
      };
      if (user?.role === "AGENT" && createForm.customerId) {
        payload.customerId = Number(createForm.customerId);
      }
      if (createForm.planId) payload.planId = Number(createForm.planId);

      await api.post("/proposals", payload);
      showToast("Proposal submitted for underwriting");
      setCreateOpen(false);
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

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>Proposals</h2>
          <p className="page-subtitle">
            Submit insurance proposals and track underwriting decisions (approve, reject, or request info).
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
            description="Submitted proposals awaiting or past underwriting review appear here."
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Proposal #</th>
                  <th>Customer</th>
                  <th>Coverage</th>
                  <th>Est. Premium</th>
                  <th>Created</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((p) => {
                  const reviewable =
                    canReview && (p.status === "PENDING" || p.status === "INFO_REQUESTED");
                  return (
                    <tr key={p.id}>
                      <td>
                        <div className="cell-primary mono">{p.proposalNumber}</div>
                        <div className="cell-sub">{p.policyType} • {p.billingCycle}</div>
                      </td>
                      <td>
                        <div className="cell-primary">{p.customer?.user?.name}</div>
                        <div className="cell-sub">{p.plan?.name || "Custom plan"}</div>
                      </td>
                      <td>{formatCurrency(p.requestedCoverage)}</td>
                      <td>{formatCurrency(p.estimatedPremium)}</td>
                      <td>{formatDate(p.createdAt)}</td>
                      <td>
                        <StatusBadge status={p.status} />
                        {p.reviewNotes && <div className="cell-sub" style={{ maxWidth: 200 }}>{p.reviewNotes}</div>}
                      </td>
                      <td>
                        {reviewable ? (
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
                        ) : (
                          <span className="cell-sub">{p.reviewedBy?.name || "—"}</span>
                        )}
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
            <div className="form-field full">
              <label>Notes / Declarations (optional)</label>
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
            Applicant: <strong>{reviewTarget.customer?.user?.name}</strong> • Coverage:{" "}
            <strong>{formatCurrency(reviewTarget.requestedCoverage)}</strong>. Self-approval is blocked on the server.
          </p>
          <form id="proposal-review-form" onSubmit={handleReview} className="form-grid">
            <div className="form-field full">
              <label>Underwriting Decision</label>
              <select
                value={reviewForm.status}
                onChange={(e) => setReviewForm((p) => ({ ...p, status: e.target.value }))}
              >
                <option value="APPROVED">Approve</option>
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
