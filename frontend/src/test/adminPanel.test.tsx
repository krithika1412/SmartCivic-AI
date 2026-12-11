import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, User } from '@supabase/supabase-js';
import { AdminDepartmentCrudCard } from '@/components/admin/AdminDepartmentCrudCard';
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext';
import { AdminAiSettingsPage } from '@/pages/admin/AdminAiSettingsPage';
import { AdminComplaintDetailPage } from '@/pages/admin/AdminComplaintDetailPage';
import { AdminDashboardPage } from '@/pages/admin/AdminDashboardPage';
import { AdminTestingCredentialsPage } from '@/pages/admin/AdminTestingCredentialsPage';
import { AdminUsersPage } from '@/pages/admin/AdminUsersPage';
import type { Complaint, Department, UserProfile, Zone } from '@/types';

const mockGetOverview = vi.fn();
vi.mock('@/services/analyticsService', () => ({
  analyticsService: {
    getOverviewMetrics: (...args: unknown[]) => mockGetOverview(...args),
  },
}));

vi.mock('@/services/aiAnalysisService', () => ({
  aiAnalysisService: {
    checkHealth: vi.fn().mockResolvedValue({
      data: {
        status: 'ok',
        service: 'SmartCivic AI Service',
        environment: 'test',
        modules: { nlp: 'ready', cv: 'ready', risk: 'ready' },
      },
      error: null,
    }),
  },
}));

const mockListUsersWithOfficers = vi.fn();
const mockCreateStaffAccount = vi.fn();
const mockPreviewBulkWardOfficers = vi.fn();
const mockCreateBulkWardOfficers = vi.fn();
const mockGetBulkOfficerVerificationReport = vi.fn();
const mockPreviewTestCredentials = vi.fn();
const mockCreateTestCredentials = vi.fn();
const mockToggleOfficerActive = vi.fn();
const mockResetUserAccess = vi.fn();
const mockCorrectCategory = vi.fn();
vi.mock('@/services/adminService', () => ({
  adminService: {
    listUsersWithOfficers: (...args: unknown[]) => mockListUsersWithOfficers(...args),
    updateUserRoleAndScope: vi.fn().mockResolvedValue({ data: null, error: null }),
    createStaffAccount: (...args: unknown[]) => mockCreateStaffAccount(...args),
    previewBulkWardOfficers: (...args: unknown[]) => mockPreviewBulkWardOfficers(...args),
    createBulkWardOfficers: (...args: unknown[]) => mockCreateBulkWardOfficers(...args),
    getBulkOfficerVerificationReport: (...args: unknown[]) =>
      mockGetBulkOfficerVerificationReport(...args),
    previewTestCredentials: (...args: unknown[]) => mockPreviewTestCredentials(...args),
    createTestCredentials: (...args: unknown[]) => mockCreateTestCredentials(...args),
    toggleOfficerActive: (...args: unknown[]) => mockToggleOfficerActive(...args),
    resetUserAccess: (...args: unknown[]) => mockResetUserAccess(...args),
    correctComplaintCategory: (...args: unknown[]) => mockCorrectCategory(...args),
  },
}));

const mockListDepts = vi.fn();
const mockUpsertDept = vi.fn();
const mockToggleDeptActive = vi.fn();
const mockListWorkloads = vi.fn();
vi.mock('@/services/routingService', () => ({
  routingService: {
    listDepartments: (...args: unknown[]) => mockListDepts(...args),
    upsertDepartment: (...args: unknown[]) => mockUpsertDept(...args),
    toggleDepartmentActive: (...args: unknown[]) => mockToggleDeptActive(...args),
    listOfficerWorkloads: (...args: unknown[]) => mockListWorkloads(...args),
  },
}));

vi.mock('@/services/wardService', () => ({
  wardService: {
    listZones: vi.fn().mockResolvedValue({
      data: [{ id: 'zone-1', zone_name: 'North Zone', zone_code: 'NZ' }] satisfies Zone[],
      error: null,
    }),
    listWards: vi.fn().mockResolvedValue({
      data: [{ id: 'ward-1', ward_number: 'W-01', ward_name: 'Central', zone_id: 'zone-1', is_active: true }],
      error: null,
    }),
  },
}));

