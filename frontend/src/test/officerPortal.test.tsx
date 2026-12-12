import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, User } from '@supabase/supabase-js';
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext';
import { getAllowedNextStatuses, validateStatusTransition } from '@/lib/workflow';
import { OfficerComplaintDetailPage } from '@/pages/officer/OfficerComplaintDetailPage';
import { OfficerDashboardPage } from '@/pages/officer/OfficerDashboardPage';
import { OfficerQueuePage } from '@/pages/officer/OfficerQueuePage';
import type { Complaint, UserProfile, Ward } from '@/types';

vi.mock('@/components/maps/CivicLocationMap', () => ({
  CivicLocationMap: ({
    selectedPosition,
  }: {
    selectedPosition?: [number, number] | null;
  }) => (
    <div data-testid="mock-civic-map">
      {selectedPosition ? `${selectedPosition[0]},${selectedPosition[1]}` : 'no-pin'}
    </div>
  ),
}));

const mockListAssigned = vi.fn();
const mockListScoped = vi.fn();
const mockListCategories = vi.fn();
vi.mock('@/services/complaintService', () => ({
  complaintService: {
    listAssignedComplaints: (...args: unknown[]) => mockListAssigned(...args),
    listScopedComplaints: (...args: unknown[]) => mockListScoped(...args),
    listCategories: (...args: unknown[]) => mockListCategories(...args),
  },
}));

const mockListWards = vi.fn();
vi.mock('@/services/wardService', () => ({
  wardService: {
    listWards: (...args: unknown[]) => mockListWards(...args),
  },
}));

const mockGetWorkspace = vi.fn();
const mockTransitionStatus = vi.fn();
const mockAddRemark = vi.fn();
const mockUploadPhoto = vi.fn();
const mockRequestReassignment = vi.fn();
const mockEscalate = vi.fn();
vi.mock('@/services/officerService', () => ({
  officerService: {
    getComplaintWorkspace: (...args: unknown[]) => mockGetWorkspace(...args),
    transitionStatus: (...args: unknown[]) => mockTransitionStatus(...args),
    addProgressRemark: (...args: unknown[]) => mockAddRemark(...args),
    uploadOfficerPhoto: (...args: unknown[]) => mockUploadPhoto(...args),
    requestReassignment: (...args: unknown[]) => mockRequestReassignment(...args),
    escalateComplaint: (...args: unknown[]) => mockEscalate(...args),
  },
}));

const mockGetDupOverview = vi.fn();
const mockSubmitMerge = vi.fn();
vi.mock('@/services/duplicateService', () => ({
  duplicateService: {
    getOfficerDuplicateOverview: (...args: unknown[]) => mockGetDupOverview(...args),
    submitMergeDecision: (...args: unknown[]) => mockSubmitMerge(...args),
  },
}));

const mockOverrideSeverity = vi.fn();
vi.mock('@/services/riskService', () => ({
  riskService: {
    overrideSeverity: (...args: unknown[]) => mockOverrideSeverity(...args),
  },
}));

const officerProfile: UserProfile = {
  id: 'user-officer-1',
  full_name: 'Officer Karthik',
  email: 'karthik@civic.gov',
  phone: '9876543210',
  role: 'officer',
  created_at: '2026-11-01T10:00:00Z',
  officer: {
    id: 'off-1',
    user_id: 'user-officer-1',
    department_id: 'dept-roads',
    ward_id: 'ward-1',
    zone_id: 'zone-1',
    designation: 'Junior Engineer',
    availability_status: 'available',
    escalation_supervisor_id: 'sup-user-1',
    is_active: true,
  },
};

