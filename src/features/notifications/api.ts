import { getSupabase } from '@/lib/supabase';

import { mapAuthError } from '../auth/errors.ts';
import type { Result } from '../auth/api';
import { mapProfileError } from '../profile/errors.ts';
import { parseTime } from './quiet-hours.ts';

export type NotificationPrefs = {
  optedIn: boolean; captureReminders: boolean; highlightReady: boolean; quietStart: string | null; quietEnd: string | null;
  comments: boolean; replies: boolean; socialAsked: boolean;      // comment and reply notifications: off until the person chooses; asked once
};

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
    const { data, error } = await getSupabase().from('notification_prefs').select('capture_reminders_enabled, highlight_ready_enabled, quiet_hours_start, quiet_hours_end, push_opt_in_at, comment_notifications_enabled, reply_notifications_enabled, social_asked_at').eq('user_id', userId).maybeSingle();
    if (error) return { ok: false, failure: mapAuthError(error) };
    if (!data) return { ok: true, value: { optedIn: false, captureReminders: true, highlightReady: true, quietStart: null, quietEnd: null, comments: false, replies: false, socialAsked: true } };
    return { ok: true, value: { optedIn: data.push_opt_in_at !== null, captureReminders: data.capture_reminders_enabled, highlightReady: data.highlight_ready_enabled, quietStart: parseTime(data.quiet_hours_start), quietEnd: parseTime(data.quiet_hours_end), comments: data.comment_notifications_enabled, replies: data.reply_notifications_enabled, socialAsked: data.social_asked_at !== null } };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

/**
 * The generated types mark every SQL argument non-null, but these RPCs take null on purpose (null = leave unchanged / quiet hours off;
 * the database tests cover both). This is the one place the generator's limitation is bridged, and only for already-null-typed values.
 */
function nullableArgs<T extends Record<string, boolean | string | null>>(args: T): never {
  return args as never;
}

export async function setNotificationToggles(change: { captureReminders?: boolean; highlightReady?: boolean }): Promise<Result> {
  try {
    // written only through the session-checked RPC (no client may update the table directly): a revoked session changes nothing
    const { error } = await getSupabase().rpc('set_notification_toggles', nullableArgs({ p_capture: change.captureReminders ?? null, p_highlight: change.highlightReady ?? null }));
    return error ? { ok: false, failure: mapAuthError(error) } : { ok: true, value: undefined };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

/** The in-app opt-in (the server delivers nothing to an account without it; the time is the server's). `false` turns notifications off for this account. */
export async function setPushOptIn(on: boolean): Promise<Result> {
  try {
    const { error } = await getSupabase().rpc('set_push_opt_in', { p_on: on });
    return error ? { ok: false, failure: mapAuthError(error) } : { ok: true, value: undefined };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

/** Whether comment and reply notifications are offered at all (the server's switch; off in production until the owner enables it). */
export async function fetchSocialAvailable(): Promise<Result<boolean>> {
  try {
    const { data, error } = await getSupabase().rpc('social_notifications_available');
    if (error) return { ok: false, failure: mapAuthError(error) };
    return { ok: true, value: data === true };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

/** Comment and reply preferences are independent; omitted means unchanged. Any call also records that the one-time question was answered. */
export async function setSocialPrefs(change: { comments?: boolean; replies?: boolean }): Promise<Result> {
  try {
    const { error } = await getSupabase().rpc('set_social_notification_prefs', { p_comments: change.comments, p_replies: change.replies });
    return error ? { ok: false, failure: mapAuthError(error) } : { ok: true, value: undefined };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

/** Both times, or both null to turn quiet hours off. */
export async function setQuietHours(start: string | null, end: string | null): Promise<Result> {
  try {
    const { error } = await getSupabase().rpc('set_quiet_hours', nullableArgs({ p_start: start, p_end: end }));
    return error ? { ok: false, failure: mapProfileError(error) } : { ok: true, value: undefined };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}
