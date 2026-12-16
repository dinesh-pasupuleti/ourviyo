import { createContext, useContext } from 'react';

import type { CaptchaResult } from '@/features/auth/request-code';

type Ask = () => Promise<CaptchaResult>;
export const Context = createContext<Ask>(async () => ({ ok: false, failure: { kind: 'captcha', message: "We couldn't confirm you're a person. Check your connection and try again." } }));

/** Resolves with a fresh single-use token. */
export function useCaptcha(): Ask {
  return useContext(Context);
}
