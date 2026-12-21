import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { useToast } from "../context/ToastContext";
import { formatCurrency, formatDate } from "../utils/format";
import { CheckIcon, CreditCardIcon, DownloadIcon, PlusIcon, SearchIcon } from "../components/Icons";
import { EmptyState, LoadingState, Modal, Pagination, StatusBadge } from "../components/UI";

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
    amount: "",
    paymentStatus: "PAID",
    paymentMethod: "CARD",
    dueDate: "",
    transactionRef: "",
    notes: "",
  });

  const [payTarget, setPayTarget] = useState(null);
  const [payForm, setPayForm] = useState({ paymentMethod: "CARD", transactionRef: "" });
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
      api.get("/policies", { limit: 100 }),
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
      await api.post("/payments", {
        policyId: Number(form.policyId),
        amount: Number(form.amount),
        paymentStatus: form.paymentStatus,
        paymentMethod: form.paymentMethod,
        dueDate: form.dueDate || null,
        transactionRef: form.transactionRef || null,
        notes: form.notes || null,
      });
      showToast("Payment recorded");
      setCreateOpen(false);
      loadPayments();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleMarkPaid = async (e) => {
    e.preventDefault();
    if (!payTarget) return;
    setSaving(true);
    try {
      await api.patch(`/payments/${payTarget.id}/pay`, {
        paymentMethod: payForm.paymentMethod,
        transactionRef: payForm.transactionRef || null,
      });
      showToast("Payment marked as PAID");
      setPayTarget(null);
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
          <p className="page-subtitle">Record premium payments, track overdue balances, and issue PDF receipts.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary" onClick={handleExport}>
            <DownloadIcon /> Export CSV
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>
            <PlusIcon /> Record Payment
          </button>
        </div>
      </div>

      <div className="card">
        <div className="toolbar">
          <div className="search-box">
            <SearchIcon />
            <input
              placeholder="Search receipt #, policy #, txn ref..."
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
            description="Record a premium payment or adjust your filters."
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Receipt #</th>
                  <th>Policy / Customer</th>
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
                    <td style={{ fontWeight: 700 }}>{formatCurrency(pay.amount)}</td>
                    <td>{String(pay.paymentMethod).replace(/_/g, " ")}</td>
                    <td>
                      {formatDate(pay.paymentDate)}
                      {pay.dueDate && <div className="cell-sub">Due: {formatDate(pay.dueDate)}</div>}
                    </td>
                    <td><StatusBadge status={pay.paymentStatus} /></td>
                    <td>
                      <div className="row-actions">
                        {pay.paymentStatus !== "PAID" && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => {
                              setPayTarget(pay);
                              setPayForm({ paymentMethod: pay.paymentMethod || "CARD", transactionRef: "" });
                            }}
                          >
                            <CheckIcon size={13} /> Mark Paid
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => handleDownloadPdf(pay)}
                        >
                          Receipt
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
          title="Record Premium Payment"
          onClose={() => setCreateOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setCreateOpen(false)}>
                Cancel
              </button>
              <button type="submit" form="payment-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Saving..." : "Record Payment"}
              </button>
            </>
          }
        >
          <form id="payment-form" onSubmit={handleCreate} className="form-grid">
            <div className="form-field full">
              <label>Policy</label>
              <select
                required
                value={form.policyId}
                onChange={(e) => {
                  const chosen = policies.find((p) => String(p.id) === e.target.value);
                  setForm((prev) => ({
                    ...prev,
                    policyId: e.target.value,
                    amount: chosen ? chosen.premiumAmount : prev.amount,
                  }));
                }}
              >
                <option value="">Select policy...</option>
                {policies.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.policyNumber} — {p.customer?.user?.name} ({formatCurrency(p.premiumAmount)})
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label>Amount ($)</label>
              <input
                type="number"
                required
                min="0.01"
                step="0.01"
                value={form.amount}
                onChange={(e) => setForm((p) => ({ ...p, amount: e.target.value }))}
              />
            </div>
            <div className="form-field">
              <label>Status</label>
              <select
                value={form.paymentStatus}
                onChange={(e) => setForm((p) => ({ ...p, paymentStatus: e.target.value }))}
              >
                <option value="PAID">Paid</option>
                <option value="PENDING">Pending</option>
              </select>
            </div>
            <div className="form-field">
              <label>Method</label>
              <select
                value={form.paymentMethod}
                onChange={(e) => setForm((p) => ({ ...p, paymentMethod: e.target.value }))}
              >
                <option value="CARD">Card</option>
                <option value="BANK_TRANSFER">Bank Transfer</option>
                <option value="UPI">UPI</option>
                <option value="CASH">Cash</option>
                <option value="CHECK">Check</option>
              </select>
            </div>
            <div className="form-field">
              <label>Due Date (optional)</label>
              <input
                type="date"
                value={form.dueDate}
                onChange={(e) => setForm((p) => ({ ...p, dueDate: e.target.value }))}
              />
            </div>
            <div className="form-field full">
              <label>Transaction Reference (optional)</label>
              <input
                value={form.transactionRef}
                onChange={(e) => setForm((p) => ({ ...p, transactionRef: e.target.value }))}
                placeholder="TXN-..."
              />
            </div>
          </form>
        </Modal>
      )}

      {payTarget && (
        <Modal
          title={`Mark Payment Paid — ${payTarget.receiptNumber}`}
          onClose={() => setPayTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setPayTarget(null)}>
                Cancel
              </button>
              <button type="submit" form="mark-paid-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Confirming..." : "Confirm Payment"}
              </button>
            </>
          }
        >
          <form id="mark-paid-form" onSubmit={handleMarkPaid} className="form-grid">
            <div className="form-field">
              <label>Payment Method</label>
              <select
                value={payForm.paymentMethod}
                onChange={(e) => setPayForm((p) => ({ ...p, paymentMethod: e.target.value }))}
              >
                <option value="CARD">Card</option>
                <option value="BANK_TRANSFER">Bank Transfer</option>
                <option value="UPI">UPI</option>
                <option value="CASH">Cash</option>
                <option value="CHECK">Check</option>
              </select>
            </div>
            <div className="form-field">
              <label>Transaction Ref</label>
              <input
                value={payForm.transactionRef}
                onChange={(e) => setPayForm((p) => ({ ...p, transactionRef: e.target.value }))}
                placeholder="Reference ID"
              />
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
