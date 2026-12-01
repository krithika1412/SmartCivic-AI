import { EmptyState } from '@/components/common/EmptyState';
import { CivicAnalyticsReportModule } from '@/components/analytics/CivicAnalyticsReportModule';
import { useAuth } from '@/contexts/AuthContext';

export function DepartmentAnalyticsPage() {
  const { profile } = useAuth();
  if (!profile?.officer?.department_id) {
    return (
      <EmptyState
        title="Department Not Linked"
        description="Assign an active `officers` record with `department_id` in Supabase to view department analytics and reports."
      />
    );
  }

  return (
    <CivicAnalyticsReportModule
      title="Department Analytics & Reports"
      description="Live Supabase analytics, SLA compliance, ward distribution, and exportable reports scoped strictly to your department."
      badgeLabel="Department Scope"
    />
  );
}
