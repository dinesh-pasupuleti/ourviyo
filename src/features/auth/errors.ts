export type FailureKind = 'network' | 'rate_limited' | 'invalid_email' | 'wrong_or_expired_code' | 'session_invalid' | 'unavailable' | 'captcha' | 'registration_unavailable' | 'unknown';
export type AuthFailure = { kind: FailureKind; message: string; retryAfterSeconds?: number };

type ErrorLike = { name?: unknown; code?: unknown; status?: unknown; message?: unknown };
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * Maps Supabase Auth errors to friendly, non-revealing messages. A wrong code and an expired code are the same
 * answer on purpose (the server does not distinguish them, and neither do we); sign-up never reveals whether an
 * address already has an account.
 */
export function mapAuthError(err: unknown): AuthFailure {
  const e = (typeof err === 'object' && err !== null ? err : {}) as ErrorLike;
  const code = str(e.code);
  const name = str(e.name);
  const msg = str(e.message);
  const status = typeof e.status === 'number' ? e.status : undefined;

  // "Offline" only when the request never got an answer. supabase-js also wraps every 5xx answer (for example a failed email send) in
  // AuthRetryableFetchError, so the status decides, not the class name: an answer from the server is never "you're offline".
  const answered = status !== undefined && status > 0;
  if (!answered && (name === 'AuthRetryableFetchError' || /network request failed|failed to fetch|fetch failed|timed out|timeout/i.test(msg) || (err instanceof TypeError && /network/i.test(msg)))) {
    return { kind: 'network', message: "You're offline, or Ourviyo can't be reached. Check your connection and try again." };
  }
  if (code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit' || code === 'over_sms_send_rate_limit' || status === 429) {
    const m = /(\d+)\s*seconds?/i.exec(msg);
    const retryAfterSeconds = m ? Number(m[1]) : undefined;
    return {
      kind: 'rate_limited',
      message: retryAfterSeconds ? `Too many tries. Please wait ${retryAfterSeconds} seconds and try again.` : 'Too many tries. Please wait a few minutes and try again.',
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    };
  }
  if (code === 'otp_expired' || /token has expired or is invalid|otp.*(expired|invalid)/i.test(msg)) {
    return { kind: 'wrong_or_expired_code', message: "That code didn't work. It may be wrong or expired. Check the latest email, or request a new code." };
  }
  if (code === 'email_address_invalid' || code === 'validation_failed') {
    return { kind: 'invalid_email', message: "That doesn't look like an email address we can use." };
  }
  if (['session_not_found', 'refresh_token_not_found', 'refresh_token_already_used', 'user_not_found', 'bad_jwt', 'session_expired'].includes(code) || /jwt expired|invalid refresh token|refresh token not found/i.test(msg)) {
    return { kind: 'session_invalid', message: 'Your session ended. Please sign in again.' };
  }
  // New accounts cannot be made right now (full, paused) or the address has no account and sign-up was not requested. Callers treat
  // all of these alike, so the answer never depends on whether an address already has an account.
  if (/signup_(full|closed)/.test(msg) || code === 'otp_disabled' || /signups? not allowed/i.test(msg)) {
    return { kind: 'registration_unavailable', message: "Ourviyo's registrations are temporarily full or paused. Please check back soon." };
  }
  if (/captcha/i.test(code) || /captcha/i.test(msg)) {
    return { kind: 'captcha', message: "We couldn't confirm you're a person. Please try again." };
  }
  if (/signup_email_required/.test(msg)) {
    return { kind: 'invalid_email', message: "That doesn't look like an email address we can use." };
  }
  if (code === 'invalid_credentials') {
    return { kind: 'unknown', message: "That email and password don't match. Most people sign in with an emailed code instead." };
  }
  if (/sample account is switched off/i.test(msg)) {
    return { kind: 'unavailable', message: 'This sample account is switched off.' };
  }
  if (code === 'signup_disabled' || code === 'email_provider_disabled' || (status !== undefined && status >= 500)) {
    return { kind: 'unavailable', message: "We couldn't send your sign-in code just now. This is a problem on our side, not your connection. Please try again in a little while." };
  }
  return { kind: 'unknown', message: 'Something went wrong. Please try again.' };
}
