import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { formatDateTime } from "../utils/format";

export default function SettingsPage() {
  const { user, refreshUser, logout, logoutAll } = useAuth();
  const { showToast } = useToast();

  const [profile, setProfile] = useState({
    name: user?.name || "",
    phone: user?.customer?.phone || "",
    address: user?.customer?.address || "",
    emergencyContact: user?.customer?.emergencyContact || "",
  });
  const [savingProfile, setSavingProfile] = useState(false);

  const [pw, setPw] = useState({ currentPassword: "", newPassword: "", confirm: "" });
  const [savingPw, setSavingPw] = useState(false);

  const [sessions, setSessions] = useState([]);
  const [mfaStatus, setMfaStatus] = useState(null);
  const [newRecoveryCodes, setNewRecoveryCodes] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);

  const refreshSecurity = useCallback(() => {
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.get("/auth/sessions"), api.get("/auth/mfa/status")])
      .then(([sRes, mRes]) => {
        if (cancelled) return;
        setSessions(sRes.data || []);
        setMfaStatus(mRes.data || null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const handleProfileSave = async (e) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      const payload = { name: profile.name };
      if (user?.customer) {
        payload.phone = profile.phone;
        payload.address = profile.address;
        payload.emergencyContact = profile.emergencyContact || null;
      }
      await api.patch("/auth/me", payload);
      await refreshUser();
      showToast("Profile updated");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSavingProfile(false);
    }
  };

  const handlePasswordChange = async (e) => {
    e.preventDefault();
    if (pw.newPassword !== pw.confirm) {
      showToast("New passwords do not match", "error");
      return;
    }
    setSavingPw(true);
    try {
      await api.post("/auth/change-password", {
        currentPassword: pw.currentPassword,
        newPassword: pw.newPassword,
      });
      setPw({ currentPassword: "", newPassword: "", confirm: "" });
      showToast("Password changed. Please sign in again.");
      await logout(false);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setSavingPw(false);
    }
  };

  const handleRevokeSession = async (id, isCurrent) => {
    try {
      await api.del(`/auth/sessions/${id}`);
      showToast("Session revoked");
      if (isCurrent) {
        await logout(false);
      } else {
        refreshSecurity();
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handleSendVerifyEmail = async () => {
    try {
      const res = await api.post("/auth/verify-email/request", {});
      showToast(res.message || "Verification email queued", "info");
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  const handleRegenRecovery = async () => {
    try {
      const res = await api.post("/auth/mfa/recovery-codes/regenerate", {});
      setNewRecoveryCodes(res.data?.recoveryCodes || []);
      refreshSecurity();
      showToast("New recovery codes generated. Save them now.");
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>Profile & Security Settings</h2>
          <p className="page-subtitle">Manage your profile, password, email verification, MFA, and active sessions.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-danger btn-sm" onClick={() => logoutAll()}>
            Sign Out Everywhere
          </button>
        </div>
      </div>

      <div className="grid-2" style={{ marginBottom: 18 }}>
        <div className="card">
          <div className="card-header">
            <h3>Profile Details</h3>
            <span className="badge badge-info">{user?.role}</span>
          </div>
          <div className="card-body">
            <form onSubmit={handleProfileSave} className="form-grid">
              <div className="form-field full">
                <label>Email</label>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <input disabled value={user?.email || ""} style={{ flex: 1 }} />
                  <span className={`badge ${user?.emailVerified ? "badge-success" : "badge-warn"}`}>
                    {user?.emailVerified ? "Verified" : "Unverified"}
                  </span>
                </div>
                {!user?.emailVerified && (
                  <button type="button" className="btn btn-ghost btn-sm" style={{ marginTop: 4, width: "fit-content" }} onClick={handleSendVerifyEmail}>
                    Resend verification email
                  </button>
                )}
              </div>
              <div className="form-field full">
                <label>Full Name</label>
                <input required value={profile.name} onChange={(e) => setProfile((p) => ({ ...p, name: e.target.value }))} />
              </div>
              {user?.customer && (
                <>
                  <div className="form-field">
                    <label>Phone</label>
                    <input required value={profile.phone} onChange={(e) => setProfile((p) => ({ ...p, phone: e.target.value }))} />
                  </div>
                  <div className="form-field">
                    <label>Emergency Contact</label>
                    <input value={profile.emergencyContact} onChange={(e) => setProfile((p) => ({ ...p, emergencyContact: e.target.value }))} />
                  </div>
                  <div className="form-field full">
                    <label>Address</label>
                    <input required value={profile.address} onChange={(e) => setProfile((p) => ({ ...p, address: e.target.value }))} />
                  </div>
                </>
              )}
              <div className="form-field full">
                <button type="submit" className="btn btn-primary" disabled={savingProfile}>
                  {savingProfile ? "Saving..." : "Save Profile"}
                </button>
              </div>
            </form>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <h3>Change Password</h3>
          </div>
          <div className="card-body">
            <form onSubmit={handlePasswordChange} className="form-grid">
              <div className="form-field full">
                <label>Current Password</label>
                <input type="password" required value={pw.currentPassword} onChange={(e) => setPw((p) => ({ ...p, currentPassword: e.target.value }))} />
              </div>
              <div className="form-field full">
                <label>New Password</label>
                <input
                  type="password"
                  required
                  minLength={12}
                  placeholder="Min 12 chars, letters & numbers (max 72 bytes)"
                  value={pw.newPassword}
                  onChange={(e) => setPw((p) => ({ ...p, newPassword: e.target.value }))}
                />
              </div>
              <div className="form-field full">
                <label>Confirm New Password</label>
                <input type="password" required value={pw.confirm} onChange={(e) => setPw((p) => ({ ...p, confirm: e.target.value }))} />
              </div>
              <div className="form-field full">
                <button type="submit" className="btn btn-primary" disabled={savingPw}>
                  {savingPw ? "Updating..." : "Update Password"}
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3>Two-Factor Authentication (TOTP)</h3>
            <span className={`badge ${mfaStatus?.totpEnabled ? "badge-success" : "badge-warn"}`}>
              {mfaStatus?.totpEnabled ? "Enabled" : "Not Enabled"}
            </span>
          </div>
          <div className="card-body" style={{ fontSize: 13.5, display: "grid", gap: 10 }}>
            <div>
              Required for role: <strong>{mfaStatus?.requiredForRole ? "Yes (mandatory for staff)" : "Optional for customers"}</strong>
            </div>
            {mfaStatus?.totpEnabled && (
              <>
                <div>Remaining single-use recovery codes: <strong>{mfaStatus.remainingRecoveryCodes}</strong></div>
                <button type="button" className="btn btn-secondary btn-sm" style={{ width: "fit-content" }} onClick={handleRegenRecovery}>
                  Regenerate Recovery Codes
                </button>
              </>
            )}
            {newRecoveryCodes && (
              <div className="mono" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, padding: 10, background: "var(--bg-subtle)", borderRadius: 8 }}>
                {newRecoveryCodes.map((c) => <div key={c}>{c}</div>)}
              </div>
            )}
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <h3>Active Sessions ({sessions.length})</h3>
          </div>
          <div className="card-body" style={{ display: "grid", gap: 8 }}>
            {sessions.length === 0 ? (
              <div className="form-hint">No active cookie sessions found.</div>
            ) : (
              sessions.map((s) => (
                <div key={s.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: 10, background: "var(--bg-subtle)", borderRadius: 8, fontSize: 12.5 }}>
                  <div>
                    <div>
                      <strong>{s.current ? "This session" : "Active device"}</strong>
                      {s.mfaVerified && <span className="badge badge-success" style={{ marginLeft: 6 }}>MFA</span>}
                    </div>
                    <div className="cell-sub">{s.ipAddress || "IP n/a"} • Last used {formatDateTime(s.lastUsedAt)}</div>
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => handleRevokeSession(s.id, s.current)}>
                    Revoke
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
