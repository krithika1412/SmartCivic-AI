import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, User } from '@supabase/supabase-js';
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext';
import { computeCivicKpis } from '@/lib/civicAnalytics';
import { ComplaintDetailPage } from '@/pages/citizen/ComplaintDetailPage';
import { SupervisorEscalationsPage } from '@/pages/supervisor/SupervisorEscalationsPage';
import type { Complaint, ComplaintFeedback, UserProfile } from '@/types';

vi.mock('@/components/maps/CivicLocationMap', () => ({
  CivicLocationMap: () => <div data-testid="mock-map" />,
}));

const mockGetComplaintDetail = vi.fn();
const mockVerifyResolution = vi.fn();
const mockListScoped = vi.fn();
vi.mock('@/services/complaintService', () => ({
  complaintService: {
    getComplaintDetail: (...args: unknown[]) => mockGetComplaintDetail(...args),
    verifyResolution: (...args: unknown[]) => mockVerifyResolution(...args),
    addComplaintReport: vi.fn(),
    listScopedComplaints: (...args: unknown[]) => mockListScoped(...args),
  },
}));

const mockListDisputedResolutions = vi.fn();
const mockReviewDisputedResolution = vi.fn();
vi.mock('@/services/governanceService', () => ({
  governanceService: {
    listEscalationsInScope: vi.fn().mockResolvedValue({ data: [], error: null }),
    listScopedOfficers: vi.fn().mockResolvedValue({ data: [], error: null }),
    listReassignmentRequests: vi.fn().mockResolvedValue({ data: [], error: null }),
    listDisputedResolutions: (...args: unknown[]) => mockListDisputedResolutions(...args),
    reviewDisputedResolution: (...args: unknown[]) => mockReviewDisputedResolution(...args),
  },
}));

vi.mock('@/services/notificationService', () => ({
  notificationService: {
    subscribeToUserNotifications: vi.fn(() => () => undefined),
  },
}));

const citizenProfile: UserProfile = {
  id: 'cit-1',
  full_name: 'Citizen One',
  email: 'cit1@example.com',
  role: 'citizen',
  created_at: '2026-11-01T10:00:00Z',
};

const supervisorProfile: UserProfile = {
  id: 'sup-1',
  full_name: 'Zone Supervisor',
  email: 'sup@civic.gov',
  role: 'supervisor',
  created_at: '2026-11-01T10:00:00Z',
};

