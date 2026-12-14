import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, User } from '@supabase/supabase-js';
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext';
import {
  computeComplaintMetrics,
  computeOfficerPerformance,
  groupComplaintsByCategory,
  groupComplaintsByWard,
  type ScopedOfficerSummary,
} from '@/lib/governanceMetrics';
import { DepartmentComplaintsPage } from '@/pages/department/DepartmentComplaintsPage';
import { DepartmentDashboardPage } from '@/pages/department/DepartmentDashboardPage';
import { StaffGovernanceDetailPage } from '@/pages/shared/StaffGovernanceDetailPage';
import { SupervisorDashboardPage } from '@/pages/supervisor/SupervisorDashboardPage';
import { SupervisorEscalationsPage } from '@/pages/supervisor/SupervisorEscalationsPage';
import type { Complaint, UserProfile, Ward, Zone } from '@/types';

vi.mock('@/components/maps/CivicLocationMap', () => ({
  CivicLocationMap: () => <div data-testid="mock-map" />,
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

const mockListScopedOfficers = vi.fn();
const mockListSupervisorScopeLabels = vi.fn();
const mockListReassignmentRequests = vi.fn();
const mockListEscalationsInScope = vi.fn();
const mockAssignOrReassign = vi.fn();
const mockReviewEscalation = vi.fn();
const mockReviewCompletedWork = vi.fn();
const mockVerifyResolutionBySupervisor = vi.fn();
const mockContactDeptHead = vi.fn();
vi.mock('@/services/governanceService', () => ({
  governanceService: {
    listScopedOfficers: (...args: unknown[]) => mockListScopedOfficers(...args),
    listSupervisorScopeLabels: (...args: unknown[]) => mockListSupervisorScopeLabels(...args),
    listReassignmentRequests: (...args: unknown[]) => mockListReassignmentRequests(...args),
    listEscalationsInScope: (...args: unknown[]) => mockListEscalationsInScope(...args),
    assignOrReassignComplaint: (...args: unknown[]) => mockAssignOrReassign(...args),
    reviewEscalation: (...args: unknown[]) => mockReviewEscalation(...args),
    reviewCompletedWork: (...args: unknown[]) => mockReviewCompletedWork(...args),
    verifyResolutionBySupervisor: (...args: unknown[]) => mockVerifyResolutionBySupervisor(...args),
    contactDepartmentHead: (...args: unknown[]) => mockContactDeptHead(...args),
  },
}));

const mockGetWorkspace = vi.fn();
vi.mock('@/services/officerService', () => ({
  officerService: {
    getComplaintWorkspace: (...args: unknown[]) => mockGetWorkspace(...args),
  },
}));

vi.mock('@/services/riskService', () => ({
  riskService: {
    overrideSeverity: vi.fn(),
  },
}));

function makeAuth(profile: UserProfile): AuthContextValue {
  return {
    session: { access_token: 'tok-staff', user: { id: profile.id } as User } as Session,
    user: { id: profile.id } as User,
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

const deptHeadProfile: UserProfile = {
  id: 'head-user-1',
  full_name: 'Dr. Anitha Rao',
  email: 'anitha@civic.gov',
  role: 'department_head',
  created_at: '2026-11-01T10:00:00Z',
  officer: {
    id: 'off-head-1',
    user_id: 'head-user-1',
    department_id: 'dept-roads',
    zone_id: 'zone-1',
    designation: 'Chief Roads Engineer',
    availability_status: 'available',
    is_active: true,
  },
};

const supervisorProfile: UserProfile = {
  id: 'sup-user-1',
  full_name: 'Suresh Menon',
  email: 'suresh@civic.gov',
  role: 'supervisor',
  created_at: '2026-11-01T10:00:00Z',
  officer: {
    id: 'off-sup-1',
    user_id: 'sup-user-1',
    department_id: 'dept-roads',
    zone_id: 'zone-1',
    designation: 'North Zone Supervisor',
    availability_status: 'available',
    is_active: true,
  },
};

const wards: Ward[] = [
  { id: 'ward-1', ward_number: 'W-01', ward_name: 'Central', zone_id: 'zone-1', is_active: true },
  { id: 'ward-2', ward_number: 'W-02', ward_name: 'Market', zone_id: 'zone-1', is_active: true },
];

const zones: Zone[] = [{ id: 'zone-1', zone_name: 'North Zone', zone_code: 'NZ' }];

const scopedOfficers: ScopedOfficerSummary[] = [
  {
    id: 'off-1',
    user_id: 'u-off-1',
    department_id: 'dept-roads',
    ward_id: 'ward-1',
    zone_id: 'zone-1',
    designation: 'Junior Engineer',
    availability_status: 'available',
    is_active: true,
    full_name: 'Officer Karthik',
    email: 'karthik@civic.gov',
    role: 'officer',
    department_name: 'Roads & Public Works',
    department_code: 'RPW',
    ward_number: 'W-01',
    ward_name: 'Central',
    zone_name: 'North Zone',
    zone_code: 'NZ',
  },
  {
    id: 'off-head-1',
    user_id: 'head-user-1',
    department_id: 'dept-roads',
    ward_id: null,
    zone_id: 'zone-1',
    designation: 'Chief Roads Engineer',
    availability_status: 'available',
    is_active: true,
    full_name: 'Dr. Anitha Rao',
    email: 'anitha@civic.gov',
    role: 'department_head',
    department_name: 'Roads & Public Works',
    department_code: 'RPW',
  },
];

const sampleComplaints: Complaint[] = [
  {
    id: 'c1',
    complaint_number: 'SC-2026-3001',
    citizen_id: 'cit-1',
    title: 'Collapsed culvert near market',
    description: 'Road edge collapsing into drain.',
    category: 'Roads and potholes',
    severity: 'High',
    status: 'escalated',
    ward_id: 'ward-1',
    zone_id: 'zone-1',
    assigned_department_id: 'dept-roads',
    assigned_officer_id: 'off-1',
    risk_score: 88,
    created_at: '2026-11-28T08:00:00Z',
    updated_at: '2026-11-29T08:00:00Z',
    due_at: '2026-11-30T10:00:00Z',
  },
  {
    id: 'c2',
    complaint_number: 'SC-2026-3002',
    citizen_id: 'cit-2',
    title: 'Pothole patch repair completed',
    description: 'Cold-mix patched by morning crew.',
    category: 'Roads and potholes',
    severity: 'Medium',
    status: 'resolved',
    ward_id: 'ward-2',
    zone_id: 'zone-1',
    assigned_department_id: 'dept-roads',
    assigned_officer_id: 'off-1',
    work_completion_summary: 'Filled and compacted pothole.',
    risk_score: 42,
    created_at: '2026-11-29T08:00:00Z',
    updated_at: '2026-11-29T14:00:00Z',
    due_at: '2026-12-05T10:00:00Z',
    resolved_at: '2026-11-29T14:00:00Z',
  },
];

beforeEach(() => {
  mockListScoped.mockResolvedValue({ data: sampleComplaints, error: null });
  mockListScopedOfficers.mockResolvedValue({ data: scopedOfficers, error: null });
  mockListWards.mockResolvedValue({ data: wards, error: null });
  mockListZones.mockResolvedValue({ data: zones, error: null });
  mockListReassignmentRequests.mockResolvedValue({ data: [], error: null });
  mockListSupervisorScopeLabels.mockResolvedValue({
    data: [{ id: 'sa-1', zoneLabel: 'North Zone (NZ)', wardLabel: 'W-01 — Central', departmentLabel: null }],
    error: null,
  });
  mockListEscalationsInScope.mockResolvedValue({
    data: [
      {
        id: 'esc-1',
        complaint_id: 'c1',
        escalated_to: 'sup-user-1',
        escalation_level: 1,
        reason: 'Needs structural slab replacement approval.',
        status: 'pending',
        created_at: '2026-11-29T10:00:00Z',
        complaint: sampleComplaints[0],
      },
    ],
    error: null,
  });
  mockAssignOrReassign.mockResolvedValue({ data: sampleComplaints[0], error: null });
  mockReviewEscalation.mockResolvedValue({ data: sampleComplaints[0], error: null });
  mockReviewCompletedWork.mockResolvedValue({
    data: { ...sampleComplaints[1], status: 'reopened' },
    error: null,
  });
  mockContactDeptHead.mockResolvedValue({ data: null, error: null });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('governanceMetrics computations', () => {
  it('calculates SLA compliance, category/ward groups, and officer performance accurately', () => {
    const nowMs = new Date('2026-12-01T12:00:00Z').getTime();
    const summary = computeComplaintMetrics(sampleComplaints, nowMs);

    expect(summary.total).toBe(2);
    expect(summary.overdueOpen).toBe(1);
    expect(summary.slaViolationsTotal).toBe(1);
    expect(summary.slaComplianceRate).toBe(50);
    expect(summary.awaitingReview).toBe(1);

    const byCat = groupComplaintsByCategory(sampleComplaints, nowMs);
    expect(byCat[0]?.label).toBe('Roads and potholes');
    expect(byCat[0]?.total).toBe(2);

    const byWard = groupComplaintsByWard(sampleComplaints, wards, nowMs);
    expect(byWard).toHaveLength(2);

    const perf = computeOfficerPerformance(sampleComplaints, scopedOfficers, nowMs);
    expect(perf).toHaveLength(1);
    expect(perf[0]?.fullName).toBe('Officer Karthik');
    expect(perf[0]?.openCount).toBe(1);
    expect(perf[0]?.resolvedCount).toBe(1);
    expect(perf[0]?.slaComplianceRate).toBe(50);
  });
});

describe('Department Head Portal', () => {
  it('renders DepartmentDashboardPage overview, category/severity/ward tables, officer performance, and SLA', async () => {
    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth(deptHeadProfile)}>
          <DepartmentDashboardPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Officer Performance & Workload')).toBeInTheDocument();
    });

    expect(screen.getByText('Total Department Complaints')).toBeInTheDocument();
    expect(screen.getByText('Complaints by Category')).toBeInTheDocument();
    expect(screen.getByText('Complaints by Severity')).toBeInTheDocument();
    expect(screen.getByText('Ward-wise Complaints')).toBeInTheDocument();
    expect(screen.getByText('Officer Karthik')).toBeInTheDocument();
    expect(screen.getByText('Collapsed culvert near market')).toBeInTheDocument();
  });

  it('allows Department Head to assign an officer within scope on DepartmentComplaintsPage', async () => {
    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth(deptHeadProfile)}>
          <DepartmentComplaintsPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Scoped Department Tickets (2)')).toBeInTheDocument();
    });

    const assignBtns = screen.getAllByRole('button', { name: /^Assign$/i });
    fireEvent.click(assignBtns[0]);

    await waitFor(() => {
      expect(mockAssignOrReassign).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUserId: 'head-user-1',
          targetOfficer: expect.objectContaining({ id: 'off-1' }),
          accessToken: 'tok-staff',
        }),
      );
    });
  });
});

