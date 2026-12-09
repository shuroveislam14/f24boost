// F24 Boost service worker: background push (works with the site closed / screen off).
// A tap opens (or focuses) the app on the exact page.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let d = {};
  try {
    const j = e.data ? e.data.json() : {};
    d = (j && (j.data || j.notification)) || j || {};
  } catch (x) { d = { title: 'F24 Boost', body: e.data ? e.data.text() : '' }; }
  const title = d.title || 'F24 Boost';
  e.waitUntil(self.registration.showNotification(title, {
    body: d.body || '',
    icon: d.icon || undefined,
    badge: d.icon || undefined,
    image: d.image || undefined,
    tag: d.tag || undefined,
    renotify: !!d.tag,
    vibrate: [120, 60, 120],
    data: { url: d.url || '/' }
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const u = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) {
      if ('focus' in c) { try { c.postMessage({ go: u }); } catch (x) {} return c.focus(); }
    }
    return self.clients.openWindow(u);
  }));
});
