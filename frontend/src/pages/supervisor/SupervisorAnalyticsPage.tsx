import { CivicAnalyticsReportModule } from '@/components/analytics/CivicAnalyticsReportModule';

export function SupervisorAnalyticsPage() {
  return (
    <CivicAnalyticsReportModule
      title="Supervisor Zone Analytics & Reports"
      description="Live SLA compliance, ward performance, satisfaction scores, and exportable reports scoped to your assigned zones/wards."
      badgeLabel="Supervisor Scope"
    />
  );
}