describe('Supervisor Portal', () => {
  it('renders SupervisorDashboardPage scope, zone/ward workload, officer availability, and contacts department head', async () => {
    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth(supervisorProfile)}>
          <SupervisorDashboardPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(
        screen.getByText('North Zone (NZ) • W-01 — Central • All Departments in Zone'),
      ).toBeInTheDocument();
    });

    expect(screen.getByText('Zone-wise Complaint Overview')).toBeInTheDocument();
    expect(screen.getByText('Ward-wise Workload')).toBeInTheDocument();
    expect(screen.getByText('High-Risk Complaint Monitoring')).toBeInTheDocument();
    expect(screen.getByText('Local Officer Availability & Load')).toBeInTheDocument();
    expect(screen.getByText('Officer Karthik')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Subject'), {
      target: { value: 'Immediate crew dispatch needed' },
    });
    fireEvent.change(screen.getByLabelText(/Directive \/ Message/i), {
      target: { value: 'Please inspect culvert erosion in Ward 1 before evening.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Send Notice to Department Head/i }));

    await waitFor(() => {
      expect(mockContactDeptHead).toHaveBeenCalledWith(
        expect.objectContaining({
          senderUserId: 'sup-user-1',
          targetDeptHeadUserId: 'head-user-1',
          subject: 'Immediate crew dispatch needed',
        }),
      );
    });
  });

  it('approves escalation and reassigns officer from SupervisorEscalationsPage', async () => {
    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth(supervisorProfile)}>
          <SupervisorEscalationsPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Needs structural slab replacement approval./)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Approve Escalation/i }));
    await waitFor(() => {
      expect(mockReviewEscalation).toHaveBeenCalledWith(
        expect.objectContaining({
          escalationId: 'esc-1',
          decision: 'approved',
          actorUserId: 'sup-user-1',
        }),
      );
    });

    fireEvent.change(screen.getByLabelText('Reassign officer for escalation esc-1'), {
      target: { value: 'off-1' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Reassign Officer/i }));
    await waitFor(() => {
      expect(mockAssignOrReassign).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUserId: 'sup-user-1',
          targetOfficer: expect.objectContaining({ id: 'off-1' }),
          accessToken: 'tok-staff',
        }),
      );
    });
  });
});

