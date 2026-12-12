import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { ErrorBoundary } from '@/components/common/ErrorBoundary';
import { ProtectedRoute } from '@/components/guards/ProtectedRoute';
import { PublicOnlyRoute } from '@/components/guards/PublicOnlyRoute';
import { RoleGuard } from '@/components/guards/RoleGuard';
import { AppShell } from '@/components/layout/AppShell';
import { PublicLayout } from '@/components/layout/PublicLayout';
import { AuthProvider, useAuth } from '@/contexts/AuthContext';
import { ROLE_HOME_ROUTE } from '@/lib/constants';
import { AdminAiSettingsPage } from '@/pages/admin/AdminAiSettingsPage';
import { AdminAnalyticsPage } from '@/pages/admin/AdminAnalyticsPage';
import { AdminComplaintDetailPage } from '@/pages/admin/AdminComplaintDetailPage';
import { AdminComplaintsPage } from '@/pages/admin/AdminComplaintsPage';
import { AdminDashboardPage } from '@/pages/admin/AdminDashboardPage';
import { AdminDepartmentsPage } from '@/pages/admin/AdminDepartmentsPage';
import { AdminTestingCredentialsPage } from '@/pages/admin/AdminTestingCredentialsPage';
import { AdminUsersPage } from '@/pages/admin/AdminUsersPage';
import { AdminWardsPage } from '@/pages/admin/AdminWardsPage';
import { CitizenHomePage } from '@/pages/citizen/CitizenHomePage';
import { CitizenMapPage } from '@/pages/citizen/CitizenMapPage';
import { ComplaintDetailPage } from '@/pages/citizen/ComplaintDetailPage';
import { MyComplaintsPage } from '@/pages/citizen/MyComplaintsPage';
import { SubmitComplaintPage } from '@/pages/citizen/SubmitComplaintPage';
import { DepartmentAnalyticsPage } from '@/pages/department/DepartmentAnalyticsPage';
import { DepartmentComplaintsPage } from '@/pages/department/DepartmentComplaintsPage';
import { DepartmentDashboardPage } from '@/pages/department/DepartmentDashboardPage';
import { OfficerComplaintDetailPage } from '@/pages/officer/OfficerComplaintDetailPage';
import { OfficerDashboardPage } from '@/pages/officer/OfficerDashboardPage';
import { OfficerMapPage } from '@/pages/officer/OfficerMapPage';
import { OfficerQueuePage } from '@/pages/officer/OfficerQueuePage';
import { ForgotPasswordPage } from '@/pages/public/ForgotPasswordPage';
import { LandingPage } from '@/pages/public/LandingPage';
import { LoginPage } from '@/pages/public/LoginPage';
import { NotFoundPage } from '@/pages/public/NotFoundPage';
import { RegisterPage } from '@/pages/public/RegisterPage';
import { ResetPasswordPage } from '@/pages/public/ResetPasswordPage';
import { UnauthorizedPage } from '@/pages/public/UnauthorizedPage';
import { NotificationsPage } from '@/pages/shared/NotificationsPage';
import { GisHotspotAnalyticsPage } from '@/pages/shared/GisHotspotAnalyticsPage';
import { ProfilePage } from '@/pages/shared/ProfilePage';
import { StaffGovernanceDetailPage } from '@/pages/shared/StaffGovernanceDetailPage';
import { SupervisorAnalyticsPage } from '@/pages/supervisor/SupervisorAnalyticsPage';
import { SupervisorDashboardPage } from '@/pages/supervisor/SupervisorDashboardPage';
import { SupervisorEscalationsPage } from '@/pages/supervisor/SupervisorEscalationsPage';
import { SupervisorVerificationQueuePage } from '@/pages/supervisor/SupervisorVerificationQueuePage';

function DashboardRedirect() {
  const { profile } = useAuth();
  if (!profile) {
    return <Navigate to="/login" replace />;
  }
  return <Navigate to={ROLE_HOME_ROUTE[profile.role]} replace />;
}

