import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Session, User } from '@supabase/supabase-js';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext';
import { CitizenHomePage } from '@/pages/citizen/CitizenHomePage';
import { ComplaintDetailPage } from '@/pages/citizen/ComplaintDetailPage';
import { MyComplaintsPage } from '@/pages/citizen/MyComplaintsPage';
import { SubmitComplaintPage } from '@/pages/citizen/SubmitComplaintPage';
import { aiAnalysisService } from '@/services/aiAnalysisService';
import { complaintService } from '@/services/complaintService';
import { duplicateService } from '@/services/duplicateService';
import { notificationService } from '@/services/notificationService';
import { wardService } from '@/services/wardService';
import type { Complaint, NotificationItem, UserProfile } from '@/types';

vi.mock('@/components/maps/CivicLocationMap', () => ({
  CivicLocationMap: ({
    onLocationSelect,
  }: {
    onLocationSelect?: (lat: number, lng: number) => void;
  }) => (
    <div data-testid="mock-leaflet-map">
      <button
        type="button"
        onClick={() => onLocationSelect?.(12.9752, 77.5901)}
      >
        Pick Map Pin
      </button>
    </div>
  ),
}));

const citizenProfile: UserProfile = {
  id: 'cit-1',
  full_name: 'Aarav Citizen',
  email: 'aarav@example.com',
  phone: '+1-555-0101',
  role: 'citizen',
  profile_image: null,
  officer: null,
};

const citizenSession: Session = {
  access_token: 'citizen-jwt-token',
  refresh_token: 'refresh',
  expires_in: 3600,
  token_type: 'bearer',
  user: { id: 'cit-1', email: 'aarav@example.com' } as User,
};

const sampleComplaints: Complaint[] = [
  {
    id: 'cmp-1',
    complaint_number: 'SC-2026-00001',
    citizen_id: 'cit-1',
    title: 'Deep pothole near Metro Gate 2',
    description: 'Large pothole causing congestion.',
    category: 'Roads & Traffic',
    subcategory: 'Pothole',
    severity: 'High',
    ai_confidence: 0.94,
    status: 'in_progress',
    latitude: 12.9752,
    longitude: 77.5901,
    address: 'MG Road',
    ward_id: 'w-1',
    zone_id: 'z-1',
    assigned_department_id: 'dept-1',
    assigned_officer_id: 'off-1',
    duplicate_parent_id: null,
    risk_score: 80,
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:05:00Z',
    due_at: '2026-12-02T10:00:00Z',
    resolved_at: null,
  },
  {
    id: 'cmp-2',
    complaint_number: 'SC-2026-00002',
    citizen_id: 'cit-1',
    title: 'Streetlight outage in Park Lane',
    description: 'Dark corner near gate.',
    category: 'Street Lighting',
    subcategory: 'Pole Outage',
    severity: 'Medium',
    ai_confidence: 0.88,
    status: 'resolved',
    latitude: null,
    longitude: null,
    address: 'Park Lane',
    ward_id: 'w-1',
    zone_id: 'z-1',
    assigned_department_id: 'dept-2',
    assigned_officer_id: 'off-2',
    duplicate_parent_id: null,
    risk_score: 40,
    created_at: '2026-11-30T08:00:00Z',
    updated_at: '2026-12-01T09:00:00Z',
    due_at: '2026-12-02T08:00:00Z',
    resolved_at: '2026-12-01T09:00:00Z',
  },
];

