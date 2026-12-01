export type RedeemOutcome = { kind: 'joined' | 'already_member' | 'retry_later' | 'blocked' | 'invalid'; message: string; retryAfterMinutes?: number };

/**
 * Maps the server's redemption status to a message. A dead code (wrong, expired, revoked or used up) is ONE answer on
 * purpose, so a stranger learns nothing about which codes or circles exist.
 */
export function mapRedeemStatus(status: string | null | undefined): RedeemOutcome {
  switch (status) {
    case 'ok': return { kind: 'joined', message: "You're in!" };
    case 'already_member': return { kind: 'already_member', message: "You're already in this circle." };
    case 'rate_limited': return { kind: 'retry_later', message: 'Too many tries. Please wait about 10 minutes and try again.', retryAfterMinutes: 10 };
    case 'circle_full': return { kind: 'blocked', message: 'This circle is full (20 members), so you cannot join it right now.' };
    case 'circle_limit': return { kind: 'blocked', message: "You're already in 5 circles, the maximum. Leave one to join another." };
    default: return { kind: 'invalid', message: "That code didn't work. It may be wrong, expired, revoked or already used. Ask your friend for a new one." };
  }
}
