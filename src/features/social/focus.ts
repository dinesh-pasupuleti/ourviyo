// How long the item a notification points at stays highlighted, and how long the highlight takes to fade away.
export const HIGHLIGHT_HOLD_MS = 3000;
export const HIGHLIGHT_FADE_MS = 700;
/** At most this many times is a scroll retried while the list is still measuring its rows. */
export const SCROLL_RETRIES = 6;

/**
 * What the sheet needs to do to bring a notification's target into view, as a pure decision.
 *  - `ready`: the thread (and, for a reply, the reply) is already loaded: just scroll.
 *  - `replies`: the thread is loaded and small enough that its first page holds every reply: load that page.
 *  - `locate`: ask the server where the item is (the thread is beyond the pages loaded, or the reply is beyond the first page of replies).
 * `itemId` equal to `threadId` (a comment notification) or null (a notification from before the exact id existed) never opens replies by itself
 * for a comment, and opens the first page for an old reply notification, as it always did.
 */
export type FocusStep = 'ready' | 'replies' | 'locate';
export function planFocus(input: { threadLoaded: boolean; replyCount: number; replyPage: number; itemId: string | null; threadId: string; loadedReplyIds: readonly string[] }): FocusStep {
  const wantsReply = input.itemId !== null && input.itemId !== input.threadId;
  if (!input.threadLoaded) return 'locate';
  if (!wantsReply) return 'ready';
  if (input.loadedReplyIds.includes(input.itemId as string)) return 'ready';
  return input.replyCount <= input.replyPage ? 'replies' : 'locate';
}
