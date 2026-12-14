import { useCallback, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Cpu,
  GitMerge,
  RefreshCw,
  ShieldAlert,
  Tags,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { RoutingAuditCard } from '@/components/common/RoutingAuditCard';
import { ComplaintSeverityBadge, ComplaintStatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { formatDateTime } from '@/lib/utils';
import { adminService } from '@/services/adminService';
import { complaintService } from '@/services/complaintService';
import { duplicateService, type OfficerDuplicateOverview } from '@/services/duplicateService';
import { governanceService } from '@/services/governanceService';
import { officerService, type OfficerComplaintFullDetail } from '@/services/officerService';
import { riskService } from '@/services/riskService';
import type { ComplaintSeverity } from '@/types';

export function AdminComplaintDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { session, profile } = useAuth();
  const accessToken = session?.access_token ?? '';
  const adminUserId = profile?.id ?? '';

  const [selectedOfficerId, setSelectedOfficerId] = useState('');
  const [reassignReason, setReassignReason] = useState('');
  const [isReassigning, setIsReassigning] = useState(false);

  const [overrideSeverityVal, setOverrideSeverityVal] = useState<ComplaintSeverity | ''>('');
  const [severityReason, setSeverityReason] = useState('');
  const [isOverridingSeverity, setIsOverridingSeverity] = useState(false);

  const [correctedCategory, setCorrectedCategory] = useState('');
  const [correctedSubcategory, setCorrectedSubcategory] = useState('');
  const [categoryReason, setCategoryReason] = useState('');
  const [isSavingCategory, setIsSavingCategory] = useState(false);

  const [pendingAction, setPendingAction] = useState<'reassign' | 'category' | 'merge_confirm' | 'merge_dismiss' | null>(null);
  const [isMergeBusy, setIsMergeBusy] = useState(false);

  const workspaceQuery = useCallback(
    () => officerService.getComplaintWorkspace(id ?? ''),
    [id],
  );
  const officersQuery = useCallback(() => governanceService.listScopedOfficers(), []);
  const categoriesQuery = useCallback(() => complaintService.listCategories(), []);
  const dupQuery = useCallback(
    () => duplicateService.getOfficerDuplicateOverview(id ?? '', accessToken),
    [id, accessToken],
  );

  const {
    data: workspace,
    error,
    isLoading,
    refetch: refetchWorkspace,
  } = useAsyncQuery<OfficerComplaintFullDetail>(workspaceQuery, { enabled: Boolean(id) });
  const { data: officersData } = useAsyncQuery(officersQuery);
  const { data: categoriesData } = useAsyncQuery(categoriesQuery);
  const { data: dupData, refetch: refetchDup } = useAsyncQuery<OfficerDuplicateOverview>(
    dupQuery,
    { enabled: Boolean(id && accessToken) },
  );

  const fieldOfficers = useMemo(
    () => (officersData ?? []).filter((o) => o.role === 'officer' && o.is_active),
    [officersData],
  );
  const categories = useMemo(() => categoriesData ?? [], [categoriesData]);

  const handleRefresh = () => {
    refetchWorkspace();
    refetchDup();
  };

  if (isLoading) {
    return <LoadingState message="Loading complaint audit workspace..." />;
  }

  if (error || !workspace) {
    return (
      <div className="space-y-4">
        <Link to="/admin/complaints">
          <Button variant="outline" size="sm">
            <ArrowLeft className="h-4 w-4" />
            Back to Complaints
          </Button>
        </Link>
        <ErrorState message={error ?? 'Complaint not found.'} onRetry={handleRefresh} />
      </div>
    );
  }

  const { complaint, department, ward, zone, assignedOfficerLabel, history, routingAudit } =
    workspace;
  const effectiveOfficerId =
    selectedOfficerId || complaint.assigned_officer_id || fieldOfficers[0]?.id || '';
  const effectiveSeverity: ComplaintSeverity = overrideSeverityVal || complaint.severity;
  const effectiveCategory = correctedCategory || complaint.category;
  const dupReviewStatus = dupData?.duplicate_review_status ?? complaint.duplicate_review_status ?? 'none';

  const executeReassign = async () => {
    const targetOfficer = fieldOfficers.find((o) => o.id === effectiveOfficerId);
    if (!targetOfficer || !adminUserId) return;

    setIsReassigning(true);
    const res = await governanceService.assignOrReassignComplaint({
      complaint,
      targetOfficer,
      actorUserId: adminUserId,
      reason: reassignReason.trim() || 'Reassigned by System Administrator.',
      accessToken,
    });
    setIsReassigning(false);
    setPendingAction(null);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    setReassignReason('');
    toast.success(`Reassigned ${complaint.complaint_number} to ${targetOfficer.full_name}.`);
    handleRefresh();
  };

  const executeCategoryCorrection = async () => {
    if (!adminUserId) return;
    setIsSavingCategory(true);
    const res = await adminService.correctComplaintCategory({
      complaint,
      category: effectiveCategory,
      subcategory: correctedSubcategory || null,
      reason: categoryReason,
      actorUserId: adminUserId,
    });
    setIsSavingCategory(false);
    setPendingAction(null);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    setCategoryReason('');
    toast.success(`Category updated to "${effectiveCategory}".`);
    handleRefresh();
  };

  const handleSeverityOverride = async (e: FormEvent) => {
    e.preventDefault();
    if (!id || !accessToken) return;
    if (severityReason.trim().length < 5) {
      toast.error('Enter a mandatory reason (minimum 5 characters).');
      return;
    }
    setIsOverridingSeverity(true);
    const res = await riskService.overrideSeverity(
      id,
      effectiveSeverity,
      severityReason.trim(),
      accessToken,
    );
    setIsOverridingSeverity(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    setSeverityReason('');
    toast.success(res.data?.message ?? 'Severity overridden.');
    handleRefresh();
  };

  const executeMergeDecision = async (action: 'confirm' | 'dismiss') => {
    if (!id || !accessToken) return;
    setIsMergeBusy(true);
    const res = await duplicateService.submitMergeDecision(
      id,
      {
        action,
        primary_complaint_id:
          (dupData?.primary_complaint?.id as string | undefined) ?? undefined,
      },
      accessToken,
    );
    setIsMergeBusy(false);
    setPendingAction(null);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success(res.data?.message ?? 'Duplicate review updated.');
    handleRefresh();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={`${complaint.complaint_number} — ${complaint.title}`}
        description={`Created ${formatDateTime(complaint.created_at)} • ${
          ward ? `${ward.ward_number} (${ward.ward_name})` : 'Manual Ward'
        } • ${zone?.zone_name ?? 'No Zone'}`}
        badge={
          <div className="flex flex-wrap gap-2">
            <ComplaintSeverityBadge severity={complaint.severity} />
            <ComplaintStatusBadge status={complaint.status} />
          </div>
        }
        actions={
          <>
            <Link to="/admin/complaints">
              <Button variant="outline" size="sm">
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to Complaints
              </Button>
            </Link>
            <Button variant="outline" size="sm" onClick={handleRefresh}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </>
        }
      />

      {/* Routing Audit Trail */}
      <RoutingAuditCard
        complaint={complaint}
        ward={ward}
        zone={zone}
        department={department}
        assignedOfficerLabel={assignedOfficerLabel}
        routingAudit={routingAudit}
      />

      {/* AI Analysis & Routing Audit */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Cpu className="h-4 w-4 text-teal-600" />
              AI Analysis &amp; Risk Breakdown
            </CardTitle>
            <CardDescription>{complaint.description}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3">
              <div>
                <span className="text-slate-400">Category / Subcategory:</span>
                <p className="font-semibold text-navy-900">
                  {complaint.category}
                  {complaint.subcategory ? ` / ${complaint.subcategory}` : ''}
                </p>
              </div>
              <div>
                <span className="text-slate-400">AI Confidence &amp; Score:</span>
                <p className="font-semibold text-navy-900">
                  {typeof complaint.ai_confidence === 'number'
                    ? `${Math.round(complaint.ai_confidence * 100)}%`
                    : '—'}{' '}
                  • Risk {complaint.risk_score}/100
                </p>
              </div>
            </div>
            <p className="text-slate-700">
              <strong>AI Severity:</strong> {complaint.ai_severity ?? complaint.severity} •{' '}
              <strong>Routing Status:</strong> {complaint.routing_status ?? 'pending'}
            </p>
            <p className="text-slate-600">
              <strong>Routing Explanation:</strong>{' '}
              {complaint.routing_explanation || 'No routing explanation recorded.'}
            </p>
            <p className="text-slate-600">
              <strong>Assigned Department &amp; Officer:</strong>{' '}
              {department?.department_name ?? 'Unassigned'} •{' '}
              {assignedOfficerLabel ?? 'Unassigned Officer'}
            </p>
          </CardContent>
        </Card>

        {/* Duplicate Incident Review */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <GitMerge className="h-4 w-4 text-teal-600" />
              Duplicate Incident Review
            </CardTitle>
            <CardDescription>
              Status: {dupReviewStatus} • Supporting Reports: {dupData?.supporting_reports_count ?? complaint.supporting_reports_count ?? 0}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            {dupReviewStatus === 'suggested_review' ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="accent"
                  size="sm"
                  disabled={isMergeBusy}
                  onClick={() => setPendingAction('merge_confirm')}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Confirm Duplicate Merge
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isMergeBusy}
                  onClick={() => setPendingAction('merge_dismiss')}
                >
                  <XCircle className="h-3.5 w-3.5" />
                  Dismiss Suggestion
                </Button>
              </div>
            ) : (
              <p className="text-slate-500">
                No pending duplicate merge decisions.
              </p>
            )}
            {(dupData?.supporting_items ?? []).map((item, idx) => (
              <div key={`${item.reporter_label}-${idx}`} className="rounded border border-slate-200 p-2">
                <span className="font-semibold text-navy-900">{item.reporter_label}</span>:{' '}
                {item.description}
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      {/* Reassign, Correct Category, Override Severity */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <UserCheck className="h-4 w-4 text-teal-600" />
              Reassign Complaint
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setPendingAction('reassign');
              }}
              className="space-y-2.5"
            >
              <Label htmlFor="admin-reassign-officer">Officer</Label>
              <select
                id="admin-reassign-officer"
                value={effectiveOfficerId}
                onChange={(e) => setSelectedOfficerId(e.target.value)}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
              >
                {fieldOfficers.map((off) => (
                  <option key={off.id} value={off.id}>
                    {off.full_name} ({off.department_code} • {off.ward_number ?? off.zone_code})
                  </option>
                ))}
              </select>
              <Input
                aria-label="Reassignment note"
                value={reassignReason}
                onChange={(e) => setReassignReason(e.target.value)}
                placeholder="Reason for reassignment..."
                required
              />
              <Button type="submit" variant="primary" size="sm" disabled={isReassigning || !effectiveOfficerId}>
                Reassign Complaint
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Tags className="h-4 w-4 text-teal-600" />
              Correct Category
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setPendingAction('category');
              }}
              className="space-y-2.5"
            >
              <Label htmlFor="admin-correct-category">Category</Label>
              <select
                id="admin-correct-category"
                value={effectiveCategory}
                onChange={(e) => setCorrectedCategory(e.target.value)}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.category_name}>
                    {c.category_name}
                  </option>
                ))}
                {!categories.some((c) => c.category_name === effectiveCategory) ? (
                  <option value={effectiveCategory}>{effectiveCategory}</option>
                ) : null}
              </select>
              <Input
                aria-label="Subcategory"
                value={correctedSubcategory}
                onChange={(e) => setCorrectedSubcategory(e.target.value)}
                placeholder="Subcategory (optional)..."
              />
              <Input
                aria-label="Category correction reason"
                value={categoryReason}
                onChange={(e) => setCategoryReason(e.target.value)}
                placeholder="Reason for AI category correction..."
                required
              />
              <Button type="submit" variant="primary" size="sm" disabled={isSavingCategory}>
                Correct Category
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldAlert className="h-4 w-4 text-red-600" />
              Override Severity (Mandatory Reason)
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSeverityOverride} className="space-y-2.5">
              <select
                aria-label="Override severity"
                value={effectiveSeverity}
                onChange={(e) => setOverrideSeverityVal(e.target.value as ComplaintSeverity)}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
              >
                <option value="Low">Low</option>
                <option value="Medium">Medium</option>
                <option value="High">High</option>
              </select>
              <Input
                aria-label="Severity override reason"
                value={severityReason}
                onChange={(e) => setSeverityReason(e.target.value)}
                placeholder="Mandatory audit reason (min 5 chars)..."
                required
              />
              <Button type="submit" variant="destructive" size="sm" disabled={isOverridingSeverity}>
                Override Severity
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>

      {/* Complaint History */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Clock className="h-4 w-4 text-teal-600" />
            Complaint Audit History
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-2">
            {history.map((h) => (
              <div key={h.id} className="rounded border border-slate-200 p-2.5 text-xs">
                <div className="flex items-center gap-2">
                  <ComplaintStatusBadge status={h.new_status} />
                  <span className="text-slate-400">{formatDateTime(h.created_at)}</span>
                </div>
                <p className="mt-1 text-slate-700">{h.remarks}</p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={pendingAction === 'reassign'}
        title="Confirm Officer Reassignment?"
        description={`Reassign ${complaint.complaint_number} and record this change in audit history?`}
        confirmLabel="Confirm Reassignment"
        isLoading={isReassigning}
        onConfirm={executeReassign}
        onCancel={() => setPendingAction(null)}
      />
      <ConfirmDialog
        open={pendingAction === 'category'}
        title="Confirm Category Correction?"
        description={`Change category from "${complaint.category}" to "${effectiveCategory}"?`}
        confirmLabel="Update Category"
        isLoading={isSavingCategory}
        onConfirm={executeCategoryCorrection}
        onCancel={() => setPendingAction(null)}
      />
      <ConfirmDialog
        open={pendingAction === 'merge_confirm' || pendingAction === 'merge_dismiss'}
        title={pendingAction === 'merge_confirm' ? 'Confirm Duplicate Merge?' : 'Dismiss Duplicate Suggestion?'}
        description="This updates duplicate linkage and audit history."
        confirmLabel={pendingAction === 'merge_confirm' ? 'Confirm Merge' : 'Dismiss'}
        isLoading={isMergeBusy}
        onConfirm={() => void executeMergeDecision(pendingAction === 'merge_confirm' ? 'confirm' : 'dismiss')}
        onCancel={() => setPendingAction(null)}
      />
    </div>
  );
}
