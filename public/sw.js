// Ourviyo web push. Push and notification clicks only: there is deliberately no fetch handler and no cache, so private
// photos and API responses are never stored by this worker (docs/PWA.md).
const TEXT = {
  capture: { title: "Don't miss your moment!", body: 'Your photo window closes in 30 minutes.' },
  highlight: { title: 'Your memories are ready!', body: "Relive yesterday's moments together." },
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TAG = /^[0-9a-f]{16}$/;
const VERSION = 2;

// Only the known fields, only in their known shapes. Anything else becomes null. Two shapes are accepted: the classic {v, k, s?, t, c?} and
// Apple's Declarative Web Push message ({web_push: 8030, notification: {..., data: {v, k, s?, t, c?}}}), whose fixed text this worker
// replaces with its own, identical text.
function readPayload(value) {
  if (typeof value === 'object' && value !== null && value.web_push === 8030 && typeof value.notification === 'object' && value.notification !== null) value = value.notification.data;
  if (typeof value !== 'object' || value === null || value.v !== 1) return null;
  if (value.k !== 'capture' && value.k !== 'highlight') return null;
  if (typeof value.t !== 'string' || !TAG.test(value.t)) return null;
  if (value.s !== undefined && (typeof value.s !== 'string' || !UUID.test(value.s))) return null;
  const out = value.s === undefined ? { v: 1, k: value.k, t: value.t } : { v: 1, k: value.k, s: value.s, t: value.t };
  if (typeof value.c === 'string' && UUID.test(value.c)) out.c = value.c;   // the claim id: only used to report what this phone did with this push
  return out;
}

// What this phone did with a push, kept on the phone until the app (which is signed in) reports it. Claim id, stage and clock only: no
// text, no photo, no endpoint. Never throws and never blocks a notification.
function record(event) {
  return new Promise((resolve) => {
    try {
      const open = indexedDB.open('ourviyo-push', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('events', { autoIncrement: true });
      open.onerror = () => resolve();
      open.onsuccess = () => {
        const db = open.result;
        const done = () => { try { db.close(); } catch { /* closed */ } resolve(); };
        try {
          const tx = db.transaction('events', 'readwrite');
          const store = tx.objectStore('events');
          const count = store.count();
          count.onsuccess = () => { if (count.result < 200) store.add(event); };
          tx.oncomplete = done;
          tx.onerror = done;
          tx.onabort = done;
        } catch { done(); }
      };
    } catch { resolve(); }
  });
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
  // iOS requires every push to show a notification. The text is fixed here; the server sends none that this worker reads.
  const text = data ? TEXT[data.k] : { title: 'Ourviyo', body: 'Open Ourviyo to see what is new.' };
  event.waitUntil(
    (async () => {
      // the notification is requested first, before anything else is awaited
      const showing = self.registration
        .showNotification(text.title, { body: text.body, icon: '/icon-192.png', data })
        .then(() => true, () => false);
      const windows = await self.clients.matchAll({ type: 'window' }).catch(() => []);
      const visible = windows.some((c) => c.visibilityState === 'visible');
      const note = (stage) => (data && data.c ? record({ claim: data.c, stage, kind: data.k, at: Date.now(), vis: visible, ver: VERSION }) : Promise.resolve());
      const received = note('received');
      const shown = await showing;
      if (!shown) await self.registration.showNotification('Ourviyo', { body: 'Open Ourviyo to see what is new.' }).catch(() => undefined);   // a notification must still appear
      windows.forEach((c) => c.postMessage({ type: 'ourviyo-push-arrived' }));
      await received;
      await note(shown ? 'shown' : 'show_failed');
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const read = readPayload(event.notification.data);
  const data = read && { v: read.v, k: read.k, ...(read.s === undefined ? {} : { s: read.s }), t: read.t };   // what the app needs to route; never the claim id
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
