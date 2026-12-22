import type { Result } from '../auth/api';

/**
 * Runs a block or unblock and, only when the server accepted it, drops everything the app holds about other people's photos
 * (signed URLs, images in memory) and reloads what is on screen, so nothing hidden stays visible and nothing restored stays missing.
 * A failed call changes nothing. The invalidation never throws into the caller.
 */
export async function runBlockChange<T>(call: () => Promise<Result<T>>, invalidate: () => Promise<void>): Promise<Result<T>> {
  const result = await call();
  if (result.ok) {
    try {
      await invalidate();
    } catch {
      // the next focus or foreground reload still shows what the server now says
    }
  }
  return result;
}
