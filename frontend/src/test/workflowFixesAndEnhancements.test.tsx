import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, User } from '@supabase/supabase-js';
import { TopNav } from '@/components/layout/TopNav';
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext';
import {
  formatAiConnectionError,
  getAiConnectionDiagnostics,
  normalizeAiBaseUrl,
} from '@/lib/api';
import { reverseGeocode } from '@/lib/geocoding';
import { supabase } from '@/lib/supabase';
import { ComplaintDetailPage } from '@/pages/citizen/ComplaintDetailPage';
import { MyComplaintsPage } from '@/pages/citizen/MyComplaintsPage';
import { SubmitComplaintPage } from '@/pages/citizen/SubmitComplaintPage';
import { aiAnalysisService } from '@/services/aiAnalysisService';
import { complaintService } from '@/services/complaintService';
import { duplicateService } from '@/services/duplicateService';
import { locationService } from '@/services/locationService';
import { notificationService } from '@/services/notificationService';
import { routingService } from '@/services/routingService';
import { wardService } from '@/services/wardService';
import type { Complaint, NotificationItem, UserProfile, UserRole } from '@/types';

vi.mock('@/components/maps/CivicLocationMap', () => ({
  CivicLocationMap: ({
    onLocationSelect,
  }: {
    onLocationSelect?: (lat: number, lng: number) => void;
  }) => (
    <div data-testid="mock-civic-map">
      <button type="button" onClick={() => onLocationSelect?.(12.9716, 77.5946)}>
        Select Map Point
      </button>
    </div>
  ),
}));

