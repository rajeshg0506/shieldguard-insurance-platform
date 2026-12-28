import { useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { formatCurrency, formatDate } from "../utils/format";
import { CreditCardIcon } from "../components/Icons";
import { EmptyState, LoadingState, Pagination, StatusBadge } from "../components/UI";

export default function CommissionsPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [data, setData] = useState({ items: [], pagination: null });
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);

  useEffect(() => {
    let cancelled = false;
    api
      .get("/commissions", { page, limit: 20 })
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
  }, [page, showToast]);

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>{user?.role === "AGENT" ? "My Commissions" : "Agent Commissions"}</h2>
          <p className="page-subtitle">Read-only ledger generated automatically when offline payments are verified.</p>
        </div>
      </div>

      <div className="card">
        {loading ? (
          <LoadingState label="Loading commissions..." />
        ) : data.items.length === 0 ? (
          <EmptyState
            icon={<CreditCardIcon size={32} />}
            title="No commission entries yet"
            description="Verified premium payments for assigned customers automatically accrue commission entries."
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Policy / Receipt</th>
                  <th>Premium</th>
                  <th>Rate</th>
                  <th>Commission</th>
                  <th>Date</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <div className="cell-primary">{c.agent?.name}</div>
                      <div className="cell-sub">{c.agent?.email}</div>
                    </td>
                    <td>
                      <div className="cell-primary mono">{c.policy?.policyNumber}</div>
                      <div className="cell-sub mono">{c.payment?.receiptNumber} ({c.payment?.billingPeriod || "—"})</div>
                    </td>
                    <td>{formatCurrency(c.payment?.amount)}</td>
                    <td>{(c.rateBps / 100).toFixed(2)}%</td>
                    <td style={{ fontWeight: 700 }}>{formatCurrency(c.amount)}</td>
                    <td>{formatDate(c.createdAt)}</td>
                    <td><StatusBadge status={c.status} /></td>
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
