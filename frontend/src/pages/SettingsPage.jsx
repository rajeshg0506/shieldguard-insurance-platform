import { useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";

export default function SettingsPage() {
  const { user, refreshUser, logout } = useAuth();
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

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>Profile & Settings</h2>
          <p className="page-subtitle">Keep your contact details and account credentials secure.</p>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3>Profile Details</h3>
            <span className="badge badge-info">{user?.role}</span>
          </div>
          <div className="card-body">
            <form onSubmit={handleProfileSave} className="form-grid">
              <div className="form-field full">
                <label>Email</label>
                <input disabled value={user?.email || ""} />
              </div>
              <div className="form-field full">
                <label>Full Name</label>
                <input
                  required
                  value={profile.name}
                  onChange={(e) => setProfile((p) => ({ ...p, name: e.target.value }))}
                />
              </div>
              {user?.customer && (
                <>
                  <div className="form-field">
                    <label>Phone</label>
                    <input
                      required
                      value={profile.phone}
                      onChange={(e) => setProfile((p) => ({ ...p, phone: e.target.value }))}
                    />
                  </div>
                  <div className="form-field">
                    <label>Emergency Contact</label>
                    <input
                      value={profile.emergencyContact}
                      onChange={(e) => setProfile((p) => ({ ...p, emergencyContact: e.target.value }))}
                    />
                  </div>
                  <div className="form-field full">
                    <label>Address</label>
                    <input
                      required
                      value={profile.address}
                      onChange={(e) => setProfile((p) => ({ ...p, address: e.target.value }))}
                    />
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
                <input
                  type="password"
                  required
                  value={pw.currentPassword}
                  onChange={(e) => setPw((p) => ({ ...p, currentPassword: e.target.value }))}
                />
              </div>
              <div className="form-field full">
                <label>New Password</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  placeholder="Min 8 chars, letters & numbers"
                  value={pw.newPassword}
                  onChange={(e) => setPw((p) => ({ ...p, newPassword: e.target.value }))}
                />
              </div>
              <div className="form-field full">
                <label>Confirm New Password</label>
                <input
                  type="password"
                  required
                  value={pw.confirm}
                  onChange={(e) => setPw((p) => ({ ...p, confirm: e.target.value }))}
                />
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
    </div>
  );
}
