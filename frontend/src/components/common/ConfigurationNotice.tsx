import { Database, ShieldAlert } from 'lucide-react';
import { isSupabaseConfigured } from '@/lib/supabase';

export function ConfigurationNotice() {
  if (isSupabaseConfigured) {
    return null;
  }

  return (
    <div className="mb-6 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
      <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
      <div className="space-y-1">
        <p className="font-semibold">Supabase Environment Variables Not Configured</p>
        <p className="text-amber-800">
          Copy <code className="rounded bg-amber-100 px-1.5 py-0.5 text-xs">frontend/.env.example</code> to{' '}
          <code className="rounded bg-amber-100 px-1.5 py-0.5 text-xs">frontend/.env</code> and set{' '}
          <code className="rounded bg-amber-100 px-1.5 py-0.5 text-xs">VITE_SUPABASE_URL</code> and{' '}
          <code className="rounded bg-amber-100 px-1.5 py-0.5 text-xs">VITE_SUPABASE_PUBLISHABLE_KEY</code> to enable live authentication and PostgreSQL queries.
        </p>
        <p className="flex items-center gap-1.5 text-xs text-amber-700">
          <Database className="h-3.5 w-3.5" />
          Security note: Never place a Supabase service role key in any frontend file.
        </p>
      </div>
    </div>
  );
}
