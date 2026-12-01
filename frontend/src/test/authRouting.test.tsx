import { useState, type ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Session, User } from '@supabase/supabase-js';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '@/App';
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext';
import { ROLE_HOME_ROUTE } from '@/lib/constants';
import { authService } from '@/services/authService';
import type { UserProfile, UserRole } from '@/types';

vi.mock('@/services/complaintService', () => ({
  complaintService: {
    listMyComplaints: vi.fn().mockResolvedValue({ data: [], error: null }),
    listScopedComplaints: vi.fn().mockResolvedValue({ data: [], error: null }),
    listAssignedComplaints: vi.fn().mockResolvedValue({ data: [], error: null }),
    listDepartmentComplaints: vi.fn().mockResolvedValue({ data: [], error: null }),
    listComplaintHistory: vi.fn().mockResolvedValue({ data: [], error: null }),
    listEscalations: vi.fn().mockResolvedValue({ data: [], error: null }),
  },
}));

vi.mock('@/services/analyticsService', () => ({
  analyticsService: {
    getOverviewMetrics: vi.fn().mockResolvedValue({
      data: { totalComplaints: 0, openComplaints: 0, resolvedComplaints: 0, activeDepartments: 0 },
      error: null,
    }),
  },
}));

vi.mock('@/services/aiAnalysisService', () => ({
  aiAnalysisService: {
    checkHealth: vi.fn().mockResolvedValue({
      data: {
        status: 'ok',
        service: 'SmartCivic AI Service',
        environment: 'test',
        modules: { ai_analysis: 'configured' },
      },
      error: null,
    }),
  },
}));

vi.mock('@/services/notificationService', () => ({
  notificationService: {
    listForUser: vi.fn().mockResolvedValue({ data: [], error: null }),
    markAsRead: vi.fn().mockResolvedValue({ data: null, error: null }),
    subscribeToUserNotifications: vi.fn().mockReturnValue(() => undefined),
  },
}));

function makeProfile(role: UserRole): UserProfile {
  return {
    id: `user-${role}`,
    full_name: `Test ${role}`,
    email: `${role}@smartcivic.gov`,
    phone: '+1-555-0100',
    role,
    profile_image: null,
    officer:
      role === 'officer' || role === 'department_head' || role === 'supervisor'
        ? {
            id: `off-${role}`,
            user_id: `user-${role}`,
            department_id: 'dept-1',
            ward_id: role === 'officer' ? 'ward-1' : null,
            zone_id: 'zone-1',
            designation: 'Municipal Staff',
            availability_status: 'available',
            escalation_supervisor_id: null,
            is_active: true,
          }
        : null,
  };
}

function makeSession(role: UserRole): Session {
  return {
    access_token: 'mock-access-token',
    refresh_token: 'mock-refresh-token',
    expires_in: 3600,
    token_type: 'bearer',
    user: { id: `user-${role}`, email: `${role}@smartcivic.gov` } as User,
  };
}

function renderWithAuth(
  initialEntries: string[],
  overrides: Partial<AuthContextValue> = {},
  children: ReactNode = <AppRoutes />,
) {
  const defaultValue: AuthContextValue = {
    session: null,
    user: null,
    profile: null,
    isLoading: false,
    isConfigured: true,
    authError: null,
    isPasswordRecovery: false,
    sessionExpiredMessage: null,
    clearSessionExpiredMessage: vi.fn(),
    signIn: vi.fn().mockResolvedValue({ error: null, profile: null }),
    signUp: vi.fn().mockResolvedValue({ error: null, needsEmailConfirmation: false }),
    signOut: vi.fn().mockResolvedValue(undefined),
    refreshProfile: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };

  return render(
    <AuthContext.Provider value={defaultValue}>
      <MemoryRouter initialEntries={initialEntries}>{children}</MemoryRouter>
    </AuthContext.Provider>,
  );
}

