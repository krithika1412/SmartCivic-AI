import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Building2,
  GitBranch,
  History,
  Map as MapIcon,
  Plus,
  RefreshCw,
  Save,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  Users,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { AdminSlaAndPolicyPanel } from '@/components/admin/AdminSlaAndPolicyPanel';
import { AdminDepartmentCrudCard } from '@/components/admin/AdminDepartmentCrudCard';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { formatDateTime } from '@/lib/utils';
import { complaintService } from '@/services/complaintService';
import { riskService } from '@/services/riskService';
import {
  routingService,
  type OfficerWorkloadItem,
} from '@/services/routingService';
import { wardService } from '@/services/wardService';
import type {
  ComplaintCategory,
  Department,
  DepartmentWardMapping,
  FallbackStrategy,
  RoutingFallbackRule,
  RoutingHistoryEntry,
  Ward,
  Zone,
} from '@/types';

interface AdminRoutingData {
  departments: Department[];
  categories: ComplaintCategory[];
  wards: Ward[];
  zones: Zone[];
  wardMappings: DepartmentWardMapping[];
  workloads: OfficerWorkloadItem[];
  fallbackRules: RoutingFallbackRule[];
  routingHistory: RoutingHistoryEntry[];
}

async function fetchRoutingAdminData() {
  const [deptsRes, catsRes, wardsRes, zonesRes, mappingsRes, workloadRes, fbRes, histRes] =
    await Promise.all([
      routingService.listDepartments(),
      complaintService.listCategories(),
      wardService.listWards(),
      wardService.listZones(),
      routingService.listDepartmentWardMappings(),
      routingService.listOfficerWorkloads(),
      routingService.listFallbackRules(),
      routingService.listRoutingHistory(40),
    ]);

  const error =
    deptsRes.error ||
    catsRes.error ||
    wardsRes.error ||
    zonesRes.error ||
    mappingsRes.error ||
    workloadRes.error;
  if (error) {
    return { data: null, error };
  }

  return {
    data: {
      departments: deptsRes.data ?? [],
      categories: catsRes.data ?? [],
      wards: wardsRes.data ?? [],
      zones: zonesRes.data ?? [],
      wardMappings: mappingsRes.data ?? [],
      workloads: workloadRes.data ?? [],
      fallbackRules: fbRes.data ?? [],
      routingHistory: histRes.data ?? [],
    } satisfies AdminRoutingData,
    error: null,
  };
}

const FALLBACK_STRATEGIES: Array<{ value: FallbackStrategy; label: string }> = [
  { value: 'zone_least_loaded', label: 'Zone Least-Loaded Officer' },
  { value: 'designated_officer', label: 'Designated Backup Officer' },
  { value: 'department_head', label: 'Escalate to Department Head' },
  { value: 'central_review_queue', label: 'Send to Central Review Queue' },
];

