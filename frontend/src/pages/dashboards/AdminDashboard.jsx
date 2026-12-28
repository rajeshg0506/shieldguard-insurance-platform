import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { useToast } from "../../context/ToastContext";
import { formatCurrency, formatDateTime, formatShortCurrency } from "../../utils/format";
import { ActivityIcon, AlertIcon, ShieldIcon, UsersIcon } from "../../components/Icons";
import { EmptyState, LoadingState } from "../../components/UI";

export default function AdminDashboard({ onNavigate, onUnreadChange }) {
  const { showToast } = useToast();
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    api
      .get("/dashboard/admin")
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

  if (loading) return <LoadingState label="Loading admin console..." />;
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
          <h2>Administration & Governance</h2>
          <p className="page-subtitle">Business totals, loss ratio, user/invitation governance, assignment queue, and security alerts.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary" onClick={() => onNavigate("customers")}>
            Assignment Queue ({stats.unassignedCustomersCount})
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onNavigate("admin")}>
            Users, Invites & Config
          </button>
        </div>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Collected Revenue</span>
            <span className="kpi-icon green"><ShieldIcon size={17} /></span>
          </div>
          <div className="kpi-value">{formatShortCurrency(stats.businessTotals.collectedRevenue)}</div>
          <div className="kpi-hint">Approved payouts: {formatCurrency(stats.businessTotals.approvedPayouts)}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Loss Ratio</span>
            <span className="kpi-icon amber"><ActivityIcon size={17} /></span>
          </div>
          <div className="kpi-value">{stats.lossRatio}%</div>
          <div className="kpi-hint">
            {stats.businessTotals.activePoliciesCount} active / {stats.businessTotals.totalPoliciesCount} total policies
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Users & Invites</span>
            <span className="kpi-icon blue"><UsersIcon size={17} /></span>
          </div>
          <div className="kpi-value">{stats.usersSummary.activeUsers}</div>
          <div className="kpi-hint">
            {stats.usersSummary.totalUsers} total • {stats.pendingInvitationsCount} pending invites
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Unassigned Queue</span>
            <span className="kpi-icon rose"><AlertIcon size={17} /></span>
          </div>
          <div className="kpi-value">{stats.unassignedCustomersCount}</div>
          <div className="kpi-hint">{stats.businessTotals.totalCustomers} total customers</div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3>Accounts by Role</h3>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate("admin")}>
              Manage
            </button>
          </div>
          <div className="card-body">
            <div style={{ display: "grid", gap: 10 }}>
              {Object.entries(stats.usersSummary.byRole || {}).map(([role, count]) => (
                <div key={role} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 12px", background: "var(--bg-subtle)", borderRadius: 8 }}>
                  <span className="mono" style={{ fontWeight: 600 }}>{role}</span>
                  <span className="badge badge-info">{count}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <h3>Recent Security Alerts</h3>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate("audit")}>
              Audit Logs
            </button>
          </div>
          {stats.securityAlerts.length === 0 ? (
            <EmptyState title="No security alerts" description="Failed logins, config edits, and deactivations appear here." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Event</th>
                    <th>Target</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.securityAlerts.map((a) => (
                    <tr key={a.id}>
                      <td><span className="badge badge-warn">{a.action}</span></td>
                      <td className="mono">{a.entityType}{a.entityId ? ` #${a.entityId}` : ""}</td>
                      <td style={{ fontSize: 12 }}>{formatDateTime(a.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
