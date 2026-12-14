import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, User } from '@supabase/supabase-js';
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext';
import { RoleGuard } from '@/components/guards/RoleGuard';
import { ComplaintDetailPage } from '@/pages/citizen/ComplaintDetailPage';
import { OfficerComplaintDetailPage } from '@/pages/officer/OfficerComplaintDetailPage';
import { SupervisorVerificationQueuePage } from '@/pages/supervisor/SupervisorVerificationQueuePage';
import { notificationService } from '@/services/notificationService';
import type { Complaint, NotificationItem, UserProfile } from '@/types';

vi.mock('@/components/maps/CivicLocationMap', () => ({
  CivicLocationMap: () => <div data-testid="mock-map" />,
}));

const mockListScoped = vi.fn();
const mockGetComplaintDetail = vi.fn();
vi.mock('@/services/complaintService', () => ({
  complaintService: {
    listScopedComplaints: (...args: unknown[]) => mockListScoped(...args),
    getComplaintDetail: (...args: unknown[]) => mockGetComplaintDetail(...args),
    verifyResolution: vi.fn(),
    addComplaintReport: vi.fn(),
  },
}));

const mockListWards = vi.fn();
vi.mock('@/services/wardService', () => ({
  wardService: {
    listWards: (...args: unknown[]) => mockListWards(...args),
  },
}));

const mockListScopedOfficers = vi.fn();
const mockVerifyResolutionBySupervisor = vi.fn();
vi.mock('@/services/governanceService', () => ({
  governanceService: {
    listScopedOfficers: (...args: unknown[]) => mockListScopedOfficers(...args),
    verifyResolutionBySupervisor: (...args: unknown[]) => mockVerifyResolutionBySupervisor(...args),
  },
}));

const mockGetWorkspace = vi.fn();
const mockTransitionStatus = vi.fn();
vi.mock('@/services/officerService', () => ({
  officerService: {
    getComplaintWorkspace: (...args: unknown[]) => mockGetWorkspace(...args),
    transitionStatus: (...args: unknown[]) => mockTransitionStatus(...args),
    addProgressRemark: vi.fn(),
    uploadOfficerPhoto: vi.fn(),
    requestReassignment: vi.fn(),
    escalateComplaint: vi.fn(),
  },
}));

vi.mock('@/services/duplicateService', () => ({
  duplicateService: {
    getOfficerDuplicateOverview: vi.fn().mockResolvedValue({ data: null, error: null }),
    submitMergeDecision: vi.fn(),
  },
}));

vi.mock('@/services/riskService', () => ({
  riskService: {
    overrideSeverity: vi.fn(),
  },
}));

