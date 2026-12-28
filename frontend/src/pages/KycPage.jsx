import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { formatDateTime } from "../utils/format";
import { ShieldIcon } from "../components/Icons";
import { EmptyState, LoadingState, Modal, StatusBadge } from "../components/UI";

export default function KycPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const canSubmit = user?.role === "CUSTOMER" || user?.role === "AGENT";
  const canVerify = user?.role === "UNDERWRITER";

  const [data, setData] = useState({ items: [], pagination: null });
  const [customers, setCustomers] = useState([]);
  const [documents, setDocuments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  const [submitOpen, setSubmitOpen] = useState(false);
  const [form, setForm] = useState({
    customerId: "",
    documentType: "PAN",
    documentNumber: "",
    documentId: "",
  });

  const [reviewTarget, setReviewTarget] = useState(null);
  const [reviewForm, setReviewForm] = useState({ status: "VERIFIED", rejectionReason: "" });
  const [saving, setSaving] = useState(false);

  const reload = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const reqs = [api.get("/kyc", { limit: 50, status: statusFilter })];
    if (user?.role === "AGENT") reqs.push(api.get("/customers", { limit: 100 }));
    if (canSubmit) reqs.push(api.get("/documents", { limit: 100 }));

    Promise.all(reqs)
      .then(([kRes, cRes, dRes]) => {
        if (cancelled) return;
        setData(kRes.data || { items: [] });
        if (user?.role === "AGENT") {
          setCustomers(cRes?.data?.items || []);
          setDocuments(dRes?.data?.items || []);
        } else if (canSubmit) {
          setDocuments(cRes?.data?.items || []);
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
  }, [canSubmit, reloadKey, showToast, statusFilter, user?.role]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        documentType: form.documentType,
        documentNumber: form.documentNumber.trim(),
      };
      if (user?.role === "AGENT" && form.customerId) payload.customerId = Number(form.customerId);
      if (form.documentId) payload.documentId = Number(form.documentId);
      await api.post("/kyc", payload);
      showToast("KYC submitted (number masked immediately on the server)");
      setSubmitOpen(false);
      setForm({ customerId: "", documentType: "PAN", documentNumber: "", documentId: "" });
      reload();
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
      await api.patch(`/kyc/${reviewTarget.id}/review`, {
        status: reviewForm.status,
        rejectionReason: reviewForm.status === "REJECTED" ? reviewForm.rejectionReason.trim() : null,
      });
      showToast(`KYC ${reviewForm.status.toLowerCase()}`);
      setReviewTarget(null);
      reload();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const filteredDocs =
    user?.role === "AGENT" && form.customerId
      ? documents.filter((d) => String(d.customerId) === String(form.customerId))
      : documents;

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>KYC Verification</h2>
          <p className="page-subtitle">
            Customer identity verification is required before underwriting can approve proposals or issue policies.
          </p>
        </div>
        {canSubmit && (
          <div className="page-actions">
            <button type="button" className="btn btn-primary" onClick={() => setSubmitOpen(true)}>
              Submit KYC
            </button>
          </div>
        )}
      </div>

      <div className="alert-banner">
        <span>
          Identity numbers are masked immediately on submission (never returned in plaintext).
          Verification uses maker-checker control: submitters cannot verify their own KYC.
        </span>
      </div>

      <div className="card">
        <div className="toolbar">
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All Statuses</option>
            <option value="SUBMITTED">Submitted</option>
            <option value="VERIFIED">Verified</option>
            <option value="REJECTED">Rejected</option>
          </select>
        </div>

        {loading ? (
          <LoadingState label="Loading KYC records..." />
        ) : data.items.length === 0 ? (
          <EmptyState
            icon={<ShieldIcon size={32} />}
            title="No KYC submissions found"
            description="Customers or assigned agents can submit KYC details here."
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Document Type</th>
                  <th>Masked ID</th>
                  <th>Submitted</th>
                  <th>Verified</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((k) => {
                  const reviewable = canVerify && k.status === "SUBMITTED";
                  return (
                    <tr key={k.id}>
                      <td>
                        <div className="cell-primary">{k.customer?.user?.name}</div>
                        <div className="cell-sub">{k.customer?.user?.email}</div>
                      </td>
                      <td>{k.documentType}</td>
                      <td className="mono">{k.documentNumberMasked}</td>
                      <td style={{ fontSize: 12 }}>
                        {k.submittedBy?.name || "—"}
                        <div className="cell-sub">{k.submittedAt ? formatDateTime(k.submittedAt) : ""}</div>
                      </td>
                      <td style={{ fontSize: 12 }}>
                        {k.verifiedBy?.name || "—"}
                        <div className="cell-sub">{k.verifiedAt ? formatDateTime(k.verifiedAt) : ""}</div>
                      </td>
                      <td>
                        <StatusBadge status={k.status} />
                        {k.rejectionReason && <div className="cell-sub">{k.rejectionReason}</div>}
                      </td>
                      <td>
                        {reviewable ? (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => {
                              setReviewTarget(k);
                              setReviewForm({ status: "VERIFIED", rejectionReason: "" });
                            }}
                          >
                            Review
                          </button>
                        ) : (
                          <span className="cell-sub">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {submitOpen && (
        <Modal
          title="Submit KYC Details"
          onClose={() => setSubmitOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setSubmitOpen(false)}>
                Cancel
              </button>
              <button type="submit" form="kyc-submit-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Submitting..." : "Submit KYC"}
              </button>
            </>
          }
        >
          <form id="kyc-submit-form" onSubmit={handleSubmit} className="form-grid">
            {user?.role === "AGENT" && (
              <div className="form-field full">
                <label>Assigned Customer</label>
                <select
                  required
                  value={form.customerId}
                  onChange={(e) => setForm((p) => ({ ...p, customerId: e.target.value, documentId: "" }))}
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
              <label>Document Type</label>
              <select
                value={form.documentType}
                onChange={(e) => setForm((p) => ({ ...p, documentType: e.target.value }))}
              >
                <option value="PAN">PAN Card</option>
                <option value="AADHAAR">Aadhaar (demo only)</option>
                <option value="PASSPORT">Passport</option>
                <option value="VOTER_ID">Voter ID</option>
              </select>
            </div>
            <div className="form-field">
              <label>Document Number (use dummy data)</label>
              <input
                required
                minLength={6}
                maxLength={24}
                value={form.documentNumber}
                onChange={(e) => setForm((p) => ({ ...p, documentNumber: e.target.value }))}
                placeholder="ABCDE1234F"
              />
            </div>
            <div className="form-field full">
              <label>Supporting Uploaded Document (optional)</label>
              <select
                value={form.documentId}
                onChange={(e) => setForm((p) => ({ ...p, documentId: e.target.value }))}
              >
                <option value="">None attached</option>
                {filteredDocs.map((d) => (
                  <option key={d.id} value={d.id}>
                    #{d.id} — {d.fileName} ({d.category})
                  </option>
                ))}
              </select>
            </div>
          </form>
        </Modal>
      )}

      {reviewTarget && (
        <Modal
          title={`Review KYC — ${reviewTarget.customer?.user?.name}`}
          onClose={() => setReviewTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setReviewTarget(null)}>
                Cancel
              </button>
              <button
                type="submit"
                form="kyc-review-form"
                className={`btn ${reviewForm.status === "REJECTED" ? "btn-danger" : "btn-primary"}`}
                disabled={saving}
              >
                {saving ? "Saving..." : "Submit Decision"}
              </button>
            </>
          }
        >
          <p className="form-hint" style={{ marginBottom: 12 }}>
            {reviewTarget.documentType}: <strong className="mono">{reviewTarget.documentNumberMasked}</strong>
          </p>
          <form id="kyc-review-form" onSubmit={handleReview} className="form-grid">
            <div className="form-field full">
              <label>Decision</label>
              <select
                value={reviewForm.status}
                onChange={(e) => setReviewForm((p) => ({ ...p, status: e.target.value }))}
              >
                <option value="VERIFIED">Verify KYC</option>
                <option value="REJECTED">Reject KYC</option>
              </select>
            </div>
            {reviewForm.status === "REJECTED" && (
              <div className="form-field full">
                <label>Rejection Reason (required)</label>
                <textarea
                  required
                  minLength={5}
                  value={reviewForm.rejectionReason}
                  onChange={(e) => setReviewForm((p) => ({ ...p, rejectionReason: e.target.value }))}
                />
              </div>
            )}
          </form>
        </Modal>
      )}
    </div>
  );
}
