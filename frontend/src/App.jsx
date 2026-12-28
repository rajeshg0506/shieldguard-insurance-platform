import { useCallback, useEffect, useState } from "react";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { ToastProvider } from "./context/ToastContext";
import { api } from "./api/client";
import Layout from "./components/Layout";
import { ErrorBoundary, LoadingState } from "./components/UI";
import AuthPage from "./pages/AuthPage";
import PublicPortalPage from "./pages/PublicPortalPage";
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
import EndorsementsPage from "./pages/EndorsementsPage";
import ClaimsPage from "./pages/ClaimsPage";
import PaymentsPage from "./pages/PaymentsPage";
import GrievancesPage from "./pages/GrievancesPage";
import DocumentsPage from "./pages/DocumentsPage";
import CommissionsPage from "./pages/CommissionsPage";
import CustomersPage from "./pages/CustomersPage";
import AdminUsersPage from "./pages/AdminUsersPage";
import NotificationsPage from "./pages/NotificationsPage";
import PrivacyPage from "./pages/PrivacyPage";
import AuditLogsPage from "./pages/AuditLogsPage";
import SettingsPage from "./pages/SettingsPage";

const PUBLIC_PAGES = new Set([
  "home",
  "products",
  "quote",
  "claim-help",
  "faq",
  "contact",
  "terms",
]);

const PAGE_ROLES = {
  dashboard: null,
  plans: null,
  kyc: ["ADMIN", "AGENT", "UNDERWRITER", "CUSTOMER"],
  proposals: ["ADMIN", "AGENT", "UNDERWRITER", "CUSTOMER"],
  policies: null,
  cancellations: ["ADMIN", "AGENT", "UNDERWRITER", "FINANCE", "CUSTOMER"],
  endorsements: ["ADMIN", "AGENT", "UNDERWRITER", "CUSTOMER"],
  claims: null,
  payments: null,
  grievances: null,
  documents: null,
  commissions: ["AGENT", "FINANCE", "ADMIN"],
  customers: ["ADMIN", "AGENT", "UNDERWRITER", "CLAIMS_OFFICER", "FINANCE"],
  admin: ["ADMIN"],
  audit: ["ADMIN"],
  notifications: null,
  privacy: null,
  settings: null,
};

function getRoute() {
  const hashRaw = window.location.hash.replace(/^#\/?/, "").split("?")[0];
  if (hashRaw) {
    if (hashRaw === "accept-invite" || hashRaw === "login" || PUBLIC_PAGES.has(hashRaw) || Object.prototype.hasOwnProperty.call(PAGE_ROLES, hashRaw)) {
      return hashRaw;
    }
  }
  const pathRaw = window.location.pathname.replace(/^\/+|\/+$/g, "");
  if (!pathRaw) return "home";
  if (pathRaw === "accept-invite" || pathRaw === "login" || PUBLIC_PAGES.has(pathRaw) || Object.prototype.hasOwnProperty.call(PAGE_ROLES, pathRaw)) {
    return pathRaw;
  }
  return "home";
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
  const [page, setPage] = useState(getRoute);
  const [unreadCount, setUnreadCount] = useState(0);

  const navigate = useCallback((nextPage) => {
    const target =
      nextPage === "accept-invite" ||
      nextPage === "login" ||
      PUBLIC_PAGES.has(nextPage) ||
      Object.prototype.hasOwnProperty.call(PAGE_ROLES, nextPage)
        ? nextPage
        : "dashboard";
    window.location.hash = `#/${target}`;
    setPage(target);
  }, []);

  useEffect(() => {
    const onHash = () => setPage(getRoute());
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

  if (!user) {
    if (PUBLIC_PAGES.has(page) || page === "privacy") {
      return (
        <PublicPortalPage
          activePage={page}
          onNavigate={(target) => navigate(target)}
          onLogin={() => navigate("login")}
        />
      );
    }
    return (
      <AuthPage
        onAcceptInvite={() => navigate("accept-invite")}
        onPublicNavigate={(target) => navigate(target)}
      />
    );
  }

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
      case "endorsements":
        return <EndorsementsPage />;
      case "claims":
        return <ClaimsPage />;
      case "payments":
        return <PaymentsPage />;
      case "grievances":
        return <GrievancesPage />;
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
      case "privacy":
        return <PrivacyPage />;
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