function makeAuth(profile: UserProfile): AuthContextValue {
  return {
    session: { access_token: 'tok-role', user: { id: profile.id } as User } as Session,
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

const supervisorUser: UserProfile = {
  id: 'sup-central-1',
  full_name: 'Central Supervisor',
  email: 'sup.central@smartcivic.gov',
  role: 'supervisor',
  officer: {
    id: 'off-sup-1',
    user_id: 'sup-central-1',
    department_id: null,
    ward_id: null,
    zone_id: 'zone-central',
    designation: 'Central Zone Supervisor',
    availability_status: 'available',
    is_active: true,
  },
};

const officerUser: UserProfile = {
  id: 'u-off-1',
  full_name: 'Officer Karthik',
  email: 'karthik@smartcivic.gov',
  role: 'officer',
  officer: {
    id: 'off-1',
    user_id: 'u-off-1',
    department_id: 'dept-water',
    ward_id: 'ward-1',
    zone_id: 'zone-central',
    designation: 'Water Inspector',
    availability_status: 'available',
    is_active: true,
  },
};

const citizenUser: UserProfile = {
  id: 'cit-1',
  full_name: 'Citizen One',
  email: 'cit1@example.com',
  role: 'citizen',
  officer: null,
};

const awaitingComplaint: Complaint = {
  id: 'cmp-await-1',
  complaint_number: 'SC-2026-7101',
  citizen_id: 'cit-1',
  title: 'Broken main valve near Ward 1',
  description: 'Water leaking near school gate.',
  category: 'Water Supply',
  subcategory: 'Drinking water pipe leakage',
  severity: 'High',
  status: 'awaiting_verification',
  supervisor_verification_status: 'pending',
  work_completion_summary: 'Replaced worn collar gasket and tightened flange.',
  ward_id: 'ward-1',
  zone_id: 'zone-central',
  assigned_department_id: 'dept-water',
  assigned_officer_id: 'off-1',
  routing_status: 'assigned',
  risk_score: 78,
  created_at: '2026-12-10T08:00:00Z',
  updated_at: '2026-12-11T10:00:00Z',
};

beforeEach(() => {
  mockListWards.mockResolvedValue({
    data: [
      {
        id: 'ward-1',
        ward_number: 'W-01',
        ward_name: 'Civic Center Ward',
        zone_id: 'zone-central',
        is_active: true,
      },
    ],
    error: null,
  });
  mockListScopedOfficers.mockResolvedValue({
    data: [
      {
        id: 'off-1',
        user_id: 'u-off-1',
        department_id: 'dept-water',
        ward_id: 'ward-1',
        zone_id: 'zone-central',
        designation: 'Water Inspector',
        availability_status: 'available',
        is_active: true,
        full_name: 'Officer Karthik',
        email: 'karthik@smartcivic.gov',
        role: 'officer',
        department_code: 'DEPT-WATER',
        ward_number: 'W-01',
      },
      {
        id: 'off-2',
        user_id: 'u-off-2',
        department_id: 'dept-water',
        ward_id: 'ward-1',
        zone_id: 'zone-central',
        designation: 'Backup Water Inspector',
        availability_status: 'available',
        is_active: true,
        full_name: 'Officer Divya',
        email: 'divya@smartcivic.gov',
        role: 'officer',
        department_code: 'DEPT-WATER',
        ward_number: 'W-01',
      },
    ],
    error: null,
  });
  mockListScoped.mockResolvedValue({ data: [awaitingComplaint], error: null });
  mockVerifyResolutionBySupervisor.mockResolvedValue({
    data: { ...awaitingComplaint, status: 'resolved', supervisor_verification_status: 'approved' },
    error: null,
  });
  mockTransitionStatus.mockResolvedValue({
    data: { ...awaitingComplaint, status: 'awaiting_verification' },
    error: null,
  });
  vi.spyOn(notificationService, 'subscribeToUserNotifications').mockReturnValue(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Phase 2 & 3 — Supervisor Verification & Routing Audit Workflow', () => {
  it('allows Supervisor to inspect evidence photos, approve resolution, and reject with mandatory remarks + reassignment', async () => {
    mockGetWorkspace.mockResolvedValue({
      data: {
        complaint: awaitingComplaint,
        department: {
          id: 'dept-water',
          department_name: 'Water Supply',
          department_code: 'DEPT-WATER',
          is_active: true,
        },
        ward: {
          id: 'ward-1',
          ward_number: 'W-01',
          ward_name: 'Civic Center Ward',
          zone_id: 'zone-central',
          is_active: true,
        },
        zone: { id: 'zone-central', zone_name: 'Central Civic Zone', zone_code: 'ZN-CENTRAL' },
        assignedOfficerLabel: 'Officer Karthik',
        history: [],
        routingAudit: [],
        citizenPhotos: [
          {
            id: 'cp1',
            complaint_id: 'cmp-await-1',
            file_path: 'cit/before.jpg',
            media_type: 'image',
            media_purpose: 'citizen_evidence',
            uploaded_at: '2026-12-10T08:00:00Z',
            signedUrl: 'https://example.com/before.jpg',
          },
        ],
        inspectionPhotos: [],
        resolutionPhotos: [
          {
            id: 'rp1',
            complaint_id: 'cmp-await-1',
            file_path: 'off/after.jpg',
            media_type: 'image',
            media_purpose: 'officer_resolution',
            uploaded_at: '2026-12-11T10:00:00Z',
            signedUrl: 'https://example.com/after.jpg',
          },
        ],
      },
      error: null,
    });

    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth(supervisorUser)}>
          <SupervisorVerificationQueuePage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Broken main valve near Ward 1')).toBeInTheDocument();
    expect(screen.getByText('Pending Verification (1)')).toBeInTheDocument();

    // Load original & resolution photos inline
    fireEvent.click(screen.getByRole('button', { name: /View Evidence & Proof/i }));
    expect(await screen.findByAltText('Original complaint evidence')).toHaveAttribute(
      'src',
      'https://example.com/before.jpg',
    );
    expect(screen.getByAltText('Officer resolution proof')).toHaveAttribute(
      'src',
      'https://example.com/after.jpg',
    );

    // Reject without remarks must be blocked before calling service
    fireEvent.click(screen.getByRole('button', { name: /Reject & Reopen/i }));
    expect(mockVerifyResolutionBySupervisor).not.toHaveBeenCalled();

    // Reject with mandatory remarks + reassign to backup officer
    fireEvent.change(screen.getByLabelText('Verification remarks for cmp-await-1'), {
      target: { value: 'Water still seeping from main flange collar.' },
    });
    fireEvent.change(screen.getByLabelText('Reassign officer on reject for cmp-await-1'), {
      target: { value: 'off-2' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Reject & Reopen/i }));

    await waitFor(() => {
      expect(mockVerifyResolutionBySupervisor).toHaveBeenCalledWith(
        expect.objectContaining({
          decision: 'rejected',
          remarks: 'Water still seeping from main flange collar.',
          actorUserId: 'sup-central-1',
          reassignOfficer: expect.objectContaining({ id: 'off-2' }),
        }),
      );
    });

    // Approve resolution
    fireEvent.change(screen.getByLabelText('Verification remarks for cmp-await-1'), {
      target: { value: 'Verified leak repair after pressure check.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Approve Resolution/i }));

    await waitFor(() => {
      expect(mockVerifyResolutionBySupervisor).toHaveBeenCalledWith(
        expect.objectContaining({
          decision: 'approved',
          remarks: 'Verified leak repair after pressure check.',
          actorUserId: 'sup-central-1',
        }),
      );
    });
  });

  it('shows Automated Routing Audit and submits Officer work to Pending Supervisor Verification', async () => {
    const inProgressTicket: Complaint = {
      ...awaitingComplaint,
      id: 'cmp-prog-1',
      status: 'in_progress',
      supervisor_verification_status: 'not_requested',
      work_completion_summary: null,
    };

    mockGetWorkspace.mockResolvedValue({
      data: {
        complaint: inProgressTicket,
        department: {
          id: 'dept-water',
          department_name: 'Water Supply',
          department_code: 'DEPT-WATER',
          require_resolution_proof: true,
          is_active: true,
        },
        ward: {
          id: 'ward-1',
          ward_number: 'W-01',
          ward_name: 'Civic Center Ward',
          zone_id: 'zone-central',
          is_active: true,
        },
        zone: { id: 'zone-central', zone_name: 'Central Civic Zone', zone_code: 'ZN-CENTRAL' },
        assignedOfficerLabel: 'Officer Karthik (Water Inspector)',
        history: [],
        routingAudit: [
          {
            id: 'ra-1',
            complaint_id: 'cmp-prog-1',
            category: 'Water Supply',
            subcategory: 'Drinking water pipe leakage',
            ward_id: 'ward-1',
            zone_id: 'zone-central',
            department_id: 'dept-water',
            officer_id: 'off-1',
            fallback_officer_id: null,
            routing_status: 'assigned',
            routing_priority: 1,
            used_fallback: false,
            escalated: true,
            explanation: 'Matched W-01 and lowest workload officer.',
            created_at: '2026-12-10T08:05:00Z',
          },
        ],
        citizenPhotos: [],
        inspectionPhotos: [],
        resolutionPhotos: [
          {
            id: 'rp1',
            complaint_id: 'cmp-prog-1',
            file_path: 'off/res.jpg',
            media_type: 'image',
            media_purpose: 'officer_resolution',
            uploaded_at: '2026-12-11T09:00:00Z',
            signedUrl: 'https://example.com/res.jpg',
          },
        ],
      },
      error: null,
    });

    render(
      <MemoryRouter initialEntries={['/officer/queue/cmp-prog-1']}>
        <AuthContext.Provider value={makeAuth(officerUser)}>
          <Routes>
            <Route path="/officer/queue/:id" element={<OfficerComplaintDetailPage />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    const auditCard = await screen.findByTestId('routing-audit-card');
    expect(auditCard).toHaveTextContent('Detected Ward');
    expect(auditCard).toHaveTextContent('W-01 — Civic Center Ward');
    expect(auditCard).toHaveTextContent('Central Civic Zone (ZN-CENTRAL)');
    expect(auditCard).toHaveTextContent('Priority 1');

    fireEvent.change(screen.getByLabelText(/Work Completion Description/i), {
      target: { value: 'Replaced pipe clamp and verified dry curb.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Submit for Supervisor Verification/i }));

    await waitFor(() => {
      expect(mockTransitionStatus).toHaveBeenCalledWith(
        expect.objectContaining({
          nextStatus: 'awaiting_verification',
          completionSummary: 'Replaced pipe clamp and verified dry curb.',
          resolutionPhotoCount: 1,
        }),
      );
    });
  });

  it('locks Citizen final verification while complaint is awaiting supervisor verification and denies non-supervisor route access', async () => {
    mockGetComplaintDetail.mockResolvedValue({
      data: {
        complaint: awaitingComplaint,
        department: {
          id: 'dept-water',
          department_name: 'Water Supply',
          department_code: 'DEPT-WATER',
          is_active: true,
        },
        ward: null,
        zone: null,
        history: [],
        media: [],
        reports: [],
        feedback: [],
      },
      error: null,
    });

    render(
      <MemoryRouter initialEntries={['/citizen/complaints/cmp-await-1']}>
        <AuthContext.Provider value={makeAuth(citizenUser)}>
          <Routes>
            <Route path="/citizen/complaints/:id" element={<ComplaintDetailPage />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole('heading', { name: 'Pending Supervisor Verification' }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('citizen-supervisor-verification')).toHaveTextContent(
      'Pending Supervisor Verification',
    );
    expect(screen.queryByRole('button', { name: /Submit Verification & Rating/i })).not.toBeInTheDocument();

    cleanup();

    render(
      <MemoryRouter initialEntries={['/supervisor/verifications']}>
        <AuthContext.Provider value={makeAuth(officerUser)}>
          <Routes>
            <Route path="/unauthorized" element={<div>Access Denied Role</div>} />
            <Route element={<RoleGuard allowedRoles={['supervisor']} />}>
              <Route path="/supervisor/verifications" element={<div>Supervisor Only Queue</div>} />
            </Route>
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByText('Access Denied Role')).toBeInTheDocument();
    expect(screen.queryByText('Supervisor Only Queue')).not.toBeInTheDocument();

    cleanup();

    const inactiveSupervisor: UserProfile = {
      ...supervisorUser,
      officer: null,
    };
    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth(inactiveSupervisor)}>
          <SupervisorVerificationQueuePage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(
      await screen.findByText(/Supervisor Activation \/ Zone Scope Required/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Approve Resolution/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Reject & Reopen/i })).toBeDisabled();
  });

  it('displays Verified & Completed and Reopened – Verification Rejected status, remarks, proof, and refreshes immediately via Realtime notification', async () => {
    const notifRef: { listener: ((n: NotificationItem) => void) | null } = { listener: null };
    const subSpy = vi
      .spyOn(notificationService, 'subscribeToUserNotifications')
      .mockImplementation((_uid, cb) => {
        notifRef.listener = cb;
        return () => undefined;
      });

    mockGetComplaintDetail
      .mockResolvedValueOnce({
        data: {
          complaint: awaitingComplaint,
          department: null,
          ward: null,
          zone: null,
          history: [],
          media: [
            {
              id: 'rp-live-1',
              complaint_id: 'cmp-await-1',
              file_path: 'off/proof.jpg',
              media_type: 'image',
              media_purpose: 'officer_resolution',
              uploaded_at: '2026-12-11T10:00:00Z',
              signedUrl: 'https://example.com/proof.jpg',
            },
          ],
          reports: [],
          feedback: [],
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          complaint: {
            ...awaitingComplaint,
            status: 'closed',
            supervisor_verification_status: 'approved',
            supervisor_verified_by: 'sup-central-1',
            supervisor_verified_at: '2026-12-11T14:30:00Z',
            supervisor_verification_remarks: 'Pressure test passed; valve chamber sealed neatly.',
            resolved_at: '2026-12-11T14:30:00Z',
          },
          department: null,
          ward: null,
          zone: null,
          history: [],
          media: [
            {
              id: 'rp-live-1',
              complaint_id: 'cmp-await-1',
              file_path: 'off/proof.jpg',
              media_type: 'image',
              media_purpose: 'officer_resolution',
              uploaded_at: '2026-12-11T10:00:00Z',
              signedUrl: 'https://example.com/proof.jpg',
            },
          ],
          reports: [],
          feedback: [],
        },
        error: null,
      });

    render(
      <MemoryRouter initialEntries={['/citizen/complaints/cmp-await-1']}>
        <AuthContext.Provider value={makeAuth(citizenUser)}>
          <Routes>
            <Route path="/citizen/complaints/:id" element={<ComplaintDetailPage />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole('heading', { name: 'Pending Supervisor Verification' }),
    ).toBeInTheDocument();

    // Simulate supervisor approval notification arriving -> detail page updates immediately
    notifRef.listener?.({
      id: 'notif-sup-ok',
      user_id: 'cit-1',
      complaint_id: 'cmp-await-1',
      title: 'Complaint Verified & Completed: SC-2026-8810',
      message: 'Verified and completed.',
      notification_type: 'resolution',
      target_role: 'citizen',
      is_read: false,
      created_at: '2026-12-11T14:30:00Z',
    });

    const verifiedCard = await screen.findByTestId('citizen-supervisor-verification');
    await waitFor(() => {
      expect(verifiedCard).toHaveTextContent('Verified & Completed');
    });
    expect(screen.getAllByText('Verified & Completed').length).toBeGreaterThanOrEqual(2);
    expect(verifiedCard).toHaveTextContent(
      'Pressure test passed; valve chamber sealed neatly.',
    );
    expect(verifiedCard).toHaveTextContent(/Verified at/i);
    expect(screen.getByAltText('Officer resolution proof')).toHaveAttribute(
      'src',
      'https://example.com/proof.jpg',
    );
    expect(
      screen.getByRole('button', { name: /Submit Verification & Rating/i }),
    ).toBeInTheDocument();

    cleanup();
    subSpy.mockRestore();

    mockGetComplaintDetail.mockResolvedValueOnce({
      data: {
        complaint: {
          ...awaitingComplaint,
          status: 'reopened',
          supervisor_verification_status: 'rejected',
          supervisor_verified_by: 'sup-central-1',
          supervisor_verified_at: '2026-12-11T15:00:00Z',
          supervisor_verification_remarks: 'Minor leak persists around flange bolt.',
        },
        department: null,
        ward: null,
        zone: null,
        history: [],
        media: [],
        reports: [],
        feedback: [],
      },
      error: null,
    });

    render(
      <MemoryRouter initialEntries={['/citizen/complaints/cmp-await-1']}>
        <AuthContext.Provider value={makeAuth(citizenUser)}>
          <Routes>
            <Route path="/citizen/complaints/:id" element={<ComplaintDetailPage />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    const rejectedCard = await screen.findByTestId('citizen-supervisor-verification');
    expect(rejectedCard).toHaveTextContent('Reopened – Verification Rejected');
    expect(rejectedCard).toHaveTextContent('Minor leak persists around flange bolt.');
    expect(rejectedCard).toHaveTextContent(/Reviewed at/i);
    expect(rejectedCard).toHaveTextContent(/not marked completed/i);
    expect(screen.queryByRole('button', { name: /Submit Verification & Rating/i })).not.toBeInTheDocument();
  });
});