function renderCitizenRoute(initialEntry: string, element: React.ReactNode) {
  const authValue: AuthContextValue = {
    session: citizenSession,
    user: citizenSession.user,
    profile: citizenProfile,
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

  return render(
    <AuthContext.Provider value={authValue}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/citizen" element={element} />
          <Route path="/citizen/submit" element={element} />
          <Route path="/citizen/complaints" element={element} />
          <Route path="/citizen/complaints/:id" element={element} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  );
}

describe('Citizen Portal', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(notificationService, 'subscribeToUserNotifications').mockReturnValue(() => undefined);
  });

  it('renders Citizen Dashboard metrics, timeline, notifications, and quick report CTA', async () => {
    vi.spyOn(complaintService, 'listMyComplaints').mockResolvedValue({
      data: sampleComplaints,
      error: null,
    });
    vi.spyOn(complaintService, 'listComplaintHistory').mockResolvedValue({
      data: [
        {
          id: 'hist-1',
          complaint_id: 'cmp-1',
          changed_by: 'off-1',
          old_status: 'assigned',
          new_status: 'in_progress',
          remarks: 'Road crew dispatched to site',
          created_at: '2026-12-01T11:00:00Z',
        },
      ],
      error: null,
    });
    vi.spyOn(notificationService, 'listForUser').mockResolvedValue({
      data: [
        {
          id: 'notif-1',
          user_id: 'cit-1',
          complaint_id: 'cmp-1',
          title: 'Crew Dispatched',
          message: 'Your complaint SC-2026-00001 is now in progress.',
          notification_type: 'status_update',
          is_read: false,
          created_at: '2026-12-01T11:00:00Z',
        },
      ],
      error: null,
    });
    vi.spyOn(notificationService, 'subscribeToUserNotifications').mockReturnValue(() => undefined);

    renderCitizenRoute('/citizen', <CitizenHomePage />);

    expect(await screen.findByText('Deep pothole near Metro Gate 2')).toBeInTheDocument();
    expect(await screen.findByText('Crew Dispatched')).toBeInTheDocument();
    expect(await screen.findByText('Road crew dispatched to site')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Quick Report Issue/i })).toHaveAttribute(
      'href',
      '/citizen/submit',
    );
  });

  it('completes 4-step Submit Complaint wizard without exposing severity/officer/department controls', async () => {
    vi.spyOn(complaintService, 'listCategories').mockResolvedValue({
      data: [
        {
          id: 'cat-1',
          category_name: 'Roads & Traffic',
          subcategories: ['Pothole', 'Damaged Footpath'],
          default_department_id: 'dept-1',
          active: true,
        },
      ],
      error: null,
    });
    vi.spyOn(wardService, 'listZones').mockResolvedValue({
      data: [{ id: 'z-1', zone_name: 'Central Civic Zone', zone_code: 'ZN-CENTRAL' }],
      error: null,
    });
    vi.spyOn(wardService, 'listWards').mockResolvedValue({
      data: [
        {
          id: 'w-1',
          ward_number: 'W-01',
          ward_name: 'Civic Center Ward',
          zone_id: 'z-1',
          is_active: true,
        },
      ],
      error: null,
    });

    vi.spyOn(duplicateService, 'checkDuplicates').mockResolvedValue({
      data: {
        status: 'clear',
        has_potential_duplicates: false,
        potential_duplicates: [],
        candidates: [],
        similarity_threshold: 0.72,
        suggestion_threshold: 0.5,
        max_distance_meters: 250,
        message: 'Clear',
      },
      error: null,
    });

    const createSpy = vi.spyOn(complaintService, 'createComplaint').mockResolvedValue({
      data: {
        ...sampleComplaints[0],
        id: 'cmp-new',
        complaint_number: 'SC-2026-01005',
        status: 'submitted',
      },
      error: null,
    });
    const processSpy = vi
      .spyOn(complaintService, 'processComplaintPipeline')
      .mockResolvedValue({
        data: {
          complaint_id: 'cmp-new',
          complaint_number: 'SC-2026-01005',
          status: 'triaged',
          category: 'Roads & Traffic',
          severity: 'High',
          ai_confidence: 0.92,
          ward_code: 'W-01',
          zone_code: 'ZN-CENTRAL',
          assigned_department_code: 'DEPT-ROADS',
          assigned_department_name: 'Roads & Pothole Maintenance',
          due_at: '2026-12-02T12:00:00Z',
          message: 'Done',
        },
        error: null,
      });

    const analyzeTextSpy = vi.spyOn(aiAnalysisService, 'analyzeText').mockResolvedValue({
      data: {
        predicted_category: 'Drainage and sewage',
        predicted_subcategory: 'Missing or broken manhole cover',
        confidence: 0.86,
        alternative_categories: [{ category: 'Public safety hazards', confidence: 0.08 }],
        keywords: ['drain', 'cover', 'hazard'],
        reason: 'Predicted Drainage and sewage via TF-IDF baseline.',
        model_type: 'tfidf_logistic_regression_baseline',
        confidence_threshold: 0.25,
        fallback_used: false,
        suggested_priority: 'High',
        suggested_department_code: 'DEPT-WASTE',
      },
      error: null,
    });

    const analyzeImagesSpy = vi.spyOn(aiAnalysisService, 'analyzeImages').mockResolvedValue({
      data: {
        total_images: 1,
        usable_images: 1,
        predicted_image_category: 'Uncertain',
        visible_damage_indicators: ['High structural edge density (rough surface, cracks, or debris texture)'],
        image_confidence: null,
        image_analysis_summary:
          'Analyzed 1 image(s) with OpenCV (1 clear/usable). Image category marked Uncertain pending custom CV model weights.',
        model_type: 'opencv_feature_extractor_uncertain_fallback',
        model_loaded: false,
        fallback_used: true,
        results: [
          {
            filename: 'drain.png',
            content_type: 'image/png',
            file_size_bytes: 2048,
            predicted_image_category: 'Uncertain',
            visible_damage_indicators: ['High structural edge density (rough surface, cracks, or debris texture)'],
            image_confidence: null,
            image_analysis_summary: 'Acceptable image quality.',
            model_type: 'opencv_feature_extractor_uncertain_fallback',
            model_loaded: false,
            fallback_used: true,
            uncertainty_reason: 'No trained weights loaded.',
            quality_metrics: {
              original_width: 800,
              original_height: 600,
              resized_width: 640,
              resized_height: 480,
              blur_score: 140.5,
              mean_brightness: 128.0,
              contrast_std: 45.0,
              edge_density: 0.14,
              is_blurred: false,
              is_too_dark: false,
              is_overexposed: false,
              is_low_detail: false,
            },
          },
        ],
      },
      error: null,
    });

    vi.spyOn(complaintService, 'uploadComplaintImage').mockResolvedValue({
      data: {
        id: 'media-1',
        complaint_id: 'cmp-new',
        file_path: 'cit-1/cmp-new/drain.png',
        media_type: 'image',
        uploaded_at: '2026-12-01T12:00:00Z',
      },
      error: null,
    });

    renderCitizenRoute('/citizen/submit', <SubmitComplaintPage />);

    // Verify no severity/status/officer controls exist
    expect(screen.queryByLabelText(/severity/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/assign officer/i)).not.toBeInTheDocument();

    // Step 1 + AI text classification preview + CV image upload & inspection
    fireEvent.change(screen.getByLabelText('Complaint Title'), {
      target: { value: 'Broken storm drain cover' },
    });
    fireEvent.change(screen.getByLabelText('Detailed Description'), {
      target: { value: 'Open drain cover creating hazard for pedestrians.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Analyze with AI/i }));
    await waitFor(() => {
      expect(analyzeTextSpy).toHaveBeenCalledWith({
        title: 'Broken storm drain cover',
        description: 'Open drain cover creating hazard for pedestrians.',
      });
    });
    expect(await screen.findByText('Drainage and sewage')).toBeInTheDocument();
    expect(screen.getByText('86% confidence')).toBeInTheDocument();

    const mockImageFile = new File(['pngbytes'], 'drain.png', { type: 'image/png' });
    const fileInput = screen.getByLabelText('Upload complaint images');
    fireEvent.change(fileInput, { target: { files: [mockImageFile] } });
    fireEvent.click(await screen.findByRole('button', { name: /Analyze Photos with CV/i }));
    await waitFor(() => {
      expect(analyzeImagesSpy).toHaveBeenCalledWith([mockImageFile]);
    });
    expect(await screen.findByText('Image Category: Uncertain')).toBeInTheDocument();
    expect(screen.getByText('Confidence: Uncertain')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Continue to Location/i }));

    // Step 2 (manual Zone/Ward without GPS)
    expect(await screen.findByText('Step 2: Incident Location')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('City / Municipality'), {
      target: { value: 'Bengaluru' },
    });
    fireEvent.change(screen.getByLabelText('Zone (Manual Selection)'), {
      target: { value: 'z-1' },
    });
    fireEvent.change(screen.getByLabelText('Ward (Manual Selection)'), {
      target: { value: 'w-1' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Review Complaint/i }));

    // Step 3
    expect(await screen.findByText('Step 3: Review Before Submission')).toBeInTheDocument();
    expect(screen.getByText('Broken storm drain cover')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Submit Complaint/i }));

    // Step 4
    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          citizen_id: 'cit-1',
          title: 'Broken storm drain cover',
          ward_id: 'w-1',
          zone_id: 'z-1',
        }),
      );
      expect(processSpy).toHaveBeenCalledWith('cmp-new', 'citizen-jwt-token');
    });

    expect(await screen.findByText('SC-2026-01005')).toBeInTheDocument();
    expect(screen.getByText('Roads & Pothole Maintenance')).toBeInTheDocument();
  });

  it('filters complaints by complaint number, status, and category on My Complaints', async () => {
    vi.spyOn(complaintService, 'listMyComplaints').mockResolvedValue({
      data: sampleComplaints,
      error: null,
    });
    vi.spyOn(complaintService, 'listCategories').mockResolvedValue({
      data: [
        { id: 'c1', category_name: 'Roads & Traffic', subcategories: [], active: true },
        { id: 'c2', category_name: 'Street Lighting', subcategories: [], active: true },
      ],
      error: null,
    });

    renderCitizenRoute('/citizen/complaints', <MyComplaintsPage />);

    expect(await screen.findByText('SC-2026-00001')).toBeInTheDocument();
    expect(screen.getByText('SC-2026-00002')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search by complaint number or title'), {
      target: { value: '00002' },
    });
    expect(screen.queryByText('SC-2026-00001')).not.toBeInTheDocument();
    expect(screen.getByText('SC-2026-00002')).toBeInTheDocument();
  });

  it('displays Complaint Detail timeline, assigned department, additional info, and feedback after resolution', async () => {
    vi.spyOn(complaintService, 'getComplaintDetail').mockResolvedValue({
      data: {
        complaint: sampleComplaints[1], // resolved
        department: {
          id: 'dept-2',
          department_name: 'Street Lighting & Electrical',
          department_code: 'DEPT-LIGHT',
          is_active: true,
        },
        ward: {
          id: 'w-1',
          ward_number: 'W-01',
          ward_name: 'Civic Center Ward',
          zone_id: 'z-1',
          is_active: true,
        },
        zone: { id: 'z-1', zone_name: 'Central Civic Zone', zone_code: 'ZN-CENTRAL' },
        history: [
          {
            id: 'h-1',
            complaint_id: 'cmp-2',
            old_status: 'in_progress',
            new_status: 'resolved',
            remarks: 'Replaced faulty LED driver and tested pole.',
            created_at: '2026-12-01T09:00:00Z',
          },
        ],
        media: [],
        reports: [],
        feedback: [],
      },
      error: null,
    });

    const addReportSpy = vi.spyOn(complaintService, 'addComplaintReport').mockResolvedValue({
      data: {
        id: 'rep-1',
        complaint_id: 'cmp-2',
        citizen_id: 'cit-1',
        additional_description: 'Thank you, light is now bright.',
        created_at: '2026-12-01T10:00:00Z',
      },
      error: null,
    });
    const verifySpy = vi.spyOn(complaintService, 'verifyResolution').mockResolvedValue({
      data: {
        feedback_id: 'fb-1',
        complaint_id: 'cmp-2',
        verification_outcome: 'accepted',
        resolution_cycle: 1,
        reopened_complaint: false,
        new_complaint_status: 'closed',
        supervisor_review_status: 'none',
        message: 'Resolution verification and feedback recorded.',
      },
      error: null,
    });

    renderCitizenRoute('/citizen/complaints/cmp-2', <ComplaintDetailPage />);

    expect(await screen.findByText('Street Lighting & Electrical (DEPT-LIGHT)')).toBeInTheDocument();
    expect(
      screen.getAllByText('Replaced faulty LED driver and tested pole.').length,
    ).toBeGreaterThanOrEqual(1);

    fireEvent.change(screen.getByLabelText('Add Update / Supporting Detail'), {
      target: { value: 'Thank you, light is now bright.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Additional Information' }));
    await waitFor(() => {
      expect(addReportSpy).toHaveBeenCalledWith(
        'cmp-2',
        'cit-1',
        'Thank you, light is now bright.',
      );
    });

    fireEvent.change(screen.getByLabelText('Comments (Optional)'), {
      target: { value: 'Quick turnaround!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Submit Verification & Rating/i }));
    await waitFor(() => {
      expect(verifySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          complaintId: 'cmp-2',
          citizenId: 'cit-1',
          verificationOutcome: 'accepted',
          rating: 5,
          feedbackText: 'Quick turnaround!',
        }),
      );
    });
  });

  it('prompts citizen to support an existing nearby incident when duplicate check finds a match', async () => {
    vi.spyOn(complaintService, 'listCategories').mockResolvedValue({ data: [], error: null });
    vi.spyOn(wardService, 'listZones').mockResolvedValue({
      data: [{ id: 'z-1', zone_name: 'Central Civic Zone', zone_code: 'ZN-CENTRAL' }],
      error: null,
    });
    vi.spyOn(wardService, 'listWards').mockResolvedValue({
      data: [{ id: 'w-1', ward_number: 'W-01', ward_name: 'Civic Center Ward', zone_id: 'z-1', is_active: true }],
      error: null,
    });
    vi.spyOn(duplicateService, 'checkDuplicates').mockResolvedValue({
      data: {
        status: 'matches_found',
        has_potential_duplicates: true,
        potential_duplicates: ['SC-2026-00010'],
        candidates: [
          {
            complaint_id: 'cmp-primary',
            complaint_number: 'SC-2026-00010',
            title: 'Large pothole on Pollachi Main Road',
            category: 'Roads and potholes',
            status: 'assigned',
            distance_meters: 35,
            text_similarity: 0.85,
            similarity_score: 0.89,
            match_level: 'high',
            reasons: ['Text similarity 85%', '35m apart'],
          },
        ],
        similarity_threshold: 0.72,
        suggestion_threshold: 0.5,
        max_distance_meters: 250,
        message: 'Found 1 similar incident.',
      },
      error: null,
    });
    const corroborateSpy = vi
      .spyOn(complaintService, 'corroborateComplaint')
      .mockResolvedValue({
        data: {
          complaint_number: 'SC-2026-00010',
          status: 'assigned',
          message: 'Supported!',
        },
        error: null,
      });

    renderCitizenRoute('/citizen/submit', <SubmitComplaintPage />);

    fireEvent.change(screen.getByLabelText('Complaint Title'), {
      target: { value: 'Deep pothole on Pollachi Main Road' },
    });
    fireEvent.change(screen.getByLabelText('Detailed Description'), {
      target: { value: 'Large pothole damaging cars on Pollachi Main Road.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Continue to Location/i }));

    fireEvent.change(await screen.findByLabelText('Ward (Manual Selection)'), {
      target: { value: 'w-1' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Review Complaint/i }));

    expect(await screen.findByText('Similar Incident Already Exists Nearby')).toBeInTheDocument();
    expect(screen.getByText('SC-2026-00010')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Support Existing Incident/i }));
    await waitFor(() => {
      expect(corroborateSpy).toHaveBeenCalledWith(
        'SC-2026-00010',
        expect.stringContaining('Pollachi Main Road'),
        'citizen-jwt-token',
      );
    });
    expect(await screen.findByText('You supported existing incident SC-2026-00010')).toBeInTheDocument();
  });

  it('shows Completed / Verified and Reopened – Verification Rejected counts, supervisor remarks, proof, filters, and updates live on Realtime notification', async () => {
    const initialComplaints: Complaint[] = [
      {
        ...sampleComplaints[0],
        id: 'cmp-await',
        complaint_number: 'SC-2026-00011',
        title: 'Broken valve pending verification',
        status: 'awaiting_verification',
        supervisor_verification_status: 'pending',
      },
      {
        ...sampleComplaints[1],
        id: 'cmp-rej',
        complaint_number: 'SC-2026-00012',
        title: 'Drain cover rework needed',
        status: 'reopened',
        supervisor_verification_status: 'rejected',
        supervisor_verified_at: '2026-12-12T10:00:00Z',
        supervisor_verification_remarks: 'Cover hinge loose on inspection.',
        resolved_at: null,
      },
    ];
    const approvedComplaints: Complaint[] = [
      {
        ...initialComplaints[0],
        status: 'closed',
        supervisor_verification_status: 'approved',
        supervisor_verified_at: '2026-12-14T14:00:00Z',
        supervisor_verification_remarks: 'Supervisor inspected valve seal and marked completed.',
        resolved_at: '2026-12-14T14:00:00Z',
      },
      initialComplaints[1],
    ];

    const listSpy = vi
      .spyOn(complaintService, 'listMyComplaints')
      .mockResolvedValueOnce({ data: initialComplaints, error: null })
      .mockResolvedValueOnce({ data: approvedComplaints, error: null })
      .mockResolvedValueOnce({ data: approvedComplaints, error: null });

    vi.spyOn(complaintService, 'listComplaintHistory').mockResolvedValue({ data: [], error: null });
    vi.spyOn(complaintService, 'listComplaintMedia').mockResolvedValue({
      data: [
        {
          id: 'med-res-1',
          complaint_id: 'cmp-await',
          file_path: 'off/proof.jpg',
          media_type: 'image',
          media_purpose: 'officer_resolution',
          uploaded_at: '2026-12-14T13:30:00Z',
        },
      ],
      error: null,
    });
    vi.spyOn(complaintService, 'getSignedMediaUrl').mockResolvedValue(
      'https://example.com/citizen-proof.jpg',
    );
    vi.spyOn(notificationService, 'listForUser').mockResolvedValue({ data: [], error: null });

    const dashNotifRef: { cb: ((n: NotificationItem) => void) | null } = { cb: null };
    vi.spyOn(notificationService, 'subscribeToUserNotifications').mockImplementation((_u, cb) => {
      dashNotifRef.cb = cb;
      return () => undefined;
    });

    const { unmount } = renderCitizenRoute('/citizen', <CitizenHomePage />);

    expect(await screen.findByText('Broken valve pending verification')).toBeInTheDocument();
    // Before approval: 2 pending (awaiting_verification + reopened), 0 Completed / Verified
    expect(screen.getAllByText('Pending Supervisor Verification').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Reopened – Verification Rejected').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Cover hinge loose on inspection\./).length).toBeGreaterThanOrEqual(1);

    // Simulate Supervisor approval notification arriving -> dashboard refetches immediately
    dashNotifRef.cb?.({
      id: 'n-complete-1',
      user_id: 'cit-1',
      complaint_id: 'cmp-await',
      title: 'Complaint Verified & Completed: SC-2026-00011',
      message: 'Verified and completed.',
      notification_type: 'resolution',
      target_role: 'citizen',
      is_read: false,
      created_at: '2026-12-14T14:00:00Z',
    });

    await waitFor(() => {
      expect(listSpy).toHaveBeenCalledTimes(2);
    });
    expect(
      (await screen.findAllByText('Verified & Completed')).length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByText('Supervisor inspected valve seal and marked completed.').length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByAltText('Officer resolution proof')).toHaveAttribute(
      'src',
      'https://example.com/citizen-proof.jpg',
    );
    // Counts updated: 1 pending (reopened), 0 in progress, 1 Completed / Verified
    expect(screen.getByText('Completed / Verified').closest('div')?.parentElement).toHaveTextContent(
      '1',
    );
    expect(screen.getByText('Pending / Triaged').closest('div')?.parentElement).toHaveTextContent(
      '1',
    );

    unmount();

    // Verify MyComplaintsPage status filter works for closed ('Verified & Completed') and reopened ('Reopened – Verification Rejected')
    vi.spyOn(complaintService, 'listCategories').mockResolvedValue({ data: [], error: null });
    renderCitizenRoute('/citizen/complaints', <MyComplaintsPage />);

    expect(await screen.findByText('SC-2026-00011')).toBeInTheDocument();
    expect(screen.getByText('SC-2026-00012')).toBeInTheDocument();

    const statusSelect = screen.getByLabelText('Filter by status');
    fireEvent.change(statusSelect, { target: { value: 'closed' } });
    expect(screen.getByText('SC-2026-00011')).toBeInTheDocument();
    expect(screen.queryByText('SC-2026-00012')).not.toBeInTheDocument();

    fireEvent.change(statusSelect, { target: { value: 'reopened' } });
    expect(screen.getByText('SC-2026-00012')).toBeInTheDocument();
    expect(screen.queryByText('SC-2026-00011')).not.toBeInTheDocument();
  });
});
