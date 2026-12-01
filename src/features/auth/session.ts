import type { Profile } from '../profile/types.ts';

/** Pure auth/session state machine (tested without a device). */
export type ProfileState = { kind: 'loading' } | { kind: 'ready'; profile: Profile } | { kind: 'error'; offline: boolean };
export type SessionState =
  | { status: 'initializing' }
  | { status: 'signedOut'; notice?: 'session_ended' }
  | { status: 'signedIn'; userId: string; profile: ProfileState };

export type SessionEvent =
  | { type: 'RESTORED'; userId: string | null }
  | { type: 'SIGNED_IN'; userId: string }
  | { type: 'SIGNED_OUT'; reason?: 'user' | 'session_ended' }
  | { type: 'PROFILE_LOADING' }
  | { type: 'PROFILE_LOADED'; profile: Profile }
  | { type: 'PROFILE_FAILED'; offline: boolean };

export const initialSessionState: SessionState = { status: 'initializing' };

export function sessionReducer(state: SessionState, event: SessionEvent): SessionState {
  switch (event.type) {
    case 'RESTORED':
      if (state.status !== 'initializing') return state; // late restore results never override live events
      return event.userId ? { status: 'signedIn', userId: event.userId, profile: { kind: 'loading' } } : { status: 'signedOut' };
    case 'SIGNED_IN':
      if (state.status === 'signedIn' && state.userId === event.userId) return state; // token refresh etc.: keep the profile
      return { status: 'signedIn', userId: event.userId, profile: { kind: 'loading' } };
    case 'SIGNED_OUT':
      return event.reason === 'session_ended' ? { status: 'signedOut', notice: 'session_ended' } : { status: 'signedOut' };
    case 'PROFILE_LOADING':
      return state.status === 'signedIn' ? { ...state, profile: { kind: 'loading' } } : state;
    case 'PROFILE_LOADED':
      return state.status === 'signedIn' && state.userId === event.profile.id ? { ...state, profile: { kind: 'ready', profile: event.profile } } : state;
    case 'PROFILE_FAILED':
      return state.status === 'signedIn' ? { ...state, profile: { kind: 'error', offline: event.offline } } : state;
  }
}

export type RouteTarget = 'splash' | 'auth' | 'onboarding' | 'app' | 'retry' | 'deleting';

/** The single source of truth for which route group a user may be in. */
export function routeFor(state: SessionState): RouteTarget {
  if (state.status === 'initializing') return 'splash';
  if (state.status === 'signedOut') return 'auth';
  switch (state.profile.kind) {
    case 'loading': return 'splash';
    case 'error': return 'retry';
    case 'ready':
      if (state.profile.profile.deletion_requested_at) return 'deleting'; // the account is closed: nothing else is reachable
      return state.profile.profile.onboarded_at ? 'app' : 'onboarding';
  }
}
