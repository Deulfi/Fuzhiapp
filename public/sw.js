// Offline cache for the app shell. Network first, so updates show up; cache as fallback.
// v2: shell assets cached on install, navigation-only fallback, only good responses cached.
const CACHE = 'amp-control-v2';
const SHELL = ['./', './index.html', './logger.html', './manifest.webmanifest', './icon.svg'];

/** Same-origin script and stylesheet URLs a page references (Vite's hashed ./assets/… files). */
async function assetsOf(page) {
  const html = await page.clone().text();
  const urls = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map((m) => new URL(m[1], page.url || self.registration.scope));
  return urls.filter((u) => u.origin === location.origin).map((u) => u.href);
}

/**
 * Cache a page and the scripts/styles it loads. The page itself loaded them before this worker
 * existed, so without this the app would only work offline after a second online visit.
 */
async function cachePage(c, url) {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) return;
  await c.put(url, r.clone());
  await c.addAll(await assetsOf(r));
}

/** Drop cached hashed assets that neither cached page loads any more (left over from older builds). */
async function pruneAssets() {
  const c = await caches.open(CACHE);
  const keep = new Set();
  for (const u of ['./index.html', './logger.html']) {
    const page = await c.match(u);
    if (page) for (const a of await assetsOf(page)) keep.add(a);
  }
  if (!keep.size) return; // pages not cached: don't guess
  for (const req of await c.keys()) {
    if (new URL(req.url).pathname.includes('/assets/') && !keep.has(req.url)) await c.delete(req);
  }
}

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then(async (c) => {
      await c.addAll(SHELL);
      await Promise.all(['./index.html', './logger.html'].map((u) => cachePage(c, u).catch(() => {})));
    }),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  // Older caches are dropped, and so are hashed assets the current pages no longer load (older builds).
  e.waitUntil(
    (async () => {
      const ks = await caches.keys();
      await Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
      await pruneAssets();
    })(),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        if (r.ok) {
          const copy = r.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return r;
      })
      .catch(async () => {
        // ignoreVary: module scripts are requested with an Origin header, and servers may send
        // `Vary: Origin`; the cached copy (fetched without one) is the same file.
        const hit = await caches.match(e.request, { ignoreVary: true });
        if (hit) return hit;
        // Only a page navigation falls back to the app; a missing script or style stays a miss.
        if (e.request.mode === 'navigate') return (await caches.match('./index.html')) ?? Response.error();
        return Response.error();
      }),
  );
});
