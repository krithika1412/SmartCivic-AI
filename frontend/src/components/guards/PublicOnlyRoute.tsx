import { Navigate, Outlet } from 'react-router-dom';
import { LoadingState } from '@/components/common/LoadingState';
import { useAuth } from '@/contexts/AuthContext';
import { ROLE_HOME_ROUTE } from '@/lib/constants';

/**
 * Redirects already-authenticated users away from login/register pages to their role home.
 */
export function PublicOnlyRoute() {
  const { session, profile, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <LoadingState message="Loading SmartCivic AI..." />
      </div>
    );
  }

  if (session && profile) {
    return <Navigate to={ROLE_HOME_ROUTE[profile.role]} replace />;
  }

  return <Outlet />;
}
