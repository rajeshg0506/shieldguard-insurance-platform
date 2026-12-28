import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { formatCurrency, formatDate } from "../utils/format";
import { AlertIcon, DownloadIcon, PlusIcon, SearchIcon } from "../components/Icons";
import { EmptyState, LoadingState, Modal, Pagination, StatusBadge } from "../components/UI";

export default function ClaimsPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const isClaimsOfficer = user?.role === "CLAIMS_OFFICER";

  const [data, setData] = useState({ items: [], pagination: null });
  const [policies, setPolicies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState({ search: "", status: "" });
  const [page, setPage] = useState(1);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    policyId: "",
    claimAmount: "",
    incidentDate: new Date().toISOString().slice(0, 10),
    reason: "",
  });

  const [reviewTarget, setReviewTarget] = useState(null);
  const [reviewForm, setReviewForm] = useState({
    status: "APPROVED",
    approvedAmount: "",
    reviewNotes: "",
  });
  const [saving, setSaving] = useState(false);

  const [reloadKey, setReloadKey] = useState(0);
  const loadClaims = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api.get("/claims", {
        page,
        limit: 15,
        search: filters.search,
        status: filters.status,
      }),
      api.get("/policies", { status: "ACTIVE", limit: 100 }),
    ])
      .then(([res, pRes]) => {
        if (cancelled) return;
        setData(res.data);
        setPolicies(pRes.data?.items || []);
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
  }, [filters, page, reloadKey, showToast]);

  const handleCreate = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post("/claims", {
        policyId: Number(createForm.policyId),
        claimAmount: Number(createForm.claimAmount),
        incidentDate: createForm.incidentDate,
        reason: createForm.reason,
      });
      showToast("Claim submitted for review");
      setCreateOpen(false);
      setCreateForm({
        policyId: "",
        claimAmount: "",
        incidentDate: new Date().toISOString().slice(0, 10),
        reason: "",
      });
      loadClaims();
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
      await api.patch(`/claims/${reviewTarget.id}/review`, {
        status: reviewForm.status,
        approvedAmount:
          reviewForm.status === "APPROVED" && reviewForm.approvedAmount !== ""
            ? Number(reviewForm.approvedAmount)
            : undefined,
        reviewNotes: reviewForm.reviewNotes || undefined,
      });
      showToast(`Claim updated to ${reviewForm.status}`);
      setReviewTarget(null);
      loadClaims();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleDownloadPdf = async (claim) => {
    try {
      await api.downloadFile(`/claims/${claim.id}/summary`, `claim-${claim.claimNumber}.pdf`);
      showToast("Claim summary PDF downloaded");
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handleExport = async () => {
    try {
      await api.downloadFile("/claims/export", "claims-export.csv", {
        search: filters.search,
        status: filters.status,
      });
      showToast("CSV export downloaded");
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>Claims</h2>
          <p className="page-subtitle">Submit claims against active policies and track adjudication decisions.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary" onClick={handleExport}>
            <DownloadIcon /> Export CSV
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>
            <PlusIcon /> Submit Claim
          </button>
        </div>
      </div>

      <div className="card">
        <div className="toolbar">
          <div className="search-box">
            <SearchIcon />
            <input
              placeholder="Search claim #, policy #, reason..."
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
            <option value="UNDER_REVIEW">Under Review</option>
            <option value="APPROVED">Approved</option>
            <option value="REJECTED">Rejected</option>
          </select>
        </div>

        {loading ? (
          <LoadingState label="Loading claims..." />
        ) : data.items.length === 0 ? (
          <EmptyState
            icon={<AlertIcon size={32} />}
            title="No claims found"
            description="No claims match your current filter."
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Claim #</th>
                  <th>Policy / Customer</th>
                  <th>Requested</th>
                  <th>Approved</th>
                  <th>Submitted</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((c) => {
                  const canReview =
                    isClaimsOfficer &&
                    (c.status === "PENDING" ||
                      c.status === "UNDER_REVIEW" ||
                      c.status === "SECOND_APPROVAL_REQUIRED");
                  return (
                    <tr key={c.id}>
                      <td>
                        <div className="cell-primary mono">{c.claimNumber}</div>
                        <div className="cell-sub" style={{ maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {c.reason}
                        </div>
                      </td>
                      <td>
                        <div className="cell-primary">{c.policy?.customer?.user?.name}</div>
                        <div className="cell-sub mono">{c.policy?.policyNumber}</div>
                      </td>
                      <td>{formatCurrency(c.claimAmount)}</td>
                      <td>{c.approvedAmount != null ? formatCurrency(c.approvedAmount) : "—"}</td>
                      <td>{formatDate(c.submissionDate)}</td>
                      <td><StatusBadge status={c.status} /></td>
                      <td>
                        <div className="row-actions">
                          {canReview && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => {
                                setReviewTarget(c);
                                setReviewForm({
                                  status: "APPROVED",
                                  approvedAmount: c.claimAmount,
                                  reviewNotes: c.reviewNotes || "",
                                });
                              }}
                            >
                              Review
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => handleDownloadPdf(c)}
                          >
                            PDF
                          </button>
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
          title="Submit Insurance Claim"
          onClose={() => setCreateOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setCreateOpen(false)}>
                Cancel
              </button>
              <button type="submit" form="create-claim-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Submitting..." : "Submit Claim"}
              </button>
            </>
          }
        >
          <form id="create-claim-form" onSubmit={handleCreate} className="form-grid">
            <div className="form-field full">
              <label>Active Policy</label>
              <select
                required
                value={createForm.policyId}
                onChange={(e) => setCreateForm((p) => ({ ...p, policyId: e.target.value }))}
              >
                <option value="">Select active policy...</option>
                {policies.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.policyNumber} — {p.policyType} (limit {formatCurrency(p.coverageAmount)})
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label>Claim Amount ($)</label>
              <input
                type="number"
                required
                min="1"
                step="0.01"
                value={createForm.claimAmount}
                onChange={(e) => setCreateForm((p) => ({ ...p, claimAmount: e.target.value }))}
              />
            </div>
            <div className="form-field">
              <label>Incident Date</label>
              <input
                type="date"
                required
                max={new Date().toISOString().slice(0, 10)}
                value={createForm.incidentDate}
                onChange={(e) => setCreateForm((p) => ({ ...p, incidentDate: e.target.value }))}
              />
            </div>
            <div className="form-field full">
              <label>Reason / Incident Details</label>
              <textarea
                required
                minLength={10}
                value={createForm.reason}
                onChange={(e) => setCreateForm((p) => ({ ...p, reason: e.target.value }))}
                placeholder="Describe what happened, location, and supporting cost breakdown..."
              />
            </div>
          </form>
        </Modal>
      )}

      {reviewTarget && (
        <Modal
          title={`Review Claim ${reviewTarget.claimNumber}`}
          onClose={() => setReviewTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setReviewTarget(null)}>
                Cancel
              </button>
              <button
                type="submit"
                form="review-claim-form"
                className={`btn ${reviewForm.status === "REJECTED" ? "btn-danger" : "btn-primary"}`}
                disabled={saving}
              >
                {saving ? "Saving..." : "Submit Decision"}
              </button>
            </>
          }
        >
          <div style={{ fontSize: 13.5, marginBottom: 14, color: "var(--text-secondary)" }}>
            Requested: <strong>{formatCurrency(reviewTarget.claimAmount)}</strong> • Reason:{" "}
            {reviewTarget.reason}
          </div>
          <form id="review-claim-form" onSubmit={handleReview} className="form-grid">
            <div className="form-field">
              <label>Decision</label>
              <select
                value={reviewForm.status}
                onChange={(e) => setReviewForm((p) => ({ ...p, status: e.target.value }))}
              >
                {reviewTarget.status === "PENDING" && <option value="UNDER_REVIEW">Move to Under Review</option>}
                <option value="APPROVED">Approve Claim</option>
                <option value="REJECTED">Reject Claim</option>
              </select>
            </div>
            {reviewForm.status === "APPROVED" && (
              <div className="form-field">
                <label>Approved Amount ($)</label>
                <input
                  type="number"
                  min="0.01"
                  max={reviewTarget.claimAmount}
                  step="0.01"
                  required
                  value={reviewForm.approvedAmount}
                  onChange={(e) => setReviewForm((p) => ({ ...p, approvedAmount: e.target.value }))}
                />
              </div>
            )}
            <div className="form-field full">
              <label>Reviewer Notes {reviewForm.status === "REJECTED" ? "(required)" : "(optional)"}</label>
              <textarea
                required={reviewForm.status === "REJECTED"}
                minLength={reviewForm.status === "REJECTED" ? 5 : 0}
                value={reviewForm.reviewNotes}
                onChange={(e) => setReviewForm((p) => ({ ...p, reviewNotes: e.target.value }))}
                placeholder="Add underwriting or adjudication notes..."
              />
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
