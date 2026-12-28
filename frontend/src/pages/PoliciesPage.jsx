import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { formatCurrency, formatDate, formatDateInput } from "../utils/format";
import { DownloadIcon, FileTextIcon, RefreshIcon, SearchIcon } from "../components/Icons";
import { EmptyState, LoadingState, Modal, Pagination, StatusBadge } from "../components/UI";

const EMPTY_NOMINEE = { name: "", relationship: "Spouse", dob: "1992-01-01", sharePercent: 100, guardianName: "", phone: "" };

export default function PoliciesPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const isUnderwriter = user?.role === "UNDERWRITER";
  const canEditNominees = ["CUSTOMER", "AGENT", "UNDERWRITER"].includes(user?.role);

  const [data, setData] = useState({ items: [], pagination: null });
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState({ search: "", status: "", expiringOnly: false });
  const [page, setPage] = useState(1);

  const [detail, setDetail] = useState(null);
  const [cisData, setCisData] = useState(null);
  const [freelookTarget, setFreelookTarget] = useState(null);
  const [freelookReason, setFreelookReason] = useState("");
  const [scheduleTarget, setScheduleTarget] = useState(null);
  const [scheduleRows, setScheduleRows] = useState([]);
  const [gatewayStatus, setGatewayStatus] = useState(null);
  const [nomineesTarget, setNomineesTarget] = useState(null);
  const [nomineeRows, setNomineeRows] = useState([]);

  const [renewTarget, setRenewTarget] = useState(null);
  const [renewPreview, setRenewPreview] = useState(null);
  const [renewForm, setRenewForm] = useState({ durationMonths: 12 });
  const [reviveTarget, setReviveTarget] = useState(null);
  const [reviveNotes, setReviveNotes] = useState("");
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelReason, setCancelReason] = useState("");
  const [saving, setSaving] = useState(false);

  const [reloadKey, setReloadKey] = useState(0);
  const loadPolicies = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .get("/policies", {
        page,
        limit: 15,
        search: filters.search,
        status: filters.status,
        expiringDays: filters.expiringOnly ? 30 : undefined,
      })
      .then((res) => {
        if (!cancelled) setData(res.data);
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

  const openSchedule = async (policy) => {
    try {
      const [res, gwRes] = await Promise.all([
        api.get(`/policies/${policy.id}/schedule`),
        api.get("/payments/gateway-status"),
      ]);
      setScheduleRows(res.data || []);
      setGatewayStatus(gwRes.data || null);
      setScheduleTarget(policy);
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handlePaySchedule = async (row) => {
    setSaving(true);
    try {
      const res = await api.post("/payments/razorpay/order", { scheduleId: row.id });
      showToast(`Razorpay TEST order ${res.data?.razorpayOrderId} created (awaiting checkout/webhook verification)`);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const openNominees = async (policy) => {
    try {
      const res = await api.get(`/policies/${policy.id}/nominees`);
      const rows = (res.data || []).map((n) => ({
        name: n.name,
        relationship: n.relationship,
        dob: formatDateInput(n.dob),
        sharePercent: n.sharePercent,
        guardianName: n.guardianName || "",
        phone: n.phone || "",
      }));
      setNomineeRows(rows.length ? rows : [{ ...EMPTY_NOMINEE }]);
      setNomineesTarget(policy);
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handleSaveNominees = async (e) => {
    e.preventDefault();
    if (!nomineesTarget) return;
    const total = nomineeRows.reduce((s, n) => s + Number(n.sharePercent || 0), 0);
    if (total !== 100) {
      showToast(`Nominee shares must total 100% (currently ${total}%)`, "error");
      return;
    }
    setSaving(true);
    try {
      await api.put(`/policies/${nomineesTarget.id}/nominees`, {
        nominees: nomineeRows.map((n) => ({
          name: n.name.trim(),
          relationship: n.relationship.trim(),
          dob: n.dob,
          sharePercent: Number(n.sharePercent),
          guardianName: n.guardianName.trim() || null,
          phone: n.phone.trim() || null,
        })),
      });
      showToast("Nominees updated");
      setNomineesTarget(null);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const openRenew = async (policy) => {
    setRenewTarget(policy);
    setRenewPreview(null);
    setRenewForm({ durationMonths: 12 });
    try {
      const res = await api.get(`/policies/${policy.id}/renewal-preview`);
      setRenewPreview(res.data || null);
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handleRenew = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post(`/policies/${renewTarget.id}/renew`, {
        durationMonths: Number(renewForm.durationMonths),
      });
      showToast("Renewal policy issued in PENDING_PAYMENT (awaiting verified payment)");
      setRenewTarget(null);
      setRenewPreview(null);
      loadPolicies();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleRevive = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post(`/policies/${reviveTarget.id}/revive`, { notes: reviveNotes.trim() });
      showToast("Revival initiated — policy is now PENDING_PAYMENT");
      setReviveTarget(null);
      setReviveNotes("");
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

  const openCis = async (policy) => {
    try {
      const res = await api.get(`/policies/${policy.id}/cis`);
      setCisData(res.data);
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handleDownloadCisPdf = async (policy) => {
    try {
      await api.downloadFile(`/policies/${policy.id}/cis/pdf`, `cis-${policy.policyNumber}.pdf`);
      showToast("Customer Information Sheet PDF downloaded");
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handleFreelookSubmit = async (e) => {
    e.preventDefault();
    if (!freelookTarget) return;
    setSaving(true);
    try {
      await api.post(`/policies/${freelookTarget.id}/freelook-cancel`, { reason: freelookReason.trim() });
      showToast("Free-look cancellation submitted for Underwriter review");
      setFreelookTarget(null);
      setFreelookReason("");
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

  const nomineeTotal = nomineeRows.reduce((s, n) => s + Number(n.sharePercent || 0), 0);

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>Policies</h2>
          <p className="page-subtitle">
            Policies are issued only from approved, KYC-verified proposals by a different Underwriter.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary" onClick={handleExport}>
            <DownloadIcon /> Export CSV
          </button>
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
            <option value="PENDING_PAYMENT">Pending Payment</option>
            <option value="ACTIVE">Active</option>
            <option value="LAPSED">Lapsed</option>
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
                  <th>Coverage</th>
                  <th>Premium (incl. GST)</th>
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
                      <div className="cell-sub">{p.policyType}</div>
                    </td>
                    <td>{formatCurrency(p.coverageAmount)}</td>
                    <td>
                      {formatCurrency(p.premiumAmount)}
                      <div className="cell-sub">
                        {p.billingCycle} • GST {(p.gstRateBps || 0) / 100}%{p.ncbPercent > 0 ? ` • NCB ${p.ncbPercent}%` : ""}
                      </div>
                    </td>
                    <td>
                      {formatDate(p.startDate)}
                      <div className="cell-sub">to {formatDate(p.endDate)}</div>
                    </td>
                    <td><StatusBadge status={p.status} /></td>
                    <td>
                      <div className="row-actions" style={{ flexWrap: "wrap" }}>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => openDetail(p.id)}>
                          View
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => openSchedule(p)}>
                          Schedule
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => openNominees(p)}>
                          Nominees
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => openCis(p)}>
                          CIS
                        </button>
                        {(user?.role === "CUSTOMER" || user?.role === "AGENT") &&
                          ["health", "life"].includes(String(p.policyType).toLowerCase()) &&
                          p.status === "ACTIVE" && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ color: "var(--warn)" }}
                              onClick={() => {
                                setFreelookTarget(p);
                                setFreelookReason("");
                              }}
                            >
                              Free-Look
                            </button>
                          )}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          title="Download PDF Certificate"
                          onClick={() => handleDownloadPdf(p)}
                        >
                          PDF
                        </button>
                        {isUnderwriter && p.status === "LAPSED" && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => {
                              setReviveTarget(p);
                              setReviveNotes("");
                            }}
                          >
                            Revive
                          </button>
                        )}
                        {isUnderwriter && (p.status === "ACTIVE" || p.status === "EXPIRED") && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            title="Renew policy (server NCB calculation)"
                            onClick={() => openRenew(p)}
                          >
                            <RefreshIcon />
                          </button>
                        )}
                        {isUnderwriter && (p.status === "ACTIVE" || p.status === "PENDING_PAYMENT") && (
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
              <div className="detail-item-label">Premium / GST</div>
              <div className="detail-item-value">
                {formatCurrency(detail.premiumAmount)} ({detail.billingCycle}, GST {(detail.gstRateBps || 0) / 100}% = {formatCurrency(detail.gstAmount || 0)})
              </div>
            </div>
            <div>
              <div className="detail-item-label">Term</div>
              <div className="detail-item-value">
                {formatDate(detail.startDate)} – {formatDate(detail.endDate)}
              </div>
            </div>
          </div>
          <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
            Installments: <strong>{detail.premiumSchedules?.length || 0}</strong> • Nominees:{" "}
            <strong>{detail.nominees?.length || 0}</strong> • Claims:{" "}
            <strong>{detail.claims?.length || 0}</strong>
          </div>
        </Modal>
      )}

      {cisData && (
        <Modal
          title={`Customer Information Sheet — ${cisData.policy.policyNumber}`}
          size="lg"
          onClose={() => setCisData(null)}
          footer={
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => handleDownloadCisPdf(cisData.policy)}
            >
              <DownloadIcon /> Download CIS PDF (INR / ₹)
            </button>
          }
        >
          <div className="alert-banner" style={{ marginBottom: 12 }}>
            <span>{cisData.demoNotice}</span>
          </div>
          <div className="detail-grid" style={{ marginBottom: 14 }}>
            <div><div className="detail-item-label">Sum Insured</div><div className="detail-item-value">{formatCurrency(cisData.cover.sumInsured)}</div></div>
            <div><div className="detail-item-label">Deductible</div><div className="detail-item-value">{formatCurrency(cisData.cover.deductible)}</div></div>
            <div><div className="detail-item-label">Premium (incl. GST)</div><div className="detail-item-value">{formatCurrency(cisData.cover.premiumAmount)}</div></div>
            <div><div className="detail-item-label">GST</div><div className="detail-item-value">{cisData.cover.gstRatePercent}% ({formatCurrency(cisData.cover.gstAmount)})</div></div>
            <div><div className="detail-item-label">Grace Period</div><div className="detail-item-value">{cisData.terms.graceDays} days</div></div>
            <div><div className="detail-item-label">Free-Look Window</div><div className="detail-item-value">{cisData.terms.freeLookDays} days{cisData.terms.freeLookStartBasis ? ` (from ${cisData.terms.freeLookStartBasis === "START_DATE" ? "start" : "issue"} date)` : ""}</div></div>
          </div>
          {cisData.terms.freeLookNote && (
            <p className="form-hint" style={{ marginBottom: 12 }}>{cisData.terms.freeLookNote}</p>
          )}
          <h4 style={{ fontSize: 13.5, marginBottom: 6 }}>Waiting Periods</h4>
          <ul style={{ fontSize: 13, marginTop: 0, paddingLeft: 18 }}>
            {cisData.waitingPeriods.map((w) => <li key={w}>{w}</li>)}
          </ul>
          <h4 style={{ fontSize: 13.5, marginBottom: 6 }}>Exclusions</h4>
          <ul style={{ fontSize: 13, marginTop: 0, paddingLeft: 18 }}>
            {cisData.exclusions.map((ex) => <li key={ex}>{ex}</li>)}
          </ul>
          <h4 style={{ fontSize: 13.5, marginBottom: 6 }}>Claim Steps</h4>
          <ul style={{ fontSize: 13, marginTop: 0, paddingLeft: 18 }}>
            {cisData.claimSteps.map((s) => <li key={s}>{s}</li>)}
          </ul>
        </Modal>
      )}

      {freelookTarget && (
        <Modal
          title={`Free-Look Cancellation — ${freelookTarget.policyNumber}`}
          onClose={() => setFreelookTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setFreelookTarget(null)}>Cancel</button>
              <button type="submit" form="freelook-form" className="btn btn-danger" disabled={saving}>
                {saving ? "Submitting..." : "Request Free-Look Cancel"}
              </button>
            </>
          }
        >
          <p className="form-hint" style={{ marginBottom: 12 }}>
            Free-look applies to ACTIVE Health and Life policies within the configured window (counted from the configured policy issue date or start date). Refund amount is computed on the server from verified PAID receipts. Underwriter reviews and Finance disburses the refund.
          </p>
          <form id="freelook-form" onSubmit={handleFreelookSubmit} className="form-grid">
            <div className="form-field full">
              <label>Reason (min 5 chars)</label>
              <textarea required minLength={5} value={freelookReason} onChange={(e) => setFreelookReason(e.target.value)} />
            </div>
          </form>
        </Modal>
      )}

      {scheduleTarget && (
        <Modal
          title={`Premium Schedule — ${scheduleTarget.policyNumber}`}
          size="lg"
          onClose={() => setScheduleTarget(null)}
        >
          {gatewayStatus && !gatewayStatus.onlinePaymentsEnabled && (
            <div className="alert-banner" style={{ marginBottom: 12 }}>
              <span>{gatewayStatus.message}</span>
            </div>
          )}
          {scheduleRows.length === 0 ? (
            <EmptyState title="No schedule rows" description="Legacy policies created before Phase 4A do not have generated schedule rows." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Period</th>
                    <th>Due Date</th>
                    <th>Grace Until</th>
                    <th>Amount</th>
                    <th>GST</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {scheduleRows.map((row) => {
                    const isPayable =
                      (row.status === "DUE" || row.status === "GRACE") &&
                      (user?.role === "CUSTOMER" || user?.role === "AGENT") &&
                      scheduleTarget.status !== "LAPSED" &&
                      scheduleTarget.status !== "CANCELLED";
                    return (
                      <tr key={row.id}>
                        <td>{row.installmentNo}</td>
                        <td className="mono">{row.billingPeriod}</td>
                        <td>{formatDate(row.dueDate)}</td>
                        <td>{formatDate(row.graceUntil)}</td>
                        <td>{formatCurrency(row.amount)}</td>
                        <td>{formatCurrency(row.gstAmount)}</td>
                        <td><StatusBadge status={row.status} /></td>
                        <td>
                          {isPayable ? (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={!gatewayStatus?.onlinePaymentsEnabled || saving}
                              title={
                                gatewayStatus?.onlinePaymentsEnabled
                                  ? "Create Razorpay TEST order"
                                  : gatewayStatus?.message || "Online payments disabled"
                              }
                              onClick={() => handlePaySchedule(row)}
                            >
                              Pay Now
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
        </Modal>
      )}

      {nomineesTarget && (
        <Modal
          title={`Nominees — ${nomineesTarget.policyNumber}`}
          size="lg"
          onClose={() => setNomineesTarget(null)}
          footer={
            canEditNominees && !["CANCELLED", "EXPIRED"].includes(nomineesTarget.status) ? (
              <>
                <button type="button" className="btn btn-secondary" onClick={() => setNomineesTarget(null)}>
                  Cancel
                </button>
                <button type="submit" form="nominees-form" className="btn btn-primary" disabled={saving}>
                  {saving ? "Saving..." : "Save Nominees"}
                </button>
              </>
            ) : null
          }
        >
          <form id="nominees-form" onSubmit={handleSaveNominees}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <span className="form-hint">Shares must total exactly 100% (current: <strong>{nomineeTotal}%</strong>)</span>
              {canEditNominees && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setNomineeRows((p) => [...p, { ...EMPTY_NOMINEE, sharePercent: 0 }])}
                >
                  Add Nominee
                </button>
              )}
            </div>
            {nomineeRows.map((n, idx) => (
              <div key={idx} className="form-grid" style={{ marginBottom: 10, padding: 10, background: "var(--bg-subtle)", borderRadius: 8 }}>
                <input required placeholder="Name" value={n.name} onChange={(e) => setNomineeRows((p) => p.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)))} />
                <input required placeholder="Relationship" value={n.relationship} onChange={(e) => setNomineeRows((p) => p.map((r, i) => (i === idx ? { ...r, relationship: e.target.value } : r)))} />
                <input type="date" required value={n.dob} onChange={(e) => setNomineeRows((p) => p.map((r, i) => (i === idx ? { ...r, dob: e.target.value } : r)))} />
                <input type="number" min="1" max="100" required value={n.sharePercent} onChange={(e) => setNomineeRows((p) => p.map((r, i) => (i === idx ? { ...r, sharePercent: e.target.value } : r)))} />
                <input placeholder="Guardian (if minor)" value={n.guardianName} onChange={(e) => setNomineeRows((p) => p.map((r, i) => (i === idx ? { ...r, guardianName: e.target.value } : r)))} />
                {canEditNominees && nomineeRows.length > 1 && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setNomineeRows((p) => p.filter((_, i) => i !== idx))}>
                    Remove
                  </button>
                )}
              </div>
            ))}
          </form>
        </Modal>
      )}

      {reviveTarget && (
        <Modal
          title={`Revive Lapsed Policy ${reviveTarget.policyNumber}`}
          onClose={() => setReviveTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setReviveTarget(null)}>
                Cancel
              </button>
              <button type="submit" form="revive-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Reviving..." : "Initiate Revival"}
              </button>
            </>
          }
        >
          <p className="form-hint" style={{ marginBottom: 12 }}>
            Reviving moves the policy to <strong>PENDING_PAYMENT</strong> with a fresh grace window on lapsed installments. Verified payment is still required before reactivation.
          </p>
          <form id="revive-form" onSubmit={handleRevive} className="form-grid">
            <div className="form-field full">
              <label>Revival Notes (min 5 chars)</label>
              <textarea required minLength={5} value={reviveNotes} onChange={(e) => setReviveNotes(e.target.value)} />
            </div>
          </form>
        </Modal>
      )}

      {renewTarget && (
        <Modal
          title={`Renew Policy ${renewTarget.policyNumber}`}
          onClose={() => {
            setRenewTarget(null);
            setRenewPreview(null);
          }}
          footer={
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setRenewTarget(null);
                  setRenewPreview(null);
                }}
              >
                Cancel
              </button>
              <button
                type="submit"
                form="renew-form"
                className="btn btn-primary"
                disabled={saving || (renewPreview && !renewPreview.eligibleNow)}
              >
                {saving ? "Issuing Renewal..." : "Issue Renewal (PENDING_PAYMENT)"}
              </button>
            </>
          }
        >
          <p className="form-hint" style={{ marginBottom: 12 }}>
            Renewal premiums and No-Claim Bonus (NCB) are computed strictly on the server. Renewed policies start in{" "}
            <strong>PENDING_PAYMENT</strong> and activate only after verified payment.
          </p>
          {renewPreview && (
            <div style={{ padding: 12, borderRadius: 8, background: "var(--bg-subtle)", marginBottom: 12, fontSize: 13 }}>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                <span>Eligibility</span>
                <strong>{renewPreview.eligibleNow ? "Eligible Now" : `Too early (${renewPreview.daysUntilEnd}d left; window ${renewPreview.renewalWindowDaysBefore}d)`}</strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                <span>Claim History</span>
                <strong>{renewPreview.claimFree ? "Claim-free term" : `${renewPreview.claimCount} claim(s) — NCB reset`}</strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                <span>No-Claim Bonus (NCB)</span>
                <strong>{renewPreview.previousNcbPercent}% → {renewPreview.ncbPercent}% (-{formatCurrency(renewPreview.ncbDiscountAmount)})</strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                <span>Taxable Net / GST ({renewPreview.gstRateBps / 100}%)</span>
                <strong>{formatCurrency(renewPreview.netPremium)} / {formatCurrency(renewPreview.gstAmount)}</strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", borderTop: "1px solid var(--border)", paddingTop: 6 }}>
                <span>Total Renewal Premium</span>
                <strong>{formatCurrency(renewPreview.premiumAmount)}</strong>
              </div>
            </div>
          )}
          <form id="renew-form" onSubmit={handleRenew} className="form-grid">
            <div className="form-field full">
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
