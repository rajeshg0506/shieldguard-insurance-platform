import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { useToast } from "../../context/ToastContext";
import { formatCurrency, formatDate } from "../../utils/format";
import { AlertIcon, ShieldIcon } from "../../components/Icons";
import { EmptyState, LoadingState, StatusBadge } from "../../components/UI";

export default function ClaimsOfficerDashboard({ onNavigate, onUnreadChange }) {
  const { showToast } = useToast();
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    api
      .get("/dashboard/claims-officer")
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
  }, [onUnreadChange, showToast]);

  if (loading) return <LoadingState label="Loading claims queue..." />;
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
          <h2>Claims Adjudication Desk</h2>
          <p className="page-subtitle">
            Open claims by age and amount, SLA turnaround timers (72h target), and fraud heuristic flags.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-primary" onClick={() => onNavigate("claims")}>
            Open Claims Queue
          </button>
        </div>
      </div>

      <div className="kpi-grid" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Pending Intake</span>
            <span className="kpi-icon amber"><AlertIcon size={17} /></span>
          </div>
          <div className="kpi-value">{stats.pendingCount}</div>
          <div className="kpi-hint">{stats.claimQueue.length} total open claims</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Second Approval Needed</span>
            <span className="kpi-icon rose"><ShieldIcon size={17} /></span>
          </div>
          <div className="kpi-value">{stats.awaitingSecondApprovalCount}</div>
          <div className="kpi-hint">Must be verified by a different officer</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Single Approval Limit</span>
            <span className="kpi-icon blue"><ShieldIcon size={17} /></span>
          </div>
          <div className="kpi-value">{formatCurrency(stats.singleApprovalLimit)}</div>
          <div className="kpi-hint">Applies to newly created claims</div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3>Claims Queue by Age & Amount</h3>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate("claims")}>
            Review Claims
          </button>
        </div>
        {stats.claimQueue.length === 0 ? (
          <EmptyState title="No open claims" description="All claims have been adjudicated." />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Claim #</th>
                  <th>Customer / Policy</th>
                  <th>Requested</th>
                  <th>Age / SLA</th>
                  <th>Fraud Flags</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {stats.claimQueue.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <div className="cell-primary mono">{c.claimNumber}</div>
                      <div className="cell-sub">{formatDate(c.submissionDate)}</div>
                    </td>
                    <td>
                      <div className="cell-primary">{c.customerName}</div>
                      <div className="cell-sub mono">{c.policyNumber}</div>
                    </td>
                    <td style={{ fontWeight: 600 }}>{formatCurrency(c.claimAmount)}</td>
                    <td>
                      <div>{c.ageDays}d old</div>
                      <span className={`badge ${c.slaBreached ? "badge-danger" : "badge-info"}`}>
                        {c.slaBreached
                          ? c.slaHoursRemaining < 0
                            ? `${Math.abs(c.slaHoursRemaining)}h overdue`
                            : "Due now"
                          : `${c.slaHoursRemaining}h left`}
                      </span>
                    </td>
                    <td>
                      {c.fraudFlags.length === 0 ? (
                        <span className="badge badge-neutral">CLEAR</span>
                      ) : (
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                          {c.fraudFlags.map((f) => (
                            <span key={f} className="badge badge-danger">{f.replace(/_/g, " ")}</span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td><StatusBadge status={c.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