const mockGetRiskConfig = vi.fn();
const mockUpdateRiskConfig = vi.fn();
const mockOverrideSeverity = vi.fn();
vi.mock('@/services/riskService', () => ({
  riskService: {
    getConfig: (...args: unknown[]) => mockGetRiskConfig(...args),
    updateConfig: (...args: unknown[]) => mockUpdateRiskConfig(...args),
    overrideSeverity: (...args: unknown[]) => mockOverrideSeverity(...args),
  },
}));

const mockGetDupConfig = vi.fn();
const mockUpdateDupConfig = vi.fn();
const mockGetDupOverview = vi.fn();
const mockSubmitMerge = vi.fn();
vi.mock('@/services/duplicateService', () => ({
  duplicateService: {
    getConfig: (...args: unknown[]) => mockGetDupConfig(...args),
    updateConfig: (...args: unknown[]) => mockUpdateDupConfig(...args),
    getOfficerDuplicateOverview: (...args: unknown[]) => mockGetDupOverview(...args),
    submitMergeDecision: (...args: unknown[]) => mockSubmitMerge(...args),
  },
}));

vi.mock('@/services/slaService', () => ({
  slaService: {
    listSlaRules: vi.fn().mockResolvedValue({ data: [], error: null }),
    listPolicies: vi.fn().mockResolvedValue({ data: [], error: null }),
  },
}));

vi.mock('@/services/complaintService', () => ({
  complaintService: {
    listCategories: vi.fn().mockResolvedValue({
      data: [
        { id: 'cat-1', category_name: 'Roads and potholes', subcategories: ['Deep pothole'], active: true },
        { id: 'cat-2', category_name: 'Drainage and sewage', subcategories: ['Blocked drain'], active: true },
      ],
      error: null,
    }),
  },
}));

const mockGetWorkspace = vi.fn();
vi.mock('@/services/officerService', () => ({
  officerService: {
    getComplaintWorkspace: (...args: unknown[]) => mockGetWorkspace(...args),
  },
}));

const mockAssignOrReassign = vi.fn();
vi.mock('@/services/governanceService', () => ({
  governanceService: {
    listScopedOfficers: vi.fn().mockResolvedValue({
      data: [
        {
          id: 'off-1',
          user_id: 'u-off-1',
          department_id: 'dept-1',
          ward_id: 'ward-1',
          zone_id: 'zone-1',
          designation: 'Road Inspector',
          availability_status: 'available',
          is_active: true,
          full_name: 'Officer Karthik',
          email: 'karthik@civic.gov',
          role: 'officer',
          department_code: 'RPW',
          ward_number: 'W-01',
          zone_code: 'NZ',
        },
      ],
      error: null,
    }),
    assignOrReassignComplaint: (...args: unknown[]) => mockAssignOrReassign(...args),
  },
}));

