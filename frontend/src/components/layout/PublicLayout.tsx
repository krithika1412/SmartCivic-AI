import { Landmark } from 'lucide-react';
import { Link, Outlet } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { APP_NAME, ROLE_HOME_ROUTE } from '@/lib/constants';

export function PublicLayout() {
  const { session, profile } = useAuth();

  return (
    <div className="flex min-h-screen flex-col bg-slate-50">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
          <Link to="/" className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-navy-800 text-white">
              <Landmark className="h-5 w-5 text-teal-400" />
            </div>
            <div>
              <span className="text-base font-bold tracking-tight text-navy-900">
                {APP_NAME}
              </span>
              <span className="hidden text-xs text-slate-500 sm:block">
                Municipal Complaint &amp; AI Routing Portal
              </span>
            </div>
          </Link>

          <div className="flex items-center gap-2.5">
            {session && profile ? (
              <Link to={ROLE_HOME_ROUTE[profile.role]}>
                <Button variant="accent" size="sm">
                  Go to Dashboard
                </Button>
              </Link>
            ) : (
              <>
                <Link to="/login">
                  <Button variant="ghost" size="sm">
                    Sign In
                  </Button>
                </Link>
                <Link to="/register">
                  <Button variant="primary" size="sm">
                    Citizen Register
                  </Button>
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1">
        <Outlet />
      </main>

      <footer className="border-t border-slate-200 bg-white py-6 text-center text-xs text-slate-500">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          {APP_NAME} — AI-Based Smart Complaint Management &amp; Automated Department Routing System
        </div>
      </footer>
    </div>
  );
}