describe('StaffGovernanceDetailPage & Scope Security', () => {
  it('blocks unauthorized URL access when RLS returns out-of-scope error', async () => {
    mockGetWorkspace.mockResolvedValue({
      data: null,
      error: 'Complaint not found or outside your permission scope.',
    });

    render(
      <MemoryRouter initialEntries={['/department/complaints/foreign-dept-id']}>
        <AuthContext.Provider value={makeAuth(deptHeadProfile)}>
          <Routes>
            <Route path="/department/complaints/:id" element={<StaffGovernanceDetailPage />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(
      await screen.findByText('Complaint not found or outside your permission scope.'),
    ).toBeInTheDocument();
  });

  it('allows Department Head to reopen inadequate completed work and approve escalation', async () => {
    mockGetWorkspace.mockResolvedValue({
      data: {
        complaint: sampleComplaints[1],
        department: {
          id: 'dept-roads',
          department_name: 'Roads & Public Works',
          department_code: 'RPW',
          is_active: true,
        },
        ward: wards[1],
        zone: zones[0],
        assignedOfficerLabel: 'Officer Karthik (Junior Engineer)',
        history: [],
        citizenPhotos: [],
        inspectionPhotos: [],
        resolutionPhotos: [],
      },
      error: null,
    });

    render(
      <MemoryRouter initialEntries={['/department/complaints/c2']}>
        <AuthContext.Provider value={makeAuth(deptHeadProfile)}>
          <Routes>
            <Route path="/department/complaints/:id" element={<StaffGovernanceDetailPage />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/SC-2026-3002 — Pothole patch repair completed/)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/Verification \/ Reopen Remarks/i), {
      target: { value: 'Surface settled again after rain; compact and reseal.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Reopen Complaint/i }));

    await waitFor(() => {
      expect(mockReviewCompletedWork).toHaveBeenCalledWith(
        expect.objectContaining({
          decision: 'reopened',
          actorUserId: 'head-user-1',
          notes: 'Surface settled again after rain; compact and reseal.',
        }),
      );
    });
  });

  it('displays zone-wide multi-department supervision scope when supervisor has no department restriction', async () => {
    const zoneWideSupervisor: UserProfile = {
      id: 'sup-central-1',
      full_name: 'Central Supervisor',
      email: 'supervisor.central@civic.gov',
      role: 'supervisor',
      officer: {
        id: 'off-sup-central',
        user_id: 'sup-central-1',
        department_id: null,
        ward_id: null,
        zone_id: 'zone-1',
        designation: 'Zone Supervisor',
        availability_status: 'available',
        is_active: true,
      },
    };

    mockListSupervisorScopeLabels.mockResolvedValueOnce({
      data: [{ id: 'sa-zone-1', zoneLabel: 'North Zone (NZ)', wardLabel: null, departmentLabel: null }],
      error: null,
    });
    mockListScoped.mockResolvedValueOnce({
      data: [
        sampleComplaints[0],
        {
          ...sampleComplaints[1],
          id: 'c-water-1',
          complaint_number: 'SC-2026-3099',
          assigned_department_id: 'dept-water',
          category: 'Water Supply',
          status: 'assigned',
        },
      ],
      error: null,
    });

    const { SupervisorDashboardPage } = await import('@/pages/supervisor/SupervisorDashboardPage');
    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth(zoneWideSupervisor)}>
          <SupervisorDashboardPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/North Zone \(NZ\) • All Departments in Zone/)).toBeInTheDocument();
  });

  it('shows only Approve Resolution and Reject & Reopen to Supervisors on pending verification tickets', async () => {
    const awaitingTicket: Complaint = {
      ...sampleComplaints[1],
      id: 'c-await-sup',
      complaint_number: 'SC-2026-3105',
      status: 'awaiting_verification',
      supervisor_verification_status: 'pending',
    };
    mockVerifyResolutionBySupervisor.mockResolvedValue({
      data: { ...awaitingTicket, status: 'resolved', supervisor_verification_status: 'approved' },
      error: null,
    });
    mockGetWorkspace.mockResolvedValue({
      data: {
        complaint: awaitingTicket,
        department: {
          id: 'dept-roads',
          department_name: 'Roads & Public Works',
          department_code: 'RPW',
          is_active: true,
        },
        ward: wards[1],
        zone: zones[0],
        assignedOfficerLabel: 'Officer Karthik (Junior Engineer)',
        history: [],
        citizenPhotos: [],
        inspectionPhotos: [],
        resolutionPhotos: [],
      },
      error: null,
    });

    const supervisorProfile: UserProfile = {
      id: 'sup-user-2',
      full_name: 'Zone Supervisor',
      email: 'supervisor@civic.gov',
      role: 'supervisor',
      officer: {
        id: 'off-sup-2',
        user_id: 'sup-user-2',
        department_id: null,
        ward_id: null,
        zone_id: 'zone-1',
        designation: 'Zone Supervisor',
        availability_status: 'available',
        is_active: true,
      },
    };

    render(
      <MemoryRouter initialEntries={['/supervisor/complaints/c-await-sup']}>
        <AuthContext.Provider value={makeAuth(supervisorProfile)}>
          <Routes>
            <Route path="/supervisor/complaints/:id" element={<StaffGovernanceDetailPage />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(
      await screen.findByText(/SC-2026-3105 — Pothole patch repair completed/),
    ).toBeInTheDocument();

    expect(screen.getByRole('button', { name: /Approve Resolution/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reject & Reopen/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Approve & Close/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reopen Complaint/i })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Verification \/ Reopen Remarks/i), {
      target: { value: 'Verified road patching quality and clean curb.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Approve Resolution/i }));

    await waitFor(() => {
      expect(mockVerifyResolutionBySupervisor).toHaveBeenCalledWith(
        expect.objectContaining({
          decision: 'approved',
          remarks: 'Verified road patching quality and clean curb.',
          actorUserId: 'sup-user-2',
        }),
      );
    });
  });
});
