import { mapAuthError, type AuthFailure } from '../auth/errors.ts';

type PgErrorLike = { code?: unknown; message?: unknown; details?: unknown };

/** The raw error code an RPC raised (its message), or '' when there is none. */
export function errorCode(err: unknown): string {
  const e = (typeof err === 'object' && err !== null ? err : {}) as PgErrorLike;
  return typeof e.message === 'string' ? e.message : '';
}

/** Maps database errors raised by the circle RPCs to calm, specific messages. */
export function mapCircleError(err: unknown): AuthFailure {
  const m = errorCode(err);
  const unknown = (message: string): AuthFailure => ({ kind: 'unknown', message });
  switch (m) {
    case 'not_authorized': return unknown("You don't have access to that.");
    case 'not_found': return unknown("We couldn't find that. It may have changed; please refresh.");
    case 'not_onboarded': return unknown('Finish setting up your profile first.');
    case 'circle_limit_reached': return unknown("You're already in 5 circles, the maximum.");
    case 'invalid_name': return unknown('Use 1 to 60 characters and normal punctuation for the circle name.');
    case 'invalid_photo_limit': return unknown('Choose 1, 4 or 6 photos a day.');
    case 'invalid_ttl': case 'invalid_max_uses': return unknown('That invitation setting is not allowed.');
    case 'owner_must_transfer_or_delete': return unknown("You own this circle. Transfer ownership or delete the circle before leaving.");
    case 'transfer_pending': return unknown('There is already a pending ownership request for this circle.');
    case 'transfer_not_pending': return unknown('That ownership request is no longer open.');
    case 'invalid_target': return unknown('Choose another member.');
    case 'confirmation_mismatch': return unknown('The confirmation did not match.');
    case 'owns_circles': return unknown('You still own circles. Transfer ownership or delete them first.');
    case 'reauth_required': return unknown('For your security, please confirm it is you with a new email code first.');
    default: return mapAuthError(err);
  }
}
