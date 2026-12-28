import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { formatDateTime } from "../utils/format";
import { EmptyState, LoadingState, Modal, StatusBadge } from "../components/UI";

export default function PrivacyPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const isAdmin = user?.role === "ADMIN";

  const [tab, setTab] = useState("self");
  const [notice, setNotice] = useState(null);
  const [consents, setConsents] = useState({ policyVersion: "1.0", items: [] });
  const [myRequests, setMyRequests] = useState([]);
  const [adminRequests, setAdminRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  const [erasureReason, setErasureReason] = useState("");
  const [reviewTarget, setReviewTarget] = useState(null);
  const [reviewForm, setReviewForm] = useState({ status: "PARTIALLY_COMPLETED", reviewNotes: "" });
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const reqs = [
      api.get("/privacy/notice"),
      api.get("/privacy/consents"),
      api.get("/privacy/requests/me"),
    ];
    if (isAdmin) reqs.push(api.get("/privacy/requests", { limit: 30 }));

    Promise.all(reqs)
      .then((results) => {
        if (cancelled) return;
        setNotice(results[0].data || null);
        setConsents(results[1].data || { policyVersion: "1.0", items: [] });
        setMyRequests(results[2].data || []);
        if (isAdmin && results[3]) setAdminRequests(results[3].data?.items || []);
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
  }, [isAdmin, reloadKey, showToast]);

  const handleToggleConsent = async (purpose, nextGranted) => {
    setSaving(true);
    try {
      const res = await api.put("/privacy/consents", { purpose, granted: nextGranted });
      setConsents(res.data);
      showToast("Consent preference saved");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async () => {
    setSaving(true);
    try {
      const res = await api.post("/privacy/export", {});
      const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `shieldguard-data-export-${user.id}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast("Data export downloaded (masked KYC only)");
      refresh();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleErasureSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post("/privacy/erasure", { reason: erasureReason.trim() });
      showToast("Erasure request submitted for independent Admin review");
      setErasureReason("");
      refresh();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleAdminReview = async (e) => {
    e.preventDefault();
    if (!reviewTarget) return;
    setSaving(true);
    try {
      await api.patch(`/privacy/requests/${reviewTarget.id}/review`, {
        status: reviewForm.status,
        reviewNotes: reviewForm.reviewNotes.trim(),
      });
      showToast("Privacy request updated");
      setReviewTarget(null);
      refresh();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <LoadingState label="Loading privacy settings..." />;

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>Privacy, Consent & Data Rights</h2>
          <p className="page-subtitle">
            Notice v{notice?.version || "1.0"} • Retained {notice?.retentionYears || 7} years for statutory financial/audit records (for legal review).
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-primary" disabled={saving} onClick={handleExport}>
            Export My Data (JSON)
          </button>
        </div>
      </div>

      {isAdmin && (
        <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
          <button type="button" className={`btn btn-sm ${tab === "self" ? "btn-primary" : "btn-secondary"}`} onClick={() => setTab("self")}>
            My Privacy Controls
          </button>
          <button type="button" className={`btn btn-sm ${tab === "admin" ? "btn-primary" : "btn-secondary"}`} onClick={() => setTab("admin")}>
            All Requests ({adminRequests.length})
          </button>
        </div>
      )}

      {tab === "self" && (
        <div className="grid-2">
          <div className="card">
            <div className="card-header">
              <h3>Consent Preferences (v{consents.policyVersion})</h3>
            </div>
            <div className="card-body" style={{ display: "grid", gap: 12 }}>
              {consents.items.map((item) => (
                <div
                  key={item.purpose}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 12,
                    padding: 10,
                    background: "var(--bg-subtle)",
                    borderRadius: 8,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13.5 }}>{item.label}</div>
                    <div className="cell-sub">{item.mandatory ? "Mandatory for servicing" : "Optional"}</div>
                  </div>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={item.granted}
                      disabled={item.mandatory || saving}
                      onChange={(e) => handleToggleConsent(item.purpose, e.target.checked)}
                    />
                    {item.granted ? "Granted" : "Off"}
                  </label>
                </div>
              ))}
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <h3>Request Data Erasure</h3>
            </div>
            <div className="card-body">
              <p className="form-hint" style={{ marginBottom: 12 }}>
                An independent Administrator reviews every erasure request. Non-essential profile/contact fields are anonymized and sessions revoked, while policies, claims, payments, masked KYC, and audit logs are retained for at least{" "}
                <strong>{notice?.retentionYears || 7} years</strong>.
              </p>
              <form onSubmit={handleErasureSubmit} className="form-grid">
                <div className="form-field full">
                  <label>Reason (min 5 chars)</label>
                  <textarea required minLength={5} value={erasureReason} onChange={(e) => setErasureReason(e.target.value)} />
                </div>
                <div className="form-field full">
                  <button type="submit" className="btn btn-danger" disabled={saving}>
                    Submit Erasure Request
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {tab === "self" && (
        <div className="card" style={{ marginTop: 18 }}>
          <div className="card-header"><h3>My Privacy Requests</h3></div>
          {myRequests.length === 0 ? (
            <EmptyState title="No privacy requests yet" description="Exports and erasure requests are recorded here." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Request #</th><th>Type</th><th>Date</th><th>Status</th><th>Notes</th></tr>
                </thead>
                <tbody>
                  {myRequests.map((r) => (
                    <tr key={r.id}>
                      <td className="mono">{r.requestNumber}</td>
                      <td>{r.requestType}</td>
                      <td>{formatDateTime(r.createdAt)}</td>
                      <td><StatusBadge status={r.status} /></td>
                      <td>{r.reviewNotes || r.reason || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === "admin" && isAdmin && (
        <div className="card">
          <div className="card-header"><h3>Governance — All Privacy Requests</h3></div>
          {adminRequests.length === 0 ? (
            <EmptyState title="No privacy requests" description="User exports and erasure tickets appear here." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Request #</th><th>User</th><th>Type</th><th>Status</th><th>Action</th></tr>
                </thead>
                <tbody>
                  {adminRequests.map((r) => (
                    <tr key={r.id}>
                      <td className="mono">{r.requestNumber}</td>
                      <td>
                        <div className="cell-primary">{r.user?.name}</div>
                        <div className="cell-sub">{r.user?.email}</div>
                      </td>
                      <td>{r.requestType}</td>
                      <td><StatusBadge status={r.status} /></td>
                      <td>
                        {r.requestType === "ERASURE" && ["PENDING", "IN_REVIEW"].includes(r.status) && r.createdById !== user.id ? (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => {
                              setReviewTarget(r);
                              setReviewForm({ status: "PARTIALLY_COMPLETED", reviewNotes: "" });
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
        </div>
      )}

      {reviewTarget && (
        <Modal
          title={`Review Erasure ${reviewTarget.requestNumber}`}
          onClose={() => setReviewTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setReviewTarget(null)}>Cancel</button>
              <button type="submit" form="privacy-review-form" className="btn btn-primary" disabled={saving}>
                Confirm Decision
              </button>
            </>
          }
        >
          <p className="form-hint" style={{ marginBottom: 12 }}>
            Choosing <strong>PARTIALLY_COMPLETED</strong> anonymizes profile PII and revokes sessions while keeping legally required policy, claim, payment, and append-only audit records.
          </p>
          <form id="privacy-review-form" onSubmit={handleAdminReview} className="form-grid">
            <div className="form-field full">
              <label>Decision</label>
              <select value={reviewForm.status} onChange={(e) => setReviewForm((p) => ({ ...p, status: e.target.value }))}>
                <option value="PARTIALLY_COMPLETED">Anonymize Profile & Retain Statutory Records</option>
                <option value="IN_REVIEW">Mark In Review</option>
                <option value="REJECTED">Reject Request</option>
              </select>
            </div>
            <div className="form-field full">
              <label>Review Notes (min 5 chars)</label>
              <textarea required minLength={5} value={reviewForm.reviewNotes} onChange={(e) => setReviewForm((p) => ({ ...p, reviewNotes: e.target.value }))} />
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
