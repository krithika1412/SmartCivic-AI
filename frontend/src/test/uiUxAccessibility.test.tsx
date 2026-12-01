import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Session, User } from '@supabase/supabase-js';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { LoadingState } from '@/components/common/LoadingState';
import { SlaBadge } from '@/components/common/SlaBadge';
import { AppShell } from '@/components/layout/AppShell';
import { Sidebar } from '@/components/layout/Sidebar';
import { InfoTooltip } from '@/components/ui/tooltip';
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext';
import type { UserProfile } from '@/types';

vi.mock('@/services/notificationService', () => ({
  notificationService: {
    listForUser: vi.fn().mockResolvedValue({ data: [], error: null }),
    subscribeToUserNotifications: vi.fn().mockReturnValue(() => {}),
  },
}));

function buildAuthValue(profile: UserProfile): AuthContextValue {
  return {
    user: { id: profile.id, email: profile.email } as User,
    session: null as Session | null,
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

describe('Prompt 18 — GovTech UI/UX & Accessibility Improvements', () => {
  afterEach(() => {
    cleanup();
  });

  it('LoadingState renders accessible status region and skeleton shimmer placeholders', () => {
    const { container, rerender } = render(
      <LoadingState message="Loading department queue..." variant="dashboard" />,
    );
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByText('Loading department queue...')).toBeInTheDocument();
    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThanOrEqual(4);

    rerender(<LoadingState message="Loading spinner only..." variant="spinner" />);
    expect(screen.getByText('Loading spinner only...')).toBeInTheDocument();
    expect(container.querySelectorAll('.animate-pulse').length).toBe(0);
  });

  it('InfoTooltip reveals accessible tooltip on keyboard focus and hides on blur', () => {
    render(
      <InfoTooltip
        label="SLA Violation Rate info"
        content="Percentage of SLA-tracked complaints breached."
      />,
    );

    const trigger = screen.getByRole('button', { name: 'SLA Violation Rate info' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    fireEvent.focus(trigger);
    const tip = screen.getByRole('tooltip');
    expect(tip).toHaveTextContent('Percentage of SLA-tracked complaints breached.');

    fireEvent.blur(trigger);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('ConfirmDialog dismisses on Escape and backdrop click unless loading', () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();

    const { rerender } = render(
      <ConfirmDialog
        open
        title="Remove Mapping?"
        description="This action stops ward-level auto routing."
        variant="destructive"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('dialog'));
    expect(onCancel).toHaveBeenCalledTimes(2);

    rerender(
      <ConfirmDialog
        open
        title="Remove Mapping?"
        description="This action stops ward-level auto routing."
        variant="destructive"
        isLoading
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it('SlaBadge computes overdue, due-soon, remaining days, SLA Met, and SLA Breached', () => {
    const nowMs = new Date('2026-12-01T12:00:00Z').getTime();

    const { rerender } = render(
      <SlaBadge dueAt="2026-12-01T09:00:00Z" status="in_progress" nowMs={nowMs} />,
    );
    expect(screen.getByText('SLA Overdue (3h)')).toBeInTheDocument();

    rerender(<SlaBadge dueAt="2026-12-01T15:30:00Z" status="assigned" nowMs={nowMs} />);
    expect(screen.getByText('Due in 4h')).toBeInTheDocument();

    rerender(<SlaBadge dueAt="2026-12-03T18:00:00Z" status="triaged" nowMs={nowMs} />);
    expect(screen.getByText('2d left')).toBeInTheDocument();

    rerender(
      <SlaBadge
        dueAt="2026-12-01T18:00:00Z"
        status="resolved"
        resolvedAt="2026-12-01T16:00:00Z"
        nowMs={nowMs}
      />,
    );
    expect(screen.getByText('SLA Met')).toBeInTheDocument();

    rerender(
      <SlaBadge
        dueAt="2026-12-01T18:00:00Z"
        status="closed"
        resolvedAt="2026-12-01T20:00:00Z"
        nowMs={nowMs}
      />,
    );
    expect(screen.getByText('SLA Breached')).toBeInTheDocument();
  });

  it('AppShell includes skip link, semantic main region, and TopNav Escape dismissal', () => {
    const profile: UserProfile = {
      id: 'user-1',
      email: 'officer@smartcivic.gov',
      full_name: 'Officer A',
      role: 'officer',
      created_at: '2026-12-01T00:00:00Z',
    };

    render(
      <MemoryRouter initialEntries={['/officer']}>
        <AuthContext.Provider value={buildAuthValue(profile)}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/officer" element={<div>Officer Content</div>} />
            </Route>
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    const skipLink = screen.getByRole('link', { name: 'Skip to main content' });
    expect(skipLink).toHaveAttribute('href', '#main-content');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
    expect(screen.getByText('SmartCivic AI Portal')).toBeInTheDocument();

    const notifButton = screen.getByRole('button', { name: 'Toggle notifications' });
    expect(notifButton).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(notifButton);
    expect(notifButton).toHaveAttribute('aria-expanded', 'true');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(notifButton).toHaveAttribute('aria-expanded', 'false');
  });

  it('Sidebar mobile drawer closes on Escape key', () => {
    const onClose = vi.fn();
    render(
      <MemoryRouter>
        <Sidebar role="citizen" isOpen onClose={onClose} />
      </MemoryRouter>,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