function makeAuth(role: UserRole = 'citizen'): AuthContextValue {
  const userId = `user-${role}-1`;
  const profile: UserProfile = {
    id: userId,
    full_name: `Test ${role}`,
    email: `${role}@smartcivic.gov`,
    role,
    officer: null,
  };
  return {
    session: { access_token: 'jwt-test-token', user: { id: userId } as User } as Session,
    user: { id: userId } as User,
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

beforeEach(() => {
  vi.spyOn(notificationService, 'subscribeToUserNotifications').mockReturnValue(() => undefined);
});

describe('Complaint workflow bug fixes & enhancements', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('formats AI connection failures with actionable diagnostics instead of bare "Failed to fetch"', () => {
    const netMsg = formatAiConnectionError(new TypeError('Failed to fetch'));
    expect(netMsg).toContain('Cannot reach SmartCivic AI backend');
    expect(netMsg).not.toBe('Failed to fetch');

    const abortErr = new DOMException('Aborted', 'AbortError');
    const timeoutMsg = formatAiConnectionError(abortErr);
    expect(timeoutMsg).toContain('timed out');

    expect(normalizeAiBaseUrl('https://smartcivic-ai-hlf5.onrender.com/')).toBe(
      'https://smartcivic-ai-hlf5.onrender.com',
    );
    expect(normalizeAiBaseUrl('smartcivic-ai-hlf5.onrender.com/health')).toBe(
      'https://smartcivic-ai-hlf5.onrender.com',
    );
    expect(normalizeAiBaseUrl('')).toBe('http://localhost:8000');

    const diag = getAiConnectionDiagnostics();
    expect(diag.endpoints.analyzeText).toMatch(/\/analyze-text$/);
    expect(diag.endpoints.analyzeImage).toMatch(/\/analyze-image$/);
    expect(diag.endpoints.health).toMatch(/\/health$/);
  });

  it('extracts structured street, area, city, district, and state from Nominatim reverseGeocode', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        display_name: 'Church Street, Shanthala Nagar, Bengaluru, Bengaluru Urban, Karnataka, 560001, India',
        address: {
          road: 'Church Street',
          suburb: 'Shanthala Nagar',
          city: 'Bengaluru',
          state_district: 'Bengaluru Urban',
          state: 'Karnataka',
        },
      }),
    } as Response);

    const result = await reverseGeocode(12.9752, 77.6046);
    expect(result.street).toBe('Church Street');
    expect(result.area).toBe('Shanthala Nagar');
    expect(result.city).toBe('Bengaluru');
    expect(result.district).toBe('Bengaluru Urban');
    expect(result.state).toBe('Karnataka');
    expect(result.address).toContain('Church Street');
  });

  it('supports image-only complaint submission without description and sends image evidence to AI triage', async () => {
    vi.spyOn(complaintService, 'listCategories').mockResolvedValue({ data: [], error: null });
    vi.spyOn(wardService, 'listZones').mockResolvedValue({ data: [], error: null });
    vi.spyOn(wardService, 'listWards').mockResolvedValue({ data: [], error: null });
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
    vi.spyOn(locationService, 'reverseGeocode').mockResolvedValue({
      address: 'Church Street, Bengaluru',
      street: 'Church Street',
      area: 'Shanthala Nagar',
      city: 'Bengaluru',
      district: 'Bengaluru Urban',
      state: 'Karnataka',
    });
    vi.spyOn(locationService, 'resolveWardAndZone').mockResolvedValue({
      verified: false,
      wardId: null,
      wardCode: null,
      wardName: null,
      zoneId: null,
      zoneCode: null,
      zoneName: null,
      confidence: 0,
      requiresStaffVerification: true,
      status: 'unverified_no_boundaries',
      message: 'No ward boundary polygons uploaded yet.',
    });

    const analyzeImagesSpy = vi.spyOn(aiAnalysisService, 'analyzeImages').mockResolvedValue({
      data: {
        total_images: 1,
        usable_images: 1,
        predicted_image_category: 'Pothole and road surface damage',
        confidence: 0.91,
        image_confidence: 0.91,
        visible_damage_indicators: ['pothole', 'broken_asphalt'],
        image_analysis_summary: 'Road crater visible.',
        model_type: 'cv_mobilenet_v1',
        model_loaded: true,
        fallback_used: false,
        results: [],
      } as unknown as Awaited<ReturnType<typeof aiAnalysisService.analyzeImages>>['data'],
      error: null,
    });

    const createSpy = vi.spyOn(complaintService, 'createComplaint').mockResolvedValue({
      data: {
        id: 'cmp-img-1',
        complaint_number: 'SC-2026-9955',
        citizen_id: 'user-citizen-1',
        title: 'Civic Issue Report (Visual Evidence)',
        description: '',
        category: 'Pending AI',
        subcategory: null,
        severity: 'Medium',
        status: 'submitted',
        assigned_department_id: null,
        assigned_officer_id: null,
        ward_id: null,
        zone_id: null,
        latitude: 12.9716,
        longitude: 77.5946,
        address: 'Church Street, Bengaluru',
        ai_severity: null,
        ai_confidence: null,
        risk_score: 0.5,
        due_at: null,
        created_at: '2026-12-03T10:00:00Z',
        updated_at: '2026-12-03T10:00:00Z',
      },
      error: null,
    });

    vi.spyOn(complaintService, 'uploadComplaintImage').mockResolvedValue({
      data: {
        id: 'media-1',
        complaint_id: 'cmp-img-1',
        file_path: 'user-citizen-1/cmp-img-1/pothole.jpg',
        media_type: 'image',
        uploaded_at: '2026-12-03T10:00:00Z',
      },
      error: null,
    });

    const processSpy = vi
      .spyOn(complaintService, 'processComplaintPipeline')
      .mockResolvedValue({
        data: {
          complaint_id: 'cmp-img-1',
          complaint_number: 'SC-2026-9955',
          status: 'assigned',
          category: 'Roads and potholes',
          severity: 'High',
          ai_confidence: 0.91,
          ward_code: null,
          zone_code: null,
          assigned_department_code: 'DEPT-ROADS',
          assigned_department_name: 'Roads & Bridges',
          due_at: '2026-12-04T10:00:00Z',
          message: 'Processed.',
        },
        error: null,
      });

    const { container } = render(
      <AuthContext.Provider value={makeAuth('citizen')}>
        <MemoryRouter>
          <SubmitComplaintPage />
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    // Submitting step 1 completely empty fails validation & stays on Step 1
    const toastErrorSpy = vi.spyOn(toast, 'error');
    fireEvent.click(screen.getByRole('button', { name: /Continue to Location/i }));
    await waitFor(() => {
      expect(toastErrorSpy).toHaveBeenCalledWith(
        expect.stringMatching(/description .* upload at least one photo/i),
      );
    });
    expect(screen.getByText('Step 1: Complaint Details')).toBeInTheDocument();

    // Upload image only (no text description)
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const imgFile = new File(['bytes'], 'pothole.jpg', { type: 'image/jpeg' });
    fireEvent.change(fileInput, { target: { files: [imgFile] } });
    expect(await screen.findByText('pothole.jpg')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Continue to Location/i }));
    expect(await screen.findByRole('button', { name: /Use My Current Location/i })).toBeInTheDocument();

    // Select map pin -> triggers unverified boundary state message
    fireEvent.click(screen.getByRole('button', { name: /Select Map Point/i }));
    expect(
      await screen.findByText(/Ward identification pending/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Review Complaint/i }));
    expect(await screen.findByText(/Image-only submission/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Submit Complaint$/i }));

    await waitFor(() => {
      expect(analyzeImagesSpy).toHaveBeenCalled();
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          description: '',
        }),
      );
      expect(processSpy).toHaveBeenCalledWith(
        'cmp-img-1',
        'jwt-test-token',
        expect.objectContaining({
          image_category: 'Pothole and road surface damage',
          image_confidence: 0.91,
          image_usable_count: 1,
        }),
      );
    });
  });

  it('renders Complaint History cards with ward/department metadata, latest/oldest sort, and pagination', async () => {
    const complaints: Complaint[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `cmp-${idx + 1}`,
      complaint_number: `SC-2026-${String(idx + 1).padStart(5, '0')}`,
      citizen_id: 'user-citizen-1',
      title: `Issue Ticket ${idx + 1}`,
      description: 'Details',
      category: 'Roads and potholes',
      subcategory: 'Deep pothole',
      severity: 'High',
      status: idx === 0 ? 'resolved' : 'submitted',
      assigned_department_id: idx === 0 ? 'dept-roads' : null,
      assigned_officer_id: null,
      ward_id: 'ward-1',
      zone_id: 'zone-1',
      latitude: 12.97,
      longitude: 77.59,
      address: 'Market Road',
      ai_severity: 'High',
      ai_confidence: 0.85,
      risk_score: 0.72,
      due_at: null,
      created_at: `2026-12-${String(idx + 1).padStart(2, '0')}T10:00:00Z`,
      updated_at: `2026-12-${String(idx + 1).padStart(2, '0')}T10:00:00Z`,
    }));

    vi.spyOn(complaintService, 'listMyComplaints').mockResolvedValue({
      data: complaints,
      error: null,
    });
    vi.spyOn(complaintService, 'listCategories').mockResolvedValue({ data: [], error: null });
    vi.spyOn(complaintService, 'listCitizenMediaThumbnails').mockResolvedValue({});
    vi.spyOn(routingService, 'listDepartments').mockResolvedValue({
      data: [
        {
          id: 'dept-roads',
          department_name: 'Roads & Bridges',
          department_code: 'DEPT-ROADS',
          description: null,
          main_department_id: null,
          contact_email: 'roads@smartcivic.gov',
          is_active: true,
        },
      ],
      error: null,
    });
    vi.spyOn(wardService, 'listWards').mockResolvedValue({
      data: [
        {
          id: 'ward-1',
          ward_number: 'W-01',
          ward_name: 'Central Ward',
          zone_id: 'zone-1',
          is_active: true,
        },
      ],
      error: null,
    });
    vi.spyOn(wardService, 'listZones').mockResolvedValue({
      data: [{ id: 'zone-1', zone_name: 'Central Zone', zone_code: 'ZN-C' }],
      error: null,
    });

    render(
      <AuthContext.Provider value={makeAuth('citizen')}>
        <MemoryRouter>
          <MyComplaintsPage />
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    expect(await screen.findByText('SC-2026-00012')).toBeInTheDocument();
    expect(screen.getByText(/Page 1 of 2/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Ward W-01 \(Central Ward\)/i).length).toBeGreaterThan(0);

    // Switch to page 2 -> shows oldest items
    fireEvent.click(screen.getByRole('button', { name: /Next/i }));
    expect(await screen.findByText('SC-2026-00001')).toBeInTheDocument();
    expect(screen.getByText(/Roads & Bridges \(DEPT-ROADS\)/i)).toBeInTheDocument();

    // Switch sort order to Oldest First
    fireEvent.change(screen.getByLabelText('Sort complaints'), {
      target: { value: 'oldest' },
    });
    expect(await screen.findByText('SC-2026-00001')).toBeInTheDocument();
  });

  it('renders 8-stage ComplaintDetailPage timeline, assignment metadata, and Awaiting Department Assignment fallback', async () => {
    vi.spyOn(complaintService, 'getComplaintDetail').mockResolvedValue({
      data: {
        complaint: {
          id: 'cmp-detail-1',
          complaint_number: 'SC-2026-05555',
          citizen_id: 'user-citizen-1',
          title: 'Broken street drain cover',
          description: 'Open drain near school gate.',
          category: 'Drainage and sewage',
          subcategory: 'Open manhole',
          severity: 'High',
          status: 'in_progress',
          assigned_department_id: null,
          assigned_officer_id: 'off-1',
          assigned_at: '2026-12-03T09:00:00Z',
          ward_id: null,
          zone_id: null,
          latitude: 12.9716,
          longitude: 77.5946,
          address: 'School Road, Ward 3',
          ai_severity: 'High',
          ai_confidence: 0.89,
          risk_score: 0.81,
          due_at: '2026-12-04T09:00:00Z',
          created_at: '2026-12-03T08:00:00Z',
          updated_at: '2026-12-03T09:30:00Z',
        },
        department: null,
        ward: null,
        zone: null,
        assignedOfficerLabel: 'R. Kumar (Drainage Inspector)',
        supervisorLabel: 'M. Nair',
        history: [
          {
            id: 'h-1',
            complaint_id: 'cmp-detail-1',
            changed_by: 'off-1',
            old_status: 'assigned',
            new_status: 'in_progress',
            remarks: 'Crew dispatched with replacement slab.',
            created_at: '2026-12-03T09:30:00Z',
          },
        ],
        media: [],
        reports: [],
        feedback: [],
      },
      error: null,
    });

    render(
      <AuthContext.Provider value={makeAuth('citizen')}>
        <MemoryRouter initialEntries={['/citizen/complaints/cmp-detail-1']}>
          <Routes>
            <Route path="/citizen/complaints/:id" element={<ComplaintDetailPage />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    expect(await screen.findByText('Awaiting Department Assignment')).toBeInTheDocument();
    expect(screen.getByText('R. Kumar (Drainage Inspector)')).toBeInTheDocument();
    expect(screen.getByText(/Supervisor: M. Nair/i)).toBeInTheDocument();
    expect(screen.getByText('89%')).toBeInTheDocument();
    expect(screen.getByText('0.81 / 1.00')).toBeInTheDocument();
    expect(screen.getByText(/1\. Submitted/i)).toBeInTheDocument();
    expect(screen.getByText(/8\. Closed/i)).toBeInTheDocument();
    expect(screen.getByText('Crew dispatched with replacement slab.')).toBeInTheDocument();
  });

  it('marks notification as read and navigates to complaint details when clicked in TopNav', async () => {
    const notifications: NotificationItem[] = [
      {
        id: 'notif-1',
        user_id: 'user-citizen-1',
        complaint_id: 'cmp-resolved-7',
        title: 'Your Complaint Has Been Resolved! (SC-2026-00077)',
        message: 'Resolved by Roads & Bridges.',
        notification_type: 'status_update',
        is_read: false,
        created_at: '2026-12-03T11:00:00Z',
      },
    ];

    vi.spyOn(notificationService, 'listForUser').mockResolvedValue({
      data: notifications,
      error: null,
    });
    vi.spyOn(notificationService, 'subscribeToUserNotifications').mockReturnValue(vi.fn());
    const markReadSpy = vi
      .spyOn(notificationService, 'markAsRead')
      .mockResolvedValue({ data: null, error: null });

    render(
      <AuthContext.Provider value={makeAuth('citizen')}>
        <MemoryRouter initialEntries={['/citizen']}>
          <TopNav onMenuToggle={vi.fn()} />
          <Routes>
            <Route path="/citizen" element={<div>Home View</div>} />
            <Route
              path="/citizen/complaints/:id"
              element={<div>Complaint Detail Target Route</div>}
            />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Toggle notifications/i }));
    const itemBtn = await screen.findByText(/Your Complaint Has Been Resolved!/i);
    fireEvent.click(itemBtn);

    await waitFor(() => {
      expect(markReadSpy).toHaveBeenCalledWith('notif-1');
      expect(screen.getByText('Complaint Detail Target Route')).toBeInTheDocument();
    });
  });

  it('handles GPS permission denial, reverse geocoding failure, and outside-boundary reset cleanly in Option A/B location flow', async () => {
    vi.spyOn(complaintService, 'listCategories').mockResolvedValue({ data: [], error: null });
    vi.spyOn(wardService, 'listZones').mockResolvedValue({
      data: [{ id: 'z-1', zone_name: 'Central Civic Zone', zone_code: 'ZN-C' }],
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

    vi.spyOn(locationService, 'captureBrowserLocation').mockResolvedValue({
      latitude: null,
      longitude: null,
      permissionDenied: true,
      error:
        'Location permission was denied. You can search an address, drop a map pin, or select your ward manually.',
    });
    vi.spyOn(locationService, 'searchAddress').mockResolvedValue([
      {
        displayName: 'Remote Highway Outside City',
        latitude: 13.5,
        longitude: 78.2,
        city: null,
      },
    ]);
    vi.spyOn(locationService, 'reverseGeocode').mockResolvedValue({
      address: null,
      city: null,
    });
    vi.spyOn(locationService, 'resolveWardAndZone')
      .mockResolvedValueOnce({
        verified: false,
        wardId: null,
        wardCode: null,
        wardName: null,
        zoneId: null,
        zoneCode: null,
        zoneName: null,
        confidence: 0,
        requiresStaffVerification: true,
        status: 'unverified_outside_boundaries',
        message: 'Coordinates fall outside supported municipal ward boundaries.',
      });

    render(
      <AuthContext.Provider value={makeAuth('citizen')}>
        <MemoryRouter>
          <SubmitComplaintPage />
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    fireEvent.change(screen.getByLabelText('Complaint Title'), {
      target: { value: 'Blocked roadside culvert' },
    });
    fireEvent.change(screen.getByLabelText('Detailed Description'), {
      target: { value: 'Water cannot drain near outer ring highway bridge.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Continue to Location/i }));

    expect(await screen.findByText(/Option A: Use Live Location/i)).toBeInTheDocument();
    expect(screen.getByText(/Option B: Select Location Manually/i)).toBeInTheDocument();

    // Option A GPS denied keeps manual selection available
    fireEvent.click(screen.getByRole('button', { name: /Use My Current Location/i }));
    expect(await screen.findByText(/Location permission was denied/i)).toBeInTheDocument();

    // Option B search + pick coordinate -> reverse geocode empty & outside boundaries
    fireEvent.change(screen.getByLabelText('Search Address or Landmark'), {
      target: { value: 'Remote Highway' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Search$/i }));
    const hitBtn = await screen.findByText('Remote Highway Outside City');
    fireEvent.click(hitBtn);

    expect(
      await screen.findByText(/Reverse geocoding could not resolve a street address/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Location Unverified — Manual Ward Selection \/ Staff Verification/i),
    ).toBeInTheDocument();

    // Manual address fallback lets user proceed cleanly with pinned coordinates
    fireEvent.change(screen.getByLabelText('Street Address / Landmark'), {
      target: { value: 'Outer Ring Highway KM 14' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Review Complaint/i }));
    expect(await screen.findByText('Step 3: Review Before Submission')).toBeInTheDocument();
  });

  it('complaintService.createComplaint sets status submitted and risk_score 0 for auth user and surfaces RLS errors cleanly', async () => {
    expect(supabase).not.toBeNull();
    if (!supabase) return;

    const getUserSpy = vi.spyOn(supabase.auth, 'getUser').mockResolvedValue({
      data: { user: { id: 'auth-uid-999' } as User },
      error: null,
    });

    const capturedPayloads: Record<string, unknown>[] = [];
    const singleMock = vi.fn().mockResolvedValue({
      data: {
        id: 'c-auth-999',
        complaint_number: 'SC-2026-0999',
        citizen_id: 'auth-uid-999',
        title: 'Overflowing drain',
        description: 'Drainage blocked on MG Road',
        category: 'Pending AI',
        status: 'submitted',
        risk_score: 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      error: null,
    });
    const selectMock = vi.fn().mockReturnValue({ single: singleMock });
    const insertMock = vi.fn().mockImplementation((payload: Record<string, unknown>) => {
      capturedPayloads.push(payload);
      return { select: selectMock };
    });
    vi.spyOn(supabase, 'from').mockReturnValue({ insert: insertMock } as never);

    const okRes = await complaintService.createComplaint({
      citizen_id: 'stale-profile-id',
      title: 'Overflowing drain',
      description: 'Drainage blocked on MG Road',
      category: 'Pending AI',
    });

    expect(getUserSpy).toHaveBeenCalled();
    expect(okRes.error).toBeNull();
    expect(okRes.data?.id).toBe('c-auth-999');
    expect(capturedPayloads[0]).toMatchObject({
      citizen_id: 'auth-uid-999',
      status: 'submitted',
      risk_score: 0,
    });

    // Now test RLS rejection surfaces clear DB error without faking success
    const rlsSingleMock = vi.fn().mockResolvedValue({
      data: null,
      error: { message: 'new row violates row-level security policy for table "complaints"' },
    });
    const rlsInsertMock = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({ single: rlsSingleMock }),
    });
    vi.spyOn(supabase, 'from').mockReturnValue({ insert: rlsInsertMock } as never);
    const rpcSpy = vi
      .spyOn(supabase, 'rpc')
      .mockResolvedValue({ data: 'auth-uid-999', error: null } as never);

    const failRes = await complaintService.createComplaint({
      citizen_id: 'auth-uid-999',
      title: 'Overflowing drain',
      description: 'Drainage blocked on MG Road',
      category: 'Pending AI',
    });

    expect(rpcSpy).toHaveBeenCalledWith('ensure_current_user_profile');
    expect(failRes.data).toBeNull();
    expect(failRes.error).toContain('new row violates row-level security policy for table "complaints"');
  });

  it('complaintService.listMyComplaints queries complaints for authenticated citizen and surfaces errors', async () => {
    expect(supabase).not.toBeNull();
    if (!supabase) return;

    vi.spyOn(supabase.auth, 'getUser').mockResolvedValue({
      data: { user: { id: 'auth-citizen-42' } as User },
      error: null,
    });

    const eqArgs: unknown[] = [];
    const orderMock = vi.fn().mockResolvedValue({
      data: [
        {
          id: 'c-hist-42',
          complaint_number: 'SC-2026-0420',
          citizen_id: 'auth-citizen-42',
          title: 'Broken streetlight',
          description: 'Streetlight out near park gate',
          category: 'Streetlights & Electrical',
          status: 'submitted',
          risk_score: 25,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
      error: null,
    });
    const eqMock = vi.fn().mockImplementation((col: unknown, val: unknown) => {
      eqArgs.push([col, val]);
      return { order: orderMock };
    });
    const selectMock = vi.fn().mockReturnValue({ eq: eqMock });
    vi.spyOn(supabase, 'from').mockReturnValue({ select: selectMock } as never);

    const histRes = await complaintService.listMyComplaints('fallback-id');
    expect(histRes.error).toBeNull();
    expect(histRes.data).toHaveLength(1);
    expect(eqArgs[0]).toEqual(['citizen_id', 'auth-citizen-42']);

    // Failure case propagates exact database error
    const errOrderMock = vi.fn().mockResolvedValue({
      data: null,
      error: { message: 'permission denied for table complaints' },
    });
    vi.spyOn(supabase, 'from').mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ order: errOrderMock }),
      }),
    } as never);

    const errRes = await complaintService.listMyComplaints('auth-citizen-42');
    expect(errRes.data).toBeNull();
    expect(errRes.error).toBe('permission denied for table complaints');
  });

  it('SubmitComplaintPage never shows "Your grievance has been recorded" when RLS rejects insert and supports image-only submissions', async () => {
    vi.spyOn(complaintService, 'listCategories').mockResolvedValue({ data: [], error: null });
    vi.spyOn(wardService, 'listWards').mockResolvedValue({ data: [], error: null });
    vi.spyOn(locationService, 'reverseGeocode').mockResolvedValue({
      address: '12th Main Road, Indiranagar',
      city: 'Bengaluru',
    });
    vi.spyOn(locationService, 'resolveWardAndZone').mockResolvedValue({
      verified: false,
      wardId: null,
      wardCode: null,
      wardName: null,
      zoneId: null,
      zoneCode: null,
      zoneName: null,
      confidence: 0,
      requiresStaffVerification: true,
      status: 'unverified_no_boundaries',
      message: 'No ward boundary polygons uploaded yet.',
    });
    vi.spyOn(aiAnalysisService, 'analyzeImages').mockResolvedValue({
      data: {
        total_images: 1,
        usable_images: 1,
        predicted_image_category: 'Road & Pothole Issues',
        confidence: 0.87,
        image_confidence: 0.87,
        visible_damage_indicators: ['pothole'],
        image_analysis_summary: 'Clear pothole damage visible.',
        model_type: 'cv_mobilenet_v1',
        model_loaded: true,
        fallback_used: false,
        results: [],
      } as unknown as Awaited<ReturnType<typeof aiAnalysisService.analyzeImages>>['data'],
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
    vi.spyOn(complaintService, 'createComplaint').mockResolvedValue({
      data: null,
      error:
        'Database security policy rejected this complaint: new row violates row-level security policy for table "complaints"',
    });

    render(
      <AuthContext.Provider value={makeAuth('citizen')}>
        <MemoryRouter>
          <SubmitComplaintPage />
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const imgFile = new File(['fake-image-bytes'], 'pothole.jpg', { type: 'image/jpeg' });
    fireEvent.change(fileInput, { target: { files: [imgFile] } });

    fireEvent.click(screen.getByRole('button', { name: /Continue to Location/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Select Map Point/i }));
    fireEvent.click(screen.getByRole('button', { name: /Review Complaint/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Submit Complaint/i }));

    expect(
      await screen.findByText(/new row violates row-level security policy for table "complaints"/i),
    ).toBeInTheDocument();
    expect(screen.getByText('Submission Failed')).toBeInTheDocument();
    expect(screen.queryByText(/Your grievance has been recorded in SmartCivic AI/i)).toBeNull();
    expect(screen.queryByText('Complaint Submitted Successfully')).toBeNull();
  });

  it('synchronizes selectedZoneId on manual ward selection and preserves manual ward when map pin adjusts to unverified coords', async () => {
    vi.spyOn(complaintService, 'listCategories').mockResolvedValue({ data: [], error: null });
    vi.spyOn(wardService, 'listZones').mockResolvedValue({
      data: [
        { id: 'z-1', zone_name: 'Central Civic Zone', zone_code: 'ZN-CENTRAL' },
        { id: 'z-2', zone_name: 'North Municipal Zone', zone_code: 'ZN-NORTH' },
      ],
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
        {
          id: 'w-3',
          ward_number: 'W-03',
          ward_name: 'North Ridge Ward',
          zone_id: 'z-2',
          is_active: true,
        },
      ],
      error: null,
    });
    vi.spyOn(locationService, 'reverseGeocode').mockResolvedValue({
      address: 'Cross Cut Road',
      city: 'Coimbatore',
    });
    vi.spyOn(locationService, 'resolveWardAndZone')
      .mockResolvedValueOnce({
        verified: false,
        wardId: null,
        wardCode: null,
        wardName: null,
        zoneId: null,
        zoneCode: null,
        zoneName: null,
        confidence: 0,
        requiresStaffVerification: true,
        status: 'unverified_outside_boundaries',
        message: 'Outside municipal polygons.',
      })
      .mockResolvedValueOnce({
        verified: true,
        wardId: 'w-1',
        wardCode: 'W-01',
        wardName: 'Civic Center Ward',
        zoneId: 'z-1',
        zoneCode: 'ZN-CENTRAL',
        zoneName: 'Central Civic Zone',
        confidence: 1,
        requiresStaffVerification: false,
        status: 'verified',
        message: 'Verified inside W-01.',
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
        id: 'cmp-manual-w3',
        complaint_number: 'SC-2026-7777',
        citizen_id: 'cit-1',
        title: 'Broken curb near junction',
        description: 'Deep asphalt crack and sunken curb corner.',
        category: 'Pending AI',
        severity: 'Medium',
        status: 'submitted',
        risk_score: 0,
        ward_id: 'w-3',
        zone_id: 'z-2',
        created_at: '2026-12-14T10:00:00Z',
        updated_at: '2026-12-14T10:00:00Z',
      },
      error: null,
    });
    vi.spyOn(complaintService, 'processComplaintPipeline').mockResolvedValue({
      data: {
        complaint_id: 'cmp-manual-w3',
        complaint_number: 'SC-2026-7777',
        status: 'triaged',
        category: 'Roads and potholes',
        severity: 'Medium',
        ai_confidence: 0.9,
        needs_human_review: false,
        ward_code: 'W-03',
        zone_code: 'ZN-NORTH',
        assigned_department_code: 'DEPT-ROADS',
        assigned_department_name: 'Roads & Pothole Maintenance',
        due_at: null,
        message: 'Triage completed.',
      },
      error: null,
    });

    render(
      <AuthContext.Provider value={makeAuth('citizen')}>
        <MemoryRouter>
          <SubmitComplaintPage />
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    fireEvent.change(screen.getByLabelText('Complaint Title'), {
      target: { value: 'Broken curb near junction' },
    });
    fireEvent.change(screen.getByLabelText('Detailed Description'), {
      target: { value: 'Deep asphalt crack and sunken curb corner.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Continue to Location/i }));

    const zoneSelect = (await screen.findByLabelText('Zone (Manual Selection)')) as HTMLSelectElement;
    const wardSelect = screen.getByLabelText('Ward (Manual Selection)') as HTMLSelectElement;
    await screen.findByRole('option', { name: /W-03 — North Ridge Ward/i });

    // Pick W-01 -> selectedZoneId syncs to z-1; clear Zone -> pick W-03 -> selectedZoneId updates to z-2
    fireEvent.change(wardSelect, { target: { value: 'w-1' } });
    expect(wardSelect.value).toBe('w-1');
    expect(zoneSelect.value).toBe('z-1');

    fireEvent.change(zoneSelect, { target: { value: '' } });
    fireEvent.change(wardSelect, { target: { value: 'w-3' } });
    expect(wardSelect.value).toBe('w-3');
    expect(zoneSelect.value).toBe('z-2');

    // Adjust map pin to outside-boundary coords -> manual ward & zone must be preserved
    fireEvent.click(screen.getByRole('button', { name: /Select Map Point/i }));
    await waitFor(() => {
      expect(screen.getByText(/Outside municipal polygons/i)).toBeInTheDocument();
    });
    expect(wardSelect.value).toBe('w-3');
    expect(zoneSelect.value).toBe('z-2');

    // Adjusting map pin into a different genuinely verified ward updates ward & zone
    fireEvent.click(screen.getByRole('button', { name: /Select Map Point/i }));
    await waitFor(() => {
      expect(wardSelect.value).toBe('w-1');
      expect(zoneSelect.value).toBe('z-1');
    });

    // Switch back to W-03 manually and verify zone_id z-2 is persisted on submit
    fireEvent.change(zoneSelect, { target: { value: '' } });
    fireEvent.change(wardSelect, { target: { value: 'w-3' } });
    expect(zoneSelect.value).toBe('z-2');

    fireEvent.click(screen.getByRole('button', { name: /Review Complaint/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Submit Complaint/i }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          ward_id: 'w-3',
          zone_id: 'z-2',
        }),
      );
    });
    expect(await screen.findByRole('button', { name: /Track This Complaint/i })).toBeInTheDocument();
  });

  it('shows GPS accuracy, warns clearly on coarse network/IP fixes (> 1000 m), and handles timeout cleanly', async () => {
    vi.spyOn(complaintService, 'listCategories').mockResolvedValue({ data: [], error: null });
    vi.spyOn(wardService, 'listZones').mockResolvedValue({ data: [], error: null });
    vi.spyOn(wardService, 'listWards').mockResolvedValue({ data: [], error: null });
    vi.spyOn(locationService, 'reverseGeocode').mockResolvedValue({
      address: 'Virudhachalam - Tholudur Road, Tittakudi, Cuddalore, Tamil Nadu, India',
      city: 'Tittakudi',
      street: 'Virudhachalam - Tholudur Road',
      district: 'Cuddalore',
      state: 'Tamil Nadu',
    });
    vi.spyOn(locationService, 'resolveWardAndZone').mockResolvedValue({
      verified: false,
      wardId: null,
      wardCode: null,
      wardName: null,
      zoneId: null,
      zoneCode: null,
      zoneName: null,
      confidence: 0,
      requiresStaffVerification: true,
      status: 'unverified_outside_boundaries',
      message: 'Coordinates fall outside supported municipal ward boundaries.',
    });

    const captureSpy = vi
      .spyOn(locationService, 'captureBrowserLocation')
      // 1st click: geolocation timeout
      .mockResolvedValueOnce({
        latitude: null,
        longitude: null,
        accuracy: null,
        isApproximate: false,
        permissionDenied: false,
        error:
          'Location request timed out after 15 seconds while acquiring a GPS fix. Try again, or use address search, map pin, or manual ward selection.',
      })
      // 2nd click: coarse IP/network location (> 1000 m)
      .mockResolvedValueOnce({
        latitude: 11.4022,
        longitude: 79.1211,
        accuracy: 18500,
        isApproximate: true,
        permissionDenied: false,
        error: null,
      })
      // 3rd click: accurate GPS fix (<= 1000 m)
      .mockResolvedValueOnce({
        latitude: 12.9752,
        longitude: 77.5901,
        accuracy: 22,
        isApproximate: false,
        permissionDenied: false,
        error: null,
      });

    render(
      <AuthContext.Provider value={makeAuth('citizen')}>
        <MemoryRouter>
          <SubmitComplaintPage />
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    fireEvent.change(screen.getByLabelText('Complaint Title'), {
      target: { value: 'Broken streetlight pole' },
    });
    fireEvent.change(screen.getByLabelText('Detailed Description'), {
      target: { value: 'Streetlight pole leaning dangerously near junction.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Continue to Location/i }));

    // 1. Timeout surfaces clean error without blocking manual selection
    const gpsBtn = await screen.findByRole('button', { name: /Use My Current Location/i });
    fireEvent.click(gpsBtn);
    expect(await screen.findByText(/timed out after 15 seconds/i)).toBeInTheDocument();
    expect(screen.queryByTestId('gps-accuracy-warning')).not.toBeInTheDocument();

    // 2. Coarse fix (> 1000 m) shows approximate label & warning, never precise GPS
    fireEvent.click(gpsBtn);
    const approxWarn = await screen.findByTestId('gps-accuracy-warning');
    expect(approxWarn).toHaveTextContent(/Approximate location detected/i);
    expect(approxWarn).toHaveTextContent(/Address Search/i);
    expect(screen.getByText(/11\.40220, 79\.12110.*±18500 m.*Approximate Location/)).toBeInTheDocument();
    expect(screen.queryByText(/• GPS$/)).not.toBeInTheDocument();

    // 3. Accurate fix (<= 1000 m) clears warning and shows ±22 m GPS accuracy
    fireEvent.click(gpsBtn);
    await waitFor(() => {
      expect(screen.getByText(/12\.97520, 77\.59010 • ±22 m • GPS/)).toBeInTheDocument();
    });
    expect(screen.queryByTestId('gps-accuracy-warning')).not.toBeInTheDocument();
    expect(captureSpy).toHaveBeenCalledTimes(3);
  });
});
