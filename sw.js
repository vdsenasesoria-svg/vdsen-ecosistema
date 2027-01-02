// VDSEN Service Worker — offline support.  The build query is supplied by the
// app shell registration.  A new build gets a distinct script URL and cache,
// so an older worker cannot make the currently executing Preview ambiguous.
// The legacy fallback only describes pre-Issue-115 registrations.
const BUILD = new URL(self.location.href).searchParams.get('build') || 'legacy-v13';
const CACHE = 'vdsen-' + BUILD;

// Assets to pre-cache on install (propio HTML)
const PRECACHE = [
  '/vdsen-cliente.html',
  '/cliente',
  '/manifest.json',
  '/assets/vdsen-env.js',
  '/assets/vdsen-logo-official.jpg',
  '/assets/brand/vdsen-logo-oscuro.svg',
  '/assets/brand/vdsen-logo-claro.svg',
  '/assets/exercise-visual-catalog.js',
  '/assets/visor3d/ejercicios.js',
  '/assets/sra-context.js',
  '/assets/progression-auto-apply-shadow.js',
  '/assets/progression-magnitude-policy.js',
  '/assets/progression-effective-prescription.js',
  '/assets/progression-application-consumer.js',
  '/assets/exercises/pending-license.svg',
  '/assets/ux/vdsen-tokens.css',
  '/assets/ux/vdsen-components.css',
  '/assets/ux/vdsen-product-ux.css',
  '/assets/ux/vdsen-rest-timer.js',
  '/assets/ux/vdsen-training-ergonomics.js',
  '/assets/ux/vdsen-workout-flow.js',
  '/assets/ux/vdsen-nutrition-checkin.js'
];

self.addEventListener('install', e => {
  // Ask to replace a previous controller as soon as this install succeeds.
  // Calling it before precache completion avoids leaving a new build in
  // `waiting` behind an old shell while its cache is being populated.
  self.skipWaiting();
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(PRECACHE))
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => purgePrivateEntries())
      .then(() => self.clients.claim())
  );
});

// T1386: the build id (and therefore the cache NAME) is the same across releases, so the sweep above keeps an older worker's cache of the same name.
// That worker stored whatever it fetched, including per-user API responses and tokenized Storage photos. The current worker never stores those, but
// the old entries stay on the device until removed. Delete exactly the entries this worker would never write; plain same-origin static assets and the
// CDN assets stay (offline keeps working). The app's own storage (drafts, pending series) is never touched here.
function isStorableEntry(request) {
  let url;
  try { url = new URL(request.url); } catch (_) { return false; }
  const cdn = url.hostname !== self.location.hostname && (url.hostname.includes('gstatic.com') || url.hostname.includes('cdnjs.cloudflare.com') ||
    url.hostname.includes('fonts.googleapis.com') || url.hostname.includes('fonts.gstatic.com'));
  if (cdn) return !url.search || !/(?:^|[?&])(?:token|access_token|alt)=/i.test(url.search);
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api/')) return false;
  if (request.headers && typeof request.headers.has === 'function' && request.headers.has('authorization')) return false;
  return !/(?:^|[?&])(?:token|access_token|uid|alt)=/i.test(url.search);
}
function purgePrivateEntries() {
  return caches.open(CACHE).then(c => c.keys().then(requests => Promise.all(requests.filter(r => !isStorableEntry(r)).map(r => c.delete(r)))));
}

// T1474: tapping the rest-finished notification returns to the app that is already open.
self.addEventListener('notificationclick', e => {
  if (e.notification.tag !== 'vdsen-rest-timer') return;
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => /\/(cliente|vdsen-cliente\.html)/.test(c.url));
    return open ? open.focus() : self.clients.openWindow('/cliente');
  }));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);

  // Solo GET
  if (req.method !== 'GET') return;

  // Peticiones a Firebase Auth/Firestore API → nunca interceptar (el SDK las maneja)
  if (url.hostname.includes('googleapis.com') && url.pathname.includes('/google.firestore')) return;
  if (url.hostname.includes('identitytoolkit.googleapis.com')) return;
  if (url.hostname.includes('securetoken.googleapis.com')) return;
  if (url.hostname.includes('firebaseinstallations.googleapis.com')) return;

  // CDN externos (gstatic, cdnjs, fonts) → cache-first, cae a red si no está
  const isCDN = url.hostname !== self.location.hostname && (
    url.hostname.includes('gstatic.com') ||
    url.hostname.includes('cdnjs.cloudflare.com') ||
    url.hostname.includes('fonts.googleapis.com') ||
    url.hostname.includes('fonts.gstatic.com')
  );

  if (isCDN) {
    e.respondWith(
      caches.match(req).then(cached => {
        if (cached) return cached;
        return fetch(req).then(res => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE).then(c => c.put(req, clone));
          }
          return res;
        }).catch(() => cached || new Response('', { status: 503 }));
      })
    );
    return;
  }

  // T1212/T1231: private or per-user responses are never stored on the device cache. Anything that is not a plain same-origin static
  // asset (API routes, requests carrying credentials, cross-origin responses such as Storage photos with tokens) goes straight to the
  // network: the cache survives logout and could otherwise show one account's data to the next account on the same device.
  const isSameOrigin = url.origin === self.location.origin;
  if (!isSameOrigin || url.pathname.startsWith('/api/') || req.headers.has('authorization')) return;

  // HTML propio → network-first, fallback a cache
  e.respondWith(
    fetch(req)
      .then(res => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(CACHE).then(c => c.put(req, clone));
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
