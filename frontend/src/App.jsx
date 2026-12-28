import { useCallback, useEffect, useState } from "react";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { ToastProvider } from "./context/ToastContext";
import { api } from "./api/client";
import Layout from "./components/Layout";
import { ErrorBoundary, LoadingState } from "./components/UI";
import AuthPage from "./pages/AuthPage";
import AcceptInvitationPage from "./pages/AcceptInvitationPage";
import ForbiddenPage from "./pages/ForbiddenPage";
import CustomerDashboard from "./pages/dashboards/CustomerDashboard";
import AgentDashboard from "./pages/dashboards/AgentDashboard";
import UnderwriterDashboard from "./pages/dashboards/UnderwriterDashboard";
import ClaimsOfficerDashboard from "./pages/dashboards/ClaimsOfficerDashboard";
import FinanceDashboard from "./pages/dashboards/FinanceDashboard";
import AdminDashboard from "./pages/dashboards/AdminDashboard";
import PlansPage from "./pages/PlansPage";
import KycPage from "./pages/KycPage";
import ProposalsPage from "./pages/ProposalsPage";
import PoliciesPage from "./pages/PoliciesPage";
import CancellationsPage from "./pages/CancellationsPage";
import ClaimsPage from "./pages/ClaimsPage";
import PaymentsPage from "./pages/PaymentsPage";
import DocumentsPage from "./pages/DocumentsPage";
import CommissionsPage from "./pages/CommissionsPage";
import CustomersPage from "./pages/CustomersPage";
import AdminUsersPage from "./pages/AdminUsersPage";
import NotificationsPage from "./pages/NotificationsPage";
import AuditLogsPage from "./pages/AuditLogsPage";
import SettingsPage from "./pages/SettingsPage";

const PAGE_ROLES = {
  dashboard: null,
  plans: null,
  kyc: ["ADMIN", "AGENT", "UNDERWRITER", "CUSTOMER"],
  proposals: ["ADMIN", "AGENT", "UNDERWRITER", "CUSTOMER"],
  policies: null,
  cancellations: ["ADMIN", "AGENT", "UNDERWRITER", "FINANCE", "CUSTOMER"],
  claims: null,
  payments: null,
  documents: null,
  commissions: ["AGENT", "FINANCE", "ADMIN"],
  customers: ["ADMIN", "AGENT", "UNDERWRITER", "CLAIMS_OFFICER", "FINANCE"],
  admin: ["ADMIN"],
  audit: ["ADMIN"],
  notifications: null,
  settings: null,
};

function getHashRoute() {
  const raw = window.location.hash.replace(/^#\/?/, "").split("?")[0];
  if (raw === "accept-invite") return "accept-invite";
  return Object.prototype.hasOwnProperty.call(PAGE_ROLES, raw) ? raw : "dashboard";
}

function RoleDashboard({ role, onNavigate, onUnreadChange }) {
  switch (role) {
    case "CUSTOMER":
      return <CustomerDashboard onNavigate={onNavigate} onUnreadChange={onUnreadChange} />;
    case "AGENT":
      return <AgentDashboard onNavigate={onNavigate} onUnreadChange={onUnreadChange} />;
    case "UNDERWRITER":
      return <UnderwriterDashboard onNavigate={onNavigate} onUnreadChange={onUnreadChange} />;
    case "CLAIMS_OFFICER":
      return <ClaimsOfficerDashboard onNavigate={onNavigate} onUnreadChange={onUnreadChange} />;
    case "FINANCE":
      return <FinanceDashboard onNavigate={onNavigate} onUnreadChange={onUnreadChange} />;
    case "ADMIN":
      return <AdminDashboard onNavigate={onNavigate} onUnreadChange={onUnreadChange} />;
    default:
      return <ForbiddenPage role={role} attemptedPage="dashboard" onBack={() => onNavigate("settings")} />;
  }
}

function AppShell() {
  const { user, loading } = useAuth();
  const [page, setPage] = useState(getHashRoute);
  const [unreadCount, setUnreadCount] = useState(0);

  const navigate = useCallback((nextPage) => {
    const target =
      nextPage === "accept-invite" || Object.prototype.hasOwnProperty.call(PAGE_ROLES, nextPage)
        ? nextPage
        : "dashboard";
    window.location.hash = `#/${target}`;
    setPage(target);
  }, []);

  useEffect(() => {
    const onHash = () => setPage(getHashRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (!user) return;
    api
      .get("/notifications", { limit: 1, unreadOnly: "true" }, { skipAuthRedirect: true })
      .then((res) => setUnreadCount(res.data?.unreadCount || 0))
      .catch(() => {});
  }, [user, page]);

  if (page === "accept-invite") {
    return (
      <AcceptInvitationPage
        onDone={() => {
          navigate("dashboard");
        }}
      />
    );
  }

  if (loading) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center" }}>
        <LoadingState label="Restoring your session..." />
      </div>
    );
  }

  if (!user) return <AuthPage onAcceptInvite={() => navigate("accept-invite")} />;

  const allowedRoles = PAGE_ROLES[page];
  const isForbidden = Array.isArray(allowedRoles) && !allowedRoles.includes(user.role);

  const renderPage = () => {
    if (isForbidden) {
      return (
        <ForbiddenPage
          role={user.role}
          attemptedPage={`#/${page}`}
          onBack={() => navigate("dashboard")}
        />
      );
    }

    switch (page) {
      case "plans":
        return <PlansPage onNavigate={navigate} />;
      case "kyc":
        return <KycPage />;
      case "proposals":
        return <ProposalsPage />;
      case "policies":
        return <PoliciesPage />;
      case "cancellations":
        return <CancellationsPage />;
      case "claims":
        return <ClaimsPage />;
      case "payments":
        return <PaymentsPage />;
      case "documents":
        return <DocumentsPage />;
      case "commissions":
        return <CommissionsPage />;
      case "customers":
        return <CustomersPage />;
      case "admin":
        return <AdminUsersPage />;
      case "audit":
        return <AuditLogsPage />;
      case "notifications":
        return <NotificationsPage onUnreadChange={setUnreadCount} />;
      case "settings":
        return <SettingsPage />;
      case "dashboard":
      default:
        return (
          <RoleDashboard
            role={user.role}
            onNavigate={navigate}
            onUnreadChange={setUnreadCount}
          />
        );
    }
  };

  return (
    <Layout activePage={page} onNavigate={navigate} unreadCount={unreadCount}>
      <ErrorBoundary key={page}>{renderPage()}</ErrorBoundary>
    </Layout>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <AuthProvider>
          <AppShell />
        </AuthProvider>
      </ToastProvider>
    </ErrorBoundary>
  );
}