function makeAuthValue(): AuthContextValue {
  return {
    session: { access_token: 'tok-officer', user: { id: officerProfile.id } as User } as Session,
    user: { id: officerProfile.id } as User,
    profile: officerProfile,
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

function makeComplaint(overrides: Partial<Complaint> = {}): Complaint {
  return {
    id: 'cmp-1',
    complaint_number: 'SC-2026-1001',
    citizen_id: 'cit-1',
    title: 'Deep pothole near Pollachi bus stand',
    description: 'Large crater causing two-wheeler skids during evening peak traffic.',
    category: 'Roads and potholes',
    subcategory: 'Deep pothole',
    severity: 'High',
    ai_severity: 'High',
    ai_confidence: 0.92,
    status: 'assigned',
    latitude: 10.6581,
    longitude: 77.0082,
    address: 'Pollachi Main Road, Ward 1',
    ward_id: 'ward-1',
    zone_id: 'zone-1',
    assigned_department_id: 'dept-roads',
    assigned_officer_id: 'off-1',
    routing_explanation: 'Matched Roads & Potholes -> Ward W-01 -> Officer Karthik',
    risk_assessment: { reason: 'High vehicle crash & pedestrian injury risk on arterial road' },
    risk_score: 82,
    supporting_reports_count: 3,
    created_at: '2026-12-01T08:00:00Z',
    updated_at: '2026-12-01T08:30:00Z',
    due_at: '2026-12-01T20:00:00Z',
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('validateStatusTransition workflow rules', () => {
  it('allows valid transition assigned -> accepted and rejects skipping straight to resolved', () => {
    expect(
      validateStatusTransition({ currentStatus: 'assigned', nextStatus: 'accepted' }),
    ).toEqual({ valid: true, error: null });

    const skipped = validateStatusTransition({
      currentStatus: 'submitted',
      nextStatus: 'resolved',
      completionSummary: 'Repaired everything cleanly',
      resolutionPhotoCount: 1,
    });
    expect(skipped.valid).toBe(false);
    expect(skipped.error).toContain('Invalid transition');
  });

  it('requires a rejection reason of at least 5 characters', () => {
    const missing = validateStatusTransition({
      currentStatus: 'assigned',
      nextStatus: 'rejected',
      remarks: 'no',
    });
    expect(missing.valid).toBe(false);

    const ok = validateStatusTransition({
      currentStatus: 'assigned',
      nextStatus: 'rejected',
      remarks: 'Duplicate test submission confirmed on site.',
    });
    expect(ok.valid).toBe(true);
  });

  it('enforces completion summary and proof photo policy when resolving', () => {
    const noSummary = validateStatusTransition({
      currentStatus: 'in_progress',
      nextStatus: 'awaiting_verification',
      actorRole: 'officer',
      completionSummary: 'ok',
      requireResolutionProof: true,
      resolutionPhotoCount: 1,
    });
    expect(noSummary.valid).toBe(false);

    const noPhoto = validateStatusTransition({
      currentStatus: 'in_progress',
      nextStatus: 'awaiting_verification',
      actorRole: 'officer',
      completionSummary: 'Filled pothole with hot-mix asphalt and compacted.',
      requireResolutionProof: true,
      resolutionPhotoCount: 0,
    });
    expect(noPhoto.valid).toBe(false);

    const allowedWithPhoto = validateStatusTransition({
      currentStatus: 'in_progress',
      nextStatus: 'awaiting_verification',
      actorRole: 'officer',
      completionSummary: 'Filled pothole with hot-mix asphalt and compacted.',
      requireResolutionProof: true,
      resolutionPhotoCount: 1,
    });
    expect(allowedWithPhoto.valid).toBe(true);

    const allowedWithoutProofPolicy = validateStatusTransition({
      currentStatus: 'in_progress',
      nextStatus: 'awaiting_verification',
      actorRole: 'officer',
      completionSummary: 'Issue cleared on inspection.',
      requireResolutionProof: false,
      resolutionPhotoCount: 0,
    });
    expect(allowedWithoutProofPolicy.valid).toBe(true);

    const directResolveBlocked = validateStatusTransition({
      currentStatus: 'in_progress',
      nextStatus: 'resolved',
      actorRole: 'officer',
      completionSummary: 'Attempting direct resolve bypass.',
      requireResolutionProof: true,
      resolutionPhotoCount: 1,
    });
    expect(directResolveBlocked.valid).toBe(false);
    expect(directResolveBlocked.error).toContain('Supervisor Verification');

    const directCloseBlocked = validateStatusTransition({
      currentStatus: 'awaiting_verification',
      nextStatus: 'closed',
      actorRole: 'officer',
    });
    expect(directCloseBlocked.valid).toBe(false);

    expect(getAllowedNextStatuses('in_progress', 'officer')).not.toContain('resolved');
    expect(getAllowedNextStatuses('awaiting_verification', 'officer')).not.toContain('closed');
  });
});

describe('OfficerDashboardPage', () => {
  it('renders all 8 operational metrics and open workload breakdown', async () => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const pastIso = '2026-11-25T10:00:00Z';
    const futureTodayIso = `${todayIso}T23:59:00Z`;
    const futureLaterIso = '2027-01-10T10:00:00Z';

    mockListAssigned.mockResolvedValue({
      data: [
        makeComplaint({ id: 'c1', status: 'assigned', severity: 'High', due_at: pastIso }),
        makeComplaint({ id: 'c2', status: 'in_progress', severity: 'High', due_at: futureTodayIso }),
        makeComplaint({ id: 'c3', status: 'on_hold', severity: 'Medium', due_at: futureLaterIso }),
        makeComplaint({ id: 'c4', status: 'resolved', severity: 'Low', due_at: pastIso }),
      ],
      error: null,
    });

    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuthValue()}>
          <OfficerDashboardPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('4')).toBeInTheDocument();
    });
    expect(screen.getByText('Assigned Complaints')).toBeInTheDocument();
    expect(screen.getByText('New (Awaiting Acceptance)')).toBeInTheDocument();
    expect(screen.getByText('High Priority (Open)')).toBeInTheDocument();
    expect(screen.getByText('Overdue SLA')).toBeInTheDocument();
    expect(screen.getByText('Due Today')).toBeInTheDocument();
    expect(screen.getByText('In-Progress / Active')).toBeInTheDocument();
    expect(screen.getByText('Resolved / Closed')).toBeInTheDocument();
    expect(screen.getByText('Open Workload Summary')).toBeInTheDocument();
    expect(screen.getByText('2 High')).toBeInTheDocument();
    expect(screen.getByText('1 Medium')).toBeInTheDocument();
    expect(screen.getByText('0 Low')).toBeInTheDocument();
  });
});

