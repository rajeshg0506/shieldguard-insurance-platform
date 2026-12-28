import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { useToast } from "../../context/ToastContext";
import { formatCurrency, formatDate, formatShortCurrency } from "../../utils/format";
import { AlertIcon, CreditCardIcon, FileTextIcon, UsersIcon } from "../../components/Icons";
import { EmptyState, LoadingState, StatusBadge } from "../../components/UI";

export default function AgentDashboard({ onNavigate, onUnreadChange }) {
  const { showToast } = useToast();
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    api
      .get("/dashboard/agent")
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

  if (loading) return <LoadingState label="Loading agent workspace..." />;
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
          <h2>Agent Portfolio</h2>
          <p className="page-subtitle">Assigned customers only, pending proposals, renewals, lapsed policies, and commission.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary" onClick={() => onNavigate("commissions")}>
            My Commissions
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onNavigate("proposals")}>
            Submit Proposal
          </button>
        </div>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">My Customers</span>
            <span className="kpi-icon blue"><UsersIcon size={17} /></span>
          </div>
          <div className="kpi-value">{stats.myCustomersCount}</div>
          <div className="kpi-hint">Strictly assigned accounts</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Pending Proposals</span>
            <span className="kpi-icon amber"><FileTextIcon size={17} /></span>
          </div>
          <div className="kpi-value">{stats.pendingProposals.length}</div>
          <div className="kpi-hint">Awaiting underwriting decision</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Renewals Due (30d)</span>
            <span className="kpi-icon rose"><AlertIcon size={17} /></span>
          </div>
          <div className="kpi-value">{stats.renewalsToFollowUp.length}</div>
          <div className="kpi-hint">{stats.lapsedPolicies.length} lapsed policies</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Total Commission</span>
            <span className="kpi-icon green"><CreditCardIcon size={17} /></span>
          </div>
          <div className="kpi-value">{formatShortCurrency(stats.commissionSummary.totalEarned)}</div>
          <div className="kpi-hint">{stats.commissionSummary.entriesCount} earned entries (read-only)</div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3>Pending Proposals</h3>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate("proposals")}>
              Manage
            </button>
          </div>
          {stats.pendingProposals.length === 0 ? (
            <EmptyState title="No pending proposals" description="Proposals submitted for assigned customers appear here." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Proposal #</th>
                    <th>Customer</th>
                    <th>Coverage</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.pendingProposals.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <div className="cell-primary mono">{p.proposalNumber}</div>
                        <div className="cell-sub">{p.policyType}</div>
                      </td>
                      <td>{p.customerName}</td>
                      <td>{formatCurrency(p.requestedCoverage)}</td>
                      <td><StatusBadge status={p.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-header">
            <h3>Renewals & Lapsed Follow-ups</h3>
          </div>
          <div className="card-body">
            <h4 style={{ fontSize: 13.5, marginBottom: 8 }}>Renewals to Follow Up</h4>
            {stats.renewalsToFollowUp.length === 0 ? (
              <p className="form-hint" style={{ marginBottom: 16 }}>No renewals due within 30 days.</p>
            ) : (
              <div style={{ display: "grid", gap: 8, marginBottom: 16 }}>
                {stats.renewalsToFollowUp.map((r) => (
                  <div key={r.id} style={{ display: "flex", justifyContent: "space-between", fontSize: 13, padding: "8px 10px", background: "var(--bg-subtle)", borderRadius: 8 }}>
                    <div>
                      <strong className="mono">{r.policyNumber}</strong> — {r.customerName}
                      <div className="cell-sub">{r.policyType} • Ends {formatDate(r.endDate)}</div>
                    </div>
                    <span className="badge badge-warn">{r.daysRemaining}d</span>
                  </div>
                ))}
              </div>
            )}

            <h4 style={{ fontSize: 13.5, marginBottom: 8 }}>Lapsed Policies</h4>
            {stats.lapsedPolicies.length === 0 ? (
              <p className="form-hint">No lapsed policies in your assigned portfolio.</p>
            ) : (
              <div style={{ display: "grid", gap: 8 }}>
                {stats.lapsedPolicies.map((l) => (
                  <div key={l.id} style={{ display: "flex", justifyContent: "space-between", fontSize: 13, padding: "8px 10px", background: "var(--danger-bg)", borderRadius: 8 }}>
                    <div>
                      <strong className="mono">{l.policyNumber}</strong> — {l.customerName}
                      <div className="cell-sub">Expired {formatDate(l.endDate)}</div>
                    </div>
                    <span className="badge badge-danger">LAPSED</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
