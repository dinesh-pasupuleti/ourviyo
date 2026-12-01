/** Invite codes are 20 characters (80 random bits); the server normalizes case and separators. */
export const INVITE_CODE_LENGTH = 20;
const DEEP_LINK_SCHEME = 'ourviyo';

export function normalizeInviteCode(raw: string): string {
  return raw.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, INVITE_CODE_LENGTH);
}
export function isCompleteInviteCode(raw: string): boolean {
  return normalizeInviteCode(raw).length === INVITE_CODE_LENGTH;
}
/** "ABCDE-FGHIJ-KLMNO-PQRST" for display and typing. */
export function formatInviteCode(raw: string): string {
  return (normalizeInviteCode(raw).match(/.{1,5}/g) ?? []).join('-');
}

/** `ourviyo://join?code=...` (a link only PREFILLS the code; nothing ever redeems automatically). */
export function buildInviteLink(code: string): string {
  return `${DEEP_LINK_SCHEME}://join?code=${normalizeInviteCode(code)}`;
}
/** Extracts a code from an invite link, or null. Accepts the app scheme only. */
export function parseInviteLink(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = /^ourviyo:\/\/join\/?\?(.*)$/i.exec(url.trim());
  if (!m) return null;
  for (const part of m[1]!.split('&')) {
    const [k, v] = part.split('=');
    if (k === 'code' && v) {
      const code = normalizeInviteCode(decodeURIComponent(v));
      return code.length === INVITE_CODE_LENGTH ? code : null;
    }
  }
  return null;
}
/** The message handed to the system share sheet. Contains the code and app name only. */
export function buildShareMessage(circleName: string, code: string): string {
  return `Join my circle "${circleName}" on Ourviyo.\n\nInvite code: ${formatInviteCode(code)}\n${buildInviteLink(code)}\n\nOpen Ourviyo, tap Join with a code, and paste it.`;
}
