// sw.js — the "service worker".
// It saves a copy of the app's files on your phone so the app still opens
// with no internet (like on a plane). Your songs are stored separately
// inside the app, so they always work offline.

const CACHE = 'tunes-v2'; // change this number when you update the app
const FILES = ['./', './index.html', './manifest.webmanifest',
               './icon-192.png', './icon-512.png', './apple-touch-icon.png'];

// When the app is first installed: save the files.
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)));
  self.skipWaiting();
});

// When a new version takes over: delete old saved copies.
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});

// Every time the app loads a file: try the internet first (to get updates),
// and if there's no internet, use the saved copy.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  // Leave other websites alone (like the Bleeper's AI download, which saves itself).
  if (new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })
        .then(r => r || caches.match('./index.html')))
  );
});
