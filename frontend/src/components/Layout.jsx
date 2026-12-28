import { useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { getInitials } from "../utils/format";
import {
  ActivityIcon,
  AlertIcon,
  BellIcon,
  CalculatorIcon,
  CloseIcon,
  CreditCardIcon,
  DashboardIcon,
  FileTextIcon,
  FolderIcon,
  LogOutIcon,
  MenuIcon,
  SettingsIcon,
  ShieldIcon,
  UsersIcon,
} from "./Icons";

const NAV_ITEMS = [
  { id: "dashboard", label: "Dashboard", icon: DashboardIcon, section: "Overview" },
  {
    id: "plans",
    label: "Plans & Quotes",
    icon: CalculatorIcon,
    section: "Overview",
    roles: ["ADMIN", "AGENT", "UNDERWRITER", "CLAIMS_OFFICER", "FINANCE", "CUSTOMER"],
  },
  {
    id: "kyc",
    label: "KYC",
    icon: ShieldIcon,
    section: "Operations",
    roles: ["ADMIN", "AGENT", "UNDERWRITER", "CUSTOMER"],
  },
  {
    id: "proposals",
    label: "Proposals",
    icon: FileTextIcon,
    section: "Operations",
    roles: ["ADMIN", "AGENT", "UNDERWRITER", "CUSTOMER"],
  },
  { id: "policies", label: "Policies", icon: FileTextIcon, section: "Operations" },
  {
    id: "cancellations",
    label: "Free-Look",
    icon: AlertIcon,
    section: "Operations",
    roles: ["ADMIN", "AGENT", "UNDERWRITER", "FINANCE", "CUSTOMER"],
  },
  {
    id: "endorsements",
    label: "Endorsements",
    icon: FileTextIcon,
    section: "Operations",
    roles: ["ADMIN", "AGENT", "UNDERWRITER", "CUSTOMER"],
  },
  { id: "claims", label: "Claims", icon: AlertIcon, section: "Operations" },
  { id: "payments", label: "Payments", icon: CreditCardIcon, section: "Operations" },
  { id: "grievances", label: "Grievances", icon: AlertIcon, section: "Operations" },
  { id: "documents", label: "Documents", icon: FolderIcon, section: "Operations" },
  {
    id: "commissions",
    label: "Commissions",
    icon: CreditCardIcon,
    section: "Finance",
    roles: ["AGENT", "FINANCE", "ADMIN"],
  },
  {
    id: "customers",
    label: "Customers",
    icon: UsersIcon,
    section: "Administration",
    roles: ["ADMIN", "AGENT", "UNDERWRITER", "CLAIMS_OFFICER", "FINANCE"],
  },
  {
    id: "admin",
    label: "Users & Config",
    icon: ShieldIcon,
    section: "Administration",
    roles: ["ADMIN"],
  },
  {
    id: "audit",
    label: "Audit Logs",
    icon: ActivityIcon,
    section: "Administration",
    roles: ["ADMIN"],
  },
  { id: "notifications", label: "Notifications", icon: BellIcon, section: "Account" },
  { id: "privacy", label: "Privacy & Data", icon: ShieldIcon, section: "Account" },
  { id: "settings", label: "Profile & Settings", icon: SettingsIcon, section: "Account" },
];

export default function Layout({ activePage, onNavigate, unreadCount, children }) {
  const { user, logout } = useAuth();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [health, setHealth] = useState("checking");

  useEffect(() => {
    let active = true;
    const check = async () => {
      try {
        const res = await api.get("/health/ready", undefined, {
          timeoutMs: 5000,
          skipAuthRedirect: true,
        });
        if (active) setHealth(res?.database?.status === "up" ? "up" : "down");
      } catch {
        if (active) setHealth("down");
      }
    };
    check();
    const timer = setInterval(check, 45000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  const visibleItems = NAV_ITEMS.filter(
    (item) => !item.roles || item.roles.includes(user?.role)
  );
  const sections = [...new Set(visibleItems.map((i) => i.section))];
  const currentItem = visibleItems.find((i) => i.id === activePage) || { label: "ShieldGuard" };

  const handleNav = (id) => {
    onNavigate(id);
    setSidebarOpen(false);
  };

  return (
    <div className="app-shell">
      <div
        className={`sidebar-backdrop ${sidebarOpen ? "open" : ""}`}
        onClick={() => setSidebarOpen(false)}
      />

      <aside className={`sidebar ${sidebarOpen ? "open" : ""}`}>
        <div className="sidebar-header">
          <div className="brand-mark">
            <span className="brand-icon">
              <ShieldIcon size={18} />
            </span>
            <span>ShieldGuard</span>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-icon mobile-menu-btn"
            style={{ color: "#94a3b8" }}
            onClick={() => setSidebarOpen(false)}
            aria-label="Close navigation"
          >
            <CloseIcon />
          </button>
        </div>

        <nav className="sidebar-nav" aria-label="Main navigation">
          {sections.map((section) => (
            <div key={section}>
              <div className="nav-section-label">{section}</div>
              {visibleItems
                .filter((i) => i.section === section)
                .map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`nav-item ${activePage === item.id ? "active" : ""}`}
                      onClick={() => handleNav(item.id)}
                    >
                      <Icon size={17} />
                      <span>{item.label}</span>
                      {item.id === "notifications" && unreadCount > 0 && (
                        <span className="nav-badge">{unreadCount > 99 ? "99+" : unreadCount}</span>
                      )}
                    </button>
                  );
                })}
            </div>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="avatar">{getInitials(user?.name)}</div>
          <div className="sidebar-user-meta">
            <div className="sidebar-user-name">{user?.name}</div>
            <div className="sidebar-user-role">{user?.role}</div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            style={{ color: "#94a3b8" }}
            onClick={() => logout()}
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOutIcon size={16} />
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="btn btn-ghost btn-icon mobile-menu-btn"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open navigation"
            >
              <MenuIcon />
            </button>
            <h1 className="topbar-title">{currentItem.label}</h1>
          </div>

          <div className="topbar-actions">
            <span className="badge badge-warn" title="Demonstration instance only">DEMO • INR</span>
            <div className="health-pill" title="Backend API and PostgreSQL database readiness">
              <span className={`health-dot ${health === "up" ? "up" : health === "down" ? "down" : ""}`} />
              <span>
                {health === "up" ? "API Ready" : health === "down" ? "API Offline" : "Checking..."}
              </span>
            </div>

            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={() => handleNav("notifications")}
              aria-label="Notifications"
              style={{ position: "relative" }}
            >
              <BellIcon size={18} />
              {unreadCount > 0 && (
                <span
                  style={{
                    position: "absolute",
                    top: 3,
                    right: 3,
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    background: "var(--danger)",
                  }}
                />
              )}
            </button>
          </div>
        </header>

        <main className="page-content">{children}</main>
      </div>
    </div>
  );
}
