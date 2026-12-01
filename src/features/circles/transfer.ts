import type { AcceptOutcome } from './types.ts';

export type TransferView =
  | { kind: 'none' }
  | { kind: 'outgoing'; requestId: string; toName: string; toUserId: string; expires: string }
  | { kind: 'incoming'; requestId: string; fromName: string; expires: string };

type RequestLike = { request_id: string; i_am_recipient: boolean; from_display_name: string; to_display_name: string; to_user_id: string; expires_at: string } | null;

/** The server decides who is the recipient (`i_am_recipient`); the client only maps it to a view. */
export function transferView(req: RequestLike, nowMs: number): TransferView {
  if (!req) return { kind: 'none' };
  const expires = describeExpiry(req.expires_at, nowMs);
  return req.i_am_recipient
    ? { kind: 'incoming', requestId: req.request_id, fromName: req.from_display_name, expires }
    : { kind: 'outgoing', requestId: req.request_id, toName: req.to_display_name, toUserId: req.to_user_id, expires };
}
/** Display only: the server enforces expiry. */
export function describeExpiry(expiresAt: string, nowMs: number): string {
  const ms = Date.parse(expiresAt) - nowMs;
  if (Number.isNaN(ms) || ms <= 0) return 'expires soon';
  const hours = Math.ceil(ms / 3_600_000);
  if (hours >= 48) return `expires in ${Math.ceil(hours / 24)} days`;
  if (hours >= 24) return 'expires in 1 day';
  return `expires in ${hours} hour${hours === 1 ? '' : 's'}`;
}
export function isAcceptOutcome(v: unknown): v is AcceptOutcome {
  return v === 'accepted' || v === 'expired' || v === 'stale';
}
export type AcceptMessage = { kind: 'success' | 'error'; text: string };
/** `expired` and `stale` are normal results (values, not errors). */
export function mapAcceptOutcome(outcome: AcceptOutcome, circleName: string): AcceptMessage {
  switch (outcome) {
    case 'accepted': return { kind: 'success', text: `You are now the owner of "${circleName}".` };
    case 'expired': return { kind: 'error', text: 'That ownership request has expired. The current owner can send a new one.' };
    case 'stale': return { kind: 'error', text: 'That ownership request is no longer valid. Things may have changed in the circle.' };
  }
}
