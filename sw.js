/*
 * Service worker: makes the app open instantly and work offline.
 *
 * Network-first, cache-as-fallback — deliberately not cache-first. A cache-first
 * shell can strand you on an old build with no obvious way out, which is a much
 * worse failure than a slightly slower cold start.
 *
 * Bump VERSION when the shell changes.
 */
var VERSION = 'list-v1';
var SHELL = [
  './',
  'index.html',
  'list-core.js',
  'test-core.js',
  'manifest.webmanifest',
  'icon-180.png',
  'icon-512.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(VERSION)
      .then(function (c) { return c.addAll(SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k === VERSION ? null : caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  // The GitHub API is never cached — list content must always be live, and a
  // cached POST/PATCH would be actively wrong.
  if (url.origin !== self.location.origin || e.request.method !== 'GET') return;

  e.respondWith(
    fetch(e.request).then(function (res) {
      if (res && res.ok) {
        var copy = res.clone();
        caches.open(VERSION).then(function (c) { c.put(e.request, copy); });
      }
      return res;
    }).catch(function () {
      return caches.match(e.request).then(function (hit) {
        return hit || caches.match('index.html');
      });
    })
  );
});