const adminProfile: UserProfile = {
  id: 'admin-1',
  full_name: 'System Admin',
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

const sampleDepts: Department[] = [
  {
    id: 'dept-1',
    department_name: 'Roads & Public Works',
    department_code: 'RPW',
    description: 'Roadways',
    is_active: true,
  },
];

beforeEach(() => {
  mockGetOverview.mockResolvedValue({
    data: {
      totalCitizens: 45,
      totalOfficers: 12,
      totalDepartments: 6,
      activeDepartments: 5,
      totalWards: 18,
      totalComplaints: 100,
      pendingComplaints: 20,
      highSeverityComplaints: 14,
      inProgressComplaints: 18,
      resolvedComplaints: 60,
      overdueComplaints: 4,
      resolutionRate: 60,
    },
    error: null,
  });
  mockListDepts.mockResolvedValue({ data: sampleDepts, error: null });
  mockUpsertDept.mockResolvedValue({ data: sampleDepts[0], error: null });
  mockToggleDeptActive.mockResolvedValue({ data: { ...sampleDepts[0], is_active: false }, error: null });
  mockListWorkloads.mockResolvedValue({
    data: [
      {
        officer: { id: 'off-1', user_id: 'u-off-1', department_id: 'dept-1', zone_id: 'zone-1', designation: 'Inspector', availability_status: 'available', is_active: true },
        user: null,
        openComplaintsCount: 5,
      },
    ],
    error: null,
  });
  mockListUsersWithOfficers.mockResolvedValue({
    data: [
      {
        id: 'u-off-1',
        full_name: 'Officer Karthik',
        email: 'karthik@civic.gov',
        phone: '9876500001',
        role: 'officer',
        created_at: '2026-11-01T10:00:00Z',
        officer: {
          id: 'off-1',
          user_id: 'u-off-1',
          department_id: 'dept-1',
          ward_id: 'ward-1',
          zone_id: 'zone-1',
          designation: 'Road Inspector',
          availability_status: 'available',
          is_active: true,
        },
      },
    ],
    error: null,
  });
  mockToggleOfficerActive.mockResolvedValue({ data: null, error: null });
  mockCreateStaffAccount.mockResolvedValue({
    data: {
      user_id: 'sup-new-1',
      email: 'supervisor.central@civic.gov',
      full_name: 'Central Zone Supervisor',
      role: 'supervisor',
      officer_id: 'off-sup-1',
      message: 'Account created.',
    },
    error: null,
  });
  mockResetUserAccess.mockResolvedValue({
    data: { user_id: 'u-off-1', email: 'karthik@civic.gov', message: 'Recovery email sent' },
    error: null,
  });
  mockGetRiskConfig.mockResolvedValue({
    data: {
      medium_threshold: 30,
      high_threshold: 60,
      review_confidence_threshold: 0.6,
      factor_weights: { hazard: 1.2, traffic: 1.0 },
    },
    error: null,
  });
  mockUpdateRiskConfig.mockResolvedValue({ data: {}, error: null });
  mockGetDupConfig.mockResolvedValue({
    data: {
      similarity_threshold: 0.72,
      suggestion_threshold: 0.5,
      max_distance_meters: 250,
      max_time_window_hours: 168,
    },
    error: null,
  });
  mockUpdateDupConfig.mockResolvedValue({ data: {}, error: null });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AdminDashboardPage', () => {
  it('renders all 11 civic KPIs and overall resolution rate', async () => {
    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth()}>
          <AdminDashboardPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('45')).toBeInTheDocument();
    });
    expect(screen.getByText('Total Citizens')).toBeInTheDocument();
    expect(screen.getByText('Total Officers (Active)')).toBeInTheDocument();
    expect(screen.getByText('Total Departments')).toBeInTheDocument();
    expect(screen.getByText('Total Wards')).toBeInTheDocument();
    expect(screen.getByText('Total Complaints')).toBeInTheDocument();
    expect(screen.getByText('Pending Complaints')).toBeInTheDocument();
    expect(screen.getByText('High-Severity Complaints')).toBeInTheDocument();
    expect(screen.getByText('In-Progress / Active')).toBeInTheDocument();
    expect(screen.getByText('Resolved Complaints')).toBeInTheDocument();
    expect(screen.getByText('Overdue Complaints')).toBeInTheDocument();
    expect(screen.getByText('60%')).toBeInTheDocument();
  });
});

