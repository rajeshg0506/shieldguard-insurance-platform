import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { formatDateTime } from "../utils/format";
import { PlusIcon, ShieldIcon } from "../components/Icons";
import { EmptyState, LoadingState, Modal, StatusBadge } from "../components/UI";

const STAFF_ROLES = ["ADMIN", "AGENT", "UNDERWRITER", "CLAIMS_OFFICER", "FINANCE"];

function formatConstraints(c) {
  if (!c) return "Configured";
  if (c.type === "ttl") return `Duration ${c.minSeconds}s – ${c.maxSeconds}s`;
  if (c.type === "number") return `${c.integer ? "Integer" : "Number"} ${c.min} – ${c.max}`;
  return c.type;
}

export default function AdminUsersPage() {
  const { user: currentUser } = useAuth();
  const { showToast } = useToast();
  const [tab, setTab] = useState("users");

  const [users, setUsers] = useState([]);
  const [invitations, setInvitations] = useState([]);
  const [configs, setConfigs] = useState([]);
  const [draftValues, setDraftValues] = useState({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteForm, setInviteForm] = useState({
    name: "",
    email: "",
    role: "UNDERWRITER",
    expiresInHours: 48,
  });
  const [issuedToken, setIssuedToken] = useState(null);

  const [reloadKey, setReloadKey] = useState(0);
  const reloadAll = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api.get("/admin/users", { limit: 100 }),
      api.get("/admin/invitations"),
      api.get("/admin/config"),
    ])
      .then(([uRes, iRes, cRes]) => {
        if (cancelled) return;
        setUsers(uRes.data?.items || []);
        setInvitations(iRes.data || []);
        const cfgRows = cRes.data || [];
        setConfigs(cfgRows);
        setDraftValues(Object.fromEntries(cfgRows.map((row) => [row.key, row.value])));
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
  }, [reloadKey, showToast]);

  const handleToggleStatus = async (u) => {
    try {
      await api.patch(`/admin/users/${u.id}/status`, { isActive: !u.isActive });
      showToast(u.isActive ? "User deactivated and sessions revoked" : "User activated");
      reloadAll();
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handleRoleChange = async (u, nextRole) => {
    if (nextRole === u.role) return;
    try {
      await api.patch(`/admin/users/${u.id}/role`, { role: nextRole });
      showToast(`Role updated to ${nextRole}; user sessions revoked`);
      reloadAll();
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handleCreateInvite = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await api.post("/admin/invitations", {
        name: inviteForm.name.trim(),
        email: inviteForm.email.trim(),
        role: inviteForm.role,
        expiresInHours: Number(inviteForm.expiresInHours),
      });
      setInviteOpen(false);
      setIssuedToken({
        token: res.data?.inviteToken,
        email: res.data?.invitation?.email,
        role: res.data?.invitation?.role,
        expiresAt: res.data?.invitation?.expiresAt,
      });
      setInviteForm({ name: "", email: "", role: "UNDERWRITER", expiresInHours: 48 });
      reloadAll();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleRevokeInvite = async (inv) => {
    try {
      await api.del(`/admin/invitations/${inv.id}`);
      showToast("Invitation revoked");
      reloadAll();
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handleSaveConfig = async (key) => {
    try {
      await api.patch(`/admin/config/${encodeURIComponent(key)}`, { value: draftValues[key] });
      showToast(`Updated ${key}`);
      reloadAll();
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handleUnlock = async (user) => {
    try {
      await api.post(`/admin/users/${user.id}/unlock`, {});
      showToast(`Unlocked ${user.email}`);
      reloadAll();
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const copyToken = async () => {
    try {
      await navigator.clipboard.writeText(issuedToken.token);
      showToast("Token copied to clipboard");
    } catch {
      showToast("Select and copy the token manually", "info");
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>Admin Governance</h2>
          <p className="page-subtitle">Manage staff accounts, one-time invitations, and validated SystemConfig rules.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-primary" onClick={() => setInviteOpen(true)}>
            <PlusIcon /> Invite Staff
          </button>
        </div>
      </div>

      <div className="auth-tabs" style={{ gridTemplateColumns: "repeat(3, 1fr)", maxWidth: 460 }}>
        <button type="button" className={`auth-tab ${tab === "users" ? "active" : ""}`} onClick={() => setTab("users")}>
          Users ({users.length})
        </button>
        <button type="button" className={`auth-tab ${tab === "invites" ? "active" : ""}`} onClick={() => setTab("invites")}>
          Invitations ({invitations.length})
        </button>
        <button type="button" className={`auth-tab ${tab === "config" ? "active" : ""}`} onClick={() => setTab("config")}>
          Configuration ({configs.length})
        </button>
      </div>

      <div className="card">
        {loading ? (
          <LoadingState label="Loading governance data..." />
        ) : tab === "users" ? (
          users.length === 0 ? (
            <EmptyState icon={<ShieldIcon size={32} />} title="No users found" />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Name / Email</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th>Last Login</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td>
                        <div className="cell-primary">{u.name}</div>
                        <div className="cell-sub">{u.email}</div>
                      </td>
                      <td>
                        {u.role === "CUSTOMER" ? (
                          <span className="badge badge-neutral">CUSTOMER</span>
                        ) : (
                          <select
                            aria-label={`Role for ${u.email}`}
                            value={u.role}
                            onChange={(e) => handleRoleChange(u, e.target.value)}
                          >
                            {STAFF_ROLES.map((r) => (
                              <option key={r} value={r}>{r}</option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td>
                        <span className={`badge ${u.isActive ? "badge-success" : "badge-danger"}`}>
                          {u.isActive ? "ACTIVE" : "DEACTIVATED"}
                        </span>
                      </td>
                      <td style={{ fontSize: 12 }}>{u.lastLoginAt ? formatDateTime(u.lastLoginAt) : "Never"}</td>
                      <td>
                        <div className="row-actions">
                          {u.lockoutUntil && new Date(u.lockoutUntil) > new Date() && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={u.role !== "CUSTOMER" && u.id === currentUser?.id}
                              onClick={() => handleUnlock(u)}
                            >
                              Unlock
                            </button>
                          )}
                          <button
                            type="button"
                            className={`btn btn-sm ${u.isActive ? "btn-secondary" : "btn-primary"}`}
                            disabled={u.id === currentUser?.id && u.isActive}
                            onClick={() => handleToggleStatus(u)}
                          >
                            {u.isActive ? "Deactivate" : "Reactivate"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : tab === "invites" ? (
          invitations.length === 0 ? (
            <EmptyState title="No invitations yet" description="Use Invite Staff to onboard Underwriters, Claims Officers, Finance, Agents, or Admins." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Invitee</th>
                    <th>Role</th>
                    <th>Expires</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {invitations.map((inv) => {
                    const status = inv.acceptedAt
                      ? "ACCEPTED"
                      : inv.revokedAt
                        ? "REVOKED"
                        : new Date(inv.expiresAt) <= new Date()
                          ? "EXPIRED"
                          : "PENDING";
                    return (
                      <tr key={inv.id}>
                        <td>
                          <div className="cell-primary">{inv.name}</div>
                          <div className="cell-sub">{inv.email}</div>
                        </td>
                        <td><span className="badge badge-info">{inv.role}</span></td>
                        <td style={{ fontSize: 12 }}>{formatDateTime(inv.expiresAt)}</td>
                        <td><StatusBadge status={status} /></td>
                        <td>
                          {status === "PENDING" ? (
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleRevokeInvite(inv)}>
                              Revoke
                            </button>
                          ) : (
                            <span className="cell-sub">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Key</th>
                  <th>Bounds / Type</th>
                  <th>Value</th>
                  <th>Last Updated</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {configs.map((cfg) => (
                  <tr key={cfg.key}>
                    <td>
                      <div className="cell-primary mono">{cfg.key}</div>
                      {cfg.description && <div className="cell-sub">{cfg.description}</div>}
                    </td>
                    <td style={{ fontSize: 12, color: "var(--text-secondary)" }}>{formatConstraints(cfg.constraints)}</td>
                    <td>
                      <input
                        aria-label={`Value for ${cfg.key}`}
                        className="mono"
                        style={{ width: 150 }}
                        value={draftValues[cfg.key] ?? ""}
                        onChange={(e) => setDraftValues((p) => ({ ...p, [cfg.key]: e.target.value }))}
                      />
                    </td>
                    <td style={{ fontSize: 12 }}>
                      {cfg.updatedBy?.name || "System"}
                      <div className="cell-sub">{formatDateTime(cfg.updatedAt)}</div>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={String(draftValues[cfg.key]) === String(cfg.value)}
                        onClick={() => handleSaveConfig(cfg.key)}
                      >
                        Save
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {inviteOpen && (
        <Modal
          title="Invite Staff Member"
          onClose={() => setInviteOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setInviteOpen(false)}>
                Cancel
              </button>
              <button type="submit" form="invite-staff-form" className="btn btn-primary" disabled={saving}>
                {saving ? "Creating..." : "Create Invitation"}
              </button>
            </>
          }
        >
          <form id="invite-staff-form" onSubmit={handleCreateInvite} className="form-grid">
            <div className="form-field full">
              <label>Full Name</label>
              <input
                required
                minLength={2}
                value={inviteForm.name}
                onChange={(e) => setInviteForm((p) => ({ ...p, name: e.target.value }))}
              />
            </div>
            <div className="form-field full">
              <label>Work Email</label>
              <input
                type="email"
                required
                value={inviteForm.email}
                onChange={(e) => setInviteForm((p) => ({ ...p, email: e.target.value }))}
              />
            </div>
            <div className="form-field">
              <label>Role</label>
              <select
                value={inviteForm.role}
                onChange={(e) => setInviteForm((p) => ({ ...p, role: e.target.value }))}
              >
                {STAFF_ROLES.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label>Expires In (hours)</label>
              <input
                type="number"
                min="1"
                max="168"
                required
                value={inviteForm.expiresInHours}
                onChange={(e) => setInviteForm((p) => ({ ...p, expiresInHours: e.target.value }))}
              />
            </div>
          </form>
        </Modal>
      )}

      {issuedToken && (
        <Modal
          title="One-Time Invitation Token"
          onClose={() => setIssuedToken(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={copyToken}>
                Copy Token
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setIssuedToken(null)}>
                I Have Saved It
              </button>
            </>
          }
        >
          <div className="alert-banner" style={{ marginBottom: 14 }}>
            <span>
              <strong>Shown once only.</strong> Only a SHA-256 hash is stored in the database and the
              raw token is never written to logs.
            </span>
          </div>
          <p style={{ fontSize: 13.5, marginBottom: 8 }}>
            Recipient: <strong>{issuedToken.email}</strong> ({issuedToken.role}) • Expires{" "}
            {formatDateTime(issuedToken.expiresAt)}
          </p>
          <div className="mono" style={{ padding: 12, background: "var(--bg-subtle)", border: "1px solid var(--border)", borderRadius: 8, wordBreak: "break-all" }}>
            {issuedToken.token}
          </div>
          <p className="form-hint" style={{ marginTop: 10 }}>
            Direct link: <span className="mono">{`${window.location.origin}/#/accept-invite?token=${issuedToken.token}`}</span>
          </p>
        </Modal>
      )}
    </div>
  );
}