function makeAuth(profile: UserProfile): AuthContextValue {
  return {
    session: { access_token: 'tok-user', user: { id: profile.id } as User } as Session,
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

const resolvedComplaint: Complaint = {
  id: 'cmp-1',
  complaint_number: 'SC-2026-6101',
  citizen_id: 'cit-1',
  title: 'Leaking municipal valve',
  description: 'Water wasting continuously near corner.',
  category: 'Water supply',
  severity: 'High',
  status: 'resolved',
  resolution_cycle: 1,
  reopen_count: 0,
  work_completion_summary: 'Replaced worn gasket and sealed valve collar.',
  risk_score: 75,
  created_at: '2026-12-01T08:00:00Z',
  updated_at: '2026-12-01T12:00:00Z',
  resolved_at: '2026-12-01T12:00:00Z',
};

beforeEach(() => {
  mockVerifyResolution.mockResolvedValue({
    data: {
      complaint_id: 'cmp-1',
      verification_outcome: 'not_resolved',
      resolution_cycle: 1,
      reopened_complaint: true,
      new_complaint_status: 'reopened',
      supervisor_review_status: 'pending_review',
      message: 'Complaint reopened and assigned department/supervisor notified.',
    },
    error: null,
  });
  mockListScoped.mockResolvedValue({ data: [resolvedComplaint], error: null });
  mockReviewDisputedResolution.mockResolvedValue({ data: null, error: null });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Citizen Resolution Verification & Feedback UI', () => {
  it('shows resolution remarks, resolution images, 3 verification outcomes, and reopens on not_resolved with photo upload', async () => {
    mockGetComplaintDetail.mockResolvedValue({
      data: {
        complaint: resolvedComplaint,
        department: { id: 'd1', department_name: 'Water Dept', department_code: 'WSD', is_active: true },
        ward: null,
        zone: null,
        history: [],
        media: [
          {
            id: 'res-img-1',
            complaint_id: 'cmp-1',
            file_path: 'off/cmp-1/after.jpg',
            media_type: 'image',
            media_purpose: 'officer_resolution',
            uploaded_at: '2026-12-01T12:00:00Z',
            signedUrl: 'https://example.com/after.jpg',
          },
        ],
        reports: [],
        feedback: [],
      },
      error: null,
    });

    render(
      <MemoryRouter initialEntries={['/citizen/complaints/cmp-1']}>
        <AuthContext.Provider value={makeAuth(citizenProfile)}>
          <Routes>
            <Route path="/citizen/complaints/:id" element={<ComplaintDetailPage />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(
      await screen.findByText('Replaced worn gasket and sealed valve collar.'),
    ).toBeInTheDocument();
    expect(screen.getByAltText('Officer resolution proof')).toHaveAttribute(
      'src',
      'https://example.com/after.jpg',
    );
    expect(screen.getByLabelText('Resolution accepted')).toBeInTheDocument();
    expect(screen.getByLabelText('Issue partially resolved')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Issue not resolved'));
    const photoFile = new File(['img-bytes'], 'still-leaking.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByLabelText('Upload dispute supporting photos'), {
      target: { files: [photoFile] },
    });
    fireEvent.change(screen.getByLabelText(/Satisfaction Rating/i), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText(/Comments/i), {
      target: { value: 'Water started leaking again 2 hours after repair.' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Submit & Reopen Complaint/i }));

    await waitFor(() => {
      expect(mockVerifyResolution).toHaveBeenCalledWith(
        expect.objectContaining({
          complaintId: 'cmp-1',
          citizenId: 'cit-1',
          verificationOutcome: 'not_resolved',
          rating: 1,
          feedbackText: 'Water started leaking again 2 hours after repair.',
          supportPhotos: [photoFile],
        }),
      );
    });
  });

  it('enforces one feedback per resolution cycle once submitted', async () => {
    mockGetComplaintDetail.mockResolvedValue({
      data: {
        complaint: { ...resolvedComplaint, status: 'closed' },
        department: null,
        ward: null,
        zone: null,
        history: [],
        media: [],
        reports: [],
        feedback: [
          {
            id: 'fb-1',
            complaint_id: 'cmp-1',
            citizen_id: 'cit-1',
            rating: 5,
            verification_outcome: 'accepted',
            resolution_cycle: 1,
            feedback_text: 'Cleanly repaired.',
            created_at: '2026-12-01T13:00:00Z',
          },
        ],
      },
      error: null,
    });

    render(
      <MemoryRouter initialEntries={['/citizen/complaints/cmp-1']}>
        <AuthContext.Provider value={makeAuth(citizenProfile)}>
          <Routes>
            <Route path="/citizen/complaints/:id" element={<ComplaintDetailPage />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Resolution accepted')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Submit Verification/i })).not.toBeInTheDocument();
  });
});

describe('Supervisor Disputed Resolution Review & Verification KPIs', () => {
  it('allows Supervisor to adjudicate citizen disputes in SupervisorEscalationsPage', async () => {
    mockListDisputedResolutions.mockResolvedValue({
      data: [
        {
          id: 'fb-disp-1',
          complaint_id: 'cmp-1',
          citizen_id: 'cit-1',
          rating: 1,
          verification_outcome: 'not_resolved',
          supervisor_review_status: 'pending_review',
          feedback_text: 'Still leaking.',
          created_at: '2026-12-01T14:00:00Z',
          complaint: { ...resolvedComplaint, status: 'reopened' },
        },
      ],
      error: null,
    });

    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth(supervisorProfile)}>
          <SupervisorEscalationsPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Citizen Comment: Still leaking./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Confirm Reopen/i }));

    await waitFor(() => {
      expect(mockReviewDisputedResolution).toHaveBeenCalledWith(
        expect.objectContaining({
          feedbackId: 'fb-disp-1',
          decision: 'confirmed_reopen',
          actorUserId: 'sup-1',
        }),
      );
    });
  });

  it('computes satisfactionPercentage, reopenedPercentage, and notResolvedCount accurately', () => {
    const feedbacks: ComplaintFeedback[] = [
      {
        id: 'f1',
        complaint_id: 'cmp-1',
        citizen_id: 'cit-1',
        rating: 5,
        verification_outcome: 'accepted',
        created_at: '2026-12-01T12:00:00Z',
      },
      {
        id: 'f2',
        complaint_id: 'cmp-2',
        citizen_id: 'cit-2',
        rating: 1,
        verification_outcome: 'not_resolved',
        created_at: '2026-12-01T12:00:00Z',
      },
    ];
    const list: Complaint[] = [
      resolvedComplaint,
      {
        ...resolvedComplaint,
        id: 'cmp-2',
        status: 'reopened',
        reopen_count: 1,
        citizen_verification_status: 'not_resolved',
      },
    ];

    const summary = computeCivicKpis(list, feedbacks, new Date('2026-12-01T18:00:00Z').getTime());
    expect(summary.satisfactionScore).toBe(3);
    expect(summary.satisfactionPercentage).toBe(50);
    expect(summary.reopenedPercentage).toBe(50);
    expect(summary.notResolvedCount).toBe(1);
  });
});