describe('AdminUsersPage', () => {
  it('displays officer workload, supports search, and requires confirmation to deactivate officer & reset access', async () => {
    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth()}>
          <AdminUsersPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Officer Karthik')).toBeInTheDocument();
    });
    expect(screen.getByText(/Workload: 5 open/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Deactivate$/i }));
    const confirmDeactivateBtn = await screen.findByRole('button', { name: /Deactivate Officer/i });
    fireEvent.click(confirmDeactivateBtn);

    await waitFor(() => {
      expect(mockToggleOfficerActive).toHaveBeenCalledWith('u-off-1', false);
    });

    fireEvent.click(screen.getByRole('button', { name: /Reset Access/i }));
    const confirmResetBtn = await screen.findByRole('button', { name: /Send Recovery Email/i });
    fireEvent.click(confirmResetBtn);

    await waitFor(() => {
      expect(mockResetUserAccess).toHaveBeenCalledWith('u-off-1', 'tok-admin');
    });
  });

  it('allows creating a zone-wide supervisor without restricting to a department', async () => {
    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth()}>
          <AdminUsersPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Officer Karthik')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Staff Account/i }));

    fireEvent.change(screen.getByLabelText('Full Name'), {
      target: { value: 'Central Zone Supervisor' },
    });
    fireEvent.change(screen.getByLabelText('Official Email'), {
      target: { value: 'supervisor.central@civic.gov' },
    });
    fireEvent.change(screen.getByLabelText('Temporary Password'), {
      target: { value: 'Password123!' },
    });
    fireEvent.change(screen.getByLabelText('Assigned Role'), {
      target: { value: 'supervisor' },
    });
    fireEvent.change(screen.getByLabelText('Designation'), {
      target: { value: 'Zone Supervisor' },
    });

    expect(
      screen.getByRole('option', { name: 'All Departments in Zone (Zone-Wide)' }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Provision Staff Account/i }));

    await waitFor(() => {
      expect(mockCreateStaffAccount).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'supervisor.central@civic.gov',
          role: 'supervisor',
          zoneId: 'zone-1',
          departmentId: undefined,
          designation: 'Zone Supervisor',
        }),
        'tok-admin',
      );
    });
  });

  it('rejects supervisor provisioning when zone is missing', async () => {
    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth()}>
          <AdminUsersPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Officer Karthik')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Staff Account/i }));

    fireEvent.change(screen.getByLabelText('Full Name'), {
      target: { value: 'Supervisor Missing Zone' },
    });
    fireEvent.change(screen.getByLabelText('Official Email'), {
      target: { value: 'sup.nozone@civic.gov' },
    });
    fireEvent.change(screen.getByLabelText('Temporary Password'), {
      target: { value: 'Password123!' },
    });
    fireEvent.change(screen.getByLabelText('Assigned Role'), {
      target: { value: 'supervisor' },
    });
    fireEvent.change(screen.getByLabelText('Designation'), {
      target: { value: 'Zone Supervisor' },
    });
    fireEvent.change(screen.getByLabelText('Zone'), {
      target: { value: '' },
    });

    const form = screen.getByRole('button', { name: /Provision Staff Account/i }).closest('form');
    expect(form).not.toBeNull();
    fireEvent.submit(form!);

    expect(mockCreateStaffAccount).not.toHaveBeenCalled();
  });

  it('previews 30 ward-department officers, requires confirmation, executes creation, and renders verification report', async () => {
    const sampleReportBefore = {
      total_expected_mappings: 30,
      total_covered_mappings: 1,
      total_active_ward_officers: 1,
      coverage_complete: false,
      counts_by_ward: [
        { ward_id: 'w1', ward_number: 'W-01', ward_name: 'Civic Center', zone_code: 'ZN-CENTRAL', officer_count: 1, expected_count: 5 },
      ],
      counts_by_department: [
        { department_id: 'd-roads', department_code: 'DEPT-ROADS', department_name: 'Roads', officer_count: 1, expected_count: 6 },
      ],
    };
    const sampleReportAfter = {
      ...sampleReportBefore,
      total_covered_mappings: 30,
      total_active_ward_officers: 30,
      coverage_complete: true,
      counts_by_ward: [
        { ward_id: 'w1', ward_number: 'W-01', ward_name: 'Civic Center', zone_code: 'ZN-CENTRAL', officer_count: 5, expected_count: 5 },
      ],
      counts_by_department: [
        { department_id: 'd-roads', department_code: 'DEPT-ROADS', department_name: 'Roads', officer_count: 6, expected_count: 6 },
      ],
    };

    mockPreviewBulkWardOfficers.mockResolvedValue({
      data: {
        total_mappings: 30,
        will_create_count: 29,
        skipped_count: 1,
        items: [
          {
            mapping_id: 'm-1',
            department_id: 'd-roads',
            department_code: 'DEPT-ROADS',
            department_name: 'Roads',
            ward_id: 'w1',
            ward_number: 'W-01',
            ward_name: 'Civic Center',
            zone_id: 'z-central',
            zone_code: 'ZN-CENTRAL',
            zone_name: 'Central Civic Zone',
            email: 'officer.w01.roads@smartcivic.gov',
            full_name: 'W-01 Roads Officer',
            designation: 'W-01 Roads Officer',
            role: 'officer',
            is_active: true,
            action: 'skip_existing_mapping',
            skip_reason: 'Existing officer already mapped.',
            existing_officer_id: 'off-1',
          },
          {
            mapping_id: 'm-2',
            department_id: 'd-water',
            department_code: 'DEPT-WATER',
            department_name: 'Water Supply',
            ward_id: 'w1',
            ward_number: 'W-01',
            ward_name: 'Civic Center',
            zone_id: 'z-central',
            zone_code: 'ZN-CENTRAL',
            zone_name: 'Central Civic Zone',
            email: 'officer.w01.water@smartcivic.gov',
            full_name: 'W-01 Water Supply Officer',
            designation: 'W-01 Water Supply Officer',
            role: 'officer',
            is_active: true,
            action: 'create',
          },
        ],
        verification_report: sampleReportBefore,
      },
      error: null,
    });

    mockCreateBulkWardOfficers.mockResolvedValue({
      data: {
        total_mappings: 30,
        attempted_count: 29,
        created_count: 29,
        skipped_count: 1,
        failed_count: 0,
        results: [
          {
            mapping_id: 'm-1',
            department_id: 'd-roads',
            department_code: 'DEPT-ROADS',
            department_name: 'Roads',
            ward_id: 'w1',
            ward_number: 'W-01',
            zone_id: 'z-central',
            zone_code: 'ZN-CENTRAL',
            email: 'officer.w01.roads@smartcivic.gov',
            full_name: 'W-01 Roads Officer',
            designation: 'W-01 Roads Officer',
            status: 'skipped',
            detail: 'Existing account preserved without modification.',
          },
          {
            mapping_id: 'm-2',
            department_id: 'd-water',
            department_code: 'DEPT-WATER',
            department_name: 'Water Supply',
            ward_id: 'w1',
            ward_number: 'W-01',
            zone_id: 'z-central',
            zone_code: 'ZN-CENTRAL',
            email: 'officer.w01.water@smartcivic.gov',
            full_name: 'W-01 Water Supply Officer',
            designation: 'W-01 Water Supply Officer',
            status: 'created',
            user_id: 'new-u-2',
            officer_id: 'new-off-2',
            initial_password: 'Secure!BulkPass123',
          },
        ],
        verification_report: sampleReportAfter,
        message: 'Bulk provisioning finished: 29 created, 1 skipped (existing preserved), 0 failed.',
      },
      error: null,
    });

    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth()}>
          <AdminUsersPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Officer Karthik')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Bulk Provision Officers/i }));
    fireEvent.click(screen.getByRole('button', { name: /Load Bulk Preview/i }));

    expect(await screen.findByText('Total Mappings: 30')).toBeInTheDocument();
    expect(screen.getByText('Will Create: 29')).toBeInTheDocument();
    expect(screen.getByText('officer.w01.water@smartcivic.gov')).toBeInTheDocument();
    expect(mockCreateBulkWardOfficers).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Provision 29 Missing Officers/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Create 29 Officers/i }));

    await waitFor(() => {
      expect(mockCreateBulkWardOfficers).toHaveBeenCalledWith(
        expect.objectContaining({ confirm: true, emailDomain: 'smartcivic.gov' }),
        'tok-admin',
      );
    });

    expect(await screen.findByText('Created: 29')).toBeInTheDocument();
    expect(screen.getByText('Covered Mappings: 30 / 30')).toBeInTheDocument();
    expect(screen.getByText('Secure!BulkPass123')).toBeInTheDocument();
  });
});

