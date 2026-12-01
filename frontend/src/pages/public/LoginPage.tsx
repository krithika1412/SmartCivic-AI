import { useState, type FormEvent } from 'react';
import { Clock, Lock, Mail, ShieldCheck } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { ConfigurationNotice } from '@/components/common/ConfigurationNotice';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { ROLE_HOME_ROUTE } from '@/lib/constants';

interface LocationState {
  from?: { pathname?: string };
}

export function LoginPage() {
  const { signIn, isConfigured, sessionExpiredMessage, clearSessionExpiredMessage } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const state = location.state as LocationState | null;

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);
    clearSessionExpiredMessage();

    if (!email.trim() || !password) {
      setErrorMessage('Please enter both email and password.');
      return;
    }

    setIsSubmitting(true);
    const { error, profile } = await signIn(email.trim(), password);
    setIsSubmitting(false);

    if (error) {
      setErrorMessage(error);
      toast.error(error);
      return;
    }

    toast.success('Signed in successfully');
    const requestedPath = state?.from?.pathname;
    const isAuthRoute = requestedPath === '/login' || requestedPath === '/register';
    const roleHome = profile ? ROLE_HOME_ROUTE[profile.role] : '/dashboard';
    const redirectTo = requestedPath && !isAuthRoute ? requestedPath : roleHome;
    navigate(redirectTo, { replace: true });
  };

  return (
    <div className="mx-auto flex max-w-md flex-col justify-center px-4 py-12 sm:px-6">
      <ConfigurationNotice />

      <Card className="border-slate-200 shadow-sm">
        <CardHeader className="space-y-2">
          <div className="inline-flex w-fit items-center gap-1.5 rounded-full border border-teal-200 bg-teal-50 px-2.5 py-1 text-xs font-medium text-teal-800">
            <ShieldCheck className="h-3.5 w-3.5 text-teal-600" />
            Verified Role Access
          </div>
          <CardTitle className="text-xl">Sign In to SmartCivic AI</CardTitle>
          <CardDescription>
            Sign in with your Supabase Auth credentials. You will be redirected to your verified
            Citizen, Officer, Department, Supervisor, or Admin dashboard.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            {sessionExpiredMessage ? (
              <div
                className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900"
                role="status"
              >
                <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>{sessionExpiredMessage}</span>
              </div>
            ) : null}

            {errorMessage ? (
              <div
                className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
                role="alert"
              >
                {errorMessage}
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor="login-email">Email Address</Label>
              <div className="relative">
                <Mail className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-400" />
                <Input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  placeholder="name@municipality.gov"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="pl-9"
                  required
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="login-password">Password</Label>
                <Link
                  to="/forgot-password"
                  className="text-xs font-medium text-teal-600 hover:text-teal-700"
                >
                  Forgot password?
                </Link>
              </div>
              <div className="relative">
                <Lock className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-400" />
                <Input
                  id="login-password"
                  type="password"
                  autoComplete="current-password"
                  placeholder="Enter your password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="pl-9"
                  required
                />
              </div>
            </div>

            <Button
              type="submit"
              variant="primary"
              className="w-full"
              disabled={isSubmitting || !isConfigured}
            >
              {isSubmitting ? 'Signing in...' : 'Sign In'}
            </Button>

            <div className="space-y-2 border-t border-slate-100 pt-3 text-center text-sm text-slate-600">
              <p>
                New citizen user?{' '}
                <Link to="/register" className="font-medium text-teal-600 hover:text-teal-700">
                  Create a citizen account
                </Link>
              </p>
              <p className="text-xs text-slate-400">
                Municipal staff accounts are provisioned and role-verified by a System Administrator.
              </p>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
