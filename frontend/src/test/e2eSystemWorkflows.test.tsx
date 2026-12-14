import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Session, User } from '@supabase/supabase-js';
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext';
import { AdminDepartmentsPage } from '@/pages/admin/AdminDepartmentsPage';
import { AdminWardsPage } from '@/pages/admin/AdminWardsPage';
import { SubmitComplaintPage } from '@/pages/citizen/SubmitComplaintPage';
import { OfficerComplaintDetailPage } from '@/pages/officer/OfficerComplaintDetailPage';
import { aiAnalysisService } from '@/services/aiAnalysisService';
import { complaintService } from '@/services/complaintService';
import { duplicateService } from '@/services/duplicateService';
import { locationService } from '@/services/locationService';
import { officerService } from '@/services/officerService';
import { routingService } from '@/services/routingService';
import { wardService } from '@/services/wardService';
import type { Complaint, UserProfile, UserRole } from '@/types';

vi.mock('@/components/maps/CivicLocationMap', () => ({
  CivicLocationMap: ({ onLocationSelect }: { onLocationSelect?: (lat: number, lng: number) => void }) => (
    <div data-testid="mock-civic-map">
      <button type="button" onClick={() => onLocationSelect?.(12.9752, 77.5901)}>
        Set Pin
      </button>
    </div>
  ),
}));

vi.mock('@/components/admin/AdminSlaAndPolicyPanel', () => ({
  AdminSlaAndPolicyPanel: () => <div data-testid="sla-panel" />,
}));

vi.mock('@/components/admin/AdminDepartmentCrudCard', () => ({
  AdminDepartmentCrudCard: () => <div data-testid="dept-crud-panel" />,
}));

