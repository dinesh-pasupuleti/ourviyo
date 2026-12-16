// After a spell without a connection nothing on screen would try again by itself: the app only reloads its data when it
// becomes visible. An iPhone often resumes before its radio is up, so "back online" is treated like coming back to the app.
import { photoWorkPending } from './photo-work.ts';
import { onReconnect, storedSessionExpired } from './reconnect-rule.ts';

/** The same key as lib/storage.web.ts (which imports this module's importer, so it cannot be imported from there). */
const SESSION_KEY = 'ourviyo-auth';

function decide() {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(SESSION_KEY);
  } catch {
    // storage is unavailable: treated as no session
  }
  const active = document.activeElement;
  return onReconnect({
    sessionExpired: storedSessionExpired(raw, Date.now()),
    path: window.location.pathname,
    photoWork: photoWorkPending(),
    dialogOpen: document.querySelector('[data-ourviyo-dialog], [aria-modal="true"]') !== null,
    editing: active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement,
    visible: document.visibilityState === 'visible',
  });
}

async function reachable(): Promise<boolean> {
  try {
    return (await fetch('/version.json', { cache: 'no-store' })).ok;
  } catch {
    return false;
  }
}

export function watchForReconnect(): void {
  window.addEventListener('online', () => {
    void (async () => {
      let action = decide();
      // nothing is cached for offline use, so a page is only replaced once the site has answered; and it is asked again after
      if (action === 'reload' && (await reachable())) {
        action = decide();
        if (action === 'reload') return window.location.reload();
      }
      if (action !== 'ignore') document.dispatchEvent(new Event('visibilitychange'));
    })();
  });
}
