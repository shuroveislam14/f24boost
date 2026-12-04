// F24 Boost service worker: background push (logo + picture), tap opens the exact page (task / wallet / ...).
self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let d = {}; try { const j = e.data.json(); d = j.data || j.notification || j; } catch (x) { d = { title: 'F24 Boost', body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'F24 Boost', {
    body: d.body || '', icon: d.icon || undefined, badge: d.icon || undefined, image: d.image || undefined,
    tag: d.tag || undefined, renotify: true, vibrate: [120, 60, 120], data: { url: d.url || '/' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close(); const u = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(l => {
    for (const c of l) { if ('focus' in c) { c.postMessage({ go: u }); return c.focus(); } }
    return clients.openWindow(u); }));
});
