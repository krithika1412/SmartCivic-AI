import { Badge } from '@/components/ui/badge';
import type { Complaint, ComplaintSeverity, ComplaintStatus } from '@/types';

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

const STATUS_LABELS: Partial<Record<ComplaintStatus, string>> = {
  awaiting_verification: 'Pending Supervisor Verification',
};

export function ComplaintStatusBadge({
  status,
  supervisorVerificationStatus,
}: {
  status: ComplaintStatus | string;
  supervisorVerificationStatus?: Complaint['supervisor_verification_status'];
}) {
  if (status === 'closed' && supervisorVerificationStatus === 'approved') {
    return <Badge variant="success">Verified &amp; Completed</Badge>;
  }
  if (status === 'reopened' && supervisorVerificationStatus === 'rejected') {
    return <Badge variant="danger">Reopened – Verification Rejected</Badge>;
  }

  const variant = STATUS_VARIANTS[status as ComplaintStatus] ?? 'default';
  const label = STATUS_LABELS[status as ComplaintStatus] ?? status.replace('_', ' ');
  return (
    <Badge variant={variant} className="capitalize">
      {label}
    </Badge>
  );
}

export function ComplaintSeverityBadge({ severity }: { severity: ComplaintSeverity }) {
  return <Badge variant={SEVERITY_VARIANTS[severity]}>{severity}</Badge>;
}