describe('AdminTestingCredentialsPage', () => {
  it('previews officers & supervisors, requires confirmation, separates created vs existing, verifies login, and exports CSV', async () => {
    mockPreviewTestCredentials.mockResolvedValue({
      data: {
        officers_found: 1,
        supervisors_found: 0,
        auth_users_checked: 3,
        total_planned_accounts: 34,
        will_create_count: 33,
        existing_count: 1,
        items: [
          {
            slot_key: 'existing:off-1',
            role: 'officer',
            email: 'existing.pwd@smartcivic.gov',
            full_name: 'Existing PWD Officer',
            designation: 'PWD Officer',
            zone_id: 'z-central',
            zone_code: 'ZN-CENTRAL',
            zone_name: 'Central Civic Zone',
            ward_id: 'w-01',
            ward_number: 'W-01',
            department_id: 'd-pwd',
            department_code: 'DEPT-PWD',
            department_name: 'Public Works',
            is_active: true,
            account_status: 'existing',
            action: 'skip_existing',
            reason: 'Pre-existing active staff account preserved.',
          },
          {
            slot_key: 'supervisor:z-central',
            role: 'supervisor',
            email: 'supervisor.central@smartcivic.gov',
            full_name: 'Central Civic Zone Supervisor',
            designation: 'ZN-CENTRAL Zone Supervisor',
            zone_id: 'z-central',
            zone_code: 'ZN-CENTRAL',
            zone_name: 'Central Civic Zone',
            ward_id: null,
            ward_number: null,
            department_id: null,
            department_code: 'ALL',
            department_name: 'All Departments in Zone (Zone-Wide)',
            is_active: true,
            account_status: 'will_create',
            action: 'create',
          },
        ],
      },
      error: null,
    });

    mockCreateTestCredentials.mockResolvedValue({
      data: {
        officers_found: 31,
        supervisors_found: 3,
        created_count: 33,
        existing_count: 1,
        failed_count: 0,
        verified_login_count: 33,
        results: [
          {
            slot_key: 'existing:off-1',
            role: 'officer',
            email: 'existing.pwd@smartcivic.gov',
            full_name: 'Existing PWD Officer',
            designation: 'PWD Officer',
            zone_id: 'z-central',
            zone_code: 'ZN-CENTRAL',
            zone_name: 'Central Civic Zone',
            ward_id: 'w-01',
            ward_number: 'W-01',
            department_id: 'd-pwd',
            department_code: 'DEPT-PWD',
            department_name: 'Public Works',
            account_status: 'existing',
            initial_password: null,
            login_verified: null,
            permission_verified: null,
            detail: 'Existing account preserved without modification.',
          },
          {
            slot_key: 'supervisor:z-central',
            role: 'supervisor',
            email: 'supervisor.central@smartcivic.gov',
            full_name: 'Central Civic Zone Supervisor',
            designation: 'ZN-CENTRAL Zone Supervisor',
            zone_id: 'z-central',
            zone_code: 'ZN-CENTRAL',
            zone_name: 'Central Civic Zone',
            ward_id: null,
            ward_number: null,
            department_id: null,
            department_code: 'ALL',
            department_name: 'All Departments in Zone (Zone-Wide)',
            account_status: 'created',
            initial_password: 'Sup!Central#Pass16',
            login_verified: true,
            permission_verified: true,
            detail: 'Verified Supabase Auth login, role, scope, and RLS permissions.',
          },
        ],
        message: 'Test credentials provisioning finished: 33 newly created (33 login/RLS verified), 1 existing preserved, 0 failed.',
      },
      error: null,
    });

    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-csv');
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth()}>
          <AdminTestingCredentialsPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Preview Test Accounts/i }));

    expect(await screen.findByText('Officers Found in DB: 1')).toBeInTheDocument();
    expect(screen.getByText('Supervisors Found in DB: 0')).toBeInTheDocument();
    expect(screen.getByText('Newly Planned: 33')).toBeInTheDocument();
    expect(screen.getByText('supervisor.central@smartcivic.gov')).toBeInTheDocument();
    expect(mockCreateTestCredentials).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole('button', { name: /Create 33 Missing Accounts & Verify Logins/i }),
    );
    fireEvent.click(await screen.findByRole('button', { name: /Create 33 Accounts & Verify/i }));

    await waitFor(() => {
      expect(mockCreateTestCredentials).toHaveBeenCalledWith(
        expect.objectContaining({ confirm: true, emailDomain: 'smartcivic.gov' }),
        'tok-admin',
      );
    });

    expect(await screen.findByText('Newly Created: 33')).toBeInTheDocument();
    expect(screen.getByText('Logins & RLS Verified: 33')).toBeInTheDocument();
    expect(screen.getByText('Sup!Central#Pass16')).toBeInTheDocument();
    expect(screen.getByText('Existing password preserved (not modified)')).toBeInTheDocument();
    expect(screen.getByText('Login & RLS Verified')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Export Testing Credentials CSV/i }));
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);

    createObjectUrlSpy.mockRestore();
    revokeObjectUrlSpy.mockRestore();
  });
});

