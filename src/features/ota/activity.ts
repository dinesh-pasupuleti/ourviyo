/** The last time the person touched the screen, so an update never restarts the app under their finger. A timestamp only; nothing about what was touched. */
let last = Date.now();
export const noteActivity = (): void => {
  last = Date.now();
};
export const lastActivityAt = (): number => last;
