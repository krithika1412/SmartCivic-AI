import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, User } from '@supabase/supabase-js';
import { CivicAnalyticsReportModule } from '@/components/analytics/CivicAnalyticsReportModule';
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext';
import {
  buildComplaintsCsv,
  buildDepartmentPerformanceReport,
  buildMonthlyTrends,
  buildWardPerformanceReport,
  computeCivicKpis,
  filterAnalyticsComplaints,
} from '@/lib/civicAnalytics';
import { analyticsService } from '@/services/analyticsService';
import type {
  Complaint,
  ComplaintFeedback,
  Department,
  UserProfile,
  Ward,
  Zone,
} from '@/types';

vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactNode }) => (
      <div style={{ width: 600, height: 300 }}>{children}</div>
    ),
  };
});

const sampleDepts: Department[] = [
  { id: 'dept-roads', department_name: 'Roads & Public Works', department_code: 'RPW', is_active: true },
  { id: 'dept-water', department_name: 'Water Supply', department_code: 'WSD', is_active: true },
];
const sampleZones: Zone[] = [{ id: 'zone-1', zone_name: 'North Zone', zone_code: 'NZ' }];
const sampleWards: Ward[] = [
  { id: 'ward-1', ward_number: 'W-01', ward_name: 'Central', zone_id: 'zone-1', is_active: true },
  { id: 'ward-2', ward_number: 'W-02', ward_name: 'South', zone_id: 'zone-1', is_active: true },
];

const todayDate = new Date().toISOString().slice(0, 10);

const sampleComplaints: Complaint[] = [
  {
    id: 'a1',
    complaint_number: 'SC-2026-8001',
    citizen_id: 'cit-1',
    title: 'Sinkhole on "Main, Road"',
    description: 'Emergency arterial collapse',
    category: 'Roads and potholes',
    severity: 'High',
    status: 'resolved',
    ward_id: 'ward-1',
    zone_id: 'zone-1',
    assigned_department_id: 'dept-roads',
    risk_score: 90,
    created_at: `${todayDate}T04:00:00Z`,
    updated_at: `${todayDate}T10:00:00Z`,
    due_at: `${todayDate}T12:00:00Z`,
    resolved_at: `${todayDate}T10:00:00Z`,
  },
  {
    id: 'a2',
    complaint_number: 'SC-2026-8002',
    citizen_id: 'cit-2',
    title: 'Burst water line',
    description: 'Overdue water leak',
    category: 'Water supply',
    severity: 'Medium',
    status: 'submitted',
    ward_id: 'ward-2',
    zone_id: 'zone-1',
    assigned_department_id: 'dept-water',
    risk_score: 60,
    created_at: '2026-11-10T08:00:00Z',
    updated_at: '2026-11-10T08:00:00Z',
    due_at: '2026-11-12T08:00:00Z',
  },
];

const sampleFeedback: ComplaintFeedback[] = [
  { id: 'f1', complaint_id: 'a1', citizen_id: 'cit-1', rating: 5, created_at: `${todayDate}T11:00:00Z` },
];

