import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, User } from '@supabase/supabase-js';
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext';
import {
  buildCategoryChartData,
  buildSeverityChartData,
  buildSpatialClustersAndHotspots,
  filterGisComplaints,
  summarizeWardComplaints,
} from '@/lib/gisHotspot';
import { GisHotspotAnalyticsPage } from '@/pages/shared/GisHotspotAnalyticsPage';
import type { Complaint, Department, UserProfile, Ward, Zone } from '@/types';

vi.mock('@/components/maps/GisHotspotMap', () => ({
  GisHotspotMap: ({
    complaints,
    clusters,
    wards,
    layerMode,
    onSelectWard,
  }: {
    complaints: Complaint[];
    clusters: Array<{ id: string }>;
    wards: Ward[];
    layerMode?: string;
    onSelectWard?: (summary: ReturnType<typeof summarizeWardComplaints>) => void;
  }) => {
    const hasGeo = wards.some((w) => w.boundary_geojson);
    return (
      <div data-testid="mock-gis-map">
        <span>layer:{layerMode}</span>
        <span>mapped:{complaints.filter((c) => typeof c.latitude === 'number').length}</span>
        <span>clusters:{clusters.length}</span>
        {!hasGeo ? <span>Ward Boundaries Unconfigured</span> : <span>polygons:ok</span>}
        {wards[0] ? (
          <button
            type="button"
            onClick={() => onSelectWard?.(summarizeWardComplaints(wards[0], complaints))}
          >
            Simulate Ward Click
          </button>
        ) : null}
      </div>
    );
  },
}));

const mockListScoped = vi.fn();
vi.mock('@/services/complaintService', () => ({
  complaintService: {
    listScopedComplaints: (...args: unknown[]) => mockListScoped(...args),
  },
}));

const mockListWards = vi.fn();
const mockListZones = vi.fn();
vi.mock('@/services/wardService', () => ({
  wardService: {
    listWards: (...args: unknown[]) => mockListWards(...args),
    listZones: (...args: unknown[]) => mockListZones(...args),
  },
}));

const mockListDepts = vi.fn();
vi.mock('@/services/routingService', () => ({
  routingService: {
    listDepartments: (...args: unknown[]) => mockListDepts(...args),
  },
}));

const adminProfile: UserProfile = {
  id: 'admin-1',
  full_name: 'Admin User',
  email: 'admin@civic.gov',
  role: 'admin',
  created_at: '2026-11-01T10:00:00Z',
};