export function AppRoutes() {
  return (
    <Routes>
      {/* Public pages */}
      <Route element={<PublicLayout />}>
        <Route path="/" element={<LandingPage />} />
        <Route path="/unauthorized" element={<UnauthorizedPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />

        <Route element={<PublicOnlyRoute />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        </Route>
      </Route>

      {/* Authenticated application routes */}
      <Route element={<ProtectedRoute />}>
        <Route element={<AppShell />}>
          <Route path="/dashboard" element={<DashboardRedirect />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/notifications" element={<NotificationsPage />} />

          {/* Citizen portal */}
          <Route element={<RoleGuard allowedRoles={['citizen']} />}>
            <Route path="/citizen" element={<CitizenHomePage />} />
            <Route path="/citizen/submit" element={<SubmitComplaintPage />} />
            <Route path="/citizen/complaints" element={<MyComplaintsPage />} />
            <Route path="/citizen/complaints/:id" element={<ComplaintDetailPage />} />
            <Route path="/citizen/map" element={<CitizenMapPage />} />
          </Route>

          {/* Officer portal */}
          <Route element={<RoleGuard allowedRoles={['officer']} />}>
            <Route path="/officer" element={<OfficerDashboardPage />} />
            <Route path="/officer/queue" element={<OfficerQueuePage />} />
            <Route path="/officer/queue/:id" element={<OfficerComplaintDetailPage />} />
            <Route path="/officer/map" element={<OfficerMapPage />} />
          </Route>

          {/* Department Head portal */}
          <Route element={<RoleGuard allowedRoles={['department_head']} />}>
            <Route path="/department" element={<DepartmentDashboardPage />} />
            <Route path="/department/complaints" element={<DepartmentComplaintsPage />} />
            <Route path="/department/complaints/:id" element={<StaffGovernanceDetailPage />} />
            <Route path="/department/analytics" element={<DepartmentAnalyticsPage />} />
            <Route path="/department/gis" element={<GisHotspotAnalyticsPage />} />
          </Route>

          {/* Supervisor portal */}
          <Route element={<RoleGuard allowedRoles={['supervisor']} />}>
            <Route path="/supervisor" element={<SupervisorDashboardPage />} />
            <Route path="/supervisor/verifications" element={<SupervisorVerificationQueuePage />} />
            <Route path="/supervisor/escalations" element={<SupervisorEscalationsPage />} />
            <Route path="/supervisor/complaints/:id" element={<StaffGovernanceDetailPage />} />
            <Route path="/supervisor/gis" element={<GisHotspotAnalyticsPage />} />
            <Route path="/supervisor/analytics" element={<SupervisorAnalyticsPage />} />
          </Route>

          {/* Admin portal */}
          <Route element={<RoleGuard allowedRoles={['admin']} />}>
            <Route path="/admin" element={<AdminDashboardPage />} />
            <Route path="/admin/complaints" element={<AdminComplaintsPage />} />
            <Route path="/admin/complaints/:id" element={<AdminComplaintDetailPage />} />
            <Route path="/admin/departments" element={<AdminDepartmentsPage />} />
            <Route path="/admin/wards" element={<AdminWardsPage />} />
            <Route path="/admin/users" element={<AdminUsersPage />} />
            <Route path="/admin/test-credentials" element={<AdminTestingCredentialsPage />} />
            <Route path="/admin/ai-settings" element={<AdminAiSettingsPage />} />
            <Route path="/admin/gis" element={<GisHotspotAnalyticsPage />} />
            <Route path="/admin/analytics" element={<AdminAnalyticsPage />} />
          </Route>
        </Route>
      </Route>

      {/* Fallback 404 */}
      <Route element={<PublicLayout />}>
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
        <Toaster position="top-right" richColors closeButton />
      </AuthProvider>
    </ErrorBoundary>
  );
}

export default App;
