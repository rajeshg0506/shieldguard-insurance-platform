import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { formatCurrency, formatDateTime } from "../utils/format";
import { EmptyState, LoadingState, Modal, Pagination, StatusBadge } from "../components/UI";

const ENDORSEMENT_TYPES = [
  { value: "ADDRESS_CHANGE", label: "Address Change (non-financial)" },
  { value: "PHONE_CHANGE", label: "Phone Number Change (non-financial)" },
  { value: "EMERGENCY_CONTACT_CHANGE", label: "Emergency Contact Change" },
  { value: "COVERAGE_CHANGE", label: "Sum Insured Change (server repriced)" },
  { value: "CORRECTION", label: "Policy Note Correction" },
];

export default function EndorsementsPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const canCreate = ["CUSTOMER", "AGENT"].includes(user?.role);
  const canReview = user?.role === "UNDERWRITER";

  const [data, setData] = useState({ items: [], pagination: null });
  const [policies, setPolicies] = useState([]);
  const [statusFilter, setStatusFilter] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({
    policyId: "",
    endorsementType: "ADDRESS_CHANGE",
    value: "",
    reason: "",
  });

  const [reviewTarget, setReviewTarget] = useState(null);
  const [reviewForm, setReviewForm] = useState({ status: "APPROVED", reviewNotes: "" });
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .get("/endorsements", { page, limit: 20, status: statusFilter || undefined })
      .then((res) => {
        if (!cancelled) setData(res.data || { items: [], pagination: null });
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
  }, [page, statusFilter, reloadKey, showToast]);

  useEffect(() => {
    if (!canCreate) return;
    api
      .get("/policies", { status: "ACTIVE", limit: 50 })
      .then((res) => setPolicies(res.data?.items || []))
      .catch(() => {});
  }, [canCreate]);

  const handleCreate = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const requestedChanges = {};
      if (form.endorsementType === "ADDRESS_CHANGE") requestedChanges.address = form.value.trim();
      else if (form.endorsementType === "PHONE_CHANGE") requestedChanges.phone = form.value.trim();
      else if (form.endorsementType === "EMERGENCY_CONTACT_CHANGE") requestedChanges.emergencyContact = form.value.trim();
      else if (form.endorsementType === "COVERAGE_CHANGE") requestedChanges.coverageAmount = Number(form.value);
      else if (form.endorsementType === "CORRECTION") requestedChanges.notes = form.value.trim();

      await api.post("/endorsements", {
        policyId: Number(form.policyId),
        endorsementType: form.endorsementType,
        requestedChanges,
        reason: form.reason.trim(),
      });
      showToast("Endorsement request submitted for Underwriter review");
      setCreateOpen(false);
      setForm({ policyId: "", endorsementType: "ADDRESS_CHANGE", value: "", reason: "" });
      refresh();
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
      await api.patch(`/endorsements/${reviewTarget.id}/review`, {
        status: reviewForm.status,
        reviewNotes: reviewForm.reviewNotes.trim() || undefined,
      });
      showToast(
        reviewForm.status === "APPROVED"
          ? "Endorsement approved & applied"
          : "Endorsement rejected"
      );
      setReviewTarget(null);
      refresh();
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
          <h2>Policy Endorsements</h2>
          <p className="page-subtitle">
            Non-financial and repriced mid-term changes with Underwriter maker-checker approval.
          </p>
        </div>
        {canCreate && (
          <div className="page-actions">
            <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>
              + Request Endorsement
            </button>
          </div>
        )}
      </div>

      <div className="card">
        <div className="toolbar">
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All Statuses</option>
            <option value="PENDING">Pending</option>
            <option value="APPROVED">Approved</option>
            <option value="REJECTED">Rejected</option>
          </select>
        </div>

        {loading ? (
          <LoadingState label="Loading endorsements..." />
        ) : data.items.length === 0 ? (
          <EmptyState
            title="No endorsement requests"
            description="Mid-term changes submitted against ACTIVE policies will appear here."
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Request #</th>
                  <th>Policy / Customer</th>
                  <th>Type</th>
                  <th>Delta (Server)</th>
                  <th>Maker / Checker</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <div className="cell-primary mono">{row.requestNumber}</div>
                      <div className="cell-sub">{formatDateTime(row.createdAt)}</div>
                    </td>
                    <td>
                      <div className="cell-primary mono">{row.policy?.policyNumber}</div>
                      <div className="cell-sub">{row.policy?.customer?.user?.name}</div>
                    </td>
                    <td>
                      <div className="cell-primary">{row.endorsementType.replace(/_/g, " ")}</div>
                      <div className="cell-sub">{row.reason}</div>
                    </td>
                    <td>
                      {row.isFinancial ? (
                        <div>
                          <strong>{formatCurrency(row.totalDelta)}</strong>
                          <div className="cell-sub">
                            Net {formatCurrency(row.premiumDelta)} • GST {formatCurrency(row.gstDelta)}
                          </div>
                          {row.creditDue > 0 && (
                            <div className="cell-sub" style={{ color: "var(--warn)" }}>
                              Credit due: {formatCurrency(row.creditDue)} (Finance review)
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="cell-sub">Non-financial</span>
                      )}
                    </td>
                    <td style={{ fontSize: 12 }}>
                      <div>Req: {row.createdBy?.name}</div>
                      {row.reviewedBy && <div className="cell-sub">Rev: {row.reviewedBy.name}</div>}
                    </td>
                    <td><StatusBadge status={row.status} /></td>
                    <td>
                      {canReview && row.status === "PENDING" && row.createdById !== user.id ? (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => {
                            setReviewTarget(row);
                            setReviewForm({ status: "APPROVED", reviewNotes: "" });
                          }}
                        >
                          Review
                        </button>
                      ) : (
                        <span className="cell-sub">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination pagination={data.pagination} onPageChange={setPage} />
      </div>

      {createOpen && (
        <Modal
          title="Request Policy Endorsement"
          onClose={() => setCreateOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setCreateOpen(false)}>Cancel</button>
              <button type="submit" form="endorsement-create-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Submitting..." : "Submit Request"}
              </button>
            </>
          }
        >
          <form id="endorsement-create-form" onSubmit={handleCreate} className="form-grid">
            <div className="form-field full">
              <label>Active Policy</label>
              <select required value={form.policyId} onChange={(e) => setForm((p) => ({ ...p, policyId: e.target.value }))}>
                <option value="">Select active policy...</option>
                {policies.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.policyNumber} — {p.policyType} ({formatCurrency(p.coverageAmount)})
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field full">
              <label>Endorsement Type</label>
              <select value={form.endorsementType} onChange={(e) => setForm((p) => ({ ...p, endorsementType: e.target.value, value: "" }))}>
                {ENDORSEMENT_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </select>
            </div>
            <div className="form-field full">
              <label>
                {form.endorsementType === "COVERAGE_CHANGE" ? "New Coverage Amount (INR)" : "Requested New Value"}
              </label>
              <input
                required
                type={form.endorsementType === "COVERAGE_CHANGE" ? "number" : "text"}
                min={form.endorsementType === "COVERAGE_CHANGE" ? "1" : undefined}
                value={form.value}
                onChange={(e) => setForm((p) => ({ ...p, value: e.target.value }))}
              />
            </div>
            <div className="form-field full">
              <label>Reason (min 5 chars)</label>
              <textarea required minLength={5} value={form.reason} onChange={(e) => setForm((p) => ({ ...p, reason: e.target.value }))} />
            </div>
          </form>
        </Modal>
      )}

      {reviewTarget && (
        <Modal
          title={`Review Endorsement ${reviewTarget.requestNumber}`}
          onClose={() => setReviewTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setReviewTarget(null)}>Cancel</button>
              <button type="submit" form="endorsement-review-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Saving..." : "Submit Decision"}
              </button>
            </>
          }
        >
          <div style={{ padding: 10, borderRadius: 8, background: "var(--bg-subtle)", marginBottom: 12, fontSize: 13 }}>
            <div><strong>Type:</strong> {reviewTarget.endorsementType}</div>
            <div><strong>Requested:</strong> <span className="mono">{JSON.stringify(reviewTarget.requestedChanges)}</span></div>
            {reviewTarget.isFinancial && (
              <div><strong>Server Total Delta (incl. GST):</strong> {formatCurrency(reviewTarget.totalDelta)}</div>
            )}
          </div>
          <form id="endorsement-review-form" onSubmit={handleReview} className="form-grid">
            <div className="form-field full">
              <label>Decision</label>
              <select value={reviewForm.status} onChange={(e) => setReviewForm((p) => ({ ...p, status: e.target.value }))}>
                <option value="APPROVED">Approve & Apply</option>
                <option value="REJECTED">Reject (reason required)</option>
              </select>
            </div>
            <div className="form-field full">
              <label>Review Notes {reviewForm.status === "REJECTED" ? "(required, min 5 chars)" : "(optional)"}</label>
              <textarea
                required={reviewForm.status === "REJECTED"}
                minLength={reviewForm.status === "REJECTED" ? 5 : undefined}
                value={reviewForm.reviewNotes}
                onChange={(e) => setReviewForm((p) => ({ ...p, reviewNotes: e.target.value }))}
              />
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