describe('OfficerQueuePage', () => {
  const wards: Ward[] = [
    { id: 'ward-1', ward_number: 'W-01', ward_name: 'Central', zone_id: 'zone-1', is_active: true },
    { id: 'ward-2', ward_number: 'W-02', ward_name: 'South', zone_id: 'zone-1', is_active: true },
  ];

  const queueItems: Complaint[] = [
    makeComplaint({
      id: 'q1',
      complaint_number: 'SC-2026-1001',
      title: 'Arterial pothole',
      description: 'Damaged bitumen surface',
      severity: 'Low',
      status: 'assigned',
      ward_id: 'ward-1',
      risk_score: 25,
      due_at: '2026-12-01T12:00:00Z',
    }),
    makeComplaint({
      id: 'q2',
      complaint_number: 'SC-2026-2002',
      title: 'Live wire hazard',
      description: 'Sparking feeder pole in W-02',
      severity: 'High',
      status: 'in_progress',
      ward_id: 'ward-2',
      risk_score: 95,
      due_at: '2026-12-05T12:00:00Z',
    }),
  ];

  beforeEach(() => {
    mockListScoped.mockResolvedValue({ data: queueItems, error: null });
    mockListWards.mockResolvedValue({ data: wards, error: null });
    mockListCategories.mockResolvedValue({ data: [], error: null });
  });

  it('supports searching, filtering by ward/severity/status, and sorting by priority vs SLA', async () => {
    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuthValue()}>
          <OfficerQueuePage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Work Orders in Scope (2)')).toBeInTheDocument();
    });

    // Default priority sort puts High severity (Live wire hazard) before Low (Arterial pothole)
    const titlesPriority = screen.getAllByText(/Arterial pothole|Live wire hazard/);
    expect(titlesPriority[0]).toHaveTextContent('Live wire hazard');

    // Switch to SLA deadline sort -> earlier deadline (Arterial pothole) appears first
    fireEvent.change(screen.getByLabelText('Sort complaints'), {
      target: { value: 'sla_deadline' },
    });
    const titlesSla = screen.getAllByText(/Arterial pothole|Live wire hazard/);
    expect(titlesSla[0]).toHaveTextContent('Arterial pothole');

    // Filter by ward
    fireEvent.change(screen.getByLabelText('Filter by ward'), { target: { value: 'ward-2' } });
    expect(screen.getByText('Work Orders in Scope (1)')).toBeInTheDocument();
    expect(screen.getByText('Live wire hazard')).toBeInTheDocument();

    // Reset ward filter, search by complaint number
    fireEvent.change(screen.getByLabelText('Filter by ward'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Search complaint number or description'), {
      target: { value: 'SC-2026-1001' },
    });
    expect(screen.getByText('Work Orders in Scope (1)')).toBeInTheDocument();
    expect(screen.getByText('Arterial pothole')).toBeInTheDocument();
  });
});

