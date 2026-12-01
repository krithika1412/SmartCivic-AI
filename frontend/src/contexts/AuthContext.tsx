import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { toast } from 'sonner';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import { authService } from '@/services/authService';
import type { UserProfile } from '@/types';

export interface AuthContextValue {
  session: Session | null;
  user: User | null;
  profile: UserProfile | null;
  isLoading: boolean;
  isConfigured: boolean;
  authError: string | null;
  isPasswordRecovery: boolean;
  sessionExpiredMessage: string | null;
  clearSessionExpiredMessage: () => void;
  signIn: (
    email: string,
    password: string,
  ) => Promise<{ error: string | null; profile: UserProfile | null }>;
  signUp: (params: {
    email: string;
    password: string;
    fullName: string;
    phone?: string;
  }) => Promise<{ error: string | null; needsEmailConfirmation: boolean }>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function isSessionExpired(session: Session | null): boolean {
  if (!session?.expires_at) return false;
  return session.expires_at * 1000 <= Date.now();
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(isSupabaseConfigured);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);
  const [sessionExpiredMessage, setSessionExpiredMessage] = useState<string | null>(null);

  const manualSignOutRef = useRef(false);
  const hadSessionRef = useRef(false);

  const loadProfileForSession = useCallback(
    async (activeSession: Session | null): Promise<UserProfile | null> => {
      if (!activeSession?.user) {
        setProfile(null);
        return null;
      }

      const res = await authService.fetchUserProfile(activeSession.user);
      if (res.error) {
        setAuthError(res.error);
        setProfile(null);
        return null;
      }
      setAuthError(null);
      setProfile(res.data);
      return res.data;
    },
    [],
  );

  const handleExpiredSession = useCallback((message?: string) => {
    const expiredText = message || 'Your session has expired. Please sign in again.';
    hadSessionRef.current = false;
    setSession(null);
    setProfile(null);
    setIsPasswordRecovery(false);
    setSessionExpiredMessage(expiredText);
    toast.warning(expiredText);
  }, []);

  useEffect(() => {
    let isMounted = true;
    const client = supabase;

    if (!isSupabaseConfigured || !client) {
      return;
    }

    const init = async () => {
      try {
        const { data, error } = await client.auth.getSession();
        if (!isMounted) return;

        if (error) {
          setAuthError(error.message);
          setSession(null);
          setProfile(null);
          return;
        }

        let activeSession = data.session;

        // If a persisted session exists but is already past expires_at, attempt refresh
        if (activeSession && isSessionExpired(activeSession)) {
          const refreshed = await authService.refreshSession();
          if (!isMounted) return;
          if (refreshed.error || !refreshed.data) {
            await client.auth.signOut().catch(() => undefined);
            handleExpiredSession('Your previous session expired. Please sign in again.');
            return;
          }
          activeSession = refreshed.data;
        }

        hadSessionRef.current = Boolean(activeSession);
        setSession(activeSession);
        await loadProfileForSession(activeSession);
      } catch (err) {
        if (!isMounted) return;
        setAuthError(err instanceof Error ? err.message : 'Failed to initialize session');
      } finally {
        if (isMounted) setIsLoading(false);
      }
    };

    void init();

    const {
      data: { subscription },
    } = client.auth.onAuthStateChange((event, nextSession) => {
      if (!isMounted) return;

      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
      } else if (event === 'SIGNED_IN' || event === 'USER_UPDATED' || event === 'TOKEN_REFRESHED') {
        setIsPasswordRecovery(false);
        setSessionExpiredMessage(null);
      }

      if (event === 'SIGNED_OUT') {
        const wasManual = manualSignOutRef.current;
        const hadActiveSession = hadSessionRef.current;
        manualSignOutRef.current = false;
        hadSessionRef.current = false;
        setSession(null);
        setProfile(null);
        setIsPasswordRecovery(false);

        if (!wasManual && hadActiveSession) {
          handleExpiredSession('Your session expired or was revoked. Please sign in again.');
        }
        return;
      }

      hadSessionRef.current = Boolean(nextSession);
      setSession(nextSession);
      void loadProfileForSession(nextSession);
    });

    // Revalidate session expiry when user returns to a backgrounded tab
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      void client.auth.getSession().then(async ({ data }) => {
        if (!isMounted || !data.session) return;
        if (isSessionExpired(data.session)) {
          const refreshed = await authService.refreshSession();
          if (!isMounted) return;
          if (refreshed.error || !refreshed.data) {
            manualSignOutRef.current = true;
            await client.auth.signOut().catch(() => undefined);
            handleExpiredSession('Your session expired while idle. Please sign in again.');
          }
        }
      });
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      isMounted = false;
      subscription.unsubscribe();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [handleExpiredSession, loadProfileForSession]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      setSessionExpiredMessage(null);
      const res = await authService.signInWithPassword(email, password);
      if (res.error) {
        return { error: res.error, profile: null };
      }
      hadSessionRef.current = Boolean(res.data);
      setSession(res.data);
      const resolvedProfile = await loadProfileForSession(res.data);
      return { error: null, profile: resolvedProfile };
    },
    [loadProfileForSession],
  );

  const signUp = useCallback(
    async (params: { email: string; password: string; fullName: string; phone?: string }) => {
      const res = await authService.signUp(params);
      if (res.error || !res.data) {
        return { error: res.error ?? 'Sign up failed', needsEmailConfirmation: false };
      }
      const needsEmailConfirmation = Boolean(res.data.user && !res.data.session);
      if (res.data.session) {
        hadSessionRef.current = true;
        setSession(res.data.session);
        await loadProfileForSession(res.data.session);
      }
      return { error: null, needsEmailConfirmation };
    },
    [loadProfileForSession],
  );

  const signOut = useCallback(async () => {
    manualSignOutRef.current = true;
    hadSessionRef.current = false;
    setIsPasswordRecovery(false);
    setSessionExpiredMessage(null);
    await authService.signOut();
    setSession(null);
    setProfile(null);
  }, []);

  const refreshProfile = useCallback(async () => {
    await loadProfileForSession(session);
  }, [loadProfileForSession, session]);

  const clearSessionExpiredMessage = useCallback(() => {
    setSessionExpiredMessage(null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      user: session?.user ?? null,
      profile,
      isLoading,
      isConfigured: isSupabaseConfigured,
      authError,
      isPasswordRecovery,
      sessionExpiredMessage,
      clearSessionExpiredMessage,
      signIn,
      signUp,
      signOut,
      refreshProfile,
    }),
    [
      session,
      profile,
      isLoading,
      authError,
      isPasswordRecovery,
      sessionExpiredMessage,
      clearSessionExpiredMessage,
      signIn,
      signUp,
      signOut,
      refreshProfile,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
