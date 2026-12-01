import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Building2,
  ClipboardList,
  Cpu,
  Map,
  MapPin,
  RefreshCw,
  SlidersHorizontal,
  Users,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { aiAnalysisService } from '@/services/aiAnalysisService';
import { analyticsService, type OverviewMetrics } from '@/services/analyticsService';
import type { AIServiceHealth } from '@/types';

export function AdminDashboardPage() {
  const [metrics, setMetrics] = useState<OverviewMetrics | null>(null);
  const [metricsError, setMetricsError] = useState<string | null>(null);
  const [aiHealth, setAiHealth] = useState<AIServiceHealth | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const loadOverview = useCallback(async () => {
    setIsLoading(true);
    const [metricsRes, aiRes] = await Promise.all([
      analyticsService.getOverviewMetrics(),
      aiAnalysisService.checkHealth(),
    ]);

    setMetrics(metricsRes.data);
    setMetricsError(metricsRes.error);
    setAiHealth(aiRes.data);
    setAiError(aiRes.error);
    setIsLoading(false);
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Admin Control Center"
        description="Citywide telemetry across citizens, officers, departments, wards, SLA resolution rate, and AI governance."
        badge={<Badge variant="navy">System Administrator</Badge>}
        actions={
          <Button variant="outline" size="sm" onClick={loadOverview}>
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh Telemetry
          </Button>
        }
      />

      {isLoading ? (
        <LoadingState message="Checking Supabase and FastAPI telemetry..." />
      ) : (
        <>
          {metricsError ? (
            <ErrorState
              title="Database Metrics Unavailable"
              message={metricsError}
              onRetry={loadOverview}
            />
          ) : (
            <>
              {/* Municipal Directory KPIs */}
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <Card>
                  <CardHeader className="pb-2">
                    <CardDescription>Total Citizens</CardDescription>
                    <CardTitle className="text-2xl">{metrics?.totalCitizens ?? 0}</CardTitle>
                  </CardHeader>
                </Card>
                <Card>
                  <CardHeader className="pb-2">
                    <CardDescription>Total Officers (Active)</CardDescription>
                    <CardTitle className="text-2xl text-navy-800">
                      {metrics?.totalOfficers ?? 0}
                    </CardTitle>
                  </CardHeader>
                </Card>
                <Card>
                  <CardHeader className="pb-2">
                    <CardDescription>Total Departments</CardDescription>
                    <CardTitle className="text-2xl">
                      {metrics?.totalDepartments ?? 0}{' '}
                      <span className="text-xs font-normal text-slate-500">
                        ({metrics?.activeDepartments ?? 0} active)
                      </span>
                    </CardTitle>
                  </CardHeader>
                </Card>
                <Card>
                  <CardHeader className="pb-2">
                    <CardDescription>Total Wards</CardDescription>
                    <CardTitle className="text-2xl">{metrics?.totalWards ?? 0}</CardTitle>
                  </CardHeader>
                </Card>
              </div>

              {/* Complaint & SLA KPIs */}
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <Card>
                  <CardHeader className="pb-2">
                    <CardDescription>Total Complaints</CardDescription>
                    <CardTitle className="text-2xl">{metrics?.totalComplaints ?? 0}</CardTitle>
                  </CardHeader>
                </Card>
                <Card>
                  <CardHeader className="pb-2">
                    <CardDescription>Pending Complaints</CardDescription>
                    <CardTitle className="text-2xl text-navy-700">
                      {metrics?.pendingComplaints ?? 0}
                    </CardTitle>
                  </CardHeader>
                </Card>
                <Card>
                  <CardHeader className="pb-2">
                    <CardDescription>High-Severity Complaints</CardDescription>
                    <CardTitle className="text-2xl text-red-600">
                      {metrics?.highSeverityComplaints ?? 0}
                    </CardTitle>
                  </CardHeader>
                </Card>
                <Card>
                  <CardHeader className="pb-2">
                    <CardDescription>In-Progress / Active</CardDescription>
                    <CardTitle className="text-2xl text-teal-700">
                      {metrics?.inProgressComplaints ?? 0}
                    </CardTitle>
                  </CardHeader>
                </Card>
                <Card>
                  <CardHeader className="pb-2">
                    <CardDescription>Resolved Complaints</CardDescription>
                    <CardTitle className="text-2xl text-emerald-700">
                      {metrics?.resolvedComplaints ?? 0}
                    </CardTitle>
                  </CardHeader>
                </Card>
                <Card>
                  <CardHeader className="pb-2">
                    <CardDescription>Overdue Complaints</CardDescription>
                    <CardTitle className="flex items-center gap-1.5 text-2xl text-red-700">
                      <AlertTriangle className="h-5 w-5" />
                      {metrics?.overdueComplaints ?? 0}
                    </CardTitle>
                  </CardHeader>
                </Card>
                <Card className="sm:col-span-2">
                  <CardHeader className="pb-2">
                    <CardDescription>Overall Resolution Rate</CardDescription>
                    <CardTitle className="text-2xl text-emerald-700">
                      {metrics?.resolutionRate ?? 0}%
                    </CardTitle>
                  </CardHeader>
                </Card>
              </div>
            </>
          )}

          {/* FastAPI AI Service Status */}
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <div>
                <CardTitle>FastAPI AI &amp; Routing Service</CardTitle>
                <CardDescription>Real-time health check against configured AI service URL</CardDescription>
              </div>
              <Cpu className="h-5 w-5 text-teal-600" />
            </CardHeader>
            <CardContent>
              {aiHealth ? (
                <div className="flex flex-wrap items-center gap-2 pt-2">
                  <Badge variant="success">Online ({aiHealth.environment})</Badge>
                  {Object.entries(aiHealth.modules).map(([key, status]) => (
                    <Badge key={key} variant="outline">
                      {key}: {status}
                    </Badge>
                  ))}
                </div>
              ) : (
                <p className="pt-2 text-sm text-amber-700">
                  AI service unreachable: {aiError ?? 'Not responding'}
                </p>
              )}
            </CardContent>
          </Card>
        </>
      )}

      {/* Admin Modules */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Link to="/admin/complaints">
          <Card className="h-full transition-colors hover:border-teal-500">
            <CardHeader>
              <ClipboardList className="mb-1 h-5 w-5 text-teal-600" />
              <CardTitle>Complaint Management</CardTitle>
              <CardDescription>
                Inspect AI triage, override severity, correct category, reassign, and review duplicates.
              </CardDescription>
            </CardHeader>
          </Card>
        </Link>
        <Link to="/admin/users">
          <Card className="h-full transition-colors hover:border-teal-500">
            <CardHeader>
              <Users className="mb-1 h-5 w-5 text-navy-700" />
              <CardTitle>Users &amp; Officers</CardTitle>
              <CardDescription>
                Provision officers, assign roles/departments/wards/supervisors, and manage workload.
              </CardDescription>
            </CardHeader>
          </Card>
        </Link>
        <Link to="/admin/departments">
          <Card className="h-full transition-colors hover:border-teal-500">
            <CardHeader>
              <Building2 className="mb-1 h-5 w-5 text-teal-600" />
              <CardTitle>Departments &amp; Routing</CardTitle>
              <CardDescription>
                Create/edit departments, configure hierarchies, category mappings, and ward priorities.
              </CardDescription>
            </CardHeader>
          </Card>
        </Link>
        <Link to="/admin/wards">
          <Card className="h-full transition-colors hover:border-teal-500">
            <CardHeader>
              <Map className="mb-1 h-5 w-5 text-navy-700" />
              <CardTitle>Wards &amp; Zones</CardTitle>
              <CardDescription>
                Manage municipal zones, ward definitions, and validated GeoJSON boundaries.
              </CardDescription>
            </CardHeader>
          </Card>
        </Link>
        <Link to="/admin/ai-settings">
          <Card className="h-full transition-colors hover:border-teal-500">
            <CardHeader>
              <SlidersHorizontal className="mb-1 h-5 w-5 text-teal-600" />
              <CardTitle>AI, SLA &amp; Escalation Settings</CardTitle>
              <CardDescription>
                Configure risk weights, severity thresholds, duplicate thresholds, SLA &amp; escalation policies.
              </CardDescription>
            </CardHeader>
          </Card>
        </Link>
        <Link to="/admin/analytics">
          <Card className="h-full transition-colors hover:border-teal-500">
            <CardHeader>
              <BarChart3 className="mb-1 h-5 w-5 text-navy-700" />
              <CardTitle>Citywide Analytics</CardTitle>
              <CardDescription>
                Visualize cross-ward, category, severity, and SLA metrics with Recharts.
              </CardDescription>
            </CardHeader>
          </Card>
        </Link>
        <Link to="/admin/gis">
          <Card className="h-full transition-colors hover:border-teal-500">
            <CardHeader>
              <MapPin className="mb-1 h-5 w-5 text-teal-600" />
              <CardTitle>GIS Hotspot Analytics</CardTitle>
              <CardDescription>
                Interactive Leaflet heatmap, clustering, ward overlays, and hotspot rankings.
              </CardDescription>
            </CardHeader>
          </Card>
        </Link>
      </div>
    </div>
  );
}
