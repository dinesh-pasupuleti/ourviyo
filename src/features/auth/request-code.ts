// Asking for a sign-in code, the same way for everyone. When new accounts cannot be made (full or paused), an address with no
// account gets no code and an address with an account does: this module makes the two look identical to the person asking.
import type { AuthFailure } from './errors.ts';

export type RegistrationStatus = 'open' | 'full' | 'paused';
export type Sent = { ok: true } | { ok: false; failure: AuthFailure };
export type CaptchaResult = { ok: true; token: string | null } | { ok: false; failure: AuthFailure };

export type CodeRequestDeps = {
  status: () => Promise<RegistrationStatus>;
  captcha: () => Promise<CaptchaResult>;
  send: (email: string, options: { captchaToken: string | undefined; createUser: boolean }) => Promise<Sent>;
  wait: (ms: number) => Promise<void>;
};

export type CodeRequest = { ok: true; registration: RegistrationStatus } | { ok: false; failure: AuthFailure };

/** A refusal is answered after about as long as a sent email takes, so timing does not tell the two cases apart either. */
export const REFUSAL_DELAY_MS = 2500;

export async function requestCode(deps: CodeRequestDeps, email: string, existingAccountOnly = false): Promise<CodeRequest> {
  const registration = await deps.status();
  const captcha = await deps.captcha();
  if (!captcha.ok) return { ok: false, failure: captcha.failure };
  const sent = await deps.send(email, { captchaToken: captcha.token ?? undefined, createUser: registration === 'open' && !existingAccountOnly });
  if (sent.ok) return { ok: true, registration };
  if (sent.failure.kind === 'registration_unavailable') {
    await deps.wait(REFUSAL_DELAY_MS);
    return { ok: true, registration: registration === 'open' ? 'full' : registration };
  }
  return { ok: false, failure: sent.failure };
}

export function parseRegistrationStatus(value: unknown): RegistrationStatus {
  return value === 'full' || value === 'paused' ? value : 'open';   // if unknown, try normally: the server decides
}

export function registrationNotice(status: RegistrationStatus): string | null {
  if (status === 'full') return 'Registrations are temporarily full. If you already have an account, you can still sign in with an emailed code.';
  if (status === 'paused') return 'New registrations are paused for now. If you already have an account, you can still sign in with an emailed code.';
  return null;
}
