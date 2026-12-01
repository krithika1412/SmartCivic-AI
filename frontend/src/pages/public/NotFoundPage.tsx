import { Compass } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

export function NotFoundPage() {
  return (
    <div className="mx-auto flex min-h-[70vh] max-w-lg items-center justify-center px-4">
      <Card className="w-full text-center">
        <CardContent className="space-y-4 py-10">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-navy-50 text-navy-800">
            <Compass className="h-6 w-6 text-teal-600" />
          </div>
          <h1 className="text-xl font-bold text-navy-900">Page Not Found</h1>
          <p className="text-sm text-slate-600">
            The requested SmartCivic AI route does not exist or has moved.
          </p>
          <div className="pt-2">
            <Link to="/">
              <Button variant="primary">Back to Home</Button>
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
