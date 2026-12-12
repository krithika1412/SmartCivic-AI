import { GitBranch } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { formatDateTime } from '@/lib/utils';
import type { Complaint, Department, RoutingHistoryEntry, Ward, Zone } from '@/types';

interface RoutingAuditCardProps {
  complaint: Complaint;
  ward: Ward | null;
  zone: Zone | null;
  department: Department | null;
  assignedOfficerLabel: string | null;
  routingAudit?: RoutingHistoryEntry[];
}

export function RoutingAuditCard({
  complaint,
  ward,
  zone,
  department,
  assignedOfficerLabel,
  routingAudit = [],
}: RoutingAuditCardProps) {
  const latest = routingAudit[0] ?? null;
  const routingTs = latest?.created_at ?? complaint.assigned_at ?? complaint.created_at;
  const assignmentStatus = (latest?.routing_status ?? complaint.routing_status ?? 'pending').replace(
    /_/g,
    ' ',
  );

  return (
    <Card data-testid="routing-audit-card">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <GitBranch className="h-4 w-4 text-teal-600" />
          Automated Routing Audit
        </CardTitle>
        <CardDescription>
          Verified ward detection, category-to-department mapping, and deterministic officer allocation.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-xs">
        <div className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <p className="font-medium uppercase text-slate-400">Detected Ward</p>
            <p className="mt-0.5 font-semibold text-navy-900">
              {ward ? `${ward.ward_number} — ${ward.ward_name}` : 'Pending / Unverified'}
            </p>
          </div>
          <div>
            <p className="font-medium uppercase text-slate-400">Detected Zone</p>
            <p className="mt-0.5 font-semibold text-navy-900">
              {zone ? `${zone.zone_name} (${zone.zone_code})` : 'No Zone Assigned'}
            </p>
          </div>
          <div>
            <p className="font-medium uppercase text-slate-400">Predicted Category</p>
            <p className="mt-0.5 font-semibold text-navy-900">
              {latest?.category ?? complaint.category}
              {(latest?.subcategory ?? complaint.subcategory)
                ? ` / ${latest?.subcategory ?? complaint.subcategory}`
                : ''}
            </p>
          </div>
          <div>
            <p className="font-medium uppercase text-slate-400">Selected Department</p>
            <p className="mt-0.5 font-semibold text-navy-900">
              {department
                ? `${department.department_name} (${department.department_code})`
                : 'Unassigned Queue'}
            </p>
          </div>
          <div>
            <p className="font-medium uppercase text-slate-400">Assigned Officer</p>
            <p className="mt-0.5 font-semibold text-navy-900">
              {assignedOfficerLabel ?? 'Awaiting Officer Allocation'}
            </p>
          </div>
          <div>
            <p className="font-medium uppercase text-slate-400">Routing Timestamp</p>
            <p className="mt-0.5 font-semibold text-navy-900">{formatDateTime(routingTs)}</p>
          </div>
          <div>
            <p className="font-medium uppercase text-slate-400">Assignment Status</p>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
              <Badge variant={latest?.used_fallback ? 'warning' : 'teal'} className="capitalize">
                {assignmentStatus}
              </Badge>
              {latest?.used_fallback ? <Badge variant="warning">Fallback Rule</Badge> : null}
              {latest?.escalated ? <Badge variant="danger">Auto-Escalated</Badge> : null}
            </div>
          </div>
          {typeof latest?.routing_priority === 'number' ? (
            <div>
              <p className="font-medium uppercase text-slate-400">Ward Routing Priority</p>
              <p className="mt-0.5 font-semibold text-navy-900">Priority {latest.routing_priority}</p>
            </div>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
