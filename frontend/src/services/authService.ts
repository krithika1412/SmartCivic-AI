import type { Session, User } from '@supabase/supabase-js';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import type {
  OfficerAvailability,
  OfficerProfile,
  ServiceResult,
  UserProfile,
  UserRole,
} from '@/types';

const VALID_ROLES: UserRole[] = ['citizen', 'officer', 'department_head', 'supervisor', 'admin'];

function normalizeDbRole(value: unknown): UserRole {
  if (typeof value === 'string' && VALID_ROLES.includes(value as UserRole)) {
    return value as UserRole;
  }
  return 'citizen';
}

function buildSafeCitizenFallback(user: User): UserProfile {
  const metadata = user.user_metadata ?? {};
  return {
    id: user.id,
    email: user.email ?? '',
    full_name:
      (typeof metadata.full_name === 'string' && metadata.full_name) ||
      user.email?.split('@')[0] ||
      'Civic User',
    // Never trust client-supplied metadata for privileged roles
    role: 'citizen',
    phone: typeof metadata.phone === 'string' ? metadata.phone : null,
    profile_image: null,
    created_at: user.created_at,
    officer: null,
  };
}

export const authService = {
  isConfigured(): boolean {
    return isSupabaseConfigured;
  },

  async getSession(): Promise<ServiceResult<Session>> {
    if (!supabase) {
      return {
        data: null,
        error: 'Supabase credentials are not configured in frontend/.env.',
        isUnconfigured: true,
      };
    }

    const { data, error } = await supabase.auth.getSession();
    if (error) {
      return { data: null, error: error.message };
    }
    return { data: data.session, error: null };
  },

  async signInWithPassword(email: string, password: string): Promise<ServiceResult<Session>> {
    if (!supabase) {
      return {
        data: null,
        error: 'Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY to frontend/.env.',
        isUnconfigured: true,
      };
    }

    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      return { data: null, error: error.message };
    }
    return { data: data.session, error: null };
  },

  async signUp(params: {
    email: string;
    password: string;
    fullName: string;
    phone?: string;
  }): Promise<ServiceResult<{ user: User | null; session: Session | null }>> {
    if (!supabase) {
      return {
        data: null,
        error: 'Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY to frontend/.env.',
        isUnconfigured: true,
      };
    }

    const { data, error } = await supabase.auth.signUp({
      email: params.email,
      password: params.password,
      options: {
        emailRedirectTo: `${window.location.origin}/login`,
        data: {
          full_name: params.fullName,
          phone: params.phone ?? null,
        },
      },
    });

    if (error) {
      return { data: null, error: error.message };
    }

    return {
      data: { user: data.user, session: data.session },
      error: null,
    };
  },

  async resendConfirmationEmail(email: string): Promise<ServiceResult<null>> {
    if (!supabase) {
      return {
        data: null,
        error: 'Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY to frontend/.env.',
        isUnconfigured: true,
      };
    }

    const { error } = await supabase.auth.resend({
      type: 'signup',
      email,
      options: {
        emailRedirectTo: `${window.location.origin}/login`,
      },
    });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: null, error: null };
  },

  async requestPasswordReset(email: string): Promise<ServiceResult<null>> {
    if (!supabase) {
      return {
        data: null,
        error: 'Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY to frontend/.env.',
        isUnconfigured: true,
      };
    }

    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/reset-password`,
    });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: null, error: null };
  },

  async updatePassword(newPassword: string): Promise<ServiceResult<null>> {
    if (!supabase) {
      return {
        data: null,
        error: 'Supabase is not configured.',
        isUnconfigured: true,
      };
    }

    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) {
      return { data: null, error: error.message };
    }

    return { data: null, error: null };
  },

  async updateProfile(
    userId: string,
    updates: { fullName: string; phone?: string | null },
  ): Promise<ServiceResult<null>> {
    if (!supabase) {
      return {
        data: null,
        error: 'Supabase is not configured.',
        isUnconfigured: true,
      };
    }

    const { error } = await supabase
      .from('users')
      .update({
        full_name: updates.fullName,
        phone: updates.phone ?? null,
      })
      .eq('id', userId);

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: null, error: null };
  },

  async updateOfficerAvailability(
    userId: string,
    availabilityStatus: OfficerAvailability,
  ): Promise<ServiceResult<null>> {
    if (!supabase) {
      return {
        data: null,
        error: 'Supabase is not configured.',
        isUnconfigured: true,
      };
    }

    const { error } = await supabase
      .from('officers')
      .update({ availability_status: availabilityStatus })
      .eq('user_id', userId);

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: null, error: null };
  },

  async refreshSession(): Promise<ServiceResult<Session>> {
    if (!supabase) {
      return {
        data: null,
        error: 'Supabase is not configured.',
        isUnconfigured: true,
      };
    }

    const { data, error } = await supabase.auth.refreshSession();
    if (error) {
      return { data: null, error: error.message };
    }
    return { data: data.session, error: null };
  },

  async signOut(): Promise<ServiceResult<null>> {
    if (!supabase) {
      return { data: null, error: null };
    }

    const { error } = await supabase.auth.signOut();
    if (error) {
      return { data: null, error: error.message };
    }
    return { data: null, error: null };
  },

  /**
   * Fetch the authenticated user's verified database record from `public.users`
   * (and `public.officers` for staff roles). Never trusts frontend or JWT role claims.
   */
  async fetchUserProfile(user: User): Promise<ServiceResult<UserProfile>> {
    if (!supabase) {
      return {
        data: null,
        error: 'Supabase is not configured.',
        isUnconfigured: true,
      };
    }

    const { data, error } = await supabase
      .from('users')
      .select('id, full_name, email, phone, role, profile_image, created_at')
      .eq('id', user.id)
      .maybeSingle();

    if (error || !data) {
      return {
        data: buildSafeCitizenFallback(user),
        error: null,
      };
    }

    const role = normalizeDbRole(data.role);
    let officer: OfficerProfile | null = null;

    if (role === 'officer' || role === 'department_head' || role === 'supervisor') {
      const { data: officerData } = await supabase
        .from('officers')
        .select(
          'id, user_id, department_id, ward_id, zone_id, designation, availability_status, escalation_supervisor_id, is_active',
        )
        .eq('user_id', user.id)
        .eq('is_active', true)
        .maybeSingle();

      if (officerData) {
        let resolvedOfficer: OfficerProfile | null = officerData as OfficerProfile;
        if (role === 'supervisor') {
          try {
            const { data: saRows } = await supabase
              .from('supervisor_assignments')
              .select('id, is_active')
              .eq('user_id', user.id);
            if (
              saRows &&
              saRows.length > 0 &&
              !saRows.some((sa) => (sa as { is_active?: boolean }).is_active === true)
            ) {
              resolvedOfficer = null;
            }
          } catch {
            // Non-blocking fallback when supervisor_assignments is unavailable
          }
        }
        officer = resolvedOfficer;
      }
    }

    return {
      data: {
        id: data.id,
        full_name: data.full_name ?? user.email ?? 'Civic User',
        email: data.email ?? user.email ?? '',
        phone: data.phone ?? null,
        role,
        profile_image: data.profile_image ?? null,
        created_at: data.created_at,
        officer,
      },
      error: null,
    };
  },
};