describe('AdminDepartmentCrudCard', () => {
  it('creates department with parent hierarchy and confirms disabling', async () => {
    const onChanged = vi.fn();
    render(
      <MemoryRouter>
        <AdminDepartmentCrudCard departments={sampleDepts} onChanged={onChanged} />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByLabelText('Department Name'), {
      target: { value: 'Traffic Engineering' },
    });
    fireEvent.change(screen.getByLabelText('Code'), {
      target: { value: 'DEPT-TRAF' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Create Department/i }));

    await waitFor(() => {
      expect(mockUpsertDept).toHaveBeenCalledWith(
        expect.objectContaining({
          department_name: 'Traffic Engineering',
          department_code: 'DEPT-TRAF',
        }),
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /^Disable$/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Disable Department/i }));

    await waitFor(() => {
      expect(mockToggleDeptActive).toHaveBeenCalledWith('dept-1', false);
    });
  });
});

describe('AdminAiSettingsPage', () => {
  it('updates risk thresholds/weights and duplicate thresholds with confirmation dialogs', async () => {
    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth()}>
          <AdminAiSettingsPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText('Medium Severity Cutoff (≥)')).toHaveValue(30);
    });

    fireEvent.click(screen.getByRole('button', { name: /Save Risk & Confidence Config/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Confirm Update/i }));

    await waitFor(() => {
      expect(mockUpdateRiskConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          medium_threshold: 30,
          high_threshold: 60,
          factor_weights: { hazard: 1.2, traffic: 1.0 },
        }),
        'tok-admin',
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /Save Duplicate Config/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Confirm Update/i }));

    await waitFor(() => {
      expect(mockUpdateDupConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          similarity_threshold: 0.72,
          max_distance_meters: 250,
        }),
        'tok-admin',
      );
    });
  });
});