describe('OfficerComplaintDetailPage', () => {
  beforeEach(() => {
    mockTransitionStatus.mockResolvedValue({ data: makeComplaint({ status: 'accepted' }), error: null });
    mockAddRemark.mockResolvedValue({ data: null, error: null });
    mockRequestReassignment.mockResolvedValue({ data: null, error: null });
    mockEscalate.mockResolvedValue({ data: makeComplaint({ status: 'escalated' }), error: null });
    mockGetDupOverview.mockResolvedValue({
      data: {
        complaint_id: 'cmp-1',
        duplicate_review_status: 'none',
        duplicate_confidence: null,
        supporting_reports_count: 3,
        primary_complaint: null,
        supporting_items: [],
        merge_history: [],
      },
      error: null,
    });
  });

  it('displays full details and executes officer actions (accept, remark, resolve, reassign, escalate)', async () => {
    mockGetWorkspace.mockResolvedValue({
      data: {
        complaint: makeComplaint({ status: 'in_progress' }),
        department: {
          id: 'dept-roads',
          department_name: 'Roads & Public Works',
          department_code: 'RPW',
          require_resolution_proof: true,
          is_active: true,
        },
        ward: {
          id: 'ward-1',
          ward_number: 'W-01',
          ward_name: 'Central',
          zone_id: 'zone-1',
          is_active: true,
        },
        zone: { id: 'zone-1', zone_name: 'North Zone', zone_code: 'NZ' },
        assignedOfficerLabel: 'Officer Karthik (Junior Engineer)',
        history: [
          {
            id: 'h1',
            complaint_id: 'cmp-1',
            old_status: 'submitted',
            new_status: 'in_progress',
            remarks: 'Crew dispatched to site.',
            created_at: '2026-12-01T09:00:00Z',
          },
        ],
        citizenPhotos: [
          {
            id: 'm1',
            complaint_id: 'cmp-1',
            file_path: 'cit-1/cmp-1/photo.jpg',
            media_type: 'image',
            media_purpose: 'citizen_evidence',
            uploaded_at: '2026-12-01T08:00:00Z',
            signedUrl: 'https://example.com/citizen-photo.jpg',
          },
        ],
        inspectionPhotos: [],
        resolutionPhotos: [
          {
            id: 'm2',
            complaint_id: 'cmp-1',
            file_path: 'user-officer-1/cmp-1/res.jpg',
            media_type: 'image',
            media_purpose: 'officer_resolution',
            uploaded_at: '2026-12-01T10:00:00Z',
            signedUrl: 'https://example.com/res-photo.jpg',
          },
        ],
      },
      error: null,
    });

    render(
      <MemoryRouter initialEntries={['/officer/queue/cmp-1']}>
        <AuthContext.Provider value={makeAuthValue()}>
          <Routes>
            <Route path="/officer/queue/:id" element={<OfficerComplaintDetailPage />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/SC-2026-1001 — Deep pothole near Pollachi bus stand/)).toBeInTheDocument();
    });

    // Full complaint context rendered
    expect(screen.getByText(/82\/100/)).toBeInTheDocument();
    expect(screen.getByText(/High vehicle crash & pedestrian injury risk/)).toBeInTheDocument();
    expect(screen.getByText(/Matched Roads & Potholes -> Ward W-01/)).toBeInTheDocument();
    expect(screen.getByAltText('Citizen evidence')).toHaveAttribute(
      'src',
      'https://example.com/citizen-photo.jpg',
    );
    expect(screen.getByText(/Crew dispatched to site./)).toBeInTheDocument();

    // 1. Add progress remark
    fireEvent.change(screen.getByLabelText(/Add Progress Remark/i), {
      target: { value: 'Asphalt crew arrived on site.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Log Progress Remark/i }));
    await waitFor(() => {
      expect(mockAddRemark).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'cmp-1' }),
        'user-officer-1',
        'Asphalt crew arrived on site.',
      );
    });

    // 2. Submit for Supervisor Verification (no direct Mark Complaint Resolved option)
    expect(
      screen.queryByRole('button', { name: /Mark Complaint Resolved/i }),
    ).not.toBeInTheDocument();
    const statusSelect = screen.getByLabelText('Change Status');
    expect(within(statusSelect).queryByRole('option', { name: /resolved/i })).toBeNull();
    expect(within(statusSelect).queryByRole('option', { name: /closed/i })).toBeNull();

    fireEvent.change(screen.getByLabelText(/Work Completion Description/i), {
      target: { value: 'Resurfaced 4 sq.m pothole and opened lane safely.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Submit for Supervisor Verification/i }));
    await waitFor(() => {
      expect(mockTransitionStatus).toHaveBeenCalledWith(
        expect.objectContaining({
          nextStatus: 'awaiting_verification',
          completionSummary: 'Resurfaced 4 sq.m pothole and opened lane safely.',
          resolutionPhotoCount: 1,
        }),
      );
    });

    // 3. Request Reassignment
    fireEvent.change(screen.getByLabelText('Reassignment reason'), {
      target: { value: 'Requires heavy road roller crew from Zone B.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Request Reassignment/i }));
    await waitFor(() => {
      expect(mockRequestReassignment).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'cmp-1' }),
        'user-officer-1',
        'Requires heavy road roller crew from Zone B.',
      );
    });

    // 4. Escalate Complaint
    fireEvent.change(screen.getByLabelText('Escalation reason'), {
      target: { value: 'Subsurface water main leak found under roadbed.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Escalate Complaint/i }));
    await waitFor(() => {
      expect(mockEscalate).toHaveBeenCalledWith(
        expect.objectContaining({
          officerUserId: 'user-officer-1',
          supervisorUserId: 'sup-user-1',
          reason: 'Subsurface water main leak found under roadbed.',
        }),
      );
    });
  });

  it('shows Accept Complaint action when ticket is assigned and triggers accepted transition', async () => {
    mockGetWorkspace.mockResolvedValue({
      data: {
        complaint: makeComplaint({ status: 'assigned' }),
        department: null,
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

    render(
      <MemoryRouter initialEntries={['/officer/queue/cmp-1']}>
        <AuthContext.Provider value={makeAuthValue()}>
          <Routes>
            <Route path="/officer/queue/:id" element={<OfficerComplaintDetailPage />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    const acceptBtn = await screen.findByRole('button', { name: /Accept Complaint/i });
    fireEvent.click(acceptBtn);

    await waitFor(() => {
      expect(mockTransitionStatus).toHaveBeenCalledWith(
        expect.objectContaining({
          nextStatus: 'accepted',
          officerUserId: 'user-officer-1',
        }),
      );
    });
  });

  it('requires mandatory hold reason on on_hold status transitions', () => {
    const missingHold = validateStatusTransition({
      currentStatus: 'in_progress',
      nextStatus: 'on_hold',
      remarks: 'wait',
    });
    expect(missingHold.valid).toBe(false);
    expect(missingHold.error).toMatch(/hold reason/i);

    const validHold = validateStatusTransition({
      currentStatus: 'in_progress',
      nextStatus: 'on_hold',
      remarks: 'Awaiting underground cable shutoff clearance.',
    });
    expect(validHold.valid).toBe(true);
  });

  it('blocks empty dashboard and shows mapping notice when officer profile lacks active officer record', () => {
    const unmappedAuth = makeAuthValue();
    unmappedAuth.profile = {
      ...officerProfile,
      officer: null,
    };

    render(
      <MemoryRouter>
        <AuthContext.Provider value={unmappedAuth}>
          <OfficerDashboardPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByText('Officer Account Mapping Required')).toBeInTheDocument();
    expect(mockListAssigned).not.toHaveBeenCalled();

    cleanup();

    const inactiveAuth = makeAuthValue();
    inactiveAuth.profile = {
      ...officerProfile,
      officer: {
        ...officerProfile.officer!,
        is_active: false,
      },
    };

    render(
      <MemoryRouter>
        <AuthContext.Provider value={inactiveAuth}>
          <OfficerQueuePage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByText('Officer Assignment Deactivated')).toBeInTheDocument();
    expect(mockListScoped).not.toHaveBeenCalled();
  });

  it('displays queue metadata (description, AI severity, address, submitted date) and filters by zone', async () => {
    const queueWithMetadata: Complaint[] = [
      makeComplaint({
        id: 'qz1',
        complaint_number: 'SC-2026-3001',
        title: 'Broken valve chamber',
        subcategory: 'Drinking water pipe leakage',
        description: 'Clear water leaking across East Avenue junction.',
        ai_severity: 'High',
        severity: 'High',
        status: 'assigned',
        ward_id: 'ward-1',
        zone_id: 'zone-1',
        address: '42 East Avenue, Ward 1',
      }),
    ];
    mockListScoped.mockResolvedValue({ data: queueWithMetadata, error: null });
    mockListWards.mockResolvedValue({
      data: [{ id: 'ward-1', ward_number: 'W-01', ward_name: 'Central', zone_id: 'zone-1', is_active: true }],
      error: null,
    });

    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuthValue()}>
          <OfficerQueuePage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(
      await screen.findByText(/Clear water leaking across East Avenue junction/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/42 East Avenue, Ward 1/i)).toBeInTheDocument();
    expect(screen.getByText(/AI Severity: High/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Filter by zone')).toBeInTheDocument();
  });

  it('displays all 5 active complaint categories in All Categories dropdown regardless of officer department scope', async () => {
    mockListCategories.mockResolvedValue({
      data: [
        { id: 'cat-1', category_name: 'Parks & Trees', subcategories: [], default_department_id: 'dept-parks', active: true },
        { id: 'cat-2', category_name: 'Roads & Traffic', subcategories: [], default_department_id: 'dept-pwd', active: true },
        { id: 'cat-3', category_name: 'Sanitation & Waste', subcategories: [], default_department_id: 'dept-san', active: true },
        { id: 'cat-4', category_name: 'Street Lighting', subcategories: [], default_department_id: 'dept-elec', active: true },
        { id: 'cat-5', category_name: 'Water Supply', subcategories: [], default_department_id: 'dept-water', active: true },
      ],
      error: null,
    });
    mockListScoped.mockResolvedValue({
      data: [
        makeComplaint({
          id: 'pwd-1',
          complaint_number: 'SC-2026-4001',
          category: 'Roads & Traffic',
          title: 'Damaged culvert near W-01',
          ward_id: 'ward-1',
          zone_id: 'zone-1',
        }),
      ],
      error: null,
    });
    mockListWards.mockResolvedValue({
      data: [{ id: 'ward-1', ward_number: 'W-01', ward_name: 'Central', zone_id: 'zone-1', is_active: true }],
      error: null,
    });

    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuthValue()}>
          <OfficerQueuePage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    const categorySelect = (await screen.findByLabelText('Filter by category')) as HTMLSelectElement;
    await waitFor(() => {
      const optionLabels = Array.from(categorySelect.options).map((opt) => opt.textContent);
      expect(optionLabels).toEqual([
        'All Categories',
        'Parks & Trees',
        'Roads & Traffic',
        'Sanitation & Waste',
        'Street Lighting',
        'Water Supply',
      ]);
    });

    // Filtering by another category never exposes out-of-scope complaints
    fireEvent.change(categorySelect, { target: { value: 'Water Supply' } });
    expect(screen.getByText('Work Orders in Scope (0)')).toBeInTheDocument();
  });
});
