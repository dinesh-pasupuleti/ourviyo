// Checks for a newer build on launch and whenever the app comes back to the screen, and reloads at a moment when nothing can be lost.
import { photoWorkPending } from './photo-work.ts';
import { mayReload, parseVersion } from './update-rule.ts';

const TRIED = 'ourviyo.update.tried';
const RETRY_MS = 3000;

export function watchForUpdates(): void {
  const build = parseVersion({ v: document.querySelector('meta[name="ourviyo-build"]')?.getAttribute('content') });
  if (!build) return; // not a release build (the dev server)

  let writesInFlight = 0;
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (method === 'GET' || method === 'HEAD') return realFetch(input, init);
    writesInFlight++;
    try {
      return await realFetch(input, init);
    } finally {
      writesInFlight--;
    }
  };

  let waiting: string | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  const tried = () => {
    try {
      return window.sessionStorage.getItem(TRIED);
    } catch {
      return null;
    }
  };
  const attempt = () => {
    if (!waiting) return;
    const active = document.activeElement;
    const ok = mayReload({
      path: window.location.pathname,
      writesInFlight,
      photoWork: photoWorkPending(),
      dialogOpen: document.querySelector('[data-ourviyo-dialog], [aria-modal="true"]') !== null,
      editing: active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement,
      visible: document.visibilityState === 'visible',
    });
    if (!ok) return;
    try {
      window.sessionStorage.setItem(TRIED, waiting); // one reload per new build: a stale cache must not cause a loop
    } catch {
      return;
    }
    window.location.reload();
  };
  const check = async () => {
    try {
      const res = await realFetch('/version.json', { cache: 'no-store' });
      if (!res.ok) return;
      const latest = parseVersion(await res.json());
      if (!latest || latest === build || latest === tried()) return;
      waiting = latest;
      timer ??= setInterval(attempt, RETRY_MS);
      attempt();
    } catch {
      // offline: the next time the app is opened checks again
    }
  };
  void check();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void check();
  });
}