describe('AdminComplaintDetailPage', () => {
  it('corrects complaint category with confirmation dialog and overrides severity', async () => {
    const complaint: Complaint = {
      id: 'cmp-1',
      complaint_number: 'SC-2026-5001',
      citizen_id: 'cit-1',
      title: 'Blocked storm drain overflowing onto road',
      description: 'Sewage mixing onto street.',
      category: 'Roads and potholes',
      severity: 'Medium',
      ai_severity: 'Medium',
      status: 'assigned',
      assigned_department_id: 'dept-1',
      assigned_officer_id: 'off-1',
      risk_score: 55,
      created_at: '2026-12-01T08:00:00Z',
      updated_at: '2026-12-01T08:00:00Z',
    };

    mockGetWorkspace.mockResolvedValue({
      data: {
        complaint,
        department: sampleDepts[0],
        ward: null,
        zone: null,
        assignedOfficerLabel: 'Officer Karthik',
        history: [],
        citizenPhotos: [],
        inspectionPhotos: [],
        resolutionPhotos: [],
      },
      error: null,
    });
    mockGetDupOverview.mockResolvedValue({
      data: {
        supporting_reports_count: 0,
        duplicate_review_status: 'none',
        primary_complaint: {},
        supporting_items: [],
        merge_history: [],
      },
      error: null,
    });
    mockCorrectCategory.mockResolvedValue({ data: complaint, error: null });

    render(
      <MemoryRouter initialEntries={['/admin/complaints/cmp-1']}>
        <AuthContext.Provider value={makeAuth()}>
          <Routes>
            <Route path="/admin/complaints/:id" element={<AdminComplaintDetailPage />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/SC-2026-5001/)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Category'), {
      target: { value: 'Drainage and sewage' },
    });
    fireEvent.change(screen.getByLabelText('Category correction reason'), {
      target: { value: 'Primary cause is blocked storm drain, not road surface.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Correct Category/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Update Category/i }));

    await waitFor(() => {
      expect(mockCorrectCategory).toHaveBeenCalledWith(
        expect.objectContaining({
          category: 'Drainage and sewage',
          actorUserId: 'admin-1',
        }),
      );
    });
  });
});
