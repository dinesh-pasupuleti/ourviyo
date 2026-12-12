import { getSupabase } from '@/lib/supabase';

import { mapAuthError } from '../auth/errors.ts';
import type { Result } from '../auth/api';
import { mapProfileError } from '../profile/errors.ts';
import { parseTime } from './quiet-hours.ts';

export type NotificationPrefs = { optedIn: boolean; captureReminders: boolean; highlightReady: boolean; quietStart: string | null; quietEnd: string | null };

export async function registerPushToken(token: string, platform: 'ios' | 'android'): Promise<Result> {
  try {
    const { error } = await getSupabase().rpc('register_push_token', { p_token: token, p_platform: platform });
    return error ? { ok: false, failure: mapAuthError(error) } : { ok: true, value: undefined };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

export async function unregisterPushToken(token: string): Promise<Result> {
  try {
    const { error } = await getSupabase().rpc('unregister_push_token', { p_token: token });
    return error ? { ok: false, failure: mapAuthError(error) } : { ok: true, value: undefined };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

/** This account's tag: a payload carrying another tag is ignored. */
export async function fetchNotificationTag(): Promise<Result<string>> {
  try {
    const { data, error } = await getSupabase().rpc('get_notification_tag');
    if (error) return { ok: false, failure: mapAuthError(error) };
    return typeof data === 'string' && /^[0-9a-f]{16}$/.test(data) ? { ok: true, value: data } : { ok: false, failure: { kind: 'unknown', message: 'Notifications are unavailable right now.' } };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

export async function fetchNotificationPrefs(userId: string): Promise<Result<NotificationPrefs>> {
  try {
    const { data, error } = await getSupabase().from('notification_prefs').select('capture_reminders_enabled, highlight_ready_enabled, quiet_hours_start, quiet_hours_end, push_opt_in_at').eq('user_id', userId).maybeSingle();
    if (error) return { ok: false, failure: mapAuthError(error) };
    if (!data) return { ok: true, value: { optedIn: false, captureReminders: true, highlightReady: true, quietStart: null, quietEnd: null } };
    return { ok: true, value: { optedIn: data.push_opt_in_at !== null, captureReminders: data.capture_reminders_enabled, highlightReady: data.highlight_ready_enabled, quietStart: parseTime(data.quiet_hours_start), quietEnd: parseTime(data.quiet_hours_end) } };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

export async function setNotificationToggles(userId: string, change: { captureReminders?: boolean; highlightReady?: boolean }): Promise<Result> {
  try {
    const patch: { capture_reminders_enabled?: boolean; highlight_ready_enabled?: boolean } = {};
    if (change.captureReminders !== undefined) patch.capture_reminders_enabled = change.captureReminders;
    if (change.highlightReady !== undefined) patch.highlight_ready_enabled = change.highlightReady;
    const { data, error } = await getSupabase().from('notification_prefs').update(patch).eq('user_id', userId).select('user_id');
    if (error) return { ok: false, failure: mapAuthError(error) };
    return data && data.length === 1 ? { ok: true, value: undefined } : { ok: false, failure: { kind: 'unknown', message: "That didn't save. Please try again." } };   // 0 rows is a failure, not a success
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

/** The in-app opt-in (the server delivers nothing to an account without it). `false` turns notifications off for this account. */
export async function setPushOptIn(userId: string, on: boolean): Promise<Result> {
  try {
    const { data, error } = await getSupabase().from('notification_prefs').update({ push_opt_in_at: on ? new Date().toISOString() : null }).eq('user_id', userId).select('user_id');
    if (error) return { ok: false, failure: mapAuthError(error) };
    return data && data.length === 1 ? { ok: true, value: undefined } : { ok: false, failure: { kind: 'unknown', message: "That didn't save. Please try again." } };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

/** Both times, or both null to turn quiet hours off. */
export async function setQuietHours(start: string | null, end: string | null): Promise<Result> {
  try {
    const { error } = await getSupabase().rpc('set_quiet_hours', { p_start: start, p_end: end });
    return error ? { ok: false, failure: mapProfileError(error) } : { ok: true, value: undefined };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}
