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
  const canCreate = user?.role === "CUSTOMER" || user?.role === "AGENT";
  const isClaimsOfficer = user?.role === "CLAIMS_OFFICER";
  const isFinance = user?.role === "FINANCE";
  const canClose = isClaimsOfficer || isFinance;
  const canExport = ["ADMIN", "AGENT", "CLAIMS_OFFICER"].includes(user?.role);

  const [data, setData] = useState({ items: [], pagination: null });
  const [policies, setPolicies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState({ search: "", status: "" });
  const [page, setPage] = useState(1);

  const [historyTarget, setHistoryTarget] = useState(null);
  const [docReqTarget, setDocReqTarget] = useState(null);
  const [docReqForm, setDocReqForm] = useState({ title: "", description: "" });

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

  const [payoutTarget, setPayoutTarget] = useState(null);
  const [payoutForm, setPayoutForm] = useState({ payoutRef: "", notes: "" });
  const [saving, setSaving] = useState(false);

  const [reloadKey, setReloadKey] = useState(0);
  const loadClaims = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const reqs = [
      api.get("/claims", {
        page,
        limit: 15,
        search: filters.search,
        status: filters.status,
      }),
    ];
    if (canCreate) {
      reqs.push(api.get("/policies", { status: "ACTIVE", limit: 100 }));
    }
    Promise.all(reqs)
      .then(([res, pRes]) => {
        if (cancelled) return;
        setData(res.data);
        if (pRes) setPolicies(pRes.data?.items || []);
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
  }, [canCreate, filters, page, reloadKey, showToast]);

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
      const res = await api.patch(`/claims/${reviewTarget.id}/review`, {
        status: reviewForm.status,
        approvedAmount:
          reviewForm.status === "APPROVED" && reviewForm.approvedAmount !== ""
            ? Number(reviewForm.approvedAmount)
            : undefined,
        reviewNotes: reviewForm.reviewNotes || undefined,
      });
      if (res.data?.approvalRestarted) {
        showToast("Amount changed — two-person approval restarted for another officer", "info");
      } else {
        showToast(`Claim updated to ${res.data?.status || reviewForm.status}`);
      }
      setReviewTarget(null);
      loadClaims();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handlePayout = async (e) => {
    e.preventDefault();
    if (!payoutTarget) return;
    setSaving(true);
    try {
      await api.post(`/claims/${payoutTarget.id}/payout`, {
        payoutRef: payoutForm.payoutRef.trim(),
        notes: payoutForm.notes.trim() || undefined,
      });
      showToast("Claim payout recorded");
      setPayoutTarget(null);
      setPayoutForm({ payoutRef: "", notes: "" });
      loadClaims();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const openHistory = async (claim) => {
    try {
      const res = await api.get(`/claims/${claim.id}/history`);
      setHistoryTarget(res.data);
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handleRequestDocument = async (e) => {
    e.preventDefault();
    if (!docReqTarget) return;
    setSaving(true);
    try {
      await api.post(`/claims/${docReqTarget.id}/document-requests`, {
        title: docReqForm.title.trim(),
        description: docReqForm.description.trim() || undefined,
      });
      showToast("Document requested — claim moved to DOCUMENTS_PENDING");
      setDocReqTarget(null);
      setDocReqForm({ title: "", description: "" });
      loadClaims();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleCloseClaim = async (claim) => {
    setSaving(true);
    try {
      await api.post(`/claims/${claim.id}/close`, { note: "Closed after payout" });
      showToast("Claim closed");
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

  const isSecondApprovalStep = reviewTarget?.status === "SECOND_APPROVAL_REQUIRED";
  const amountChangedInSecondStep =
    isSecondApprovalStep &&
    reviewForm.status === "APPROVED" &&
    reviewTarget?.firstApprovedAmount != null &&
    Number(reviewForm.approvedAmount) !== Number(reviewTarget.firstApprovedAmount);

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>Claims</h2>
          <p className="page-subtitle">
            Submit claims, review dual-approval decisions (limit snapshotted at submission), and disburse Finance payouts.
          </p>
        </div>
        <div className="page-actions">
          {canExport && (
            <button type="button" className="btn btn-secondary" onClick={handleExport}>
              <DownloadIcon /> Export CSV
            </button>
          )}
          {canCreate && (
            <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>
              <PlusIcon /> Submit Claim
            </button>
          )}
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
            <option value="INTIMATED">Intimated</option>
            <option value="DOCUMENTS_PENDING">Documents Pending</option>
            <option value="ASSESSMENT">Assessment</option>
            <option value="PENDING">Pending (Legacy)</option>
            <option value="UNDER_REVIEW">Under Review (Legacy)</option>
            <option value="SECOND_APPROVAL_REQUIRED">Second Approval Required</option>
            <option value="APPROVED">Approved</option>
            <option value="PARTIALLY_APPROVED">Partially Approved</option>
            <option value="PAYOUT_PENDING">Payout Pending</option>
            <option value="PAID">Paid</option>
            <option value="CLOSED">Closed</option>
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
                  <th>Approval Trail</th>
                  <th>Status / Payout</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((c) => {
                  const canReview =
                    isClaimsOfficer &&
                    [
                      "INTIMATED",
                      "DOCUMENTS_PENDING",
                      "ASSESSMENT",
                      "PENDING",
                      "UNDER_REVIEW",
                      "SECOND_APPROVAL_REQUIRED",
                      "APPROVED",
                      "PARTIALLY_APPROVED",
                    ].includes(c.status);
                  const canPayout =
                    isFinance &&
                    ["APPROVED", "PARTIALLY_APPROVED", "PAYOUT_PENDING"].includes(c.status) &&
                    !c.paidAt;
                  const canCloseThis = canClose && c.status === "PAID";
                  return (
                    <tr key={c.id}>
                      <td>
                        <div className="cell-primary mono">{c.claimNumber}</div>
                        <div className="cell-sub">{formatDate(c.submissionDate)}</div>
                        {c.isPotentialDuplicate && (
                          <span className="badge badge-danger" style={{ marginTop: 4 }}>DUPLICATE FLAG</span>
                        )}
                      </td>
                      <td>
                        <div className="cell-primary">{c.policy?.customer?.user?.name}</div>
                        <div className="cell-sub mono">{c.policy?.policyNumber}</div>
                      </td>
                      <td>
                        <div>{formatCurrency(c.claimAmount)}</div>
                        {c.deductibleApplied > 0 && (
                          <div className="cell-sub">Deductible: -{formatCurrency(c.deductibleApplied)}</div>
                        )}
                        {c.netApprovedAmount != null && (
                          <div className="cell-sub">Net: <strong>{formatCurrency(c.netApprovedAmount)}</strong></div>
                        )}
                      </td>
                      <td style={{ fontSize: 12 }}>
                        {c.firstApprover ? (
                          <div>
                            1st: {c.firstApprover.name}{" "}
                            {c.firstApprovedAmount != null ? `(${formatCurrency(c.firstApprovedAmount)})` : ""}
                          </div>
                        ) : (
                          <div className="cell-sub">No approvals yet</div>
                        )}
                        {c.secondApprover && (
                          <div>
                            2nd: {c.secondApprover.name}{" "}
                            {c.secondApprovedAmount != null ? `(${formatCurrency(c.secondApprovedAmount)})` : ""}
                          </div>
                        )}
                      </td>
                      <td>
                        <StatusBadge status={c.status} />
                        {c.paidAt && (
                          <div className="cell-sub mono">Paid {formatDate(c.paidAt)} • {c.payoutRef}</div>
                        )}
                      </td>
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
                                  approvedAmount:
                                    c.status === "SECOND_APPROVAL_REQUIRED" && c.firstApprovedAmount != null
                                      ? c.firstApprovedAmount
                                      : c.claimAmount,
                                  reviewNotes: "",
                                });
                              }}
                            >
                              {c.status === "SECOND_APPROVAL_REQUIRED" ? "2nd Review" : "Review"}
                            </button>
                          )}
                          {canPayout && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => {
                                setPayoutTarget(c);
                                setPayoutForm({ payoutRef: "", notes: "" });
                              }}
                            >
                              Payout
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => openHistory(c)}
                          >
                            History
                          </button>
                          {isClaimsOfficer && !["PAID", "CLOSED", "REJECTED"].includes(c.status) && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => {
                                setDocReqTarget(c);
                                setDocReqForm({ title: "", description: "" });
                              }}
                            >
                              Req Doc
                            </button>
                          )}
                          {canCloseThis && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={saving}
                              onClick={() => handleCloseClaim(c)}
                            >
                              Close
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
              <label>Claim Amount (INR)</label>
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
          title={`${isSecondApprovalStep ? "Second Approval" : "Review"} — ${reviewTarget.claimNumber}`}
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
                {saving ? "Saving..." : amountChangedInSecondStep ? "Restart Approval with New Amount" : "Submit Decision"}
              </button>
            </>
          }
        >
          <div style={{ fontSize: 13.5, marginBottom: 14, color: "var(--text-secondary)" }}>
            Requested: <strong>{formatCurrency(reviewTarget.claimAmount)}</strong>
            {reviewTarget.approvalLimitSnapshot != null && (
              <> • Limit Snapshot: <strong>{formatCurrency(reviewTarget.approvalLimitSnapshot)}</strong></>
            )}
            <div style={{ marginTop: 4 }}>{reviewTarget.reason}</div>
          </div>

          {isSecondApprovalStep && (
            <div className="alert-banner" style={{ marginBottom: 14 }}>
              <span>
                First approved by <strong>{reviewTarget.firstApprover?.name || "another officer"}</strong> for{" "}
                <strong>{formatCurrency(reviewTarget.firstApprovedAmount ?? reviewTarget.approvedAmount)}</strong>.
                Confirm the exact same amount to finalize, or change the amount to restart dual approval.
              </span>
            </div>
          )}

          {amountChangedInSecondStep && (
            <div className="form-error">
              Changing the approved amount from {formatCurrency(reviewTarget.firstApprovedAmount)} to{" "}
              {formatCurrency(reviewForm.approvedAmount)} will restart approval with you as the first approver.
            </div>
          )}

          <form id="review-claim-form" onSubmit={handleReview} className="form-grid">
            <div className="form-field">
              <label>Decision</label>
              <select
                value={reviewForm.status}
                onChange={(e) => setReviewForm((p) => ({ ...p, status: e.target.value }))}
              >
                <option value="ASSESSMENT">Move to Assessment</option>
                <option value="DOCUMENTS_PENDING">Documents Pending</option>
                <option value="APPROVED">Approve Claim (deductible applied server-side)</option>
                <option value="PARTIALLY_APPROVED">Partially Approve (reason required)</option>
                <option value="PAYOUT_PENDING">Move to Payout Pending</option>
                <option value="REJECTED">Reject Claim (reason required)</option>
              </select>
            </div>
            {(reviewForm.status === "APPROVED" || reviewForm.status === "PARTIALLY_APPROVED") && (
              <div className="form-field">
                <label>Gross Approved Amount (INR)</label>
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
              <label>
                Reviewer Notes{" "}
                {reviewForm.status === "REJECTED" || reviewForm.status === "PARTIALLY_APPROVED"
                  ? "(required)"
                  : "(optional)"}
              </label>
              <textarea
                required={reviewForm.status === "REJECTED" || reviewForm.status === "PARTIALLY_APPROVED"}
                minLength={
                  reviewForm.status === "REJECTED" || reviewForm.status === "PARTIALLY_APPROVED" ? 5 : 0
                }
                value={reviewForm.reviewNotes}
                onChange={(e) => setReviewForm((p) => ({ ...p, reviewNotes: e.target.value }))}
                placeholder="Add underwriting or adjudication notes..."
              />
            </div>
          </form>
        </Modal>
      )}

      {historyTarget && (
        <Modal title={`Claim History — ${historyTarget.claimNumber}`} size="lg" onClose={() => setHistoryTarget(null)}>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Stage</th>
                  <th>Actor</th>
                  <th>Turnaround</th>
                  <th>Note</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {(historyTarget.history || []).map((h) => (
                  <tr key={h.id}>
                    <td><StatusBadge status={h.toStatus} /></td>
                    <td>{h.changedBy?.name || "System"}</td>
                    <td>{h.hoursInPreviousStage}h</td>
                    <td>{h.note || "—"}</td>
                    <td style={{ fontSize: 12 }}>{formatDate(h.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Modal>
      )}

      {docReqTarget && (
        <Modal
          title={`Request Document — ${docReqTarget.claimNumber}`}
          onClose={() => setDocReqTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setDocReqTarget(null)}>Cancel</button>
              <button type="submit" form="doc-req-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Sending..." : "Request Document"}
              </button>
            </>
          }
        >
          <form id="doc-req-form" onSubmit={handleRequestDocument} className="form-grid">
            <div className="form-field full">
              <label>Document Title</label>
              <input required minLength={3} value={docReqForm.title} onChange={(e) => setDocReqForm((p) => ({ ...p, title: e.target.value }))} placeholder="e.g. Hospital Discharge Summary" />
            </div>
            <div className="form-field full">
              <label>Description (optional)</label>
              <textarea value={docReqForm.description} onChange={(e) => setDocReqForm((p) => ({ ...p, description: e.target.value }))} />
            </div>
          </form>
        </Modal>
      )}

      {payoutTarget && (
        <Modal
          title={`Disburse Payout — ${payoutTarget.claimNumber}`}
          onClose={() => setPayoutTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setPayoutTarget(null)}>
                Cancel
              </button>
              <button type="submit" form="payout-claim-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Recording..." : "Confirm Payout"}
              </button>
            </>
          }
        >
          <p style={{ fontSize: 13.5, marginBottom: 14, color: "var(--text-secondary)" }}>
            Approved payout: <strong>{formatCurrency(payoutTarget.approvedAmount ?? payoutTarget.claimAmount)}</strong>{" "}
            to {payoutTarget.policy?.customer?.user?.name}.
          </p>
          <form id="payout-claim-form" onSubmit={handlePayout} className="form-grid">
            <div className="form-field full">
              <label>Bank / UTR Payout Reference</label>
              <input
                required
                minLength={4}
                className="mono"
                value={payoutForm.payoutRef}
                onChange={(e) => setPayoutForm((p) => ({ ...p, payoutRef: e.target.value }))}
                placeholder="UTR / NEFT / IMPS reference"
              />
            </div>
            <div className="form-field full">
              <label>Finance Notes (optional)</label>
              <textarea
                value={payoutForm.notes}
                onChange={(e) => setPayoutForm((p) => ({ ...p, notes: e.target.value }))}
                placeholder="Optional disbursement memo..."
              />
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
