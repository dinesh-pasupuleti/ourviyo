import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { unregisterThisDevice } from '@/features/notifications/native';
import { fetchMyProfile } from '@/features/profile/api';
import { getSupabase } from '@/lib/supabase';

import { signOutLocal } from './api';
import { initialSessionState, routeFor, sessionReducer, type RouteTarget, type SessionState } from './session.ts';

type AuthContextValue = {
  state: SessionState;
  route: RouteTarget;
  /** Resolves false when this device could not clear its stored session (the user stays signed in and should retry). */
  signOut: () => Promise<boolean>;
  /** Re-read the profile (after onboarding or a retry). */
  reloadProfile: () => void;
};
const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/**
 * Owns the session lifecycle: restore on launch, follow auth events, refresh tokens only while the app is active,
 * load the profile, and end a revoked session cleanly. Auth callbacks only dispatch (no awaited Supabase calls).
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(sessionReducer, initialSessionState);
  const userInitiatedSignOut = useRef(false);

  useEffect(() => {
    const supabase = getSupabase();
    let alive = true;
    supabase.auth.getSession().then(({ data }) => alive && dispatch({ type: 'RESTORED', userId: data.session?.user.id ?? null })).catch(() => alive && dispatch({ type: 'RESTORED', userId: null }));
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        dispatch({ type: 'SIGNED_OUT', reason: userInitiatedSignOut.current ? 'user' : 'session_ended' });
        userInitiatedSignOut.current = false;
      } else if (session?.user) {
        dispatch({ type: 'SIGNED_IN', userId: session.user.id });
      }
    });
    const appState = AppState.addEventListener('change', (s) => {
      if (s === 'active') supabase.auth.startAutoRefresh();
      else supabase.auth.stopAutoRefresh();
    });
    if (AppState.currentState === 'active') supabase.auth.startAutoRefresh();
    return () => {
      alive = false;
      data.subscription.unsubscribe();
      appState.remove();
      supabase.auth.stopAutoRefresh();
    };
  }, []);

  const loadingUserId = state.status === 'signedIn' && state.profile.kind === 'loading' ? state.userId : null;
  useEffect(() => {
    if (!loadingUserId) return;
    let alive = true;
    fetchMyProfile(loadingUserId).then(async (res) => {
      if (!alive) return;
      if (res.ok) return dispatch({ type: 'PROFILE_LOADED', profile: res.value });
      if (res.failure.kind === 'session_invalid') {
        await signOutLocal(); // revoked or expired beyond refresh: end locally and say so
        if (alive) dispatch({ type: 'SIGNED_OUT', reason: 'session_ended' });
        return;
      }
      dispatch({ type: 'PROFILE_FAILED', offline: res.failure.kind === 'network' });
    });
    return () => {
      alive = false;
    };
  }, [loadingUserId]);

  const signOut = useCallback(async () => {
    userInitiatedSignOut.current = true;
    await unregisterThisDevice().catch(() => undefined);   // this device stops receiving this account's notifications (best effort, bounded to a few seconds, before the session ends)
    try {
      await signOutLocal();
    } catch {
      userInitiatedSignOut.current = false;
      return false; // storage delete failed: do not claim success, the session would return after a restart
    }
    dispatch({ type: 'SIGNED_OUT', reason: 'user' });
    return true;
  }, []);
  const reloadProfile = useCallback(() => dispatch({ type: 'PROFILE_LOADING' }), []);

  const value = useMemo(() => ({ state, route: routeFor(state), signOut, reloadProfile }), [state, signOut, reloadProfile]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
