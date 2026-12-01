import { ShieldAlert } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useAuth } from '@/contexts/AuthContext';
import { ROLE_HOME_ROUTE, ROLE_LABELS } from '@/lib/constants';

export function UnauthorizedPage() {
  const { profile } = useAuth();
  const homePath = profile ? ROLE_HOME_ROUTE[profile.role] : '/';

  return (
    <div className="mx-auto flex min-h-[70vh] max-w-lg items-center justify-center px-4">
      <Card className="w-full text-center">
        <CardContent className="space-y-4 py-10">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-red-100 text-red-600">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <h1 className="text-xl font-bold text-navy-900">Access Restricted</h1>
          <p className="text-sm text-slate-600">
            {profile
              ? `Your current role (${ROLE_LABELS[profile.role]}) does not have permission to view this portal.`
              : 'You do not have permission to access this route.'}
          </p>
          <div className="pt-2">
            <Link to={homePath}>
              <Button variant="primary">Return to Allowed Dashboard</Button>
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
