import { useEffect, useState } from 'react';

import { getSupabase } from '@/lib/supabase';

/** The signed-in user's own email, read from the locally stored session (no network call). */
export function useAccountEmail(): string | null {
  const [email, setEmail] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getSupabase().auth.getSession().then(({ data }) => alive && setEmail(data.session?.user.email ?? null)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return email;
}
