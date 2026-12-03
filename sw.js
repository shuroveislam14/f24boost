// F24 Boost service worker (needs https hosting). Shows notifications and opens the app on tap.
self.addEventListener('install',e=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('push',e=>{let d={};try{d=e.data.json();}catch(x){d={title:'F24 Boost',body:e.data&&e.data.text()};}
 e.waitUntil(self.registration.showNotification(d.title||'F24 Boost',{body:d.body||'',icon:d.icon,badge:d.icon,tag:d.tag,data:{url:d.url||'./'}}));});
self.addEventListener('notificationclick',e=>{e.notification.close();const u=(e.notification.data&&e.notification.data.url)||'./';
 e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(l=>{for(const c of l){if('focus' in c)return c.focus();}return clients.openWindow(u);}));});
