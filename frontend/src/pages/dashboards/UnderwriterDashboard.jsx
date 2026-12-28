import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { useToast } from "../../context/ToastContext";
import { formatCurrency, formatDate } from "../../utils/format";
import { AlertIcon, FileTextIcon, ShieldIcon } from "../../components/Icons";
import { EmptyState, LoadingState, StatusBadge } from "../../components/UI";

export default function UnderwriterDashboard({ onNavigate, onUnreadChange }) {
  const { showToast } = useToast();
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    api
      .get("/dashboard/underwriter")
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

  if (loading) return <LoadingState label="Loading underwriting queue..." />;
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
          <h2>Underwriting Queue</h2>
          <p className="page-subtitle">Proposals ordered oldest-first with automated risk flags. Only Underwriters can issue policies.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary" onClick={() => onNavigate("policies")}>
            Policies
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onNavigate("proposals")}>
            Review Proposals
          </button>
        </div>
      </div>

      <div className="kpi-grid" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Pending Decision</span>
            <span className="kpi-icon amber"><AlertIcon size={17} /></span>
          </div>
          <div className="kpi-value">{stats.totalPending}</div>
          <div className="kpi-hint">Oldest proposals prioritized first</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Info Requested</span>
            <span className="kpi-icon blue"><FileTextIcon size={17} /></span>
          </div>
          <div className="kpi-value">{stats.infoRequestedCount}</div>
          <div className="kpi-hint">Awaiting applicant response</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Active Policies</span>
            <span className="kpi-icon green"><ShieldIcon size={17} /></span>
          </div>
          <div className="kpi-value">{stats.activePoliciesCount}</div>
          <div className="kpi-hint">Currently in force</div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3>Proposal Risk Queue ({stats.proposalQueue.length})</h3>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate("proposals")}>
            Open full queue
          </button>
        </div>
        {stats.proposalQueue.length === 0 ? (
          <EmptyState title="Queue is clear" description="No proposals are currently awaiting underwriting review." />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Proposal #</th>
                  <th>Applicant</th>
                  <th>Coverage</th>
                  <th>Est. Premium</th>
                  <th>Age</th>
                  <th>Risk Flags</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {stats.proposalQueue.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <div className="cell-primary mono">{p.proposalNumber}</div>
                      <div className="cell-sub">{p.policyType} • {formatDate(p.createdAt)}</div>
                    </td>
                    <td>{p.customerName}</td>
                    <td>{formatCurrency(p.requestedCoverage)}</td>
                    <td>{formatCurrency(p.estimatedPremium)}</td>
                    <td>{p.ageDays}d</td>
                    <td>
                      {p.riskFlags.length === 0 ? (
                        <span className="badge badge-neutral">STANDARD</span>
                      ) : (
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                          {p.riskFlags.map((flag) => (
                            <span key={flag} className="badge badge-warn">{flag.replace(/_/g, " ")}</span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td><StatusBadge status={p.status} /></td>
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
