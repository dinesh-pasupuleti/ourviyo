import { INVITE_CODE_LENGTH, normalizeInviteCode, parseInviteLink as parseAppLink } from './invite-code.ts';

export { INVITE_CODE_LENGTH, buildInviteLink, buildShareMessage, formatInviteCode, isCompleteInviteCode, normalizeInviteCode } from './invite-code.ts';

/**
 * In the iPhone web app an invitation arrives by copy and paste: the installed app cannot receive a link from Messages. So the
 * Join field accepts the whole shared message, a link, or the code alone, and takes the code out of it. Still prefill only.
 */
export function parseInviteLink(text: string | null | undefined): string | null {
  if (!text) return null;
  const direct = parseAppLink(text);
  if (direct) return direct;
  const inLink = /[?#&]code=([A-Za-z0-9-]+)/i.exec(text)?.[1];
  const labelled = /invite code:?\s*((?:[A-Za-z0-9][\s-]*){20})/i.exec(text)?.[1];
  const grouped = /(?:^|[^A-Za-z0-9])([A-Za-z0-9]{5}(?:-[A-Za-z0-9]{5}){3})(?![A-Za-z0-9])/.exec(text)?.[1];
  for (const found of [inLink, labelled, grouped]) {
    if (!found) continue;
    const code = normalizeInviteCode(found);
    if (code.length === INVITE_CODE_LENGTH) return code;
  }
  return null;
}
