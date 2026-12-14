import { afterEach, describe, expect, it, vi } from 'vitest';
import { governanceService } from '@/services/governanceService';
import type { ScopedOfficerSummary } from '@/lib/governanceMetrics';
import type { Complaint } from '@/types';

const sampleComplaint: Complaint = {
  id: 'cmp-assign-1',
  complaint_number: 'SC-2026-9901',
  citizen_id: 'cit-1',
  title: 'Asphalt cave-in near junction',
  description: 'Deep depression near main road crossing.',
  category: 'Roads and potholes',
  subcategory: 'Asphalt crack or cave-in',
  severity: 'Medium',
  status: 'triaged',
  routing_status: 'department_assigned',
  assigned_department_id: 'dept-roads',
  assigned_officer_id: null,
  ward_id: null,
  zone_id: null,
  risk_score: 52,
  created_at: '2026-12-14T08:00:00Z',
  updated_at: '2026-12-14T08:01:00Z',
};

const parentDeptOfficer: ScopedOfficerSummary = {
  id: 'off-krithika',
  user_id: 'u-krithika',
  department_id: 'dept-pwd',
  ward_id: 'w-01',
  zone_id: 'zn-central',
  designation: 'Junior Engineer',
  availability_status: 'available',
  is_active: true,
  full_name: 'Krithika',
  email: 'krithika@smartcivic.gov',
  role: 'officer',
  department_code: 'DEPT-PWD',
  department_name: 'Public Works & Infrastructure',
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('governanceService.assignOrReassignComplaint routing consistency', () => {
  it('calls authenticated FastAPI /assign endpoint with Bearer token and returns assigned complaint state', async () => {
    const updatedComplaint: Complaint = {
      ...sampleComplaint,
      status: 'assigned',
      routing_status: 'assigned',
      assigned_department_id: 'dept-roads',
      assigned_officer_id: 'off-krithika',
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          complaint: updatedComplaint,
          routing_status: 'assigned',
          assigned_department_id: 'dept-roads',
          assigned_officer_id: 'off-krithika',
          message: 'Assigned SC-2026-9901 to Krithika.',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const res = await governanceService.assignOrReassignComplaint({
      complaint: sampleComplaint,
      targetOfficer: parentDeptOfficer,
      actorUserId: 'head-user-1',
      reason: 'Assigned to field engineer under Public Works hierarchy.',
      accessToken: 'tok-dept-head',
    });

    expect(res.error).toBeNull();
    expect(res.data?.routing_status).toBe('assigned');
    expect(res.data?.assigned_department_id).toBe('dept-roads');
    expect(res.data?.assigned_officer_id).toBe('off-krithika');

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toContain('/api/v1/complaints/cmp-assign-1/assign');
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer tok-dept-head');
    expect(JSON.parse(String(init?.body))).toEqual({
      officer_id: 'off-krithika',
      reason: 'Assigned to field engineer under Public Works hierarchy.',
      pending_reassignment_id: null,
    });
  });

  it('rejects assignment cleanly when no active authenticated session token is available', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const res = await governanceService.assignOrReassignComplaint({
      complaint: sampleComplaint,
      targetOfficer: parentDeptOfficer,
      actorUserId: 'head-user-1',
      reason: 'Attempting unauthenticated assignment.',
      accessToken: '',
    });

    expect(res.data).toBeNull();
    expect(res.error).toMatch(/authenticated session/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
