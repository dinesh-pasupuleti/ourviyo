/**
 * Holds a challenge's answer until its sheet is gone. react-native-web's Modal traps focus for the whole fade-out and moves it
 * again when it unmounts, so a caller that continues earlier opens the sign-in code screen without a usable code field.
 */
export type Settler<T> = {
  /** The answer is known: close the sheet. Only the first answer counts. */
  finish(value: T): void;
  /** The sheet has unmounted (or the fallback ran out): hand the answer over. */
  closed(): void;
};

export function createSettler<T>(deps: { close(): void; deliver(value: T): void; setTimer(fn: () => void, ms: number): () => void }, fallbackMs = 1000): Settler<T> {
  let held: { value: T; cancel: () => void } | null = null;
  const closed = () => {
    if (!held) return;
    const { value, cancel } = held;
    held = null;
    cancel();
    deps.deliver(value);
  };
  return {
    finish(value) {
      if (held) return;
      held = { value, cancel: deps.setTimer(closed, fallbackMs) }; // an animation that never ends must not hang sign-in
      deps.close();
    },
    closed,
  };
}
