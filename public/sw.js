// Keeps the last copy of the trip on the device, so it opens without signal.
const C = 'z365-16', D = 'z365-data', SHELL = ['/', '/media/logo365.png', '/media/falls.jpg', '/media/safari.jpg', '/media/dining.jpg', '/media/stay.jpg', '/media/cruise.jpg', '/lib/jspdf.js', '/lib/qrcode.js'];
addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(SHELL)).then(() => skipWaiting())));
addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x != C && x != D).map(x => caches.delete(x)))).then(() => clients.claim())));
addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method != 'GET') return;
  const own = u.origin == location.origin, live = own && (e.request.mode == 'navigate' || ['/api/me', '/api/data'].includes(u.pathname));
  if (live) e.respondWith(fetch(e.request).then(r => { if (r.ok) { const k = r.clone(); caches.open(e.request.mode == 'navigate' ? C : D).then(c => c.put(e.request.mode == 'navigate' ? '/' : u.pathname, k)); } return r; }).catch(async () => (await caches.match(e.request.mode == 'navigate' ? '/' : u.pathname)) || Response.error()));
  else if (own && /^\/(media|lib|_blob)\//.test(u.pathname) || /fonts\.g(oogleapis|static)\.com$/.test(u.hostname)) e.respondWith(caches.match(e.request).then(m => m || fetch(e.request).then(r => { if (r.ok || r.type == 'opaque') { if (/no-store/.test(r.headers.get('cache-control') || '')) return r; const k = r.clone(); caches.open(C).then(c => c.put(e.request, k)); } return r; })));
});
