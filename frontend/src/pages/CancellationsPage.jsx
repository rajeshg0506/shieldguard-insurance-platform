import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { formatCurrency, formatDate } from "../utils/format";
import { AlertIcon } from "../components/Icons";
import { EmptyState, LoadingState, Modal, StatusBadge } from "../components/UI";

export default function CancellationsPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const canReview = user?.role === "UNDERWRITER";
  const canPayout = user?.role === "FINANCE";

  const [data, setData] = useState({ items: [], pagination: null });
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  const [reviewTarget, setReviewTarget] = useState(null);
  const [reviewForm, setReviewForm] = useState({ status: "APPROVED_PENDING_PAYOUT", reviewNotes: "" });

  const [payoutTarget, setPayoutTarget] = useState(null);
  const [payoutForm, setPayoutForm] = useState({ payoutRef: "", notes: "" });
  const [saving, setSaving] = useState(false);

  const reload = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .get("/cancellations", { limit: 50, status: statusFilter })
      .then((res) => {
        if (!cancelled) setData(res.data || { items: [] });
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
  }, [reloadKey, showToast, statusFilter]);

  const handleReview = async (e) => {
    e.preventDefault();
    if (!reviewTarget) return;
    setSaving(true);
    try {
      await api.patch(`/cancellations/${reviewTarget.id}/review`, {
        status: reviewForm.status,
        reviewNotes: reviewForm.reviewNotes.trim() || null,
      });
      showToast(`Cancellation updated to ${reviewForm.status}`);
      setReviewTarget(null);
      reload();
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
      await api.post(`/cancellations/${payoutTarget.id}/payout`, {
        payoutRef: payoutForm.payoutRef.trim(),
        notes: payoutForm.notes.trim() || undefined,
      });
      showToast("Free-look refund disbursed");
      setPayoutTarget(null);
      setPayoutForm({ payoutRef: "", notes: "" });
      reload();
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
          <h2>Free-Look Cancellations & Refunds</h2>
          <p className="page-subtitle">
            Health & Life policies within the configured free-look window: Underwriter reviews, Finance disburses refund.
          </p>
        </div>
      </div>

      <div className="card">
        <div className="toolbar">
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All Statuses</option>
            <option value="PENDING_REVIEW">Pending Review</option>
            <option value="APPROVED_PENDING_PAYOUT">Approved (Pending Payout)</option>
            <option value="REFUND_PAID">Refund Paid</option>
            <option value="REJECTED">Rejected</option>
          </select>
        </div>

        {loading ? (
          <LoadingState label="Loading cancellation requests..." />
        ) : data.items.length === 0 ? (
          <EmptyState
            icon={<AlertIcon size={32} />}
            title="No free-look cancellation requests"
            description="Eligible Health/Life policyholders can request free-look cancellation from the Policies page."
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Request #</th>
                  <th>Policy / Customer</th>
                  <th>Paid / Refund</th>
                  <th>Eligible Until</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <div className="cell-primary mono">{c.requestNumber}</div>
                      <div className="cell-sub">{c.cancellationType}</div>
                    </td>
                    <td>
                      <div className="cell-primary">{c.policy?.customer?.user?.name}</div>
                      <div className="cell-sub mono">{c.policy?.policyNumber} ({c.policy?.policyType})</div>
                    </td>
                    <td>
                      <div>Refund: <strong>{formatCurrency(c.refundAmount)}</strong></div>
                      <div className="cell-sub">Paid: {formatCurrency(c.policyPremiumPaid)}</div>
                    </td>
                    <td>
                      <div>{formatDate(c.eligibleUntil)}</div>
                      <div className="cell-sub">
                        From {c.anchorBasis === "START_DATE" ? "start" : "issue"}{c.anchorDate ? ` (${formatDate(c.anchorDate)})` : ""}
                      </div>
                    </td>
                    <td>
                      <StatusBadge status={c.status} />
                      {c.payoutRef && <div className="cell-sub mono">{c.payoutRef}</div>}
                    </td>
                    <td>
                      <div className="row-actions">
                        {canReview && c.status === "PENDING_REVIEW" && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => {
                              setReviewTarget(c);
                              setReviewForm({ status: "APPROVED_PENDING_PAYOUT", reviewNotes: "" });
                            }}
                          >
                            Review
                          </button>
                        )}
                        {canPayout && c.status === "APPROVED_PENDING_PAYOUT" && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => {
                              setPayoutTarget(c);
                              setPayoutForm({ payoutRef: "", notes: "" });
                            }}
                          >
                            Pay Refund
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {reviewTarget && (
        <Modal
          title={`Review Free-Look Request ${reviewTarget.requestNumber}`}
          onClose={() => setReviewTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setReviewTarget(null)}>Cancel</button>
              <button type="submit" form="cancel-review-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Saving..." : "Submit Decision"}
              </button>
            </>
          }
        >
          <p className="form-hint" style={{ marginBottom: 12 }}>
            Calculated refund from verified PAID receipts: <strong>{formatCurrency(reviewTarget.refundAmount)}</strong>.
          </p>
          <form id="cancel-review-form" onSubmit={handleReview} className="form-grid">
            <div className="form-field full">
              <label>Decision</label>
              <select value={reviewForm.status} onChange={(e) => setReviewForm((p) => ({ ...p, status: e.target.value }))}>
                <option value="APPROVED_PENDING_PAYOUT">Approve & Cancel Policy (Queue Refund)</option>
                <option value="REJECTED">Reject Request</option>
              </select>
            </div>
            <div className="form-field full">
              <label>Notes {reviewForm.status === "REJECTED" ? "(required)" : "(optional)"}</label>
              <textarea
                required={reviewForm.status === "REJECTED"}
                minLength={reviewForm.status === "REJECTED" ? 5 : 0}
                value={reviewForm.reviewNotes}
                onChange={(e) => setReviewForm((p) => ({ ...p, reviewNotes: e.target.value }))}
              />
            </div>
          </form>
        </Modal>
      )}

      {payoutTarget && (
        <Modal
          title={`Disburse Free-Look Refund — ${payoutTarget.requestNumber}`}
          onClose={() => setPayoutTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setPayoutTarget(null)}>Cancel</button>
              <button type="submit" form="cancel-payout-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Saving..." : "Confirm Refund Payout"}
              </button>
            </>
          }
        >
          <p style={{ fontSize: 13.5, marginBottom: 12 }}>
            Refund amount: <strong>{formatCurrency(payoutTarget.refundAmount)}</strong>
          </p>
          <form id="cancel-payout-form" onSubmit={handlePayout} className="form-grid">
            <div className="form-field full">
              <label>Refund UTR / Reference</label>
              <input required minLength={4} className="mono" value={payoutForm.payoutRef} onChange={(e) => setPayoutForm((p) => ({ ...p, payoutRef: e.target.value }))} />
            </div>
            <div className="form-field full">
              <label>Notes (optional)</label>
              <textarea value={payoutForm.notes} onChange={(e) => setPayoutForm((p) => ({ ...p, notes: e.target.value }))} />
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
