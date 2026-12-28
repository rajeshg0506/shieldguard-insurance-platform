import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { useToast } from "../../context/ToastContext";
import { formatCurrency, formatDate, formatShortCurrency } from "../../utils/format";
import { AlertIcon, CheckIcon, CreditCardIcon, RefreshIcon } from "../../components/Icons";
import { EmptyState, LoadingState } from "../../components/UI";

export default function FinanceDashboard({ onNavigate, onUnreadChange }) {
  const { showToast } = useToast();
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [runningRecon, setRunningRecon] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api
      .get("/dashboard/finance")
      .then((res) => {
        if (cancelled) return;
        setStats(res.data);
        onUnreadChange?.(res.data?.unreadNotifications || 0);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err.message);
          showToast(err.message, "error");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onUnreadChange, reloadKey, showToast]);

  const handleRunReconciliation = async () => {
    setRunningRecon(true);
    try {
      const res = await api.post("/reconciliation/run", {});
      showToast(res.message || "Reconciliation completed");
      setReloadKey((k) => k + 1);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setRunningRecon(false);
    }
  };

  if (loading) return <LoadingState label="Loading finance overview..." />;
  if (error || !stats) {
    return (
      <div className="card">
        <EmptyState title="Unable to load dashboard" description={error || "Please try again."} />
      </div>
    );
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>Finance & Treasury</h2>
          <p className="page-subtitle">Verified collections, two-person offline payment verifications, payouts, refunds, and mismatches.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary" disabled={runningRecon} onClick={handleRunReconciliation}>
            {runningRecon ? "Running..." : "Run Reconciliation"}
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => onNavigate("claims")}>
            Claim Payouts
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onNavigate("payments")}>
            Payments & Verify
          </button>
        </div>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Verified Collections</span>
            <span className="kpi-icon green"><CreditCardIcon size={17} /></span>
          </div>
          <div className="kpi-value">{formatShortCurrency(stats.collectionsTotal)}</div>
          <div className="kpi-hint">{stats.unreconciledPaidCount} paid awaiting reconciliation</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Pending Verifications</span>
            <span className="kpi-icon amber"><CheckIcon size={17} /></span>
          </div>
          <div className="kpi-value">{stats.pendingVerificationQueue.length}</div>
          <div className="kpi-hint">Offline payments needing a second Finance user</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Approved Payouts Due</span>
            <span className="kpi-icon blue"><RefreshIcon size={17} /></span>
          </div>
          <div className="kpi-value">{stats.approvedUnpaidClaims.length}</div>
          <div className="kpi-hint">Claims approved & ready for disbursement</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Refunds / Mismatches</span>
            <span className="kpi-icon rose"><AlertIcon size={17} /></span>
          </div>
          <div className="kpi-value">{formatShortCurrency(stats.refundsSummary.totalRefunded)}</div>
          <div className="kpi-hint">
            {stats.refundsSummary.count} refunds • {stats.reconciliationMismatches.length} mismatches
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3>Offline Verification Queue</h3>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate("payments")}>
              Manage
            </button>
          </div>
          {stats.pendingVerificationQueue.length === 0 ? (
            <EmptyState title="No offline payments pending" description="Recorded cheque or bank transfers awaiting a verifier show up here." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Receipt #</th>
                    <th>Customer / Ref</th>
                    <th>Amount</th>
                    <th>Method</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.pendingVerificationQueue.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <div className="cell-primary mono">{p.receiptNumber}</div>
                        <div className="cell-sub mono">{p.billingPeriod}</div>
                      </td>
                      <td>
                        <div className="cell-primary">{p.customerName}</div>
                        <div className="cell-sub mono">{p.transactionRef || "Missing ref"}</div>
                      </td>
                      <td style={{ fontWeight: 600 }}>{formatCurrency(p.amount)}</td>
                      <td>{String(p.paymentMethod).replace(/_/g, " ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-header">
            <h3>Approved Claims Pending Payout</h3>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate("claims")}>
              Open Claims
            </button>
          </div>
          {stats.approvedUnpaidClaims.length === 0 ? (
            <EmptyState title="All approved claims paid" description="Approved claims without a payout reference appear here." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Claim #</th>
                    <th>Customer</th>
                    <th>Approved</th>
                    <th>Reviewed</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.approvedUnpaidClaims.map((c) => (
                    <tr key={c.id}>
                      <td>
                        <div className="cell-primary mono">{c.claimNumber}</div>
                        <div className="cell-sub mono">{c.policyNumber}</div>
                      </td>
                      <td>{c.customerName}</td>
                      <td style={{ fontWeight: 600 }}>{formatCurrency(c.amount)}</td>
                      <td>{formatDate(c.reviewedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {stats.reconciliationMismatches.length > 0 && (
        <div className="card">
          <div className="card-header">
            <h3>Reconciliation Mismatches ({stats.reconciliationMismatches.length})</h3>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Receipt #</th>
                  <th>Amount</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {stats.reconciliationMismatches.map((m) => (
                  <tr key={m.id}>
                    <td className="mono">{m.receiptNumber}</td>
                    <td>{formatCurrency(m.amount)}</td>
                    <td><span className="badge badge-danger">{m.reason.replace(/_/g, " ")}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
