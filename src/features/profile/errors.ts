import { mapAuthError, type AuthFailure } from '../auth/errors.ts';

type PgErrorLike = { code?: unknown; message?: unknown; details?: unknown };

/** Maps database errors raised by complete_onboarding / set_timezone to user messages. */
export function mapProfileError(err: unknown): AuthFailure & { retryAfterSeconds?: number } {
  const e = (typeof err === 'object' && err !== null ? err : {}) as PgErrorLike;
  const message = typeof e.message === 'string' ? e.message : '';
  switch (message) {
    case 'age_confirmation_required': return { kind: 'unknown', message: 'Please confirm that you are 18 or older.' };
    case 'invalid_name': return { kind: 'unknown', message: 'Use 1 to 50 characters for your name.' };
    case 'invalid_timezone': return { kind: 'unknown', message: 'That time zone is not supported. Please choose another.' };
    case 'not_onboarded': return { kind: 'unknown', message: 'Finish setting up your profile first.' };
    case 'timezone_cooldown': {
      const secs = Number(typeof e.details === 'string' ? e.details : NaN);
      const hours = Number.isFinite(secs) ? Math.max(1, Math.ceil(secs / 3600)) : null;
      return { kind: 'rate_limited', message: hours ? `You can change your time zone again in about ${hours} hour${hours === 1 ? '' : 's'}.` : 'You changed your time zone recently. Please try again later.', ...(Number.isFinite(secs) ? { retryAfterSeconds: secs } : {}) };
    }
    default: return mapAuthError(err);
  }
}
