'use strict';
// v2.9.324: this server's own reminders (Notify Me, lib/reminders.js) on a phone that signed up for them (js/mobile/remind.js). They have a key
// of their own, so a worker of their own beside sw.js. It has no pages and caches nothing; the tapped one is left where sw.js leaves Luma's.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('push', (event) => {
  let d = {};
  try { d = (event.data && event.data.json()) || {}; } catch { /* shown without its text */ }
  event.waitUntil(self.registration.showNotification(d.title || 'SmartHome', {
    body: d.body || '', icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', tag: d.tag || 'reminder', renotify: true, data: d.link || {},
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    try { await (await caches.open('smarthome-link-v1')).put('/link', new Response(JSON.stringify({ ...event.notification.data, at: Date.now() }))); } catch { /* it opens on Home */ }
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find((c) => new URL(c.url).pathname.startsWith('/mobile'));
    if (!open) { await self.clients.openWindow('/mobile'); return; }
    const heard = new Promise((ok) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => ok(true);
      open.postMessage({ type: 'push-tap' }, [ch.port2]);
      setTimeout(() => ok(false), 1500);
    });
    await open.focus().catch(() => {});
    if (!await heard) await self.clients.openWindow('/mobile').catch(() => {});
  })());
});
