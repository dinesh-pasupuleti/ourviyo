import { useCallback, useRef, useState } from 'react';

import type { Result } from '../auth/api';

export type Notice = { kind: 'error' | 'success' | 'info'; text: string };
type Options<T> = {
  /** Shown on success (unless `onSuccess` returns a different notice). */
  success?: string;
  /** Skip the refetch because the screen is about to leave. */
  leaving?: boolean;
  onSuccess?: (value: T) => Notice | void;
};

/**
 * Runs one mutation at a time (an in-flight ref blocks duplicates even before React re-renders), reports a calm
 * message, and refetches afterwards so the screen shows what the server now says. No optimistic updates.
 */
export function useActionRunner(refetch: () => Promise<void>) {
  const flight = useRef(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const perform = useCallback(
    async <T,>(key: string, call: () => Promise<Result<T>>, options: Options<T> = {}): Promise<boolean> => {
      if (flight.current) return false;
      flight.current = true;
      setBusy(key);
      setNotice(null);
      let ok = false;
      try {
        const res = await call();
        if (res.ok) {
          ok = true;
          const custom = options.onSuccess?.(res.value);
          setNotice(custom ?? (options.success ? { kind: 'success', text: options.success } : null));
        } else {
          setNotice({ kind: 'error', text: res.failure.message });
        }
        if (!options.leaving || !ok) await refetch();
      } finally {
        flight.current = false;
        setBusy(null);
      }
      return ok;
    },
    [refetch],
  );
  return { busy, notice, setNotice, perform };
}
