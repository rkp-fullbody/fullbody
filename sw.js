const CACHE = 'fullbody-c1-v3';
const FILES = ["./", "index.html", "app.js", "data.js", "figures.js", "manifest.json", "icon-192.png", "icon-512.png", "img/abduction.jpg", "img/adduction.jpg", "img/adjbench.jpg", "img/armcurl.jpg", "img/assist.jpg", "img/bench_adj.jpg", "img/cable1.jpg", "img/cable2.jpg", "img/cardio.jpg", "img/crunch.jpg", "img/declinebench.jpg", "img/dumbbells.jpg", "img/flatbench.jpg", "img/inclinebench.jpg", "img/lateral.jpg", "img/latpull.jpg", "img/legcurl.jpg", "img/legext.jpg", "img/legpress.jpg", "img/lowrow.jpg", "img/pecdeck.jpg", "img/preacher.jpg", "img/rack.jpg", "img/seatedrow.jpg", "img/shoulderpress.jpg", "img/smith.jpg", "img/triceps.jpg", "img/wallbars.jpg"];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request).then(resp => { const copy = resp.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return resp; })
    .catch(() => caches.match(e.request).then(r => r || caches.match('index.html'))));
});
