// A tiny event line so a notification that arrives while the app is open makes visible content refresh (no system banner is shown).
type Listener = () => void;
const listeners = new Set<Listener>();

export function subscribeNotificationArrived(l: Listener): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

const askListeners = new Set<Listener>();
/** The notification ask may have become relevant (a first share was recorded). */
export function subscribeAskChanged(l: Listener): () => void {
  askListeners.add(l);
  return () => { askListeners.delete(l); };
}
export function emitAskChanged(): void {
  for (const l of [...askListeners]) { try { l(); } catch { /* isolated */ } }
}

export function emitNotificationArrived(): void {
  for (const l of [...listeners]) {
    try {
      l();
    } catch {
      // one listener never blocks another
    }
  }
}
