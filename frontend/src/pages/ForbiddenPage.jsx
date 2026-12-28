import { ShieldIcon } from "../components/Icons";

export default function ForbiddenPage({ role, attemptedPage, onBack }) {
  return (
    <div className="card">
      <div className="empty-state" style={{ padding: "56px 24px" }}>
        <div
          style={{
            width: 52,
            height: 52,
            borderRadius: "50%",
            background: "var(--danger-bg)",
            color: "var(--danger)",
            display: "grid",
            placeItems: "center",
            margin: "0 auto 14px",
          }}
        >
          <ShieldIcon size={26} />
        </div>
        <h3 style={{ fontSize: 22, marginBottom: 8 }}>403 — Access Denied</h3>
        <p style={{ maxWidth: 480, margin: "0 auto 18px", color: "var(--text-secondary)", lineHeight: 1.6 }}>
          Your account role (<strong>{role || "UNKNOWN"}</strong>) does not have permission to view{" "}
          <span className="mono">{attemptedPage || "this page"}</span>. Server API endpoints also
          enforce this restriction with HTTP 403.
        </p>
        <button type="button" className="btn btn-primary" onClick={onBack}>
          Return to My Dashboard
        </button>
      </div>
    </div>
  );
}
