import { useEffect, useState } from "react";
import { api } from "../api/client";
import { useToast } from "../context/ToastContext";
import { ActivityIcon, SearchIcon } from "../components/Icons";
import { EmptyState, LoadingState, Pagination } from "../components/UI";

export default function AuditLogsPage() {
  const { showToast } = useToast();
  const [data, setData] = useState({ items: [], pagination: null });
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [entityType, setEntityType] = useState("");
  const [page, setPage] = useState(1);

  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api
      .get("/audit-logs", { page, limit: 25, search, entityType })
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
  }, [entityType, page, reloadKey, search, showToast]);
  void setReloadKey;

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>Audit Logs</h2>
          <p className="page-subtitle">Immutable trail of logins, policy changes, claim decisions, and file events.</p>
        </div>
      </div>

      <div className="card">
        <div className="toolbar">
          <div className="search-box">
            <SearchIcon />
            <input
              placeholder="Search action, actor, email..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <select
            value={entityType}
            onChange={(e) => {
              setEntityType(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All Entities</option>
            <option value="User">User / Auth</option>
            <option value="Customer">Customer</option>
            <option value="Policy">Policy</option>
            <option value="Claim">Claim</option>
            <option value="PremiumPayment">Payment</option>
            <option value="Document">Document</option>
            <option value="PolicyPlan">Plan</option>
          </select>
        </div>

        {loading ? (
          <LoadingState label="Loading audit trail..." />
        ) : data.items.length === 0 ? (
          <EmptyState icon={<ActivityIcon size={32} />} title="No audit events found" />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Action</th>
                  <th>Actor</th>
                  <th>Entity</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((log) => (
                  <tr key={log.id}>
                    <td className="mono">{new Date(log.createdAt).toLocaleString()}</td>
                    <td><span className="badge badge-neutral mono">{log.action}</span></td>
                    <td>
                      <div className="cell-primary">{log.actor?.name || "System"}</div>
                      <div className="cell-sub">{log.actor?.email || log.ipAddress || "—"}</div>
                    </td>
                    <td>
                      {log.entityType}
                      {log.entityId ? ` #${log.entityId}` : ""}
                    </td>
                    <td className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)", maxWidth: 280, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {log.metadata ? JSON.stringify(log.metadata) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Pagination pagination={data.pagination} onPageChange={setPage} />
      </div>
    </div>
  );
}
