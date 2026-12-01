import { Badge } from '@/components/ui/badge';
import type { ComplaintSeverity, ComplaintStatus } from '@/types';

const STATUS_VARIANTS: Record<
  ComplaintStatus,
  'default' | 'navy' | 'teal' | 'warning' | 'success' | 'danger'
> = {
  submitted: 'default',
  triaged: 'navy',
  assigned: 'teal',
  accepted: 'teal',
  in_progress: 'warning',
  on_hold: 'default',
  awaiting_verification: 'navy',
  escalated: 'danger',
  resolved: 'success',
  closed: 'default',
  rejected: 'danger',
  reopened: 'warning',
};

const SEVERITY_VARIANTS: Record<ComplaintSeverity, 'default' | 'warning' | 'danger'> = {
  Low: 'default',
  Medium: 'warning',
  High: 'danger',
};

export function ComplaintStatusBadge({ status }: { status: ComplaintStatus | string }) {
  const variant = STATUS_VARIANTS[status as ComplaintStatus] ?? 'default';
  return (
    <Badge variant={variant} className="capitalize">
      {status.replace('_', ' ')}
    </Badge>
  );
}

export function ComplaintSeverityBadge({ severity }: { severity: ComplaintSeverity }) {
  return <Badge variant={SEVERITY_VARIANTS[severity]}>{severity}</Badge>;
}
