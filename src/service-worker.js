/* The build prepends the version and asset list for this app shell. */
const scope = self.registration.scope;
const cachePrefix = `roadfolio-shell:${scope}:`;
const cacheName = cachePrefix + shell.version;
const assetUrls = new Set(shell.assets.map((asset) => new URL(asset, scope).href));
const indexUrl = new URL('index.html', scope).href;

self.addEventListener('install', (event) => {
  const requests = Array.from(assetUrls, (url) => new Request(url, { cache: 'reload' }));
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(requests)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    const previousCaches = names.filter((name) => name.startsWith(cachePrefix) && name !== cacheName);
    await Promise.all(previousCaches.map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let cacheUrl = request.url;
  if (request.mode === 'navigate' && (cacheUrl === scope || cacheUrl === indexUrl)) {
    cacheUrl = indexUrl;
  }
  if (!assetUrls.has(cacheUrl)) return;

  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return (await cache.match(cacheUrl)) ?? fetch(request);
  })());
});
