import { AlertTriangle, CheckCircle2, Clock } from 'lucide-react';
import { Badge } from '@/components/ui/badge';

export interface SlaBadgeProps {
  dueAt?: string | null;
  status: string;
  resolvedAt?: string | null;
  nowMs?: number;
}

const CLOSED_STATUSES = new Set(['resolved', 'closed', 'rejected']);

/** Displays concise visual SLA countdown, due-soon warning, or breach status. */
export function SlaBadge({ dueAt, status, resolvedAt, nowMs }: SlaBadgeProps) {
  if (!dueAt || status === 'rejected') return null;

  const dueMs = new Date(dueAt).getTime();
  if (Number.isNaN(dueMs)) return null;

  if (status === 'resolved' || status === 'closed') {
    if (!resolvedAt) return null;
    const breached = new Date(resolvedAt).getTime() > dueMs;
    return breached ? (
      <Badge variant="warning" className="gap-1">
        <Clock className="h-3 w-3" />
        SLA Breached
      </Badge>
    ) : (
      <Badge variant="success" className="gap-1">
        <CheckCircle2 className="h-3 w-3" />
        SLA Met
      </Badge>
    );
  }

  if (CLOSED_STATUSES.has(status)) return null;

  const refNow = nowMs ?? 0;
  if (!refNow) return null;

  const diffHours = (dueMs - refNow) / 3_600_000;
  if (diffHours < 0) {
    const overdueHrs = Math.max(1, Math.round(Math.abs(diffHours)));
    return (
      <Badge variant="danger" className="gap-1">
        <AlertTriangle className="h-3 w-3" />
        SLA Overdue ({overdueHrs}h)
      </Badge>
    );
  }

  if (diffHours <= 6) {
    const remHrs = Math.max(1, Math.ceil(diffHours));
    return (
      <Badge variant="warning" className="gap-1">
        <Clock className="h-3 w-3" />
        Due in {remHrs}h
      </Badge>
    );
  }

  const daysLeft = Math.floor(diffHours / 24);
  return (
    <Badge variant="outline" className="gap-1 text-slate-600">
      <Clock className="h-3 w-3" />
      {daysLeft >= 1 ? `${daysLeft}d left` : `${Math.ceil(diffHours)}h left`}
    </Badge>
  );
}
