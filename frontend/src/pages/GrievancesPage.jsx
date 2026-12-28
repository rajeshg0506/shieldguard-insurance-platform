import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { formatDateTime } from "../utils/format";
import { EmptyState, LoadingState, Modal, Pagination, StatusBadge } from "../components/UI";

const CATEGORIES = [
  "CLAIM_DELAY",
  "CLAIM_REJECTION",
  "POLICY_SERVICE",
  "PAYMENT_ISSUE",
  "KYC_ISSUE",
  "PRIVACY",
  "OTHER",
];

function formatSlaLabel(row) {
  if (row.status === "RESOLVED" || row.status === "CLOSED") return "Completed";
  if (row.slaBreached) {
    return row.slaHoursRemaining < 0 ? `${Math.abs(row.slaHoursRemaining)}h overdue` : "Due now";
  }
  return `${row.slaHoursRemaining}h left`;
}

export default function GrievancesPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const canCreate = ["CUSTOMER", "AGENT"].includes(user?.role);
  const canManage = !["CUSTOMER", "AGENT"].includes(user?.role);

  const [data, setData] = useState({ items: [], pagination: null });
  const [statusFilter, setStatusFilter] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({
    customerId: "",
    category: "POLICY_SERVICE",
    priority: "NORMAL",
    subject: "",
    description: "",
  });

  const [detail, setDetail] = useState(null);
  const [replyText, setReplyText] = useState("");
  const [escalateReason, setEscalateReason] = useState("");
  const [resolveSummary, setResolveSummary] = useState("");
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .get("/grievances", { page, limit: 20, status: statusFilter || undefined })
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

  const openTicket = async (id) => {
    try {
      const res = await api.get(`/grievances/${id}`);
      setDetail(res.data);
      setReplyText("");
      setEscalateReason("");
      setResolveSummary("");
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post("/grievances", {
        customerId: form.customerId ? Number(form.customerId) : undefined,
        category: form.category,
        priority: form.priority,
        subject: form.subject.trim(),
        description: form.description.trim(),
      });
      showToast("Grievance ticket registered with SLA timer");
      setCreateOpen(false);
      setForm({ customerId: "", category: "POLICY_SERVICE", priority: "NORMAL", subject: "", description: "" });
      refresh();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleReply = async (e) => {
    e.preventDefault();
    if (!detail || !replyText.trim()) return;
    setSaving(true);
    try {
      const res = await api.post(`/grievances/${detail.id}/messages`, { message: replyText.trim() });
      setDetail(res.data);
      setReplyText("");
      showToast("Message posted");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleEscalate = async () => {
    if (!detail || escalateReason.trim().length < 5) {
      showToast("Enter an escalation reason (min 5 chars)", "error");
      return;
    }
    setSaving(true);
    try {
      const res = await api.post(`/grievances/${detail.id}/escalate`, { reason: escalateReason.trim() });
      setDetail(res.data);
      setEscalateReason("");
      showToast("Ticket escalated");
      refresh();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async (status) => {
    if (!detail) return;
    setSaving(true);
    try {
      const res = await api.patch(`/grievances/${detail.id}/status`, {
        status,
        resolutionSummary: status === "RESOLVED" ? resolveSummary.trim() : undefined,
      });
      setDetail(res.data);
      showToast(`Ticket marked ${status}`);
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
          <h2>Grievance Redressal</h2>
          <p className="page-subtitle">
            Track complaints with configurable SLA timers, automatic breach escalation, and resolution records.
          </p>
        </div>
        {canCreate && (
          <div className="page-actions">
            <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>
              + Raise Grievance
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
            <option value="OPEN">Open</option>
            <option value="IN_PROGRESS">In Progress</option>
            <option value="ESCALATED">Escalated</option>
            <option value="RESOLVED">Resolved</option>
            <option value="CLOSED">Closed</option>
          </select>
        </div>

        {loading ? (
          <LoadingState label="Loading grievances..." />
        ) : data.items.length === 0 ? (
          <EmptyState title="No grievance tickets" description="Open complaints and escalations appear here." />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Ticket #</th>
                  <th>Customer / Subject</th>
                  <th>Category</th>
                  <th>SLA Timer</th>
                  <th>Escalation</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <div className="cell-primary mono">{row.ticketNumber}</div>
                      <div className="cell-sub">{formatDateTime(row.createdAt)}</div>
                    </td>
                    <td>
                      <div className="cell-primary">{row.subject}</div>
                      <div className="cell-sub">{row.customer?.user?.name}</div>
                    </td>
                    <td>{row.category.replace(/_/g, " ")}</td>
                    <td>
                      <span className={`badge ${row.slaBreached ? "badge-danger" : "badge-info"}`}>
                        {formatSlaLabel(row)}
                      </span>
                    </td>
                    <td>
                      {row.escalationLevel > 0 ? (
                        <span className="badge badge-danger">L{row.escalationLevel}</span>
                      ) : (
                        <span className="cell-sub">None</span>
                      )}
                    </td>
                    <td><StatusBadge status={row.status} /></td>
                    <td>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => openTicket(row.id)}>
                        Open
                      </button>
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
          title="Raise Grievance Ticket"
          onClose={() => setCreateOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setCreateOpen(false)}>Cancel</button>
              <button type="submit" form="grievance-create-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Submitting..." : "Submit Grievance"}
              </button>
            </>
          }
        >
          <form id="grievance-create-form" onSubmit={handleCreate} className="form-grid">
            {user?.role === "AGENT" && (
              <div className="form-field full">
                <label>Assigned Customer ID</label>
                <input type="number" required value={form.customerId} onChange={(e) => setForm((p) => ({ ...p, customerId: e.target.value }))} />
              </div>
            )}
            <div className="form-field">
              <label>Category</label>
              <select value={form.category} onChange={(e) => setForm((p) => ({ ...p, category: e.target.value }))}>
                {CATEGORIES.map((c) => <option key={c} value={c}>{c.replace(/_/g, " ")}</option>)}
              </select>
            </div>
            <div className="form-field">
              <label>Priority</label>
              <select value={form.priority} onChange={(e) => setForm((p) => ({ ...p, priority: e.target.value }))}>
                <option value="LOW">Low</option>
                <option value="NORMAL">Normal</option>
                <option value="HIGH">High</option>
                <option value="CRITICAL">Critical</option>
              </select>
            </div>
            <div className="form-field full">
              <label>Subject (min 5 chars)</label>
              <input required minLength={5} value={form.subject} onChange={(e) => setForm((p) => ({ ...p, subject: e.target.value }))} />
            </div>
            <div className="form-field full">
              <label>Description (min 10 chars)</label>
              <textarea required minLength={10} value={form.description} onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))} />
            </div>
          </form>
        </Modal>
      )}

      {detail && (
        <Modal
          title={`${detail.ticketNumber} — ${detail.subject}`}
          size="lg"
          onClose={() => setDetail(null)}
        >
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
            <StatusBadge status={detail.status} />
            <span className={`badge ${detail.slaBreached ? "badge-danger" : "badge-info"}`}>{formatSlaLabel(detail)}</span>
            {detail.escalationLevel > 0 && <span className="badge badge-danger">Escalation L{detail.escalationLevel}</span>}
          </div>

          <div style={{ display: "grid", gap: 8, maxHeight: 220, overflowY: "auto", marginBottom: 14 }}>
            {(detail.messages || []).map((m) => (
              <div key={m.id} style={{ padding: 10, borderRadius: 8, background: "var(--bg-subtle)", fontSize: 13 }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                  <strong>{m.author?.name || "System"} ({m.authorRole})</strong>
                  <span className="cell-sub">{formatDateTime(m.createdAt)}</span>
                </div>
                <div>{m.message}</div>
              </div>
            ))}
          </div>

          {detail.status !== "CLOSED" && (
            <form onSubmit={handleReply} style={{ display: "flex", gap: 8, marginBottom: 14 }}>
              <input
                style={{ flex: 1 }}
                placeholder="Write a reply..."
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
              />
              <button type="submit" className="btn btn-secondary" disabled={saving}>Reply</button>
            </form>
          )}

          {detail.status !== "RESOLVED" && detail.status !== "CLOSED" && (
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12, display: "grid", gap: 10 }}>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  style={{ flex: 1 }}
                  placeholder="Reason to escalate (min 5 chars)"
                  value={escalateReason}
                  onChange={(e) => setEscalateReason(e.target.value)}
                />
                <button type="button" className="btn btn-danger btn-sm" disabled={saving} onClick={handleEscalate}>
                  Escalate
                </button>
              </div>
              {canManage && (
                <div style={{ display: "grid", gap: 8 }}>
                  <input
                    placeholder="Written resolution summary (min 10 chars to resolve)"
                    value={resolveSummary}
                    onChange={(e) => setResolveSummary(e.target.value)}
                  />
                  <div style={{ display: "flex", gap: 8 }}>
                    {detail.status === "OPEN" && (
                      <button type="button" className="btn btn-secondary btn-sm" disabled={saving} onClick={() => handleStatusChange("IN_PROGRESS")}>
                        Start Progress
                      </button>
                    )}
                    <button type="button" className="btn btn-primary btn-sm" disabled={saving} onClick={() => handleStatusChange("RESOLVED")}>
                      Mark Resolved
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {canManage && detail.status === "RESOLVED" && (
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
              <button type="button" className="btn btn-primary btn-sm" disabled={saving} onClick={() => handleStatusChange("CLOSED")}>
                Close Ticket
              </button>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
