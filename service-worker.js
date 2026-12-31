// Bump CACHE_NAME whenever static assets (icons, manifest) change.
// index.html no longer needs a bump: pages are fetched network-first.
const CACHE_NAME = 'gospelmap-v2';
const APP_SHELL = ['/', '/index.html', '/manifest.json', '/icons/icon.svg'];

self.addEventListener('install', function(e) {
  e.waitUntil(caches.open(CACHE_NAME).then(function(cache) {
    return cache.addAll(APP_SHELL);
  }));
  self.skipWaiting();
});

self.addEventListener('activate', function(e) {
  e.waitUntil(
    caches.keys().then(function(keys) {
      return Promise.all(
        keys.filter(function(k) { return k !== CACHE_NAME; })
            .map(function(k) { return caches.delete(k); })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', function(e) {
  // Only GET requests are handled; POSTs (e.g. /api/create-donation) go straight to the network.
  if (e.request.method !== 'GET') return;

  var url = new URL(e.request.url);

  // Vercel's own scripts (visitor counting): leave them to the browser. Cached here,
  // installed apps would keep an old copy forever.
  if (url.pathname.indexOf('/_vercel/') === 0) return;

  // API calls (same-origin /api/ or the production host): network only, never cached here.
  if (url.pathname.indexOf('/api/') === 0) {
    e.respondWith(
      fetch(e.request).catch(function() {
        return new Response(JSON.stringify({ events: [] }), {
          headers: { 'Content-Type': 'application/json' }
        });
      })
    );
    return;
  }

  // Page loads: network-first so every deploy reaches installed apps right away;
  // fall back to the cached page when offline.
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request).then(function(res) {
        if (res.ok) {
          var clone = res.clone();
          caches.open(CACHE_NAME).then(function(cache) { cache.put('/index.html', clone); });
        }
        return res;
      }).catch(function() {
        return caches.match('/index.html').then(function(cached) {
          return cached || caches.match('/');
        });
      })
    );
    return;
  }

  // Cache-first for other same-origin assets (icons, manifest)
  if (url.origin === self.location.origin) {
    e.respondWith(
      caches.match(e.request).then(function(cached) {
        return cached || fetch(e.request).then(function(res) {
          if (res.ok) {
            var clone = res.clone();
            caches.open(CACHE_NAME).then(function(cache) { cache.put(e.request, clone); });
          }
          return res;
        });
      })
    );
    return;
  }

  // External resources (Leaflet, fonts): network with cache fallback.
  // Map tiles (cartocdn) are never cached: too many, and their URLs carry the API key.
  e.respondWith(
    fetch(e.request).then(function(res) {
      if (res.ok && url.hostname.indexOf('cartocdn') === -1) {
        var clone = res.clone();
        caches.open(CACHE_NAME).then(function(cache) { cache.put(e.request, clone); });
      }
      return res;
    }).catch(function() {
      return caches.match(e.request);
    })
  );
});
