import { useCallback, useEffect, useState } from "react";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { ToastProvider } from "./context/ToastContext";
import { api } from "./api/client";
import Layout from "./components/Layout";
import { ErrorBoundary, LoadingState } from "./components/UI";
import AuthPage from "./pages/AuthPage";
import DashboardPage from "./pages/DashboardPage";
import PlansPage from "./pages/PlansPage";
import PoliciesPage from "./pages/PoliciesPage";
import ClaimsPage from "./pages/ClaimsPage";
import PaymentsPage from "./pages/PaymentsPage";
import DocumentsPage from "./pages/DocumentsPage";
import CustomersPage from "./pages/CustomersPage";
import NotificationsPage from "./pages/NotificationsPage";
import AuditLogsPage from "./pages/AuditLogsPage";
import SettingsPage from "./pages/SettingsPage";

const VALID_PAGES = new Set([
  "dashboard",
  "plans",
  "policies",
  "claims",
  "payments",
  "documents",
  "customers",
  "audit",
  "notifications",
  "settings",
]);

function getHashPage() {
  const raw = window.location.hash.replace(/^#\/?/, "");
  return VALID_PAGES.has(raw) ? raw : "dashboard";
}

function AppShell() {
  const { user, loading } = useAuth();
  const [page, setPage] = useState(getHashPage);
  const [unreadCount, setUnreadCount] = useState(0);

  const navigate = useCallback((nextPage) => {
    const target = VALID_PAGES.has(nextPage) ? nextPage : "dashboard";
    window.location.hash = `#/${target}`;
    setPage(target);
  }, []);

  useEffect(() => {
    const onHash = () => setPage(getHashPage());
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

  if (loading) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center" }}>
        <LoadingState label="Restoring your session..." />
      </div>
    );
  }

  if (!user) return <AuthPage />;

  const renderPage = () => {
    switch (page) {
      case "plans":
        return <PlansPage onNavigate={navigate} />;
      case "policies":
        return <PoliciesPage />;
      case "claims":
        return <ClaimsPage />;
      case "payments":
        return <PaymentsPage />;
      case "documents":
        return <DocumentsPage />;
      case "customers":
        return user.role === "CUSTOMER" ? (
          <DashboardPage onNavigate={navigate} onUnreadChange={setUnreadCount} />
        ) : (
          <CustomersPage />
        );
      case "audit":
        return user.role === "ADMIN" ? (
          <AuditLogsPage />
        ) : (
          <DashboardPage onNavigate={navigate} onUnreadChange={setUnreadCount} />
        );
      case "notifications":
        return <NotificationsPage onUnreadChange={setUnreadCount} />;
      case "settings":
        return <SettingsPage />;
      case "dashboard":
      default:
        return <DashboardPage onNavigate={navigate} onUnreadChange={setUnreadCount} />;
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
