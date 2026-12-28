import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { useToast } from "../context/ToastContext";
import { formatCurrency, formatDate } from "../utils/format";
import { CreditCardIcon, DownloadIcon, PlusIcon, SearchIcon } from "../components/Icons";
import { EmptyState, LoadingState, Modal, Pagination, StatusBadge } from "../components/UI";

function computeInstallmentPreview(policy) {
  if (!policy) return 0;
  const divisor =
    policy.billingCycle === "MONTHLY" ? 12 : policy.billingCycle === "QUARTERLY" ? 4 : 1;
  return Number(policy.premiumAmount || 0) / divisor;
}

export default function PaymentsPage() {
  const { showToast } = useToast();

  const [data, setData] = useState({ items: [], pagination: null });
  const [policies, setPolicies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState({ search: "", paymentStatus: "" });
  const [page, setPage] = useState(1);

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({
    policyId: "",
    billingPeriod: "",
    paymentMethod: "BANK_TRANSFER",
    notes: "",
  });
  const [saving, setSaving] = useState(false);

  const [reloadKey, setReloadKey] = useState(0);
  const loadPayments = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api.get("/payments", {
        page,
        limit: 15,
        search: filters.search,
        paymentStatus: filters.paymentStatus,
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

  const selectedPolicy = policies.find((p) => String(p.id) === String(form.policyId)) || null;

  const handleCreate = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        policyId: Number(form.policyId),
        paymentMethod: form.paymentMethod,
      };
      if (form.billingPeriod.trim()) payload.billingPeriod = form.billingPeriod.trim();
      if (form.notes.trim()) payload.notes = form.notes.trim();

      await api.post("/payments", payload);
      showToast("Pending payment request created. Online payment coming soon.");
      setCreateOpen(false);
      setForm({ policyId: "", billingPeriod: "", paymentMethod: "BANK_TRANSFER", notes: "" });
      loadPayments();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleDownloadPdf = async (payment) => {
    try {
      await api.downloadFile(
        `/payments/${payment.id}/receipt`,
        `receipt-${payment.receiptNumber}.pdf`
      );
      showToast("Receipt PDF downloaded");
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handleExport = async () => {
    try {
      await api.downloadFile("/payments/export", "payments-export.csv", {
        search: filters.search,
        paymentStatus: filters.paymentStatus,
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
          <h2>Premium Payments</h2>
          <p className="page-subtitle">
            View premium requests, due periods, and verified payment receipts.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary" onClick={handleExport}>
            <DownloadIcon /> Export CSV
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>
            <PlusIcon /> Request Payment
          </button>
        </div>
      </div>

      <div className="alert-banner">
        <span>
          <strong>Online payment coming soon.</strong> New payment requests are always created as{" "}
          <strong>PENDING</strong> using the server-calculated installment amount. Manual marking
          as paid is disabled.
        </span>
      </div>

      <div className="card">
        <div className="toolbar">
          <div className="search-box">
            <SearchIcon />
            <input
              placeholder="Search receipt #, policy #, period..."
              value={filters.search}
              onChange={(e) => {
                setFilters((p) => ({ ...p, search: e.target.value }));
                setPage(1);
              }}
            />
          </div>
          <select
            value={filters.paymentStatus}
            onChange={(e) => {
              setFilters((p) => ({ ...p, paymentStatus: e.target.value }));
              setPage(1);
            }}
          >
            <option value="">All Statuses</option>
            <option value="PAID">Paid</option>
            <option value="PENDING">Pending</option>
            <option value="OVERDUE">Overdue</option>
          </select>
        </div>

        {loading ? (
          <LoadingState label="Loading payments..." />
        ) : data.items.length === 0 ? (
          <EmptyState
            icon={<CreditCardIcon size={32} />}
            title="No payments found"
            description="Create a pending payment request or adjust your filters."
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Receipt #</th>
                  <th>Policy / Customer</th>
                  <th>Period</th>
                  <th>Amount</th>
                  <th>Method</th>
                  <th>Date / Due</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((pay) => (
                  <tr key={pay.id}>
                    <td>
                      <div className="cell-primary mono">{pay.receiptNumber}</div>
                      {pay.transactionRef && <div className="cell-sub mono">{pay.transactionRef}</div>}
                    </td>
                    <td>
                      <div className="cell-primary">{pay.policy?.customer?.user?.name}</div>
                      <div className="cell-sub mono">{pay.policy?.policyNumber}</div>
                    </td>
                    <td className="mono">{pay.billingPeriod || "—"}</td>
                    <td style={{ fontWeight: 700 }}>{formatCurrency(pay.amount)}</td>
                    <td>{String(pay.paymentMethod).replace(/_/g, " ")}</td>
                    <td>
                      {formatDate(pay.paymentDate)}
                      {pay.dueDate && <div className="cell-sub">Due: {formatDate(pay.dueDate)}</div>}
                    </td>
                    <td><StatusBadge status={pay.paymentStatus} /></td>
                    <td>
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => handleDownloadPdf(pay)}
                        >
                          Summary PDF
                        </button>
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
          title="Create Pending Payment Request"
          onClose={() => setCreateOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setCreateOpen(false)}>
                Cancel
              </button>
              <button type="submit" form="payment-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Creating..." : "Create Pending Request"}
              </button>
            </>
          }
        >
          <div className="alert-banner" style={{ marginBottom: 14 }}>
            <span>
              Online payment coming soon. Status is locked to <strong>PENDING</strong> and the
              amount is calculated on the server from the selected policy.
            </span>
          </div>
          <form id="payment-form" onSubmit={handleCreate} className="form-grid">
            <div className="form-field full">
              <label>Active Policy</label>
              <select
                required
                value={form.policyId}
                onChange={(e) => setForm((prev) => ({ ...prev, policyId: e.target.value }))}
              >
                <option value="">Select active policy...</option>
                {policies.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.policyNumber} — {p.customer?.user?.name} ({p.billingCycle})
                  </option>
                ))}
              </select>
            </div>
            {selectedPolicy && (
              <div className="form-field full" style={{ fontSize: 13.5, color: "var(--text-secondary)" }}>
                Estimated server installment:{" "}
                <strong>{formatCurrency(computeInstallmentPreview(selectedPolicy))}</strong> (
                {selectedPolicy.billingCycle})
              </div>
            )}
            <div className="form-field">
              <label>Preferred Method</label>
              <select
                value={form.paymentMethod}
                onChange={(e) => setForm((p) => ({ ...p, paymentMethod: e.target.value }))}
              >
                <option value="BANK_TRANSFER">Bank Transfer</option>
                <option value="CARD">Card</option>
                <option value="UPI">UPI</option>
                <option value="CHECK">Check</option>
              </select>
            </div>
            <div className="form-field">
              <label>Billing Period (optional)</label>
              <input
                value={form.billingPeriod}
                onChange={(e) => setForm((p) => ({ ...p, billingPeriod: e.target.value }))}
                placeholder="YYYY, YYYY-MM, or YYYY-Q1"
              />
            </div>
            <div className="form-field full">
              <label>Notes (optional)</label>
              <textarea
                value={form.notes}
                onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))}
                placeholder="Optional reference note..."
              />
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
