/**
 * Everything that must end with the signed-in session (sign-out, account-deletion request, session ended). Each step runs
 * even if an earlier one throws. The send is cancelled immediately ('now'): nothing keeps running for a signed-out user, and
 * a circle whose commit was in flight is recorded as unconfirmed, never as "not sent".
 */
export type SessionCleanup = {
  cancelSend(): void;
  clearUrls(): void;
  clearImageMemory(): void;
  clearTempFiles(): void;
  clearReplaceIntent(): void;
};

export function endPhotoSession(c: SessionCleanup): void {
  for (const step of [c.cancelSend, c.clearUrls, c.clearImageMemory, c.clearTempFiles, c.clearReplaceIntent]) {
    try {
      step();
    } catch {
      // keep cleaning up
    }
  }
}
