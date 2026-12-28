import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { useToast } from "../../context/ToastContext";
import { formatCurrency, formatDate, formatShortCurrency } from "../../utils/format";
import { AlertIcon, CreditCardIcon, FileTextIcon, FolderIcon, ShieldIcon } from "../../components/Icons";
import { EmptyState, LoadingState, StatusBadge } from "../../components/UI";

export default function CustomerDashboard({ onNavigate, onUnreadChange }) {
  const { showToast } = useToast();
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    api
      .get("/dashboard/customer")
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

  if (loading) return <LoadingState label="Loading your policyholder summary..." />;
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
          <h2>My Insurance Overview</h2>
          <p className="page-subtitle">Your active cover, upcoming renewals, premium due, and claim timeline.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary" onClick={() => onNavigate("proposals")}>
            New Proposal
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onNavigate("claims")}>
            Submit Claim
          </button>
        </div>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Active Cover</span>
            <span className="kpi-icon green"><ShieldIcon size={17} /></span>
          </div>
          <div className="kpi-value">{formatShortCurrency(stats.activeCover)}</div>
          <div className="kpi-hint">{formatCurrency(stats.activeCover)} total sum insured</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Active Policies</span>
            <span className="kpi-icon blue"><FileTextIcon size={17} /></span>
          </div>
          <div className="kpi-value">{stats.activePoliciesCount}</div>
          <div className="kpi-hint">{stats.upcomingRenewals.length} renewing within 30 days</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Next Premium Due</span>
            <span className="kpi-icon amber"><CreditCardIcon size={17} /></span>
          </div>
          <div className="kpi-value">
            {stats.nextPremiumDue ? formatCurrency(stats.nextPremiumDue.amount) : "None"}
          </div>
          <div className="kpi-hint">
            {stats.nextPremiumDue
              ? `Due ${formatDate(stats.nextPremiumDue.dueDate)} (${stats.nextPremiumDue.policyNumber})`
              : "All current installments settled"}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Open / Recent Claims</span>
            <span className="kpi-icon rose"><AlertIcon size={17} /></span>
          </div>
          <div className="kpi-value">{stats.claimTimeline.length}</div>
          <div className="kpi-hint">Track every adjudication milestone</div>
        </div>
      </div>

      {stats.nextPremiumDue && (
        <div className="alert-banner" style={{ marginBottom: 18 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, width: "100%", flexWrap: "wrap" }}>
            <span>
              Next premium due: <strong>{formatCurrency(stats.nextPremiumDue.amount)}</strong> for{" "}
              <span className="mono">{stats.nextPremiumDue.policyNumber}</span> (Period{" "}
              <span className="mono">{stats.nextPremiumDue.billingPeriod || "—"}</span>) —{" "}
              <StatusBadge status={stats.nextPremiumDue.paymentStatus} />.{" "}
              <em>Online payment coming soon.</em>
            </span>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onNavigate("payments")}>
              Pay Now (View Request)
            </button>
          </div>
        </div>
      )}

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3>Claim Progress Timeline</h3>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate("claims")}>
              View all
            </button>
          </div>
          {stats.claimTimeline.length === 0 ? (
            <EmptyState title="No claims filed" description="Submitted claims will appear here with status milestones." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Claim</th>
                    <th>Amount</th>
                    <th>Timeline</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.claimTimeline.map((c) => (
                    <tr key={c.id}>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <div className="cell-primary mono" style={{ whiteSpace: "nowrap" }}>{c.claimNumber}</div>
                        <div className="cell-sub mono" style={{ whiteSpace: "nowrap" }}>{c.policyNumber}</div>
                      </td>
                      <td>
                        <div>{formatCurrency(c.claimAmount)}</div>
                        {c.approvedAmount != null && (
                          <div className="cell-sub">Approved: {formatCurrency(c.approvedAmount)}</div>
                        )}
                      </td>
                      <td style={{ fontSize: 12 }}>
                        <div>Filed: {formatDate(c.submissionDate)}</div>
                        {c.reviewedAt && <div>Reviewed: {formatDate(c.reviewedAt)}</div>}
                        {c.paidAt && <div>Paid: {formatDate(c.paidAt)}</div>}
                      </td>
                      <td><StatusBadge status={c.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-header">
            <h3>Upcoming Renewals & Documents</h3>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate("documents")}>
              Documents
            </button>
          </div>
          <div className="card-body">
            <h4 style={{ fontSize: 13.5, marginBottom: 8 }}>Renewals within 30 days</h4>
            {stats.upcomingRenewals.length === 0 ? (
              <p className="form-hint" style={{ marginBottom: 16 }}>No policies expiring in the next 30 days.</p>
            ) : (
              <div style={{ display: "grid", gap: 8, marginBottom: 18 }}>
                {stats.upcomingRenewals.map((r) => (
                  <div key={r.id} style={{ display: "flex", justifyContent: "space-between", fontSize: 13, padding: "8px 10px", background: "var(--bg-subtle)", borderRadius: 8 }}>
                    <div>
                      <strong className="mono">{r.policyNumber}</strong> ({r.policyType})
                      <div className="cell-sub">Ends {formatDate(r.endDate)}</div>
                    </div>
                    <div style={{ textAlign: "right" }}>
                      <strong>{r.daysRemaining}d left</strong>
                      <div className="cell-sub">{formatCurrency(r.premiumAmount)}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <h4 style={{ fontSize: 13.5, marginBottom: 8 }}>Recent Documents</h4>
            {stats.documents.length === 0 ? (
              <p className="form-hint" style={{ marginBottom: 16 }}>No documents uploaded yet.</p>
            ) : (
              <div style={{ display: "grid", gap: 6, marginBottom: 18 }}>
                {stats.documents.map((d) => (
                  <div key={d.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                    <FolderIcon size={15} />
                    <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.fileName}</span>
                    <span className="cell-sub">{d.category}</span>
                  </div>
                ))}
              </div>
            )}

            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12, fontSize: 13, color: "var(--text-secondary)" }}>
              <strong>{stats.supportSummary?.channel}</strong> — {stats.supportSummary?.email} ({stats.supportSummary?.hours})
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
