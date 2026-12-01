const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

type MemberLike = { user_id: string; display_name: string; role: string; joined_at: string };

/** Owner first, then you, then everyone else by join date (ties by name). Returns a new array. */
export function sortMembers<T extends MemberLike>(members: readonly T[], myId: string): T[] {
  const rank = (m: T) => (m.role === 'owner' ? 0 : m.user_id === myId ? 1 : 2);
  return [...members].sort((a, b) => rank(a) - rank(b) || Date.parse(a.joined_at) - Date.parse(b.joined_at) || a.display_name.localeCompare(b.display_name));
}
export const roleLabel = (role: string): string => (role === 'owner' ? 'Owner' : 'Member');

/** "Joined 3 Dec 2026" in the device's local calendar. */
export function joinedLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `Joined ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
export const memberCountLabel = (n: number, cap: number): string => `${n} of ${cap} members`;
/** Members the owner could hand the circle to or remove: everyone except the viewer. */
export const otherMembers = <T extends { user_id: string }>(members: readonly T[], myId: string): T[] => members.filter((m) => m.user_id !== myId);
