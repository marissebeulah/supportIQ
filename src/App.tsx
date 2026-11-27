import { Suspense, lazy } from "react";
import { Navigate, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { useAuth } from "./lib/auth";
import { AppShell, type PortalKey } from "./components/AppShell";
import { Spinner } from "./components/ui";
import LoginPage from "./pages/LoginPage";
import RegisterPage from "./pages/RegisterPage";
import ForgotPasswordPage from "./pages/ForgotPasswordPage";

// Portal pages are split into their own chunks and fetched on first visit, so a
// customer never downloads the admin screens and the login screen stays small.
// The auth pages above stay eager: they are the entry point for signed-out
// visitors and a lazy chunk would flash a spinner there.
const CustomerHomePage = lazy(() => import("./pages/customer/HomePage"));
const CustomerAssistantPage = lazy(() => import("./pages/customer/AssistantPage"));
const NewRequestPage = lazy(() => import("./pages/customer/NewRequestPage"));
const CustomerRequestsPage = lazy(() => import("./pages/customer/RequestsPage"));
const TicketDetailPage = lazy(() => import("./pages/TicketDetailPage"));
const AgentDashboardPage = lazy(() => import("./pages/agent/DashboardPage"));
const AgentQueuePage = lazy(() => import("./pages/agent/QueuePage"));
const AgentReportsPage = lazy(() => import("./pages/agent/ReportsPage"));
const ReportsAccessDeniedPage = lazy(() => import("./pages/customer/ReportsAccessDeniedPage"));
const AdminOverviewPage = lazy(() => import("./pages/admin/OverviewPage"));
const AdminReportsPage = lazy(() => import("./pages/admin/ReportsPage"));
const AdminRequestsPage = lazy(() => import("./pages/admin/RequestsPage"));
const ConversationsPage = lazy(() => import("./pages/admin/ConversationsPage"));
const AutomationPage = lazy(() => import("./pages/admin/AutomationPage"));
const TeamPage = lazy(() => import("./pages/admin/TeamPage"));
const CustomersPage = lazy(() => import("./pages/admin/CustomersPage"));
const AccountsPage = lazy(() => import("./pages/admin/AccountsPage"));
const AdminPermissionsPage = lazy(() => import("./pages/admin/PermissionsPage"));
const InternalMessagesPage = lazy(() => import("./pages/InternalMessagesPage"));
const AppearancePage = lazy(() => import("./pages/AppearancePage"));
const SystemStatusPage = lazy(() => import("./pages/SystemStatusPage"));

function RequireAuth() {
  const { user, ready } = useAuth();
  const location = useLocation();
  if (!ready) return <Spinner label="Authenticating…" />;
  if (!user) return <Navigate to="/login" replace state={{ from: location }} />;
  return <Outlet />;
}

function RoleGate({ allow }: { allow: ("customer" | "it" | "admin")[] }) {
  const { user } = useAuth();
  if (!user) return null;
  if (!allow.includes(user.role)) return <Navigate to={homeForRole(user.role)} replace />;
  return <Outlet />;
}

function homeForRole(role: "customer" | "it" | "admin") {
  if (role === "admin") return "/admin";
  if (role === "it") return "/agent";
  return "/portal";
}

function ReportsRoute() {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  if (user.role === "admin") return <Navigate to="/admin/reports" replace />;
  if (user.role === "it") return <Navigate to="/agent/reports" replace />;
  return <Navigate to="/portal/reports" replace />;
}

function DashboardRoute() {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  if (user.role === "admin") return <Navigate to="/admin" replace />;
  if (user.role === "it") return <Navigate to="/agent" replace />;
  return <Navigate to="/portal/dashboard" replace />;
}

function PortalLayout({ portal }: { portal: PortalKey }) {
  return (
    <AppShell portal={portal}>
      {/* The boundary sits inside the shell so switching pages swaps only the
          content area, and the sidebar does not disappear while a chunk loads. */}
      <Suspense fallback={<Spinner label="Loading…" />}>
        <Outlet />
      </Suspense>
    </AppShell>
  );
}

export default function App() {
  const { user } = useAuth();

  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to={homeForRole(user.role)} replace /> : <LoginPage />} />
      <Route path="/register" element={user ? <Navigate to={homeForRole(user.role)} replace /> : <RegisterPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />

      <Route element={<RequireAuth />}>
        <Route element={<RoleGate allow={["customer"]} />}>
          <Route element={<PortalLayout portal="customer" />}>
            <Route path="/portal" element={<CustomerHomePage />} />
            <Route path="/portal/assistant" element={<CustomerAssistantPage />} />
            <Route path="/portal/requests/new" element={<NewRequestPage />} />
            <Route path="/portal/new" element={<Navigate to="/portal/requests/new" replace />} />
            <Route path="/portal/requests" element={<CustomerRequestsPage />} />
            <Route path="/portal/requests/:id" element={<TicketDetailPage portal="customer" />} />
            <Route path="/portal/reports" element={<ReportsAccessDeniedPage />} />
            <Route path="/portal/dashboard" element={<ReportsAccessDeniedPage />} />
            <Route path="/portal/settings" element={<AppearancePage />} />
            <Route path="/portal/status" element={<SystemStatusPage />} />
          </Route>
        </Route>

        <Route element={<RoleGate allow={["it"]} />}>
          <Route element={<PortalLayout portal="it" />}>
            <Route path="/agent" element={<AgentDashboardPage />} />
            <Route path="/agent/dashboard" element={<Navigate to="/agent" replace />} />
            <Route path="/agent/reports" element={<AgentReportsPage />} />
            <Route path="/agent/queue" element={<AgentQueuePage scope="queue" />} />
            <Route path="/agent/mine" element={<AgentQueuePage scope="mine" />} />
            <Route path="/agent/resolved" element={<AgentQueuePage scope="resolved" />} />
            <Route path="/agent/messages" element={<InternalMessagesPage />} />
            <Route path="/agent/tickets/:id" element={<TicketDetailPage portal="it" />} />
            <Route path="/agent/settings" element={<AppearancePage />} />
            <Route path="/agent/status" element={<SystemStatusPage />} />
          </Route>
        </Route>

        <Route element={<RoleGate allow={["admin"]} />}>
          <Route element={<PortalLayout portal="admin" />}>
            <Route path="/admin" element={<AdminOverviewPage />} />
            <Route path="/admin/reports" element={<AdminReportsPage />} />
            <Route path="/admin/dashboard" element={<Navigate to="/admin" replace />} />
            <Route path="/admin/requests" element={<AdminRequestsPage />} />
            <Route path="/admin/requests/new" element={<NewRequestPage portal="admin" />} />
            <Route path="/admin/requests/:id" element={<TicketDetailPage portal="admin" />} />
            <Route path="/admin/conversations" element={<ConversationsPage />} />
            <Route path="/admin/automation" element={<AutomationPage />} />
            <Route path="/admin/team" element={<TeamPage />} />
            <Route path="/admin/customers" element={<CustomersPage />} />
            <Route path="/admin/accounts" element={<AccountsPage />} />
            <Route path="/admin/permissions" element={<AdminPermissionsPage />} />
            <Route path="/admin/messages" element={<InternalMessagesPage />} />
            <Route path="/admin/settings" element={<AppearancePage />} />
            <Route path="/admin/status" element={<SystemStatusPage />} />
          </Route>
        </Route>

        <Route path="/reports" element={<ReportsRoute />} />
        <Route path="/dashboard" element={<DashboardRoute />} />

        <Route index element={<Navigate to={user ? homeForRole(user.role) : "/login"} replace />} />
        <Route path="*" element={<Navigate to={user ? homeForRole(user.role) : "/login"} replace />} />
      </Route>
    </Routes>
  );
}
