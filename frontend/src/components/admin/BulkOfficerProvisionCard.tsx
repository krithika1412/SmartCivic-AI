import { useState } from 'react';
import { CheckCircle2, Download, Eye, Layers, ShieldCheck, X } from 'lucide-react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  adminService,
  type BulkOfficerCreateResponse,
  type BulkOfficerPreviewResponse,
  type BulkOfficerVerificationReport,
} from '@/services/adminService';

interface BulkOfficerProvisionCardProps {
  accessToken?: string;
  onProvisioned: () => void;
  onClose: () => void;
}

export function BulkOfficerProvisionCard({
  accessToken,
  onProvisioned,
  onClose,
}: BulkOfficerProvisionCardProps) {
  const [emailDomain, setEmailDomain] = useState('smartcivic.gov');
  const [emailPrefix, setEmailPrefix] = useState('');
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [isExecuting, setIsExecuting] = useState(false);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);

  const [preview, setPreview] = useState<BulkOfficerPreviewResponse | null>(null);
  const [executionResult, setExecutionResult] = useState<BulkOfficerCreateResponse | null>(null);
  const [report, setReport] = useState<BulkOfficerVerificationReport | null>(null);

  const handleLoadPreview = async () => {
    if (!accessToken) {
      toast.error('Active admin session token is required.');
      return;
    }
    setIsLoadingPreview(true);
    setExecutionResult(null);
    const res = await adminService.previewBulkWardOfficers(
      { emailDomain, emailPrefix: emailPrefix || undefined },
      accessToken,
    );
    setIsLoadingPreview(false);

    if (res.error || !res.data) {
      toast.error(res.error ?? 'Unable to generate bulk officer preview.');
      return;
    }

    setPreview(res.data);
    setReport(res.data.verification_report);
    toast.success(
      `Loaded ${res.data.total_mappings} ward-department mappings (${res.data.will_create_count} to create, ${res.data.skipped_count} existing preserved).`,
    );
  };

  const handleRefreshReport = async () => {
    if (!accessToken) {
      toast.error('Active admin session token is required.');
      return;
    }
    const res = await adminService.getBulkOfficerVerificationReport(accessToken);
    if (res.error || !res.data) {
      toast.error(res.error ?? 'Failed to fetch ward-department coverage report.');
      return;
    }
    setReport(res.data);
  };

  const handleConfirmProvisioning = async () => {
    if (!accessToken) {
      toast.error('Active admin session token is required.');
      return;
    }
    setIsExecuting(true);
    const res = await adminService.createBulkWardOfficers(
      { emailDomain, emailPrefix: emailPrefix || undefined, confirm: true },
      accessToken,
    );
    setIsExecuting(false);
    setIsConfirmOpen(false);

    if (res.error || !res.data) {
      toast.error(res.error ?? 'Bulk officer creation failed.');
      return;
    }

    setExecutionResult(res.data);
    setReport(res.data.verification_report);
    if (res.data.created_count > 0) {
      onProvisioned();
    }
    if (res.data.failed_count > 0) {
      toast.warning(res.data.message);
    } else {
      toast.success(res.data.message);
    }

    // Refresh preview so subsequent re-runs reflect skipped existing mappings
    const refreshed = await adminService.previewBulkWardOfficers(
      { emailDomain, emailPrefix: emailPrefix || undefined },
      accessToken,
    );
    if (refreshed.data) {
      setPreview(refreshed.data);
    }
  };

  const handleDownloadCredentialsCsv = () => {
    if (!executionResult) return;
    const createdRows = executionResult.results.filter(
      (r) => r.status === 'created' && r.initial_password,
    );
    if (createdRows.length === 0) {
      toast.info('No newly generated credentials to download.');
      return;
    }
    const header = ['Ward', 'Zone', 'DepartmentCode', 'DepartmentName', 'Email', 'InitialPassword', 'OfficerId'];
    const lines = createdRows.map((r) =>
      [
        r.ward_number,
        r.zone_code,
        r.department_code,
        `"${r.department_name.replace(/"/g, '""')}"`,
        r.email,
        `"${(r.initial_password ?? '').replace(/"/g, '""')}"`,
        r.officer_id ?? '',
      ].join(','),
    );
    const blob = new Blob([[header.join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'smartcivic-bulk-officers-credentials.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  const activeReport = executionResult?.verification_report ?? report;

  return (
    <Card className="border-navy-200 bg-slate-50/40">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <CardTitle className="flex items-center gap-2">
            <Layers className="h-5 w-5 text-teal-600" />
            Bulk Officer Matrix Provisioning (Wards × Departments)
          </CardTitle>
          <CardDescription>
            Reads live zones, wards, departments, and department_ward_mapping from Supabase via backend Admin API.
            Preserves all existing accounts and never exposes service-role credentials.
          </CardDescription>
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close bulk provisioning">
          <X className="h-4 w-4" />
        </Button>
      </CardHeader>

      <CardContent className="space-y-5">
        {/* Configuration & Actions */}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1.5">
            <Label htmlFor="bulk-email-domain">Email Domain</Label>
            <Input
              id="bulk-email-domain"
              value={emailDomain}
              onChange={(e) => setEmailDomain(e.target.value)}
              placeholder="smartcivic.gov"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bulk-email-prefix">Alias Prefix (Optional)</Label>
            <Input
              id="bulk-email-prefix"
              value={emailPrefix}
              onChange={(e) => setEmailPrefix(e.target.value)}
              placeholder="e.g. testuser for Gmail +aliases"
            />
          </div>
          <div className="flex items-end gap-2 sm:col-span-2">
            <Button
              type="button"
              variant="primary"
              onClick={() => void handleLoadPreview()}
              disabled={isLoadingPreview || isExecuting}
            >
              <Eye className="h-4 w-4" />
              {isLoadingPreview ? 'Loading Mappings...' : 'Load Bulk Preview'}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => void handleRefreshReport()}
              disabled={isLoadingPreview || isExecuting}
            >
              <CheckCircle2 className="h-4 w-4" />
              Coverage Report
            </Button>
            {preview && preview.will_create_count > 0 ? (
              <Button
                type="button"
                variant="accent"
                onClick={() => setIsConfirmOpen(true)}
                disabled={isExecuting}
              >
                <ShieldCheck className="h-4 w-4" />
                Provision {preview.will_create_count} Missing Officers
              </Button>
            ) : null}
          </div>
        </div>

        {/* Preview Summary & Table */}
        {preview ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge variant="navy">Total Mappings: {preview.total_mappings}</Badge>
              <Badge variant="teal">Will Create: {preview.will_create_count}</Badge>
              <Badge variant="default">Skipped Existing: {preview.skipped_count}</Badge>
            </div>

            <div className="max-h-72 overflow-auto rounded-lg border border-slate-200 bg-white">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
                  <tr>
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">Ward</th>
                    <th className="px-3 py-2">Zone</th>
                    <th className="px-3 py-2">Department</th>
                    <th className="px-3 py-2">Planned Email</th>
                    <th className="px-3 py-2">Role / Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {preview.items.map((item, idx) => (
                    <tr key={item.mapping_id}>
                      <td className="px-3 py-2 text-slate-400">{idx + 1}</td>
                      <td className="px-3 py-2 font-medium text-navy-900">
                        {item.ward_number} — {item.ward_name}
                      </td>
                      <td className="px-3 py-2 text-slate-600">{item.zone_code}</td>
                      <td className="px-3 py-2 text-slate-700">
                        {item.department_name} ({item.department_code})
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-700">{item.email}</td>
                      <td className="px-3 py-2">
                        {item.action === 'create' ? (
                          <Badge variant="teal">Will Create (officer)</Badge>
                        ) : (
                          <Badge variant="default" title={item.skip_reason ?? undefined}>
                            Skipped (Existing)
                          </Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}

        {/* Execution Summary & Credentials */}
        {executionResult ? (
          <div className="space-y-3 rounded-lg border border-teal-200 bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-navy-900">Provisioning Results:</span>
                <Badge variant="success">Created: {executionResult.created_count}</Badge>
                <Badge variant="default">Skipped Existing: {executionResult.skipped_count}</Badge>
                <Badge variant={executionResult.failed_count > 0 ? 'warning' : 'default'}>
                  Failed: {executionResult.failed_count}
                </Badge>
              </div>
              {executionResult.created_count > 0 ? (
                <Button type="button" variant="outline" size="sm" onClick={handleDownloadCredentialsCsv}>
                  <Download className="h-3.5 w-3.5" />
                  Download One-Time Credentials CSV
                </Button>
              ) : null}
            </div>

            <div className="max-h-60 overflow-auto rounded-md border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Ward / Dept</th>
                    <th className="px-3 py-2">Email</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">One-Time Initial Password / Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {executionResult.results.map((r) => (
                    <tr key={r.mapping_id}>
                      <td className="px-3 py-2 font-medium text-navy-900">
                        {r.ward_number} • {r.department_code}
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px]">{r.email}</td>
                      <td className="px-3 py-2">
                        <Badge
                          variant={
                            r.status === 'created'
                              ? 'success'
                              : r.status === 'failed'
                                ? 'warning'
                                : 'default'
                          }
                        >
                          {r.status}
                        </Badge>
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-700">
                        {r.status === 'created' ? r.initial_password : r.detail}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}

        {/* Verification Report */}
        {activeReport ? (
          <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-navy-900">
                Verification Report — Ward &amp; Department Coverage
              </span>
              <div className="flex flex-wrap gap-2">
                <Badge variant={activeReport.coverage_complete ? 'success' : 'warning'}>
                  Covered Mappings: {activeReport.total_covered_mappings} /{' '}
                  {activeReport.total_expected_mappings}
                </Badge>
                <Badge variant="navy">
                  Active Ward Officers: {activeReport.total_active_ward_officers}
                </Badge>
              </div>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded border border-slate-200 p-3">
                <p className="mb-2 text-xs font-semibold text-slate-700">Count per Ward</p>
                <div className="space-y-1 text-xs">
                  {activeReport.counts_by_ward.map((w) => (
                    <div key={w.ward_id} className="flex items-center justify-between">
                      <span>
                        {w.ward_number} ({w.zone_code})
                      </span>
                      <span className="font-semibold text-navy-900">
                        {w.officer_count} / {w.expected_count}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="rounded border border-slate-200 p-3">
                <p className="mb-2 text-xs font-semibold text-slate-700">Count per Department</p>
                <div className="space-y-1 text-xs">
                  {activeReport.counts_by_department.map((d) => (
                    <div key={d.department_id} className="flex items-center justify-between">
                      <span>
                        {d.department_code} — {d.department_name}
                      </span>
                      <span className="font-semibold text-navy-900">
                        {d.officer_count} / {d.expected_count}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </CardContent>

      <ConfirmDialog
        open={isConfirmOpen}
        title="Confirm Bulk Officer Provisioning"
        description={`This will create ${preview?.will_create_count ?? 0} new auth.users, public.users (role=officer), and active public.officers records via the backend Supabase Admin API. Existing accounts (${preview?.skipped_count ?? 0}) will not be modified or deleted.`}
        confirmLabel={`Create ${preview?.will_create_count ?? 0} Officers`}
        variant="primary"
        isLoading={isExecuting}
        onConfirm={() => void handleConfirmProvisioning()}
        onCancel={() => setIsConfirmOpen(false)}
      />
    </Card>
  );
}