function makeAuth(): AuthContextValue {
  return {
    session: { access_token: 'tok-admin', user: { id: 'admin-1' } as User } as Session,
    user: { id: 'admin-1' } as User,
    profile: adminProfile,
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

const sampleWardsNoGeo: Ward[] = [
  { id: 'ward-1', ward_number: 'W-01', ward_name: 'Central', zone_id: 'zone-1', is_active: true },
  { id: 'ward-2', ward_number: 'W-02', ward_name: 'South', zone_id: 'zone-1', is_active: true },
];

const sampleZones: Zone[] = [{ id: 'zone-1', zone_name: 'North Zone', zone_code: 'NZ' }];

const sampleDepts: Department[] = [
  { id: 'dept-roads', department_name: 'Roads & Public Works', department_code: 'RPW', is_active: true },
  { id: 'dept-water', department_name: 'Water Supply', department_code: 'WSD', is_active: true },
];

const sampleComplaints: Complaint[] = [
  {
    id: 'c1',
    complaint_number: 'SC-2026-7001',
    citizen_id: 'cit-1',
    title: 'Collapsed road surface near market',
    description: 'Deep pothole crater',
    category: 'Roads and potholes',
    severity: 'High',
    status: 'submitted',
    latitude: 10.6581,
    longitude: 77.0082,
    ward_id: 'ward-1',
    zone_id: 'zone-1',
    assigned_department_id: 'dept-roads',
    supporting_reports_count: 4,
    risk_score: 88,
    created_at: '2026-12-01T08:00:00Z',
    updated_at: '2026-12-01T08:00:00Z',
  },
  {
    id: 'c2',
    complaint_number: 'SC-2026-7002',
    citizen_id: 'cit-2',
    title: 'Adjacent pothole 50m south',
    description: 'Same stretch crater',
    category: 'Roads and potholes',
    severity: 'Medium',
    status: 'resolved',
    latitude: 10.6584,
    longitude: 77.0083,
    ward_id: 'ward-1',
    zone_id: 'zone-1',
    assigned_department_id: 'dept-roads',
    supporting_reports_count: 2,
    risk_score: 52,
    created_at: '2026-12-01T09:00:00Z',
    updated_at: '2026-12-01T11:00:00Z',
  },
  {
    id: 'c3',
    complaint_number: 'SC-2026-7003',
    citizen_id: 'cit-3',
    title: 'Pipeline leak (no GPS pin)',
    description: 'Submitted via manual ward selector',
    category: 'Water supply',
    severity: 'Low',
    status: 'assigned',
    latitude: null,
    longitude: null,
    ward_id: 'ward-2',
    zone_id: 'zone-1',
    assigned_department_id: 'dept-water',
    supporting_reports_count: 0,
    risk_score: 25,
    created_at: '2026-11-20T09:00:00Z',
    updated_at: '2026-11-20T09:00:00Z',
  },
];

beforeEach(() => {
  mockListScoped.mockResolvedValue({ data: sampleComplaints, error: null });
  mockListWards.mockResolvedValue({ data: sampleWardsNoGeo, error: null });
  mockListZones.mockResolvedValue({ data: sampleZones, error: null });
  mockListDepts.mockResolvedValue({ data: sampleDepts, error: null });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('GIS Hotspot & Spatial Analytics Helpers', () => {
  it('clusters nearby complaints, skips missing GPS coords cleanly, and ranks hotspot intensity with supporting reports', () => {
    const clusters = buildSpatialClustersAndHotspots(sampleComplaints, 350);
    // c1 and c2 are ~35m apart -> 1 cluster; c3 has no GPS coordinates -> excluded from map clusters
    expect(clusters).toHaveLength(1);
    expect(clusters[0]?.count).toBe(2);
    expect(clusters[0]?.supportingReportsCount).toBe(6);
    expect(clusters[0]?.highCount).toBe(1);
    expect(clusters[0]?.topCategory).toBe('Roads and potholes');
    expect(clusters[0]?.intensityScore).toBe(10.5);
  });

  it('computes accurate ward stats, filters by category/department/date, and builds chart series', () => {
    const ward1Stats = summarizeWardComplaints(sampleWardsNoGeo[0], sampleComplaints);
    expect(ward1Stats.totalComplaints).toBe(2);
    expect(ward1Stats.pendingComplaints).toBe(1);
    expect(ward1Stats.highComplaints).toBe(1);
    expect(ward1Stats.resolvedComplaints).toBe(1);
    expect(ward1Stats.topCategory).toBe('Roads and potholes');

    const decFiltered = filterGisComplaints(sampleComplaints, {
      category: '',
      severity: '',
      status: '',
      departmentId: 'dept-roads',
      dateFrom: '2026-12-01',
      dateTo: '2026-12-01',
    });
    expect(decFiltered).toHaveLength(2);

    const catSeries = buildCategoryChartData(sampleComplaints);
    expect(catSeries[0]?.name).toBe('Roads and potholes');
    const sevSeries = buildSeverityChartData(sampleComplaints);
    expect(sevSeries.find((s) => s.name === 'High')?.total).toBe(1);
  });
});

describe('GisHotspotAnalyticsPage', () => {
  it('shows unconfigured boundary state when GeoJSON is absent, switches layers, filters, and inspects ward on click', async () => {
    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth()}>
          <GisHotspotAnalyticsPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Ward Boundaries Unconfigured')).toBeInTheDocument();
    });

    expect(screen.getByText('mapped:2')).toBeInTheDocument();
    expect(screen.getByText('clusters:1')).toBeInTheDocument();
    expect(screen.getByText(/1 filtered complaint\(s\) have no GPS coordinates/i)).toBeInTheDocument();

    // Switch to Heatmap layer
    fireEvent.click(screen.getByRole('button', { name: /Complaint Heatmap/i }));
    expect(screen.getByText('layer:heatmap')).toBeInTheDocument();

    // Simulate clicking Ward 1 on Leaflet map
    fireEvent.click(screen.getByRole('button', { name: /Simulate Ward Click/i }));
    expect(screen.getByText('Top Category:')).toBeInTheDocument();

    // Filter by Department -> Water Supply (1 ticket, 0 GPS pins)
    fireEvent.change(screen.getByLabelText('Filter GIS by department'), {
      target: { value: 'dept-water' },
    });
    expect(screen.getByText('mapped:0')).toBeInTheDocument();
    expect(screen.getByText('No mapped hotspots')).toBeInTheDocument();
  });
});