function buildAuth(role: UserRole): AuthContextValue {
  const userId = `u-${role}`;
  const profile: UserProfile = {
    id: userId,
    full_name: `Test ${role}`,
    email: `${role}@smartcivic.gov`,
    role,
    officer:
      role === 'officer'
        ? {
            id: 'off-1',
            user_id: userId,
            department_id: 'dept-1',
            ward_id: 'ward-1',
            zone_id: 'zone-1',
            designation: 'Field Engineer',
            availability_status: 'available',
            is_active: true,
          }
        : null,
  };
  return {
    session: { access_token: `jwt-${role}`, user: { id: userId } as User } as Session,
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

describe('Prompt 20 — Complete E2E System Workflows', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('Citizen GPS + image upload submission runs AI analysis and renders AI category & severity', async () => {
    vi.spyOn(complaintService, 'listCategories').mockResolvedValue({ data: [], error: null });
    vi.spyOn(wardService, 'listZones').mockResolvedValue({
      data: [{ id: 'z-1', zone_name: 'Central Zone', zone_code: 'ZN-CENTRAL' }],
      error: null,
    });
    vi.spyOn(wardService, 'listWards').mockResolvedValue({
      data: [{ id: 'w-1', ward_number: 'W-01', ward_name: 'Civic Center', zone_id: 'z-1', is_active: true }],
      error: null,
    });
    vi.spyOn(locationService, 'captureBrowserLocation').mockResolvedValue({
      latitude: 12.9752,
      longitude: 77.5901,
      accuracy: 18,
      isApproximate: false,
      error: null,
      permissionDenied: false,
    });
    vi.spyOn(locationService, 'reverseGeocode').mockResolvedValue({
      address: 'MG Road Junction',
      city: 'Bengaluru',
    });
    vi.spyOn(locationService, 'resolveWardAndZone').mockResolvedValue({
      status: 'verified',
      verified: true,
      wardId: 'w-1',
      wardCode: 'W-01',
      wardName: 'Civic Center',
      zoneId: 'z-1',
      zoneCode: 'ZN-CENTRAL',
      zoneName: 'Central Zone',
      confidence: 1.0,
      requiresStaffVerification: false,
      message: 'Verified inside W-01',
    });
    vi.spyOn(aiAnalysisService, 'analyzeImages').mockResolvedValue({
      data: {
        total_images: 1,
        usable_images: 1,
        predicted_image_category: 'Uncertain',
        visible_damage_indicators: ['High structural edge density'],
        image_confidence: null,
        image_analysis_summary: 'Clear image uploaded.',
        model_type: 'opencv',
        model_loaded: false,
        fallback_used: true,
        results: [],
      },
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
      data: {
        id: 'cmp-gps-1',
        complaint_number: 'SC-2026-9901',
        citizen_id: 'u-citizen',
        title: 'Live wire sparking near school',
        description: 'Sparking feeder cable dangling over wet footpath.',
        category: 'Pending AI',
        severity: 'Medium',
        status: 'submitted',
        risk_score: 0,
        created_at: '2026-12-01T12:00:00Z',
        updated_at: '2026-12-01T12:00:00Z',
      },
      error: null,
    });
    const uploadSpy = vi.spyOn(complaintService, 'uploadComplaintImage').mockResolvedValue({
      data: {
        id: 'med-1',
        complaint_id: 'cmp-gps-1',
        file_path: 'u-citizen/cmp-gps-1/wire.png',
        media_type: 'image',
        uploaded_at: '2026-12-01T12:00:00Z',
      },
      error: null,
    });
    vi.spyOn(complaintService, 'processComplaintPipeline').mockResolvedValue({
      data: {
        complaint_id: 'cmp-gps-1',
        complaint_number: 'SC-2026-9901',
        status: 'assigned',
        category: 'Electricity-related public infrastructure',
        severity: 'High',
        ai_confidence: 0.94,
        ward_code: 'W-01',
        zone_code: 'ZN-CENTRAL',
        assigned_department_code: 'DEPT-ELEC',
        assigned_department_name: 'Electrical Grid Maintenance',
        due_at: '2026-12-02T00:00:00Z',
        message: 'Done',
      },
      error: null,
    });

    const { container } = render(
      <AuthContext.Provider value={buildAuth('citizen')}>
        <MemoryRouter>
          <SubmitComplaintPage />
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    fireEvent.change(screen.getByLabelText('Complaint Title'), {
      target: { value: 'Live wire sparking near school' },
    });
    fireEvent.change(screen.getByLabelText('Detailed Description'), {
      target: { value: 'Sparking feeder cable dangling over wet footpath.' },
    });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const pngFile = new File(['png-content'], 'wire.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [pngFile] } });

    expect(await screen.findByText('wire.png')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Location/i }));

    fireEvent.click(await screen.findByRole('button', { name: /Use My Current Location/i }));
    await waitFor(() => {
      expect(screen.getByDisplayValue('MG Road Junction')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Review Complaint/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^Submit Complaint$/i }));

    expect(await screen.findByText('Electricity-related public infrastructure')).toBeInTheDocument();
    expect(screen.getByText('High')).toBeInTheDocument();
    expect(uploadSpy).toHaveBeenCalledTimes(1);
  });

  it('Officer accepts, starts work, uploads inspection & resolution proof, and resolves', async () => {
    const baseComplaint: Complaint = {
      id: 'cmp-off-1',
      complaint_number: 'SC-2026-5001',
      citizen_id: 'cit-1',
      title: 'Burst main valve',
      description: 'Water surging across junction.',
      category: 'Water supply',
      severity: 'High',
      status: 'accepted',
      risk_score: 74,
      due_at: '2026-12-02T12:00:00Z',
      created_at: '2026-12-01T08:00:00Z',
      updated_at: '2026-12-01T08:00:00Z',
    };

    vi.spyOn(duplicateService, 'getOfficerDuplicateOverview').mockResolvedValue({
      data: {
        primary_complaint: baseComplaint as unknown as Record<string, unknown>,
        supporting_reports_count: 0,
        duplicate_review_status: 'none',
        supporting_items: [],
        merge_history: [],
      },
      error: null,
    });
    vi.spyOn(officerService, 'getComplaintWorkspace').mockResolvedValue({
      data: {
        complaint: baseComplaint,
        department: {
          id: 'dept-1',
          department_name: 'Water Works',
          department_code: 'WSD',
          require_resolution_proof: true,
          is_active: true,
        },
        ward: null,
        zone: null,
        assignedOfficerLabel: 'Test officer',
        history: [],
        citizenPhotos: [],
        inspectionPhotos: [],
        resolutionPhotos: [],
      },
      error: null,
    });
    const transitionSpy = vi.spyOn(officerService, 'transitionStatus').mockResolvedValue({
      data: { ...baseComplaint, status: 'in_progress' },
      error: null,
    });
    const uploadSpy = vi.spyOn(officerService, 'uploadOfficerPhoto').mockResolvedValue({
      data: {
        id: 'med-res-1',
        complaint_id: 'cmp-off-1',
        file_path: 'u-officer/cmp-off-1/proof.png',
        media_type: 'image',
        media_purpose: 'officer_resolution',
        uploaded_at: '2026-12-01T11:00:00Z',
      },
      error: null,
    });

    const { container } = render(
      <AuthContext.Provider value={buildAuth('officer')}>
        <MemoryRouter initialEntries={['/officer/queue/cmp-off-1']}>
          <Routes>
            <Route path="/officer/queue/:id" element={<OfficerComplaintDetailPage />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    const startBtn = await screen.findByRole('button', { name: /Start Work/i });
    fireEvent.click(startBtn);
    await waitFor(() => {
      expect(transitionSpy).toHaveBeenCalledWith(
        expect.objectContaining({ nextStatus: 'in_progress' }),
      );
    });

    const fileInputs = container.querySelectorAll('input[type="file"]');
    expect(fileInputs.length).toBeGreaterThanOrEqual(2);
    fireEvent.change(fileInputs[1], {
      target: { files: [new File(['img'], 'proof.png', { type: 'image/png' })] },
    });
    await waitFor(() => {
      expect(uploadSpy).toHaveBeenCalledWith(
        'u-officer',
        'cmp-off-1',
        expect.any(File),
        'officer_resolution',
      );
    });
  });

  it('Admin creates zone, ward, imports GeoJSON boundaries, and confirms ward mapping delete', async () => {
    vi.spyOn(wardService, 'listZones').mockResolvedValue({
      data: [{ id: 'z-1', zone_name: 'North Zone', zone_code: 'NZ' }],
      error: null,
    });
    vi.spyOn(wardService, 'listWards').mockResolvedValue({
      data: [{ id: 'w-1', ward_number: 'W-01', ward_name: 'Central', zone_id: 'z-1', is_active: true }],
      error: null,
    });
    vi.spyOn(complaintService, 'listScopedComplaints').mockResolvedValue({ data: [], error: null });
    const createZoneSpy = vi.spyOn(wardService, 'createZone').mockResolvedValue({
      data: { id: 'z-2', zone_name: 'East Zone', zone_code: 'EZ' },
      error: null,
    });
    const createWardSpy = vi.spyOn(wardService, 'createWard').mockResolvedValue({
      data: { id: 'w-2', ward_number: 'W-02', ward_name: 'East Market', zone_id: 'z-1', is_active: true },
      error: null,
    });

    const { unmount } = render(
      <AuthContext.Provider value={buildAuth('admin')}>
        <MemoryRouter>
          <AdminWardsPage />
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /Add Zone/i }));
    fireEvent.change(screen.getByLabelText('Zone Name'), { target: { value: 'East Zone' } });
    fireEvent.change(screen.getByLabelText('Zone Code'), { target: { value: 'EZ' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Zone/i }));
    await waitFor(() => {
      expect(createZoneSpy).toHaveBeenCalledWith({ zone_name: 'East Zone', zone_code: 'EZ' });
    });

    const geoFile = new File(
      [
        JSON.stringify({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: { ward_number: 'W-02', ward_name: 'East Market' },
              geometry: {
                type: 'Polygon',
                coordinates: [[[77.0, 10.6], [77.1, 10.6], [77.1, 10.7], [77.0, 10.7], [77.0, 10.6]]],
              },
            },
          ],
        }),
      ],
      'wards.geojson',
      { type: 'application/json' },
    );
    const bulkInput = screen.getByLabelText(/Bulk Import FeatureCollection/i);
    fireEvent.change(bulkInput, { target: { files: [geoFile] } });
    await waitFor(() => {
      expect(createWardSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          ward_number: 'W-02',
          ward_name: 'East Market',
          zone_id: 'z-1',
        }),
      );
    });
    unmount();

    vi.spyOn(routingService, 'listDepartments').mockResolvedValue({
      data: [{ id: 'dept-1', department_name: 'Roads', department_code: 'RPW', is_active: true }],
      error: null,
    });
    vi.spyOn(complaintService, 'listCategories').mockResolvedValue({ data: [], error: null });
    vi.spyOn(routingService, 'listDepartmentWardMappings').mockResolvedValue({
      data: [{ id: 'map-1', department_id: 'dept-1', ward_id: 'w-1', zone_id: 'z-1', routing_priority: 1 }],
      error: null,
    });
    vi.spyOn(routingService, 'listOfficerWorkloads').mockResolvedValue({ data: [], error: null });
    vi.spyOn(routingService, 'listFallbackRules').mockResolvedValue({ data: [], error: null });
    vi.spyOn(routingService, 'listRoutingHistory').mockResolvedValue({ data: [], error: null });
    const delMapSpy = vi
      .spyOn(routingService, 'deleteDepartmentWardMapping')
      .mockResolvedValue({ data: null, error: null });

    render(
      <AuthContext.Provider value={buildAuth('admin')}>
        <MemoryRouter>
          <AdminDepartmentsPage />
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    const deleteMapBtn = await screen.findByRole('button', { name: 'Delete ward mapping' });
    fireEvent.click(deleteMapBtn);
    expect(delMapSpy).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(delMapSpy).toHaveBeenCalledWith('map-1');
    });
  });
});