export function AdminDepartmentsPage() {
  const { session } = useAuth();
  const query = useCallback(() => fetchRoutingAdminData(), []);
  const { data, error, isLoading, refetch } = useAsyncQuery(query);

  const departments = useMemo(() => data?.departments ?? [], [data?.departments]);
  const categories = useMemo(() => data?.categories ?? [], [data?.categories]);
  const wards = useMemo(() => data?.wards ?? [], [data?.wards]);
  const zones = useMemo(() => data?.zones ?? [], [data?.zones]);
  const wardMappings = useMemo(() => data?.wardMappings ?? [], [data?.wardMappings]);
  const workloads = useMemo(() => data?.workloads ?? [], [data?.workloads]);
  const fallbackRules = useMemo(() => data?.fallbackRules ?? [], [data?.fallbackRules]);
  const routingHistory = useMemo(() => data?.routingHistory ?? [], [data?.routingHistory]);

  const deptMap = useMemo(() => new Map(departments.map((d) => [d.id, d])), [departments]);
  const wardMap = useMemo(() => new Map(wards.map((w) => [w.id, w])), [wards]);
  const zoneMap = useMemo(() => new Map(zones.map((z) => [z.id, z])), [zones]);
  const officerMap = useMemo(
    () => new Map(workloads.map((w) => [w.officer.id, w])),
    [workloads],
  );

  // Risk Thresholds State
  const [mediumThreshold, setMediumThreshold] = useState('30');
  const [highThreshold, setHighThreshold] = useState('60');
  const [reviewConfidence, setReviewConfidence] = useState('0.60');
  const [isSavingRiskConfig, setIsSavingRiskConfig] = useState(false);

  // Category-to-Department Mapping State
  const [catName, setCatName] = useState('');
  const [catSubcategories, setCatSubcategories] = useState('');
  const [catDeptId, setCatDeptId] = useState('');
  const [isSavingCat, setIsSavingCat] = useState(false);

  // Department-to-Ward Mapping State
  const [mapDeptId, setMapDeptId] = useState('');
  const [mapWardId, setMapWardId] = useState('');
  const [mapPriority, setMapPriority] = useState('1');
  const [isSavingMap, setIsSavingMap] = useState(false);

  // Fallback Rule State
  const [fbDeptId, setFbDeptId] = useState('');
  const [fbZoneId, setFbZoneId] = useState('');
  const [fbWardId, setFbWardId] = useState('');
  const [fbOfficerId, setFbOfficerId] = useState('');
  const [fbStrategy, setFbStrategy] = useState<FallbackStrategy>('zone_least_loaded');
  const [isSavingFb, setIsSavingFb] = useState(false);

  // Destructive action confirmation state
  const [pendingDelete, setPendingDelete] = useState<{
    kind: 'ward_mapping' | 'fallback_rule';
    id: string;
    label: string;
  } | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    let active = true;
    void riskService.getConfig().then((res) => {
      if (!active || !res.data) return;
      setMediumThreshold(String(res.data.medium_threshold));
      setHighThreshold(String(res.data.high_threshold));
      setReviewConfidence(String(res.data.review_confidence_threshold));
    });
    return () => {
      active = false;
    };
  }, []);

  const handleSaveThresholds = async (event: FormEvent) => {
    event.preventDefault();
    if (!session?.access_token) {
      toast.error('Admin session token required.');
      return;
    }

    const med = Number(mediumThreshold);
    const high = Number(highThreshold);
    const rev = Number(reviewConfidence);

    if (Number.isNaN(med) || Number.isNaN(high) || high <= med) {
      toast.error('High threshold must be strictly greater than Medium threshold.');
      return;
    }

    setIsSavingRiskConfig(true);
    const res = await riskService.updateConfig(
      {
        medium_threshold: med,
        high_threshold: high,
        review_confidence_threshold: rev,
      },
      session.access_token,
    );
    setIsSavingRiskConfig(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success('Risk & severity thresholds updated.');
  };

  const handleSaveCategoryMapping = async (event: FormEvent) => {
    event.preventDefault();
    if (!catName.trim()) {
      toast.error('Category name is required.');
      return;
    }

    setIsSavingCat(true);
    const res = await routingService.upsertCategoryMapping({
      category_name: catName,
      subcategories: catSubcategories
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      default_department_id: catDeptId || null,
      active: true,
    });
    setIsSavingCat(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success(`Saved category mapping for "${catName}".`);
    setCatName('');
    setCatSubcategories('');
    refetch();
  };

  const handleQuickCategoryDeptUpdate = async (cat: ComplaintCategory, nextDeptId: string) => {
    const res = await routingService.upsertCategoryMapping({
      id: cat.id,
      category_name: cat.category_name,
      subcategories: cat.subcategories,
      default_department_id: nextDeptId || null,
      active: cat.active,
    });
    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success(`Updated default department for ${cat.category_name}.`);
    refetch();
  };

  const handleSaveWardMapping = async (event: FormEvent) => {
    event.preventDefault();
    const targetWard = wardMap.get(mapWardId);
    if (!mapDeptId || !targetWard) {
      toast.error('Select both a department and a ward.');
      return;
    }

    setIsSavingMap(true);
    const res = await routingService.upsertDepartmentWardMapping({
      department_id: mapDeptId,
      ward_id: targetWard.id,
      zone_id: targetWard.zone_id,
      routing_priority: Math.max(1, Number(mapPriority) || 1),
    });
    setIsSavingMap(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success('Saved department-to-ward routing priority.');
    refetch();
  };

  const handleDeleteWardMapping = async (id: string) => {
    const res = await routingService.deleteDepartmentWardMapping(id);
    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success('Removed department-ward mapping.');
    refetch();
  };

  const handleOfficerWardChange = async (officerId: string, nextWardId: string) => {
    const res = await routingService.updateOfficerWardAssignment(officerId, nextWardId || null);
    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success('Updated officer ward assignment.');
    refetch();
  };

  const handleCreateFallbackRule = async (event: FormEvent) => {
    event.preventDefault();
    setIsSavingFb(true);
    const res = await routingService.createFallbackRule({
      department_id: fbDeptId || null,
      zone_id: fbZoneId || null,
      ward_id: fbWardId || null,
      fallback_officer_id: fbOfficerId || null,
      fallback_strategy: fbStrategy,
      notify_supervisor: true,
      notify_main_department: true,
    });
    setIsSavingFb(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success('Fallback routing rule added.');
    refetch();
  };

  const handleDeleteFallbackRule = async (id: string) => {
    const res = await routingService.deleteFallbackRule(id);
    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success('Fallback rule removed.');
    refetch();
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    setIsDeleting(true);
    if (pendingDelete.kind === 'ward_mapping') {
      await handleDeleteWardMapping(pendingDelete.id);
    } else {
      await handleDeleteFallbackRule(pendingDelete.id);
    }
    setIsDeleting(false);
    setPendingDelete(null);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Routing Rules, Departments, SLA & Thresholds"
        description="Configure category-to-department, department-to-ward, ward-to-officer, fallback rules, workloads, and risk thresholds."
        badge={<Badge variant="navy">Routing Engine Control</Badge>}
        actions={
          <>
            <Link to="/admin/wards">
              <Button variant="outline" size="sm">
                <MapIcon className="h-3.5 w-3.5" />
                Ward-to-Zone Map
              </Button>
            </Link>
            <Button variant="outline" size="sm" onClick={refetch}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </>
        }
      />

      {/* Risk & Severity Thresholds */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-5 w-5 text-teal-600" />
            <CardTitle>Hybrid Risk &amp; Severity Thresholds</CardTitle>
          </div>
          <CardDescription>
            Configure 0–100 risk score cutoffs for LOW / MEDIUM / HIGH severity and minimum
            confidence before flagging complaints for human review.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSaveThresholds} className="grid gap-4 sm:grid-cols-4">
            <div className="space-y-1.5">
              <Label htmlFor="risk-med-threshold">MEDIUM Threshold (≥)</Label>
              <Input
                id="risk-med-threshold"
                type="number"
                step="0.5"
                min="1"
                max="98"
                value={mediumThreshold}
                onChange={(e) => setMediumThreshold(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="risk-high-threshold">HIGH Threshold (≥)</Label>
              <Input
                id="risk-high-threshold"
                type="number"
                step="0.5"
                min="2"
                max="100"
                value={highThreshold}
                onChange={(e) => setHighThreshold(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="risk-review-conf">Review Confidence Cutoff</Label>
              <Input
                id="risk-review-conf"
                type="number"
                step="0.05"
                min="0"
                max="1"
                value={reviewConfidence}
                onChange={(e) => setReviewConfidence(e.target.value)}
                required
              />
            </div>
            <div className="flex items-end">
              <Button type="submit" variant="accent" disabled={isSavingRiskConfig}>
                <Save className="h-4 w-4" />
                {isSavingRiskConfig ? 'Saving...' : 'Save Thresholds'}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {isLoading ? (
        <LoadingState message="Loading departments, mappings, workloads, and routing history..." />
      ) : error ? (
        <ErrorState message={error} onRetry={refetch} />
      ) : (
        <>
          {/* Department Create / Edit / Enable / Disable / Hierarchy */}
          <AdminDepartmentCrudCard departments={departments} onChanged={refetch} />

          {/* Category-to-Department Mapping */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <GitBranch className="h-4 w-4 text-teal-600" />
                Category-to-Department Mapping
              </CardTitle>
              <CardDescription>
                Map NLP complaint categories and subcategories to municipal departments.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <form onSubmit={handleSaveCategoryMapping} className="grid gap-3 sm:grid-cols-4">
                <Input
                  placeholder="Category name (e.g. Roads and potholes)"
                  value={catName}
                  onChange={(e) => setCatName(e.target.value)}
                  required
                />
                <Input
                  placeholder="Subcategories (comma-separated)"
                  value={catSubcategories}
                  onChange={(e) => setCatSubcategories(e.target.value)}
                />
                <select
                  aria-label="Default department for new category"
                  value={catDeptId}
                  onChange={(e) => setCatDeptId(e.target.value)}
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                >
                  <option value="">Central Review Queue (Unmapped)</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.department_name} ({d.department_code})
                    </option>
                  ))}
                </select>
                <Button type="submit" variant="primary" disabled={isSavingCat}>
                  <Plus className="h-4 w-4" />
                  {isSavingCat ? 'Saving...' : 'Save Category'}
                </Button>
              </form>

              {categories.length === 0 ? (
                <EmptyState
                  title="No category mappings found"
                  description="Add a category above to connect NLP classifications to departments."
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                        <th className="py-2.5 pr-4">Category</th>
                        <th className="py-2.5 pr-4">Subcategories</th>
                        <th className="py-2.5">Assigned Department</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {categories.map((cat) => (
                        <tr key={cat.id}>
                          <td className="py-2.5 pr-4 font-medium text-navy-900">
                            {cat.category_name}
                          </td>
                          <td className="py-2.5 pr-4 text-xs text-slate-500">
                            {cat.subcategories.join(', ') || '—'}
                          </td>
                          <td className="py-2.5">
                            <select
                              aria-label={`Department for ${cat.category_name}`}
                              value={cat.default_department_id ?? ''}
                              onChange={(e) =>
                                void handleQuickCategoryDeptUpdate(cat, e.target.value)
                              }
                              className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-800"
                            >
                              <option value="">Central Review Queue</option>
                              {departments.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.department_name} ({d.department_code})
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Department-to-Ward Mapping & Routing Priority */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Building2 className="h-4 w-4 text-teal-600" />
                Department-to-Ward Mapping &amp; Routing Priority
              </CardTitle>
              <CardDescription>
                Configure which local department handles each ward and its priority order (1 = highest).
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <form onSubmit={handleSaveWardMapping} className="grid gap-3 sm:grid-cols-4">
                <select
                  aria-label="Mapping department"
                  value={mapDeptId}
                  onChange={(e) => setMapDeptId(e.target.value)}
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                  required
                >
                  <option value="">Select department</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.department_name} ({d.department_code})
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Mapping ward"
                  value={mapWardId}
                  onChange={(e) => setMapWardId(e.target.value)}
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                  required
                >
                  <option value="">Select ward</option>
                  {wards.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.ward_number} — {w.ward_name}
                    </option>
                  ))}
                </select>
                <Input
                  type="number"
                  min="1"
                  max="10"
                  aria-label="Routing priority"
                  value={mapPriority}
                  onChange={(e) => setMapPriority(e.target.value)}
                  placeholder="Priority (1)"
                  required
                />
                <Button type="submit" variant="primary" disabled={isSavingMap}>
                  <Plus className="h-4 w-4" />
                  {isSavingMap ? 'Saving...' : 'Save Ward Mapping'}
                </Button>
              </form>

              {wardMappings.length === 0 ? (
                <EmptyState
                  title="No department-ward mappings"
                  description="Add mappings above to prioritize local department teams per ward."
                />
              ) : (
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {wardMappings.slice(0, 18).map((m) => {
                    const dept = deptMap.get(m.department_id);
                    const ward = wardMap.get(m.ward_id);
                    const zone = zoneMap.get(m.zone_id);
                    return (
                      <div
                        key={m.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs"
                      >
                        <div>
                          <p className="font-semibold text-navy-900">
                            {dept?.department_code ?? m.department_id} → {ward?.ward_number ?? m.ward_id}
                          </p>
                          <p className="text-slate-500">
                            {zone?.zone_code ?? ''} • Priority #{m.routing_priority}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setPendingDelete({
                              kind: 'ward_mapping',
                              id: m.id,
                              label: `${dept?.department_code ?? m.department_id} → ${ward?.ward_number ?? m.ward_id}`,
                            })
                          }
                          aria-label="Delete ward mapping"
                          className="rounded p-1 text-red-600 hover:bg-red-50 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Ward-to-Officer Mapping & Live Officer Workload */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Users className="h-4 w-4 text-teal-600" />
                Ward-to-Officer Mapping &amp; Active Workload
              </CardTitle>
              <CardDescription>
                Assign officers to wards and monitor open ticket counts used for deterministic
                least-loaded selection. Inactive or unavailable officers are never assigned.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {workloads.length === 0 ? (
                <EmptyState
                  title="No officers registered"
                  description="Provision officers in User & Role Access to assign ward responsibilities."
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                        <th className="py-2.5 pr-4">Staff Member</th>
                        <th className="py-2.5 pr-4">Department</th>
                        <th className="py-2.5 pr-4">Zone</th>
                        <th className="py-2.5 pr-4">Assigned Ward</th>
                        <th className="py-2.5 pr-4">Availability</th>
                        <th className="py-2.5">Open Workload</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {workloads.map((row) => {
                        const dept = row.officer.department_id
                          ? deptMap.get(row.officer.department_id)
                          : undefined;
                        const zone = zoneMap.get(row.officer.zone_id);
                        return (
                          <tr key={row.officer.id}>
                            <td className="py-2.5 pr-4">
                              <p className="font-medium text-navy-900">
                                {row.user?.full_name ?? row.officer.designation}
                              </p>
                              <p className="text-xs text-slate-400">{row.officer.designation}</p>
                            </td>
                            <td className="py-2.5 pr-4 text-xs text-slate-600">
                              {dept?.department_name ??
                                row.officer.department_id ??
                                'All Departments (Zone-Wide)'}
                            </td>
                            <td className="py-2.5 pr-4 text-xs text-slate-600">
                              {zone?.zone_code ?? row.officer.zone_id}
                            </td>
                            <td className="py-2.5 pr-4">
                              <select
                                aria-label={`Ward assignment for ${row.user?.full_name ?? row.officer.id}`}
                                value={row.officer.ward_id ?? ''}
                                onChange={(e) =>
                                  void handleOfficerWardChange(row.officer.id, e.target.value)
                                }
                                className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-800"
                              >
                                <option value="">Zone-wide (All Wards)</option>
                                {wards
                                  .filter((w) => w.zone_id === row.officer.zone_id)
                                  .map((w) => (
                                    <option key={w.id} value={w.id}>
                                      {w.ward_number} — {w.ward_name}
                                    </option>
                                  ))}
                              </select>
                            </td>
                            <td className="py-2.5 pr-4">
                              <Badge
                                variant={
                                  !row.officer.is_active
                                    ? 'danger'
                                    : row.officer.availability_status === 'available'
                                      ? 'success'
                                      : 'warning'
                                }
                              >
                                {!row.officer.is_active
                                  ? 'Inactive'
                                  : row.officer.availability_status.replace('_', ' ')}
                              </Badge>
                            </td>
                            <td className="py-2.5 font-mono text-xs font-semibold text-navy-900">
                              {row.openComplaintsCount} open
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Fallback Assignment Rules */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-teal-600" />
                Fallback Assignment Rules
              </CardTitle>
              <CardDescription>
                Configure deterministic fallback behavior when the local ward officer is unavailable
                or unstaffed.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <form onSubmit={handleCreateFallbackRule} className="grid gap-3 sm:grid-cols-6">
                <select
                  aria-label="Fallback department"
                  value={fbDeptId}
                  onChange={(e) => setFbDeptId(e.target.value)}
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                >
                  <option value="">All Departments</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.department_code}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Fallback zone"
                  value={fbZoneId}
                  onChange={(e) => {
                    setFbZoneId(e.target.value);
                    setFbWardId('');
                  }}
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                >
                  <option value="">All Zones</option>
                  {zones.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.zone_code}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Fallback ward"
                  value={fbWardId}
                  onChange={(e) => setFbWardId(e.target.value)}
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                >
                  <option value="">All Wards</option>
                  {wards
                    .filter((w) => !fbZoneId || w.zone_id === fbZoneId)
                    .map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.ward_number}
                      </option>
                    ))}
                </select>
                <select
                  aria-label="Fallback strategy"
                  value={fbStrategy}
                  onChange={(e) => setFbStrategy(e.target.value as FallbackStrategy)}
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                >
                  {FALLBACK_STRATEGIES.map((st) => (
                    <option key={st.value} value={st.value}>
                      {st.label}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Designated fallback officer"
                  value={fbOfficerId}
                  onChange={(e) => setFbOfficerId(e.target.value)}
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                >
                  <option value="">Auto-select Backup</option>
                  {workloads
                    .filter((w) => w.officer.is_active)
                    .map((w) => (
                      <option key={w.officer.id} value={w.officer.id}>
                        {w.user?.full_name ?? w.officer.designation}
                      </option>
                    ))}
                </select>
                <Button type="submit" variant="primary" size="sm" disabled={isSavingFb}>
                  <Plus className="h-4 w-4" />
                  Add Rule
                </Button>
              </form>

              {fallbackRules.length === 0 ? (
                <EmptyState
                  title="No custom fallback rules"
                  description="Default zone least-loaded officer fallback applies until rules are added."
                />
              ) : (
                <div className="space-y-2">
                  {fallbackRules.map((rule) => {
                    const dept = rule.department_id ? deptMap.get(rule.department_id) : null;
                    const zone = rule.zone_id ? zoneMap.get(rule.zone_id) : null;
                    const ward = rule.ward_id ? wardMap.get(rule.ward_id) : null;
                    const off = rule.fallback_officer_id
                      ? officerMap.get(rule.fallback_officer_id)
                      : null;
                    return (
                      <div
                        key={rule.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="navy">{rule.fallback_strategy}</Badge>
                          <span className="font-medium text-navy-900">
                            Dept: {dept?.department_code ?? 'Any'} • Zone:{' '}
                            {zone?.zone_code ?? 'Any'} • Ward: {ward?.ward_number ?? 'Any'}
                          </span>
                          {off ? (
                            <span className="text-slate-600">
                              Backup: {off.user?.full_name ?? off.officer.designation}
                            </span>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setPendingDelete({
                              kind: 'fallback_rule',
                              id: rule.id,
                              label: `${rule.fallback_strategy} (Dept: ${dept?.department_code ?? 'Any'}, Zone: ${zone?.zone_code ?? 'Any'})`,
                            })
                          }
                          aria-label="Delete fallback rule"
                          className="rounded p-1 text-red-600 hover:bg-red-50 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Configurable SLA Rules & Notification Policies */}
          <AdminSlaAndPolicyPanel departments={departments} categories={categories} />

          {/* Routing History Table */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <History className="h-4 w-4 text-teal-600" />
                Routing History Log
              </CardTitle>
              <CardDescription>
                Auditable record of every automated routing decision, fallback, and escalation.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {routingHistory.length === 0 ? (
                <EmptyState
                  title="No routing history recorded yet"
                  description="Automated routing decisions will appear here as complaints are triaged."
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 uppercase text-slate-500">
                        <th className="py-2.5 pr-3">Timestamp</th>
                        <th className="py-2.5 pr-3">Category</th>
                        <th className="py-2.5 pr-3">Department</th>
                        <th className="py-2.5 pr-3">Status</th>
                        <th className="py-2.5 pr-3">Flags</th>
                        <th className="py-2.5">Explanation</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {routingHistory.map((item) => {
                        const dept = item.department_id ? deptMap.get(item.department_id) : null;
                        return (
                          <tr key={item.id}>
                            <td className="py-2.5 pr-3 text-slate-500">
                              {formatDateTime(item.created_at)}
                            </td>
                            <td className="py-2.5 pr-3 font-medium text-navy-900">
                              {item.category}
                            </td>
                            <td className="py-2.5 pr-3 text-slate-700">
                              {dept?.department_code ?? 'Unassigned'}
                            </td>
                            <td className="py-2.5 pr-3">
                              <Badge
                                variant={
                                  item.routing_status === 'central_review_queue'
                                    ? 'warning'
                                    : item.routing_status === 'assigned'
                                      ? 'success'
                                      : 'teal'
                                }
                              >
                                {item.routing_status.replace('_', ' ')}
                              </Badge>
                            </td>
                            <td className="py-2.5 pr-3">
                              <div className="flex gap-1">
                                {item.used_fallback ? (
                                  <Badge variant="warning">Fallback</Badge>
                                ) : null}
                                {item.escalated ? (
                                  <Badge variant="danger">Escalated</Badge>
                                ) : null}
                              </div>
                            </td>
                            <td className="py-2.5 text-slate-600">{item.explanation}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={
          pendingDelete?.kind === 'ward_mapping'
            ? 'Remove Department-Ward Mapping?'
            : 'Delete Fallback Routing Rule?'
        }
        description={
          pendingDelete
            ? `Are you sure you want to remove "${pendingDelete.label}"? Automated routing will immediately stop using this rule.`
            : ''
        }
        confirmLabel="Remove"
        variant="destructive"
        isLoading={isDeleting}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
