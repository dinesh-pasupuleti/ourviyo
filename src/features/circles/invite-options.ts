export const EXPIRY_OPTIONS = [
  { days: 1, label: '1 day' },
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
] as const;
export const USES_OPTIONS = [
  { uses: 1, label: '1 person' },
  { uses: 5, label: '5 people' },
  { uses: 10, label: '10 people' },
] as const;
export const DEFAULT_EXPIRY_DAYS = 7;
export const DEFAULT_MAX_USES = 10;
export const daysToHours = (days: number): number => days * 24;

export type InviteStatus = { state: 'active' | 'expired' | 'exhausted' | 'revoked'; remainingUses: number; label: string };
type InviteLike = { expires_at: string; max_uses: number; used_count: number; revoked_at: string | null };

/** Display status of an invitation. Revoked wins, then exhausted, then expired. `nowMs` comes from the caller. */
export function describeInvite(inv: InviteLike, nowMs: number): InviteStatus {
  const remainingUses = Math.max(0, inv.max_uses - inv.used_count);
  if (inv.revoked_at) return { state: 'revoked', remainingUses, label: 'Revoked' };
  if (remainingUses === 0) return { state: 'exhausted', remainingUses, label: 'All uses taken' };
  if (Date.parse(inv.expires_at) <= nowMs) return { state: 'expired', remainingUses, label: 'Expired' };
  const hours = Math.max(1, Math.ceil((Date.parse(inv.expires_at) - nowMs) / 3_600_000));
  const when = hours >= 48 ? `${Math.ceil(hours / 24)} days left` : hours >= 24 ? '1 day left' : `${hours} hour${hours === 1 ? '' : 's'} left`;
  return { state: 'active', remainingUses, label: `${remainingUses} of ${inv.max_uses} uses left · ${when}` };
}
