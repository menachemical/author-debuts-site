// Offline support. Only active on https (the hosted site), never on the local dev server.
// - App files: network first, always revalidated with the server (GitHub Pages otherwise lets browsers
//   reuse pages for 10 minutes), so updates show on the next reload; the cached copy is used offline.
// - Covers, photos, fonts: cache first, since they never change.
// - The Google Sheet backend (POST) is never cached.

const SHELL = 'shell-v2';
const MEDIA = 'media-v1';
const SHELL_FILES = ['./', 'index.html', 'styles.css', 'app.js', 'authors.json', 'manifest.webmanifest',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/apple-touch-icon.png'];
const MEDIA_HOSTS = ['covers.openlibrary.org', 'upload.wikimedia.org', 'thumb.wikimedia.org', 'books.google.com',
  'books.googleusercontent.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const MAX_MEDIA = 600;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== MEDIA).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === location.origin) {
    e.respondWith(fetch(req, { cache: 'no-cache' }).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(SHELL).then((c) => c.put(req.url.split('?')[0], copy));
      }
      return res;
    }).catch(() => caches.match(req.url.split('?')[0]).then((hit) => hit || caches.match('index.html'))));
    return;
  }

  if (MEDIA_HOSTS.includes(url.hostname)) {
    e.respondWith(caches.open(MEDIA).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok || res.type === 'opaque') {
        c.put(req, res.clone());
        c.keys().then((keys) => keys.length > MAX_MEDIA && c.delete(keys[0]));
      }
      return res;
    }));
  }
});
