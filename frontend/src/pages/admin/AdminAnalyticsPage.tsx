import { CivicAnalyticsReportModule } from '@/components/analytics/CivicAnalyticsReportModule';

export function AdminAnalyticsPage() {
  return (
    <CivicAnalyticsReportModule
      title="Citywide Analytics & Reports"
      description="Live citywide civic KPIs, 8 Recharts performance views, multi-dimensional filters, CSV exports, and printable PDF reports."
      badgeLabel="Citywide Executive"
    />
  );
}