describe('Authentication, Role Redirects & Route Guards', () => {
  it('redirects unauthenticated users from protected portals to /login', async () => {
    renderWithAuth(['/admin']);
    expect(await screen.findByText('Sign In to SmartCivic AI')).toBeInTheDocument();
  });

  it('redirects authenticated users away from /login and /register to their role home', async () => {
    const profile = makeProfile('officer');
    renderWithAuth(['/login'], {
      session: makeSession('officer'),
      user: makeSession('officer').user,
      profile,
    });
    expect(await screen.findByRole('heading', { name: 'Officer Dashboard' })).toBeInTheDocument();
  });

  it('blocks unauthorized roles and redirects to /unauthorized', async () => {
    const citizenProfile = makeProfile('citizen');
    renderWithAuth(['/admin'], {
      session: makeSession('citizen'),
      user: makeSession('citizen').user,
      profile: citizenProfile,
    });
    expect(await screen.findByRole('heading', { name: 'Access Restricted' })).toBeInTheDocument();
    expect(screen.getByText(/Citizen/)).toBeInTheDocument();
  });

  it('allows admin access to /admin and blocks officer from /admin', async () => {
    const officerProfile = makeProfile('officer');
    const { unmount } = renderWithAuth(['/admin'], {
      session: makeSession('officer'),
      user: makeSession('officer').user,
      profile: officerProfile,
    });
    expect(await screen.findByRole('heading', { name: 'Access Restricted' })).toBeInTheDocument();
    unmount();

    const adminProfile = makeProfile('admin');
    renderWithAuth(['/admin'], {
      session: makeSession('admin'),
      user: makeSession('admin').user,
      profile: adminProfile,
    });
    expect(
      await screen.findByRole('heading', { name: 'Admin Control Center' }),
    ).toBeInTheDocument();
  });

  it.each<UserRole>(['citizen', 'officer', 'department_head', 'supervisor', 'admin'])(
    'redirects %s after login to its verified dashboard',
    async (role) => {
      const targetProfile = makeProfile(role);
      const targetSession = makeSession(role);

      function StatefulAuthHarness() {
        const [session, setSession] = useState<Session | null>(null);
        const [profile, setProfile] = useState<UserProfile | null>(null);

        const value: AuthContextValue = {
          session,
          user: session?.user ?? null,
          profile,
          isLoading: false,
          isConfigured: true,
          authError: null,
          isPasswordRecovery: false,
          sessionExpiredMessage: null,
          clearSessionExpiredMessage: vi.fn(),
          signIn: async () => {
            setSession(targetSession);
            setProfile(targetProfile);
            return { error: null, profile: targetProfile };
          },
          signUp: vi.fn().mockResolvedValue({ error: null, needsEmailConfirmation: false }),
          signOut: vi.fn().mockResolvedValue(undefined),
          refreshProfile: vi.fn().mockResolvedValue(undefined),
        };

        return (
          <AuthContext.Provider value={value}>
            <MemoryRouter initialEntries={['/login']}>
              <AppRoutes />
            </MemoryRouter>
          </AuthContext.Provider>
        );
      }

      render(<StatefulAuthHarness />);

      fireEvent.change(screen.getByLabelText('Email Address'), {
        target: { value: `${role}@smartcivic.gov` },
      });
      fireEvent.change(screen.getByLabelText('Password'), {
        target: { value: 'SmartCivic!2026' },
      });

      const signInButtons = screen.getAllByRole('button', { name: 'Sign In' });
      const submitBtn = signInButtons.find((btn) => btn.getAttribute('type') === 'submit');
      expect(submitBtn).toBeDefined();
      fireEvent.click(submitBtn!);

      const expectedHeadingByRole: Record<UserRole, RegExp> = {
        citizen: /Welcome, Test citizen/i,
        officer: /^Officer Dashboard$/i,
        department_head: /^Department Dashboard$/i,
        supervisor: /^Supervisor Console$/i,
        admin: /^Admin Control Center$/i,
      };

      expect(
        await screen.findByRole('heading', { name: expectedHeadingByRole[role] }),
      ).toBeInTheDocument();
      expect(ROLE_HOME_ROUTE[role]).toBeTruthy();
    },
  );

  it('supports citizen registration, password match validation, and email verification resend', async () => {
    const signUpMock = vi
      .fn()
      .mockResolvedValue({ error: null, needsEmailConfirmation: true });
    const resendSpy = vi
      .spyOn(authService, 'resendConfirmationEmail')
      .mockResolvedValue({ data: null, error: null });

    renderWithAuth(['/register'], { signUp: signUpMock });

    // Verify no role selector exists in public citizen registration
    expect(screen.queryByLabelText(/role/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Full Name'), {
      target: { value: 'Aarav Citizen' },
    });
    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'aarav@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Phone Number'), {
      target: { value: '+1-555-0101' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'secret123' },
    });
    fireEvent.change(screen.getByLabelText('Confirm Password'), {
      target: { value: 'mismatch123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Citizen Account' }));

    expect(await screen.findByText('Passwords do not match.')).toBeInTheDocument();
    expect(signUpMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Confirm Password'), {
      target: { value: 'secret123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Citizen Account' }));

    await waitFor(() => {
      expect(signUpMock).toHaveBeenCalledWith({
        email: 'aarav@example.com',
        password: 'secret123',
        fullName: 'Aarav Citizen',
        phone: '+1-555-0101',
      });
    });

    expect(await screen.findByText('Verify your email address')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resend Verification Email' }));
    await waitFor(() => {
      expect(resendSpy).toHaveBeenCalledWith('aarav@example.com');
    });
  });

  it('handles forgot password request and displays expired session message on login', async () => {
    const resetSpy = vi
      .spyOn(authService, 'requestPasswordReset')
      .mockResolvedValue({ data: null, error: null });

    const { unmount } = renderWithAuth(['/forgot-password']);
    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'citizen@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send Password Reset Link' }));

    await waitFor(() => {
      expect(resetSpy).toHaveBeenCalledWith('citizen@example.com');
    });
    expect(await screen.findByText('Recovery email dispatched')).toBeInTheDocument();
    unmount();

    renderWithAuth(['/login'], {
      sessionExpiredMessage: 'Your session has expired. Please sign in again.',
    });
    expect(
      await screen.findByText('Your session has expired. Please sign in again.'),
    ).toBeInTheDocument();
  });
});
