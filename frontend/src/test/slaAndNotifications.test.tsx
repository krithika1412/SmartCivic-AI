import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, User } from '@supabase/supabase-js';
import { AdminSlaAndPolicyPanel } from '@/components/admin/AdminSlaAndPolicyPanel';
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext';
import { NotificationsPage } from '@/pages/shared/NotificationsPage';
import type { NotificationItem, UserProfile } from '@/types';

const mockListSlaRules = vi.fn();
const mockCreateSlaRule = vi.fn();
const mockDeleteSlaRule = vi.fn();
const mockListPolicies = vi.fn();
const mockUpsertPolicy = vi.fn();
const mockRunSweep = vi.fn();

vi.mock('@/services/slaService', () => ({
  slaService: {
    listSlaRules: (...args: unknown[]) => mockListSlaRules(...args),
    createOrUpdateSlaRule: (...args: unknown[]) => mockCreateSlaRule(...args),
    deleteSlaRule: (...args: unknown[]) => mockDeleteSlaRule(...args),
    listPolicies: (...args: unknown[]) => mockListPolicies(...args),
    upsertPolicy: (...args: unknown[]) => mockUpsertPolicy(...args),
    runSlaMonitorSweep: (...args: unknown[]) => mockRunSweep(...args),
  },
}));

let realtimeCallback: ((item: NotificationItem) => void) | null = null;
const mockListNotifs = vi.fn();
const mockMarkRead = vi.fn();
const mockMarkAllRead = vi.fn();

vi.mock('@/services/notificationService', () => ({
  notificationService: {
    listForUser: (...args: unknown[]) => mockListNotifs(...args),
    markAsRead: (...args: unknown[]) => mockMarkRead(...args),
    markAllAsRead: (...args: unknown[]) => mockMarkAllRead(...args),
    subscribeToUserNotifications: (_uid: string, cb: (item: NotificationItem) => void) => {
      realtimeCallback = cb;
      return () => {
        realtimeCallback = null;
      };
    },
  },
}));

function makeAuth(role: UserProfile['role'] = 'admin'): AuthContextValue {
  const profile: UserProfile = {
    id: 'user-1',
    full_name: 'Admin User',
    email: 'admin@civic.gov',
    role,
    created_at: '2026-11-01T10:00:00Z',
  };
  return {
    session: { access_token: 'tok-admin', user: { id: 'user-1' } as User } as Session,
    user: { id: 'user-1' } as User,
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
  mockListSlaRules.mockResolvedValue({
    data: [
      {
        id: 'rule-1',
        category: 'Roads and potholes',
        severity: 'High',
        department_id: 'dept-roads',
        priority_tier: 'priority',
        resolution_hours: 12,
        acknowledgement_hours: 2,
      },
    ],
    error: null,
  });
  mockListPolicies.mockResolvedValue({
    data: [
      {
        id: 'pol-1',
        policy_name: 'Default High Severity Policy',
        severity: 'High',
        unacknowledged_escalation_hours: 2,
        sla_warning_before_hours: 4,
        escalation_cooldown_hours: 6,
        auto_escalate_high_severity: true,
        notify_in_app: true,
        notify_email: false,
        is_active: true,
      },
    ],
    error: null,
  });
  mockCreateSlaRule.mockResolvedValue({ data: { id: 'rule-2' }, error: null });
  mockUpsertPolicy.mockResolvedValue({ data: { id: 'pol-2' }, error: null });
  mockRunSweep.mockResolvedValue({
    data: {
      checked_complaints: 4,
      unacknowledged_escalations: 1,
      sla_warnings: 1,
      overdue_breaches: 1,
      overdue_escalations: 1,
      feedback_requests: 0,
      notifications_dispatched: 5,
      ran_at: '2026-12-01T15:00:00Z',
    },
    error: null,
  });
  mockListNotifs.mockResolvedValue({
    data: [
      {
        id: 'n1',
        user_id: 'user-1',
        complaint_id: 'cmp-1',
        title: 'AI Analysis Completed: SC-2026-1001',
        message: 'Classified as Roads and potholes (High).',
        notification_type: 'info',
        is_read: false,
        created_at: '2026-12-01T10:00:00Z',
      },
    ],
    error: null,
  });
  mockMarkAllRead.mockResolvedValue({ data: null, error: null });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  realtimeCallback = null;
});

describe('AdminSlaAndPolicyPanel', () => {
  it('saves configurable SLA rules, escalation policies, and executes SLA monitor sweep', async () => {
    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth('admin')}>
          <AdminSlaAndPolicyPanel
            departments={[
              {
                id: 'dept-roads',
                department_name: 'Roads & Public Works',
                department_code: 'RPW',
                is_active: true,
              },
            ]}
            categories={[
              {
                id: 'cat-1',
                category_name: 'Roads and potholes',
                subcategories: ['Deep pothole'],
                active: true,
              },
            ]}
          />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Resolve ≤ 12h')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Add SLA Rule/i }));
    await waitFor(() => {
      expect(mockCreateSlaRule).toHaveBeenCalledWith(
        expect.objectContaining({
          category: 'Roads and potholes',
          severity: 'High',
          resolution_hours: 24,
        }),
      );
    });

    fireEvent.change(screen.getByLabelText('Policy name'), {
      target: { value: 'Electrical Critical Policy' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Save Policy/i }));
    await waitFor(() => {
      expect(mockUpsertPolicy).toHaveBeenCalledWith(
        expect.objectContaining({
          policy_name: 'Electrical Critical Policy',
          notify_in_app: true,
        }),
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /Run SLA Monitor Sweep/i }));
    await waitFor(() => {
      expect(mockRunSweep).toHaveBeenCalledWith('tok-admin');
    });
  });
});

describe('NotificationsPage Realtime Updates', () => {
  it('renders notifications, appends Realtime incoming alerts, and supports Mark All Read', async () => {
    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth('citizen')}>
          <NotificationsPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('AI Analysis Completed: SC-2026-1001')).toBeInTheDocument();
    });

    // Simulate incoming Supabase Realtime notification
    realtimeCallback?.({
      id: 'n2',
      user_id: 'user-1',
      complaint_id: 'cmp-1',
      title: 'Feedback Requested: SC-2026-1001',
      message: 'Please rate your resolved complaint.',
      notification_type: 'feedback_request',
      is_read: false,
      created_at: '2026-12-01T12:00:00Z',
    });

    expect(await screen.findByText('Feedback Requested: SC-2026-1001')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Mark All Read/i }));
    await waitFor(() => {
      expect(mockMarkAllRead).toHaveBeenCalledWith('user-1');
    });
  });
});
