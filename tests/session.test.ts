import assert from 'node:assert/strict';
import { test } from 'node:test';

import { initialSessionState, routeFor, sessionReducer, type SessionEvent, type SessionState } from '../src/features/auth/session.ts';
import type { Profile } from '../src/features/profile/types.ts';

const profile = (over: Partial<Profile> = {}): Profile => ({ id: 'u1', display_name: 'Asha', timezone: 'UTC', onboarded_at: '2026-07-01T00:00:00Z', age_confirmed_at: '2026-07-01T00:00:00Z', timezone_changed_at: null, avatar_path: null, created_at: '2026-07-01T00:00:00Z', deletion_requested_at: null, ...over });
const run = (events: SessionEvent[], s: SessionState = initialSessionState) => events.reduce(sessionReducer, s);

test('first launch: initializing shows the splash, then an empty session goes to auth', () => {
  assert.equal(routeFor(initialSessionState), 'splash');
  assert.equal(routeFor(run([{ type: 'RESTORED', userId: null }])), 'auth');
});
test('returning user with a complete profile lands in the app (after the profile loads)', () => {
  let s = run([{ type: 'RESTORED', userId: 'u1' }]);
  assert.equal(routeFor(s), 'splash');
  s = run([{ type: 'PROFILE_LOADED', profile: profile() }], s);
  assert.equal(routeFor(s), 'app');
});
test('signed in with incomplete onboarding is held in onboarding, never in the app', () => {
  const s = run([{ type: 'RESTORED', userId: 'u1' }, { type: 'PROFILE_LOADED', profile: profile({ onboarded_at: null }) }]);
  assert.equal(routeFor(s), 'onboarding');
});
test('finishing onboarding moves to the app only after the profile is reloaded', () => {
  let s = run([{ type: 'RESTORED', userId: 'u1' }, { type: 'PROFILE_LOADED', profile: profile({ onboarded_at: null }) }]);
  s = run([{ type: 'PROFILE_LOADING' }], s);
  assert.equal(routeFor(s), 'splash');
  s = run([{ type: 'PROFILE_LOADED', profile: profile() }], s);
  assert.equal(routeFor(s), 'app');
});
test('offline startup with a stored session shows the retry screen and keeps the session', () => {
  const s = run([{ type: 'RESTORED', userId: 'u1' }, { type: 'PROFILE_FAILED', offline: true }]);
  assert.equal(routeFor(s), 'retry');
  assert.equal(s.status, 'signedIn');
  assert.equal(routeFor(run([{ type: 'PROFILE_LOADING' }, { type: 'PROFILE_LOADED', profile: profile() }], s)), 'app');
});
test('an expired or revoked session ends signed out with a notice; a user logout has none', () => {
  const inApp = run([{ type: 'RESTORED', userId: 'u1' }, { type: 'PROFILE_LOADED', profile: profile() }]);
  const ended = run([{ type: 'SIGNED_OUT', reason: 'session_ended' }], inApp);
  assert.deepEqual(ended, { status: 'signedOut', notice: 'session_ended' });
  assert.equal(routeFor(ended), 'auth');
  assert.deepEqual(run([{ type: 'SIGNED_OUT', reason: 'user' }], inApp), { status: 'signedOut' });
});
test('after logout nothing from the previous user survives (a new sign-in starts a fresh profile load)', () => {
  const inApp = run([{ type: 'RESTORED', userId: 'u1' }, { type: 'PROFILE_LOADED', profile: profile() }]);
  const s = run([{ type: 'SIGNED_OUT' }, { type: 'SIGNED_IN', userId: 'u2' }], inApp);
  assert.deepEqual(s, { status: 'signedIn', userId: 'u2', profile: { kind: 'loading' } });
});
test('a token refresh for the same user keeps the loaded profile; a different user resets it', () => {
  const inApp = run([{ type: 'RESTORED', userId: 'u1' }, { type: 'PROFILE_LOADED', profile: profile() }]);
  assert.equal(run([{ type: 'SIGNED_IN', userId: 'u1' }], inApp), inApp);
  assert.equal(routeFor(run([{ type: 'SIGNED_IN', userId: 'u2' }], inApp)), 'splash');
});
test('a late restore result cannot override a live event; a stale profile for another user is ignored', () => {
  const live = run([{ type: 'SIGNED_IN', userId: 'u1' }]);
  assert.equal(run([{ type: 'RESTORED', userId: null }], live), live);
  assert.equal(run([{ type: 'PROFILE_LOADED', profile: profile({ id: 'someone-else' }) }], live), live);
});
test('profile events while signed out are ignored (no route leakage)', () => {
  const out = run([{ type: 'RESTORED', userId: null }]);
  for (const e of [{ type: 'PROFILE_LOADED', profile: profile() }, { type: 'PROFILE_FAILED', offline: false }, { type: 'PROFILE_LOADING' }] as SessionEvent[]) assert.equal(run([e], out), out);
});
test('route protection table: only one group is ever allowed per state', () => {
  const states: [SessionState, string][] = [
    [{ status: 'initializing' }, 'splash'], [{ status: 'signedOut' }, 'auth'],
    [{ status: 'signedIn', userId: 'u', profile: { kind: 'loading' } }, 'splash'],
    [{ status: 'signedIn', userId: 'u', profile: { kind: 'error', offline: false } }, 'retry'],
    [{ status: 'signedIn', userId: 'u', profile: { kind: 'ready', profile: profile({ onboarded_at: null }) } }, 'onboarding'],
    [{ status: 'signedIn', userId: 'u', profile: { kind: 'ready', profile: profile() } }, 'app'],
    [{ status: 'signedIn', userId: 'u', profile: { kind: 'ready', profile: profile({ deletion_requested_at: '2026-12-01T00:00:00Z' }) } }, 'deleting'],
  ];
  for (const [s, r] of states) assert.equal(routeFor(s), r);
});
test('an account being deleted can only reach the deleting screen, even if it is not onboarded', () => {
  for (const p of [profile({ deletion_requested_at: '2026-12-01T00:00:00Z' }), profile({ onboarded_at: null, deletion_requested_at: '2026-12-01T00:00:00Z' })]) {
    assert.equal(routeFor(run([{ type: 'RESTORED', userId: 'u1' }, { type: 'PROFILE_LOADED', profile: p }])), 'deleting');
  }
});
