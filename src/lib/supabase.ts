import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import type { Database } from '@/types/database.types';

import { getEnv } from './env.ts';
import { SESSION_STORAGE_KEY, sessionStorage } from './storage';

export type AppSupabaseClient = SupabaseClient<Database>;
let client: AppSupabaseClient | null = null;

/** The one typed client. Throws a developer-facing error when the environment is invalid (shown by the root layout). */
export function getSupabase(): AppSupabaseClient {
  if (client) return client;
  const env = getEnv();
  if (!env.ok) throw new Error(env.reason);
  client = createClient<Database>(env.url, env.anonKey, {
    auth: {
      storage: sessionStorage,
      storageKey: SESSION_STORAGE_KEY,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false, // React Native: there is no URL to inspect
    },
  });
  return client;
}

/** Remove every locally stored session item regardless of what the server said (logout must always clean up). */
export async function clearLocalSession(): Promise<void> {
  await sessionStorage.removeItem(SESSION_STORAGE_KEY);
}
