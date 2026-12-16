import '@/features/web/boot';

import { createSessionStore } from '@/features/web/session-store';

/**
 * There is no Keychain in a browser: localStorage is readable by any script on this origin, so the app is built with a strict
 * Content-Security-Policy (scripts/pwa/build.mjs) and a signed-in session leaves any page that loaded Turnstile (captcha/reload-rule.ts).
 */
export const sessionStorage = createSessionStore(() => window.localStorage);
export const SESSION_STORAGE_KEY = 'ourviyo-auth';
