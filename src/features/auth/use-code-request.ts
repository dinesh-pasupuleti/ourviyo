import { useCallback } from 'react';

import { useCaptcha } from '@/features/captcha/provider';

import { fetchRegistrationStatus, requestOtp } from './api';
import { requestCode, type CodeRequest } from './request-code';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The one way the app asks for a sign-in code: CAPTCHA first, then the same answer for every address (request-code.ts). */
export function useCodeRequest(): (email: string, existingAccountOnly?: boolean) => Promise<CodeRequest> {
  const captcha = useCaptcha();
  return useCallback(
    (email, existingAccountOnly = false) =>
      requestCode(
        {
          status: fetchRegistrationStatus,
          captcha,
          send: async (to, options) => {
            const res = await requestOtp(to, options);
            return res.ok ? { ok: true } : res;
          },
          wait,
        },
        email,
        existingAccountOnly,
      ),
    [captcha],
  );
}
