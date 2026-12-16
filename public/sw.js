// Ourviyo web push. Push and notification clicks only: there is deliberately no fetch handler and no cache, so private
// photos and API responses are never stored by this worker (docs/PWA.md).
const TEXT = {
  capture: { title: 'Time for a moment', body: 'Your photo window is open.' },
  highlight: { title: 'Your highlights are ready', body: 'Open Ourviyo to watch.' },
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TAG = /^[0-9a-f]{16}$/;

// Only the known fields, only in their known shapes. Anything else becomes null.
function readPayload(value) {
  if (typeof value !== 'object' || value === null || value.v !== 1) return null;
  if (value.k !== 'capture' && value.k !== 'highlight') return null;
  if (typeof value.t !== 'string' || !TAG.test(value.t)) return null;
  if (value.s !== undefined && (typeof value.s !== 'string' || !UUID.test(value.s))) return null;
  return value.s === undefined ? { v: 1, k: value.k, t: value.t } : { v: 1, k: value.k, s: value.s, t: value.t };
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = null;
  try {
    data = readPayload(event.data ? event.data.json() : null);
  } catch {
    data = null;
  }
  // iOS requires every push to show a notification. The text is fixed here; the server sends none.
  const text = data ? TEXT[data.k] : { title: 'Ourviyo', body: 'Open Ourviyo to see what is new.' };
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(text.title, { body: text.body, icon: '/icon-192.png', data }),
      self.clients.matchAll({ type: 'window' }).then((open) => open.forEach((c) => c.postMessage({ type: 'ourviyo-push-arrived' }))),
    ]),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = readPayload(event.notification.data);
  // The route is decided by the app, after it has checked the account tag. Without a window, the data travels in the fragment.
  const path = data && data.k === 'highlight' && data.s ? '/story/' + data.s : '/';
  const url = data ? '/#ovn=' + encodeURIComponent(JSON.stringify(data)) : path;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (open) => {
      const client = open[0];
      if (!client) return self.clients.openWindow(url);
      if (data) client.postMessage({ type: 'ourviyo-push-click', data });
      return client.focus();
    }),
  );
});
