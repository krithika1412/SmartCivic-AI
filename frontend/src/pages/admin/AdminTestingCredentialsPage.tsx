import { useMemo, useState } from 'react';
import { CheckCircle2, Download, Eye, KeyRound, ShieldAlert, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { PageHeader } from '@/components/common/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import {
  adminService,
  type TestCredentialsCreateResponse,
  type TestCredentialsPreviewResponse,
} from '@/services/adminService';

export function AdminTestingCredentialsPage() {
  const { session } = useAuth();
  const [emailDomain, setEmailDomain] = useState('smartcivic.gov');
  const [emailPrefix, setEmailPrefix] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'officer' | 'supervisor'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'created' | 'existing' | 'failed'>('all');

  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [isProvisioning, setIsProvisioning] = useState(false);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);

  const [preview, setPreview] = useState<TestCredentialsPreviewResponse | null>(null);
  const [result, setResult] = useState<TestCredentialsCreateResponse | null>(null);

  const handleLoadPreview = async () => {
    if (!session?.access_token) {
      toast.error('Active admin session token is required.');
      return;
    }
    setIsLoadingPreview(true);
    setResult(null);
    const res = await adminService.previewTestCredentials(
      { emailDomain, emailPrefix: emailPrefix || undefined },
      session.access_token,
    );
    setIsLoadingPreview(false);

    if (res.error || !res.data) {
      toast.error(res.error ?? 'Failed to load test credentials preview.');
      return;
    }

    setPreview(res.data);
    toast.success(
      `Checked ${res.data.auth_users_checked} Supabase Auth users: ${res.data.will_create_count} accounts to create, ${res.data.existing_count} existing preserved.`,
    );
  };

  const handleConfirmProvisioning = async () => {
    if (!session?.access_token) {
      toast.error('Active admin session token is required.');
      return;
    }
    setIsProvisioning(true);
    const res = await adminService.createTestCredentials(
      { emailDomain, emailPrefix: emailPrefix || undefined, confirm: true },
      session.access_token,
    );
    setIsProvisioning(false);
    setIsConfirmOpen(false);

    if (res.error || !res.data) {
      toast.error(res.error ?? 'Failed to provision test credentials.');
      return;
    }

    setResult(res.data);
    if (res.data.failed_count > 0) {
      toast.warning(res.data.message);
    } else {
      toast.success(res.data.message);
    }

    const refreshed = await adminService.previewTestCredentials(
      { emailDomain, emailPrefix: emailPrefix || undefined },
      session.access_token,
    );
    if (refreshed.data) {
      setPreview(refreshed.data);
    }
  };

  const handleExportCsv = () => {
    if (!result || result.results.length === 0) {
      toast.info('Provision or inspect test credentials first before exporting CSV.');
      return;
    }
    const header = [
      'AccountStatus',
      'Role',
      'Email',
      'InitialPassword',
      'ZoneCode',
      'ZoneName',
      'WardNumber',
      'DepartmentCode',
      'DepartmentName',
      'LoginVerified',
      'PermissionVerified',
      'Notes',
    ];
    const lines = result.results.map((r) => [
      r.account_status === 'created'
        ? 'NEWLY_CREATED'
        : r.account_status === 'existing'
          ? 'EXISTING_PRESERVED'
          : 'FAILED',
      r.role,
      r.email,
      r.account_status === 'created'
        ? `"${(r.initial_password ?? '').replace(/"/g, '""')}"`
          : 'EXISTING_PASSWORD_PRESERVED',
      r.zone_code,
      `"${r.zone_name.replace(/"/g, '""')}"`,
      r.ward_number ?? (r.role === 'supervisor' ? 'ALL_WARDS' : ''),
      r.department_code ?? (r.role === 'supervisor' ? 'ALL_DEPTS' : ''),
      `"${(r.department_name ?? '').replace(/"/g, '""')}"`,
      r.login_verified === null || r.login_verified === undefined ? 'N/A' : String(r.login_verified),
      r.permission_verified === null || r.permission_verified === undefined
        ? 'N/A'
        : String(r.permission_verified),
      `"${(r.detail ?? '').replace(/"/g, '""')}"`,
    ].join(','));

    const blob = new Blob([[header.join(','), ...lines].join('\n')], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'smartcivic-test-login-credentials.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  const filteredPreviewItems = useMemo(() => {
    if (!preview) return [];
    return preview.items.filter((item) => roleFilter === 'all' || item.role === roleFilter);
  }, [preview, roleFilter]);

  const filteredResultItems = useMemo(() => {
    if (!result) return [];
    return result.results.filter((item) => {
      if (roleFilter !== 'all' && item.role !== roleFilter) return false;
      if (statusFilter !== 'all' && item.account_status !== statusFilter) return false;
      return true;
    });
  }, [result, roleFilter, statusFilter]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Testing Login Credentials"
        description="Admin-only generator for unique Officer & Zone-Wide Supervisor test logins backed by Supabase Auth, public.users, and RLS verification."
        badge={<Badge variant="navy">Admin QA Security</Badge>}
      />

      <Card className="border-navy-200 bg-slate-50/40">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <KeyRound className="h-4 w-4 text-teal-600" />
            Step 1 — Configure &amp; Preview Staff Accounts (Read-Only Check)
          </CardTitle>
          <CardDescription>
            Inspects Supabase Auth (`auth.users`), `public.users`, `public.officers`, and `supervisor_assignments` before any creation.
            Existing accounts are preserved untouched and never overwritten.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1.5">
              <Label htmlFor="cred-email-domain">Email Domain</Label>
              <Input
                id="cred-email-domain"
                value={emailDomain}
                onChange={(e) => setEmailDomain(e.target.value)}
                placeholder="smartcivic.gov"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cred-email-prefix">Alias Prefix (Optional)</Label>
              <Input
                id="cred-email-prefix"
                value={emailPrefix}
                onChange={(e) => setEmailPrefix(e.target.value)}
                placeholder="e.g. qa for Gmail +aliases"
              />
            </div>
            <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
              <Button
                type="button"
                variant="primary"
                onClick={() => void handleLoadPreview()}
                disabled={isLoadingPreview || isProvisioning}
              >
                <Eye className="h-4 w-4" />
                {isLoadingPreview ? 'Inspecting Supabase Auth & DB...' : 'Preview Test Accounts'}
              </Button>
              {preview && preview.will_create_count > 0 ? (
                <Button
                  type="button"
                  variant="accent"
                  onClick={() => setIsConfirmOpen(true)}
                  disabled={isProvisioning}
                >
                  <ShieldCheck className="h-4 w-4" />
                  Create {preview.will_create_count} Missing Accounts &amp; Verify Logins
                </Button>
              ) : null}
            </div>
          </div>

          {preview ? (
            <div className="flex flex-wrap gap-2 text-xs">
              <Badge variant="navy">Officers Found in DB: {preview.officers_found}</Badge>
              <Badge variant="navy">Supervisors Found in DB: {preview.supervisors_found}</Badge>
              <Badge variant="default">Auth Users Checked: {preview.auth_users_checked}</Badge>
              <Badge variant="teal">Newly Planned: {preview.will_create_count}</Badge>
              <Badge variant="default">Existing Preserved: {preview.existing_count}</Badge>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Filters */}
      {preview || result ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter credentials by role"
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value as 'all' | 'officer' | 'supervisor')}
              className="h-9 rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-800"
            >
              <option value="all">All Roles (Officers &amp; Supervisors)</option>
              <option value="supervisor">Supervisors Only</option>
              <option value="officer">Officers Only</option>
            </select>
            {result ? (
              <select
                aria-label="Filter results by status"
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as 'all' | 'created' | 'existing' | 'failed')
                }
                className="h-9 rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-800"
              >
                <option value="all">All Account States</option>
                <option value="created">Newly Created Only</option>
                <option value="existing">Existing Preserved Only</option>
                <option value="failed">Failed Only</option>
              </select>
            ) : null}
          </div>
          {result ? (
            <Button type="button" variant="outline" size="sm" onClick={handleExportCsv}>
              <Download className="h-3.5 w-3.5" />
              Export Testing Credentials CSV
            </Button>
          ) : null}
        </div>
      ) : null}

      {/* Provisioning Results Table (Shown after confirmed creation) */}
      {result ? (
        <Card className="border-teal-200">
          <CardHeader>
            <CardTitle className="text-base">
              Provisioned &amp; Verified Test Credentials ({filteredResultItems.length})
            </CardTitle>
            <CardDescription>{result.message}</CardDescription>
            <div className="flex flex-wrap gap-2 pt-2 text-xs">
              <Badge variant="navy">Officers Found: {result.officers_found}</Badge>
              <Badge variant="navy">Supervisors Found: {result.supervisors_found}</Badge>
              <Badge variant="success">Newly Created: {result.created_count}</Badge>
              <Badge variant="default">Existing Preserved: {result.existing_count}</Badge>
              <Badge variant="teal">Logins &amp; RLS Verified: {result.verified_login_count}</Badge>
              <Badge variant={result.failed_count > 0 ? 'warning' : 'default'}>
                Failed: {result.failed_count}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] uppercase text-slate-500">
                  <th className="py-2.5 pr-3">Account State</th>
                  <th className="py-2.5 pr-3">Role</th>
                  <th className="py-2.5 pr-3">Email</th>
                  <th className="py-2.5 pr-3">Initial Password</th>
                  <th className="py-2.5 pr-3">Zone / Ward / Department</th>
                  <th className="py-2.5">Login &amp; Permission Verification</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredResultItems.map((item) => (
                  <tr key={item.slot_key}>
                    <td className="py-2.5 pr-3">
                      {item.account_status === 'created' ? (
                        <Badge variant="success">Newly Created</Badge>
                      ) : item.account_status === 'existing' ? (
                        <Badge variant="default">Existing (Preserved)</Badge>
                      ) : (
                        <Badge variant="warning">Failed</Badge>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 font-medium capitalize text-navy-900">{item.role}</td>
                    <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-800">{item.email}</td>
                    <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-700">
                      {item.account_status === 'created'
                        ? item.initial_password
                        : 'Existing password preserved (not modified)'}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-700">
                      <span className="font-medium">{item.zone_code}</span>
                      {item.role === 'supervisor'
                        ? ' • All Wards • All Departments (Zone-Wide)'
                        : ` • ${item.ward_number ?? '—'} • ${item.department_code ?? '—'}`}
                    </td>
                    <td className="py-2.5">
                      {item.account_status === 'created' ? (
                        item.login_verified && item.permission_verified ? (
                          <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Login &amp; RLS Verified
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-medium text-amber-700">
                            <ShieldAlert className="h-3.5 w-3.5" />
                            {item.detail}
                          </span>
                        )
                      ) : (
                        <span className="text-slate-500">{item.detail}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      ) : null}

      {/* Preview Table (Always shown when preview loaded and no final result yet) */}
      {preview && !result ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Planned Test Accounts Preview ({filteredPreviewItems.length})
            </CardTitle>
            <CardDescription>
              Unique passwords are generated securely via CSPRNG only when you confirm creation below.
            </CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] uppercase text-slate-500">
                  <th className="py-2.5 pr-3">Status</th>
                  <th className="py-2.5 pr-3">Role</th>
                  <th className="py-2.5 pr-3">Planned / Existing Email</th>
                  <th className="py-2.5 pr-3">Zone</th>
                  <th className="py-2.5 pr-3">Ward</th>
                  <th className="py-2.5">Department</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredPreviewItems.map((item) => (
                  <tr key={item.slot_key}>
                    <td className="py-2.5 pr-3">
                      {item.account_status === 'will_create' ? (
                        <Badge variant="teal">Will Create</Badge>
                      ) : (
                        <Badge variant="default" title={item.reason ?? undefined}>
                          Existing (Preserved)
                        </Badge>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 font-medium capitalize text-navy-900">{item.role}</td>
                    <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-800">{item.email}</td>
                    <td className="py-2.5 pr-3 text-slate-700">{item.zone_code}</td>
                    <td className="py-2.5 pr-3 text-slate-700">
                      {item.ward_number ?? (item.role === 'supervisor' ? 'All Wards' : '—')}
                    </td>
                    <td className="py-2.5 text-slate-700">
                      {item.department_name
                        ? `${item.department_name} (${item.department_code})`
                        : 'All Departments'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      ) : null}

      <ConfirmDialog
        open={isConfirmOpen}
        title="Confirm Creation of Missing Test Credentials"
        description={`This will create ${preview?.will_create_count ?? 0} new Supabase Auth accounts, public.users rows, active public.officers rows (and supervisor_assignments for supervisors), then verify real password login and RLS permissions for each created account. All ${preview?.existing_count ?? 0} existing accounts remain completely untouched.`}
        confirmLabel={`Create ${preview?.will_create_count ?? 0} Accounts & Verify`}
        variant="primary"
        isLoading={isProvisioning}
        onConfirm={() => void handleConfirmProvisioning()}
        onCancel={() => setIsConfirmOpen(false)}
      />
    </div>
  );
}
