// Pure rules for registering this device's push token. The server throttles writes (at most one a minute per token) and counts only NEW or
// MOVED tokens against its rate limit, so the app can safely re-register whenever it returns to the foreground.
export type Registration = { userId: string; token: string; at: number };
export const REFRESH_MS = 5 * 60 * 1000;

export function shouldRegister(last: Registration | null, userId: string, token: string, now: number): boolean {
  return last === null || last.userId !== userId || last.token !== token || now - last.at >= REFRESH_MS;
}

export function platformOf(os: string): 'ios' | 'android' | null {
  return os === 'ios' || os === 'android' ? os : null;
}

/** Expo Go is excluded on both platforms (Android Expo Go has no remote push since SDK 53; an iOS Expo Go token would belong to Expo Go, not this app). A development or release build is needed. */
export function isPushSupported(os: string, executionEnvironment: string | null): boolean {
  if (platformOf(os) === null) return false;
  return executionEnvironment !== 'storeClient';                                          // Expo Go (either platform) never registers a token for this app
}

/** The only characters Expo push tokens contain; anything else is never sent to the server. */
export function looksLikeExpoToken(t: string): boolean {
  return /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$/.test(t);
}
