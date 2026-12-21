import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { useToast } from "../context/ToastContext";
import { formatDate } from "../utils/format";
import { BellIcon, CheckIcon } from "../components/Icons";
import { EmptyState, LoadingState } from "../components/UI";

export default function NotificationsPage({ onUnreadChange }) {
  const { showToast } = useToast();
  const [data, setData] = useState({ items: [], unreadCount: 0 });
  const [loading, setLoading] = useState(true);

  const [reloadKey, setReloadKey] = useState(0);
  const loadNotifications = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .get("/notifications", { limit: 40 })
      .then((res) => {
        if (cancelled) return;
        setData(res.data);
        onUnreadChange?.(res.data.unreadCount || 0);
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

  const markRead = async (id) => {
    try {
      await api.patch(`/notifications/${id}/read`);
      loadNotifications();
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const markAllRead = async () => {
    try {
      await api.patch("/notifications/read-all");
      showToast("All notifications marked as read");
      loadNotifications();
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>Notifications</h2>
          <p className="page-subtitle">Stay informed about renewals, claim decisions, and overdue payments.</p>
        </div>
        {data.unreadCount > 0 && (
          <button type="button" className="btn btn-secondary" onClick={markAllRead}>
            <CheckIcon /> Mark All Read
          </button>
        )}
      </div>

      <div className="card">
        {loading ? (
          <LoadingState label="Loading notifications..." />
        ) : data.items.length === 0 ? (
          <EmptyState icon={<BellIcon size={32} />} title="No notifications" description="You are all caught up." />
        ) : (
          <div className="compact-list">
            {data.items.map((n) => (
              <div key={n.id} className={`compact-item notification-item ${n.isRead ? "" : "unread"}`}>
                <div>
                  <div className="cell-primary">
                    {n.title}{" "}
                    {!n.isRead && <span className="badge badge-success" style={{ marginLeft: 6 }}>NEW</span>}
                  </div>
                  <div className="cell-sub" style={{ fontSize: 13.5, marginTop: 4 }}>
                    {n.message}
                  </div>
                  <div className="cell-sub" style={{ marginTop: 4 }}>
                    {formatDate(n.createdAt)} • {n.type.replace(/_/g, " ")}
                  </div>
                </div>
                {!n.isRead && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => markRead(n.id)}>
                    Mark read
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
