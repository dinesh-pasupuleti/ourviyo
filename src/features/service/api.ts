import { getSupabase } from '@/lib/supabase';

import { parseServiceStatus, type ServiceStatus } from './status.ts';

/** Null when unreachable or not understood: the app carries on and the server still enforces every control. */
export async function fetchServiceStatus(): Promise<ServiceStatus | null> {
  try {
    const { data, error } = await getSupabase().rpc('app_status');
    return error ? null : parseServiceStatus(data);
  } catch {
    return null;
  }
}