function makeAuth(role: UserProfile['role']): AuthContextValue {
  const profile: UserProfile = {
    id: 'u-1',
    full_name: 'Executive User',
    email: 'exec@civic.gov',
    role,
    created_at: '2026-11-01T10:00:00Z',
  };
  return {
    session: { access_token: 'tok', user: { id: 'u-1' } as User } as Session,
    user: { id: 'u-1' } as User,
    profile,
    isLoading: false,
    isConfigured: true,
    authError: null,
    isPasswordRecovery: false,
    sessionExpiredMessage: null,
    clearSessionExpiredMessage: vi.fn(),
    signIn: vi.fn(),
    signUp: vi.fn(),
    signOut: vi.fn(),
    refreshProfile: vi.fn(),
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('civicAnalytics pure computations & security', () => {
  it('computes all 8 KPIs accurately without fabricating missing metrics', () => {
    const nowMs = new Date(`${todayDate}T20:00:00Z`).getTime();
    const kpis = computeCivicKpis(sampleComplaints, sampleFeedback, nowMs);

    expect(kpis.totalComplaints).toBe(2);
    expect(kpis.receivedToday).toBe(1);
    expect(kpis.pendingComplaints).toBe(1);
    expect(kpis.highSeverityComplaints).toBe(1);
    expect(kpis.resolvedComplaints).toBe(1);
    expect(kpis.avgResolutionHours).toBe(6);
    expect(kpis.slaViolationRate).toBe(50);
    expect(kpis.satisfactionScore).toBe(5);

    const emptyKpis = computeCivicKpis([], [], nowMs);
    expect(emptyKpis.avgResolutionHours).toBeNull();
    expect(emptyKpis.slaViolationRate).toBeNull();
    expect(emptyKpis.satisfactionScore).toBeNull();
  });

  it('applies all 7 filters and generates monthly, department, ward reports & RFC-4180 CSV', () => {
    const nowMs = new Date(`${todayDate}T20:00:00Z`).getTime();
    const filtered = filterAnalyticsComplaints(sampleComplaints, {
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
      wardId: 'ward-2',
      zoneId: 'zone-1',
      departmentId: 'dept-water',
      category: 'Water supply',
      severity: 'Medium',
      status: 'submitted',
    });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.id).toBe('a2');

    expect(buildMonthlyTrends(sampleComplaints, nowMs)).toHaveLength(2);
    expect(buildDepartmentPerformanceReport(sampleComplaints, sampleDepts, nowMs)).toHaveLength(2);
    expect(buildWardPerformanceReport(sampleComplaints, sampleWards, sampleZones, nowMs)).toHaveLength(2);

    const csv = buildComplaintsCsv({
      complaints: sampleComplaints,
      departments: sampleDepts,
      wards: sampleWards,
      zones: sampleZones,
      nowMs,
    });
    expect(csv).toContain('"Sinkhole on ""Main, Road"""');
    expect(csv).toContain('SC-2026-8002');
  });

  it('blocks unauthorized roles from analyticsService.getAnalyticsDataset', async () => {
    const citizenRes = await analyticsService.getAnalyticsDataset('citizen');
    expect(citizenRes.data).toBeNull();
    expect(citizenRes.error).toContain('Unauthorized');

    const officerRes = await analyticsService.getAnalyticsDataset('officer');
    expect(officerRes.data).toBeNull();
    expect(officerRes.error).toContain('Unauthorized');
  });
});

describe('CivicAnalyticsReportModule UI & Export', () => {
  beforeEach(() => {
    vi.spyOn(analyticsService, 'getAnalyticsDataset').mockResolvedValue({
      data: {
        complaints: sampleComplaints,
        feedbacks: sampleFeedback,
        departments: sampleDepts,
        wards: sampleWards,
        zones: sampleZones,
      },
      error: null,
    });
  });

  it('renders all 8 KPI cards, 8 chart panels, filters live, exports CSV, and prints PDF', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-csv');
    const revokeUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth('admin')}>
          <CivicAnalyticsReportModule
            title="Citywide Analytics & Reports"
            description="Test"
            badgeLabel="Executive"
          />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('1. Complaints by Category')).toBeInTheDocument();
    });

    expect(screen.getByText('Total Complaints')).toBeInTheDocument();
    expect(screen.getByText('Complaints Received Today')).toBeInTheDocument();
    expect(screen.getByText('Average Resolution Time')).toBeInTheDocument();
    expect(screen.getByText('SLA Violation Rate')).toBeInTheDocument();
    expect(screen.getByText('Average Citizen Rating')).toBeInTheDocument();
    expect(screen.getByText('Satisfaction Percentage')).toBeInTheDocument();
    expect(screen.getByText('Reopened Complaint Percentage')).toBeInTheDocument();
    expect(screen.getByText('Complaints Marked Not Resolved')).toBeInTheDocument();
    expect(screen.getAllByText('6h').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('5 / 5')).toBeInTheDocument();
    expect(screen.getByText('100%')).toBeInTheDocument();

    expect(screen.getByText('2. Complaints by Severity')).toBeInTheDocument();
    expect(screen.getByText('3. Monthly Complaint Trends')).toBeInTheDocument();
    expect(screen.getByText('4. Ward-wise Complaint Count')).toBeInTheDocument();
    expect(screen.getByText('5. Department Performance')).toBeInTheDocument();
    expect(screen.getByText('6. Resolution vs Pending Trends')).toBeInTheDocument();
    expect(screen.getByText('7. SLA Compliance vs Violations')).toBeInTheDocument();
    expect(screen.getByText('8. Complaint Status Distribution')).toBeInTheDocument();

    // Switch report tabs
    fireEvent.click(screen.getByRole('button', { name: 'Department Performance' }));
    expect(screen.getByText(/Roads & Public Works \(RPW\)/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'High-Priority Complaints' }));
    expect(screen.getByText('SC-2026-8001')).toBeInTheDocument();

    // Test CSV exports & Printable PDF
    fireEvent.click(screen.getByRole('button', { name: /Export Complaints CSV/i }));
    expect(createUrlSpy).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
    expect(revokeUrlSpy).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Print \/ Save PDF/i }));
    expect(printSpy).toHaveBeenCalled();

    // Filtering updates KPI & handles empty match cleanly
    fireEvent.change(screen.getByLabelText('Filter by severity'), { target: { value: 'Low' } });
    expect(screen.getByText('No complaint data matches these filters')).toBeInTheDocument();
  });

  it('denies unauthorized citizen role in UI', () => {
    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth('citizen')}>
          <CivicAnalyticsReportModule
            title="Citywide Analytics & Reports"
            description="Test"
            badgeLabel="Executive"
          />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByText('Unauthorized Access')).toBeInTheDocument();
  });
});
