import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { formatCurrency, formatDate } from "../utils/format";
import { DownloadIcon, FileTextIcon, PlusIcon, RefreshIcon, SearchIcon } from "../components/Icons";
import { EmptyState, LoadingState, Modal, Pagination, StatusBadge } from "../components/UI";

const todayIso = () => new Date().toISOString().slice(0, 10);
const nextYearIso = () => {
  const d = new Date();
  d.setFullYear(d.getFullYear() + 1);
  return d.toISOString().slice(0, 10);
};

export default function PoliciesPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const isUnderwriter = user?.role === "UNDERWRITER";

  const [data, setData] = useState({ items: [], pagination: null });
  const [customers, setCustomers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState({ search: "", status: "", expiringOnly: false });
  const [page, setPage] = useState(1);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    customerId: "",
    policyType: "Health",
    premiumAmount: 1200,
    coverageAmount: 100000,
    deductible: 500,
    billingCycle: "ANNUAL",
    startDate: todayIso(),
    endDate: nextYearIso(),
    notes: "",
  });
  const [saving, setSaving] = useState(false);

  const [detail, setDetail] = useState(null);
  const [renewTarget, setRenewTarget] = useState(null);
  const [renewForm, setRenewForm] = useState({ durationMonths: 12, premiumAmount: "" });
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelReason, setCancelReason] = useState("");

  const [reloadKey, setReloadKey] = useState(0);
  const loadPolicies = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const reqs = [
      api.get("/policies", {
        page,
        limit: 15,
        search: filters.search,
        status: filters.status,
        expiringDays: filters.expiringOnly ? 30 : undefined,
      }),
    ];
    if (isUnderwriter && customers.length === 0) {
      reqs.push(api.get("/customers", { limit: 100 }));
    }
    Promise.all(reqs)
      .then(([res, cRes]) => {
        if (cancelled) return;
        setData(res.data);
        if (cRes) setCustomers(cRes.data?.items || []);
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
  }, [customers.length, filters, isUnderwriter, page, reloadKey, showToast]);

  const handleCreate = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post("/policies", {
        ...createForm,
        customerId: Number(createForm.customerId),
        premiumAmount: Number(createForm.premiumAmount),
        coverageAmount: Number(createForm.coverageAmount),
        deductible: Number(createForm.deductible),
      });
      showToast("Policy created successfully");
      setCreateOpen(false);
      loadPolicies();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleRenew = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post(`/policies/${renewTarget.id}/renew`, {
        durationMonths: Number(renewForm.durationMonths),
        premiumAmount: renewForm.premiumAmount ? Number(renewForm.premiumAmount) : undefined,
      });
      showToast("Policy renewed successfully");
      setRenewTarget(null);
      loadPolicies();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post(`/policies/${cancelTarget.id}/cancel`, { reason: cancelReason });
      showToast("Policy cancelled");
      setCancelTarget(null);
      setCancelReason("");
      loadPolicies();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const openDetail = async (id) => {
    try {
      const res = await api.get(`/policies/${id}`);
      setDetail(res.data);
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handleDownloadPdf = async (policy) => {
    try {
      await api.downloadFile(
        `/policies/${policy.id}/certificate`,
        `policy-${policy.policyNumber}.pdf`
      );
      showToast("Certificate PDF downloaded");
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handleExport = async () => {
    try {
      await api.downloadFile("/policies/export", "policies-export.csv", {
        search: filters.search,
        status: filters.status,
        expiringDays: filters.expiringOnly ? 30 : undefined,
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
          <h2>Policies</h2>
          <p className="page-subtitle">Issue, renew, cancel, and download PDF certificates for insurance policies.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary" onClick={handleExport}>
            <DownloadIcon /> Export CSV
          </button>
          {isUnderwriter && (
            <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>
              <PlusIcon /> Issue Policy
            </button>
          )}
        </div>
      </div>

      <div className="card">
        <div className="toolbar">
          <div className="search-box">
            <SearchIcon />
            <input
              placeholder="Search policy #, type, customer..."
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
            <option value="ACTIVE">Active</option>
            <option value="EXPIRED">Expired</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={filters.expiringOnly}
              onChange={(e) => {
                setFilters((p) => ({ ...p, expiringOnly: e.target.checked }));
                setPage(1);
              }}
            />
            Expiring in 30d
          </label>
        </div>

        {loading ? (
          <LoadingState label="Loading policies..." />
        ) : data.items.length === 0 ? (
          <EmptyState
            icon={<FileTextIcon size={32} />}
            title="No policies found"
            description="No policies match your current filters."
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Policy #</th>
                  <th>Policyholder</th>
                  <th>Type</th>
                  <th>Coverage</th>
                  <th>Premium</th>
                  <th>Term</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <div className="cell-primary mono">{p.policyNumber}</div>
                      {p.plan && <div className="cell-sub">{p.plan.name}</div>}
                    </td>
                    <td>
                      <div className="cell-primary">{p.customer?.user?.name}</div>
                      <div className="cell-sub">{p.customer?.user?.email}</div>
                    </td>
                    <td>{p.policyType}</td>
                    <td>{formatCurrency(p.coverageAmount)}</td>
                    <td>
                      {formatCurrency(p.premiumAmount)}
                      <div className="cell-sub">{p.billingCycle}</div>
                    </td>
                    <td>
                      {formatDate(p.startDate)}
                      <div className="cell-sub">to {formatDate(p.endDate)}</div>
                    </td>
                    <td><StatusBadge status={p.status} /></td>
                    <td>
                      <div className="row-actions">
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => openDetail(p.id)}>
                          View
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          title="Download PDF Certificate"
                          onClick={() => handleDownloadPdf(p)}
                        >
                          PDF
                        </button>
                        {isUnderwriter && p.status !== "CANCELLED" && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            title="Renew policy"
                            onClick={() => {
                              setRenewTarget(p);
                              setRenewForm({ durationMonths: 12, premiumAmount: p.premiumAmount });
                            }}
                          >
                            <RefreshIcon />
                          </button>
                        )}
                        {isUnderwriter && p.status === "ACTIVE" && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            style={{ color: "var(--danger)" }}
                            onClick={() => {
                              setCancelTarget(p);
                              setCancelReason("");
                            }}
                          >
                            Cancel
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

        <Pagination pagination={data.pagination} onPageChange={setPage} />
      </div>

      {createOpen && (
        <Modal
          title="Issue New Policy"
          onClose={() => setCreateOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setCreateOpen(false)}>
                Cancel
              </button>
              <button type="submit" form="create-policy-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Issuing..." : "Issue Policy"}
              </button>
            </>
          }
        >
          <form id="create-policy-form" onSubmit={handleCreate} className="form-grid">
            <div className="form-field full">
              <label>Policyholder</label>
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
            <div className="form-field">
              <label>Policy Type</label>
              <select
                value={createForm.policyType}
                onChange={(e) => setCreateForm((p) => ({ ...p, policyType: e.target.value }))}
              >
                <option>Health</option>
                <option>Auto</option>
                <option>Home</option>
                <option>Life</option>
                <option>Travel</option>
              </select>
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
            <div className="form-field">
              <label>Coverage Amount (INR)</label>
              <input
                type="number"
                required
                min="1"
                value={createForm.coverageAmount}
                onChange={(e) => setCreateForm((p) => ({ ...p, coverageAmount: e.target.value }))}
              />
            </div>
            <div className="form-field">
              <label>Premium Amount (INR)</label>
              <input
                type="number"
                required
                min="1"
                step="0.01"
                value={createForm.premiumAmount}
                onChange={(e) => setCreateForm((p) => ({ ...p, premiumAmount: e.target.value }))}
              />
            </div>
            <div className="form-field">
              <label>Deductible (INR)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={createForm.deductible}
                onChange={(e) => setCreateForm((p) => ({ ...p, deductible: e.target.value }))}
              />
            </div>
            <div className="form-field" />
            <div className="form-field">
              <label>Start Date</label>
              <input
                type="date"
                required
                value={createForm.startDate}
                onChange={(e) => setCreateForm((p) => ({ ...p, startDate: e.target.value }))}
              />
            </div>
            <div className="form-field">
              <label>End Date</label>
              <input
                type="date"
                required
                value={createForm.endDate}
                onChange={(e) => setCreateForm((p) => ({ ...p, endDate: e.target.value }))}
              />
            </div>
            <div className="form-field full">
              <label>Notes (optional)</label>
              <textarea
                value={createForm.notes}
                onChange={(e) => setCreateForm((p) => ({ ...p, notes: e.target.value }))}
              />
            </div>
          </form>
        </Modal>
      )}

      {detail && (
        <Modal
          title={`Policy ${detail.policyNumber}`}
          onClose={() => setDetail(null)}
          size="lg"
          footer={
            <button type="button" className="btn btn-primary" onClick={() => handleDownloadPdf(detail)}>
              <DownloadIcon /> Download Certificate PDF
            </button>
          }
        >
          <div className="detail-grid" style={{ marginBottom: 18 }}>
            <div>
              <div className="detail-item-label">Policyholder</div>
              <div className="detail-item-value">{detail.customer?.user?.name}</div>
            </div>
            <div>
              <div className="detail-item-label">Status</div>
              <div className="detail-item-value"><StatusBadge status={detail.status} /></div>
            </div>
            <div>
              <div className="detail-item-label">Type / Plan</div>
              <div className="detail-item-value">{detail.policyType} {detail.plan ? `(${detail.plan.name})` : ""}</div>
            </div>
            <div>
              <div className="detail-item-label">Coverage / Deductible</div>
              <div className="detail-item-value">
                {formatCurrency(detail.coverageAmount)} / {formatCurrency(detail.deductible)}
              </div>
            </div>
            <div>
              <div className="detail-item-label">Premium</div>
              <div className="detail-item-value">
                {formatCurrency(detail.premiumAmount)} ({detail.billingCycle})
              </div>
            </div>
            <div>
              <div className="detail-item-label">Term</div>
              <div className="detail-item-value">
                {formatDate(detail.startDate)} – {formatDate(detail.endDate)}
              </div>
            </div>
          </div>
          {detail.cancellationReason && (
            <div className="form-error">
              <strong>Cancelled ({formatDate(detail.cancelledAt)}):</strong> {detail.cancellationReason}
            </div>
          )}
          <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
            Claims linked: <strong>{detail.claims?.length || 0}</strong> • Payments linked:{" "}
            <strong>{detail.premiumPayments?.length || 0}</strong> • Documents:{" "}
            <strong>{detail.documents?.length || 0}</strong>
          </div>
        </Modal>
      )}

      {renewTarget && (
        <Modal
          title={`Renew Policy ${renewTarget.policyNumber}`}
          onClose={() => setRenewTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setRenewTarget(null)}>
                Cancel
              </button>
              <button type="submit" form="renew-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Renewing..." : "Confirm Renewal"}
              </button>
            </>
          }
        >
          <form id="renew-form" onSubmit={handleRenew} className="form-grid">
            <div className="form-field">
              <label>Extension (months)</label>
              <input
                type="number"
                min="1"
                max="120"
                required
                value={renewForm.durationMonths}
                onChange={(e) => setRenewForm((p) => ({ ...p, durationMonths: e.target.value }))}
              />
            </div>
            <div className="form-field">
              <label>New Term Premium (INR)</label>
              <input
                type="number"
                min="1"
                step="0.01"
                value={renewForm.premiumAmount}
                onChange={(e) => setRenewForm((p) => ({ ...p, premiumAmount: e.target.value }))}
              />
            </div>
            <div className="form-field full form-hint">
              A new ACTIVE policy record linked to {renewTarget.policyNumber} will be issued atomically.
            </div>
          </form>
        </Modal>
      )}

      {cancelTarget && (
        <Modal
          title={`Cancel Policy ${cancelTarget.policyNumber}`}
          onClose={() => setCancelTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setCancelTarget(null)}>
                Keep Policy
              </button>
              <button type="submit" form="cancel-form" className="btn btn-danger" disabled={saving}>
                {saving ? "Cancelling..." : "Cancel Policy"}
              </button>
            </>
          }
        >
          <form id="cancel-form" onSubmit={handleCancel} className="form-grid">
            <div className="form-field full">
              <label>Reason for Cancellation</label>
              <textarea
                required
                minLength={5}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Explain why this policy is being cancelled..."
              />
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
