import { getSupabase } from '@/lib/supabase';

import type { Result } from '../../auth/api';
import { mapAuthError } from '../../auth/errors.ts';
import type { PushEvent } from './events.ts';
import type { SubscriptionFields } from './logic.ts';

/** Only this file talks to Supabase for web push subscriptions (docs/PWA.md). Clients cannot read them back. */
export async function registerWebPushSubscription(s: SubscriptionFields): Promise<Result> {
  try {
    const { error } = await getSupabase().rpc('register_web_push_subscription', { p_endpoint: s.endpoint, p_p256dh: s.p256dh, p_auth: s.auth });
    return error ? { ok: false, failure: mapAuthError(error) } : { ok: true, value: undefined };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

/** Reports what this phone did with pushes it received. The server keeps only events for claims it issued to this account. */
export async function recordWebPushEvents(events: PushEvent[]): Promise<Result> {
  try {
    const { error } = await getSupabase().rpc('record_web_push_events', { p_events: events });
    return error ? { ok: false, failure: mapAuthError(error) } : { ok: true, value: undefined };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}

export async function unregisterWebPushSubscription(endpoint: string): Promise<Result> {
  try {
    const { error } = await getSupabase().rpc('unregister_web_push_subscription', { p_endpoint: endpoint });
    return error ? { ok: false, failure: mapAuthError(error) } : { ok: true, value: undefined };
  } catch (e) {
    return { ok: false, failure: mapAuthError(e) };
  }
}
