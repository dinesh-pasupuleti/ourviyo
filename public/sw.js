// Ourviyo web push. Push and notification clicks only: there is deliberately no fetch handler and no cache, so private
// photos and API responses are never stored by this worker (docs/PWA.md).
const TEXT = {
  capture: { title: "Don't miss your moment!", body: 'Your photo window closes in 30 minutes.' },
  highlight: { title: 'Your memories are ready!', body: "Relive yesterday's moments together." },
  comment: { title: 'New comment', body: 'Someone commented on your photo.' },
  reply: { title: 'New reply', body: 'Someone replied to your comment.' },
};
// several comments or replies in one notification (no photo named): plural wording, no count
const TEXT_MANY = {
  comment: { title: 'New comments', body: 'You have new comments on your photos.' },
  reply: { title: 'New replies', body: 'You have new replies to your comments.' },
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TAG = /^[0-9a-f]{16}$/;
const VERSION = 5;

// Descriptive text of a comment or reply notification (who, where, how many), as the server sent it: two short plain-text strings, nothing else.
// It is shown as text only. Control, direction and zero-width characters, empty strings and anything long are refused, and then the fixed text is used.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\u061c\ufeff]/;
function readText(title, body) {
  if (typeof title !== 'string' || typeof body !== 'string') return null;
  if (title.length < 1 || title.length > 120 || body.length < 1 || body.length > 160 || UNSAFE.test(title) || UNSAFE.test(body)) return null;
  return { title, body };
}

// Only the known fields, only in their known shapes. Anything else becomes null. Two shapes are accepted: the classic {v, k, s?, p?, m?, t, c?} and
// Apple's Declarative Web Push message ({web_push: 8030, notification: {..., data: {v, k, s?, p?, m?, t, c?}}}), whose fixed text this worker
// replaces with its own, identical text.
function readPayload(value) {
  let text = null;
  if (typeof value === 'object' && value !== null && value.web_push === 8030 && typeof value.notification === 'object' && value.notification !== null) {
    text = readText(value.notification.title, value.notification.body);
    value = value.notification.data;
  } else if (typeof value === 'object' && value !== null && Array.isArray(value.x) && value.x.length === 2) {
    text = readText(value.x[0], value.x[1]);
  }
  if (typeof value !== 'object' || value === null || value.v !== 1) return null;
  if (value.k !== 'capture' && value.k !== 'highlight' && value.k !== 'comment' && value.k !== 'reply') return null;
  if (typeof value.t !== 'string' || !TAG.test(value.t)) return null;
  if (value.s !== undefined && (typeof value.s !== 'string' || !UUID.test(value.s))) return null;
  if (value.p !== undefined && (typeof value.p !== 'string' || !UUID.test(value.p))) return null;
  if (value.m !== undefined && (typeof value.m !== 'string' || !UUID.test(value.m))) return null;
  const out = { v: 1, k: value.k, t: value.t };
  if (value.s !== undefined) out.s = value.s;
  if (value.p !== undefined) out.p = value.p;
  if (value.m !== undefined) out.m = value.m;
  if (typeof value.i === 'string' && UUID.test(value.i)) out.i = value.i;   // the exact comment or reply (older notifications have none: the thread opens instead)
  if (typeof value.c === 'string' && UUID.test(value.c)) out.c = value.c;
  if (text && (value.k === 'comment' || value.k === 'reply')) out.x = text;                    // only these two kinds are ever described   // the claim id: only used to report what this phone did with this push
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
  // iOS requires every push to show a notification. Capture and highlight text is fixed here. A comment or reply shows the server's short description
  // (readText) when it has one, and the fixed text otherwise.
  const text = data ? (data.x ? data.x : (data.k === 'comment' || data.k === 'reply') && data.p === undefined ? TEXT_MANY[data.k] : TEXT[data.k]) : { title: 'Ourviyo', body: 'Open Ourviyo to see what is new.' };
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
  const data = read && { v: read.v, k: read.k, ...(read.s === undefined ? {} : { s: read.s }), ...(read.p === undefined ? {} : { p: read.p }), ...(read.m === undefined ? {} : { m: read.m }), ...(read.i === undefined ? {} : { i: read.i }), t: read.t };   // what the app needs to route; never the claim id
  // The route is decided by the app, after it has checked the account tag. Without a window, the data travels in the fragment.
  const path = data && data.k === 'highlight' && data.s ? '/story/' + data.s : '/';
  const url = data ? '/#ovn=' + encodeURIComponent(JSON.stringify(data)) : path;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (open) => {
      const client = open[0];
      if (read && read.c) await record({ claim: read.c, stage: 'clicked', kind: read.k, at: Date.now(), vis: open.some((c) => c.visibilityState === 'visible'), ver: VERSION });   // the tap itself, reported later by the app
      if (!client) return self.clients.openWindow(url);
      if (data) client.postMessage({ type: 'ourviyo-push-click', data });
      return client.focus();
    }),
  );
});
