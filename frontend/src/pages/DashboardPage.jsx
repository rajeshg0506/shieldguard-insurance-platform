import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { formatCurrency, formatDate } from "../utils/format";
import { BreakdownBars, RevenueClaimsChart } from "../components/Charts";
import { AlertIcon, CreditCardIcon, FileTextIcon, RefreshIcon, ShieldIcon, UsersIcon } from "../components/Icons";
import { EmptyState, LoadingState, StatusBadge } from "../components/UI";

export default function DashboardPage({ onNavigate, onUnreadChange }) {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const [reloadKey, setReloadKey] = useState(0);
  const loadStats = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .get("/dashboard")
      .then((res) => {
        if (cancelled) return;
        setData(res.data);
        onUnreadChange?.(res.data?.summary?.unreadNotifications || 0);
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
  }, [onUnreadChange, reloadKey, showToast]);

  if (loading && !data) return <LoadingState label="Loading dashboard metrics..." />;
  if (!data) {
    return (
      <EmptyState
        title="Could not load dashboard"
        description="Verify the backend API and database are running."
        action={
          <button type="button" className="btn btn-primary" onClick={loadStats}>
            Retry
          </button>
        }
      />
    );
  }

  const { summary, breakdowns, monthlySeries, upcomingRenewals, overduePayments, recentClaims, recentPayments } = data;
  const isStaff = user?.role === "ADMIN" || user?.role === "AGENT";

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>Welcome back, {user?.name?.split(" ")[0]}</h2>
          <p className="page-subtitle">
            Real-time snapshot of policies, claims, premiums, and renewals.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={loadStats}>
            <RefreshIcon /> Refresh
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onNavigate("plans")}>
            Get Instant Quote
          </button>
        </div>
      </div>

      {(summary.expiringSoonCount > 0 || summary.overdueCount > 0) && (
        <div className="alert-banner">
          <span>
            <strong>Attention needed:</strong>{" "}
            {summary.expiringSoonCount > 0 && `${summary.expiringSoonCount} policy renewal(s) due within 30 days`}
            {summary.expiringSoonCount > 0 && summary.overdueCount > 0 && " • "}
            {summary.overdueCount > 0 && `${summary.overdueCount} overdue premium payment(s) (${formatCurrency(summary.overdueRevenue)})`}
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => onNavigate(summary.overdueCount > 0 ? "payments" : "policies")}
          >
            Review Now
          </button>
        </div>
      )}

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Active Policies</span>
            <span className="kpi-icon green">
              <FileTextIcon size={18} />
            </span>
          </div>
          <div className="kpi-value">{summary.activePolicies}</div>
          <div className="kpi-hint">
            {summary.totalPolicies} total • {summary.expiringSoonCount} expiring in 30d
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Total Active Coverage</span>
            <span className="kpi-icon blue">
              <ShieldIcon size={18} />
            </span>
          </div>
          <div className="kpi-value">{formatCurrency(summary.totalCoverage)}</div>
          <div className="kpi-hint">
            {isStaff ? `${summary.totalCustomers} policyholders` : `Annualized premium: ${formatCurrency(summary.activePremiumVolume)}`}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">Collected Revenue</span>
            <span className="kpi-icon green">
              <CreditCardIcon size={18} />
            </span>
          </div>
          <div className="kpi-value">{formatCurrency(summary.collectedRevenue)}</div>
          <div className="kpi-hint">
            Pending: {formatCurrency(summary.pendingRevenue)} • Overdue: {formatCurrency(summary.overdueRevenue)}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-label">{isStaff ? "Open Claims & Loss Ratio" : "Open Claims"}</span>
            <span className="kpi-icon amber">
              <AlertIcon size={18} />
            </span>
          </div>
          <div className="kpi-value">{summary.openClaims}</div>
          <div className="kpi-hint">
            {isStaff
              ? `Loss ratio: ${summary.lossRatio}% • Payouts: ${formatCurrency(summary.totalApprovedPayout)}`
              : `${summary.totalClaims} submitted • Approved: ${formatCurrency(summary.totalApprovedPayout)}`}
          </div>
        </div>
      </div>

      <div className="grid-chart">
        <div className="card">
          <div className="card-header">
            <h3>Revenue vs. Claims (Last 6 Months)</h3>
            <UsersIcon size={16} />
          </div>
          <div className="card-body">
            <RevenueClaimsChart series={monthlySeries} />
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <h3>Claims by Status</h3>
          </div>
          <div className="card-body">
            <BreakdownBars
              items={[
                { key: "PENDING", label: "Pending", value: breakdowns.claimsByStatus.PENDING || 0 },
                { key: "UNDER_REVIEW", label: "Under Review", value: breakdowns.claimsByStatus.UNDER_REVIEW || 0 },
                { key: "APPROVED", label: "Approved", value: breakdowns.claimsByStatus.APPROVED || 0 },
                { key: "REJECTED", label: "Rejected", value: breakdowns.claimsByStatus.REJECTED || 0 },
              ]}
              colors={{
                PENDING: "#d97706",
                UNDER_REVIEW: "#2563eb",
                APPROVED: "#059669",
                REJECTED: "#e11d48",
              }}
            />
            <div style={{ marginTop: 22, paddingTop: 16, borderTop: "1px solid var(--border)" }}>
              <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 10 }}>
                Policies by Category
              </div>
              <BreakdownBars
                items={(breakdowns.policiesByType || []).map((t) => ({
                  key: t.type,
                  label: t.type,
                  value: t.count,
                }))}
              />
            </div>
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3>Upcoming Renewals (30 Days)</h3>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate("policies")}>
              View all
            </button>
          </div>
          {upcomingRenewals.length === 0 ? (
            <EmptyState title="No urgent renewals" description="All active policies have 30+ days remaining." />
          ) : (
            <div className="compact-list">
              {upcomingRenewals.map((item) => (
                <div key={item.id} className="compact-item">
                  <div>
                    <div className="cell-primary">
                      {item.policyNumber} • {item.policyType}
                    </div>
                    <div className="cell-sub">
                      {item.customerName} • Expires {formatDate(item.endDate)}
                    </div>
                  </div>
                  <span className="badge badge-warn">{item.daysRemaining}d left</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-header">
            <h3>Overdue Payments</h3>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate("payments")}>
              View all
            </button>
          </div>
          {overduePayments.length === 0 ? (
            <EmptyState title="All caught up" description="There are no overdue premium payments." />
          ) : (
            <div className="compact-list">
              {overduePayments.map((item) => (
                <div key={item.id} className="compact-item">
                  <div>
                    <div className="cell-primary">
                      {item.receiptNumber} • {formatCurrency(item.amount)}
                    </div>
                    <div className="cell-sub">
                      {item.customerName} • {item.policyNumber}
                    </div>
                  </div>
                  <StatusBadge status="OVERDUE" />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3>Recent Claims</h3>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate("claims")}>
              Manage
            </button>
          </div>
          {recentClaims.length === 0 ? (
            <EmptyState title="No claims yet" />
          ) : (
            <div className="compact-list">
              {recentClaims.map((c) => (
                <div key={c.id} className="compact-item">
                  <div>
                    <div className="cell-primary">
                      {c.claimNumber} • {formatCurrency(c.claimAmount)}
                    </div>
                    <div className="cell-sub">
                      {c.customerName} • {c.policyNumber} • {formatDate(c.submissionDate)}
                    </div>
                  </div>
                  <StatusBadge status={c.status} />
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-header">
            <h3>Recent Payments</h3>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate("payments")}>
              Manage
            </button>
          </div>
          {recentPayments.length === 0 ? (
            <EmptyState title="No payments yet" />
          ) : (
            <div className="compact-list">
              {recentPayments.map((p) => (
                <div key={p.id} className="compact-item">
                  <div>
                    <div className="cell-primary">
                      {p.receiptNumber} • {formatCurrency(p.amount)}
                    </div>
                    <div className="cell-sub">
                      {p.customerName} • {p.policyNumber} • {formatDate(p.paymentDate)}
                    </div>
                  </div>
                  <StatusBadge status={p.paymentStatus} />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
