/* eslint-env serviceworker */
/*
 * Lifelog's offline worker.
 *
 * Why not a cache-first app shell? During a deployment the HTML can be newer than
 * a previously cached bundle (or vice versa), which can leave a normal refresh on
 * a blank page until the user forces a reload. Here an online navigation always
 * asks the network for the newest page; the cache is the offline fallback. Old
 * hashed bundles are kept so a page opened before an update never loses its assets.
 *
 * `self.__WB_MANIFEST` is injected at build time by vite-plugin-pwa.
 */
const scope = self.registration.scope;
const cachePrefix = `lifelog-shell-${encodeURIComponent(scope)}:`;
const CACHE_NAME = cachePrefix + __LIFELOG_BUILD_ID__;
const indexUrl = new URL('index.html', scope).href;
const rootUrl = new URL('./', scope).href;
const shellFiles = [
  ...new Map(
    self.__WB_MANIFEST.map((entry) => [new URL(entry.url, scope).href, entry])
  ).values()
];

async function cacheShell() {
  const cache = await caches.open(CACHE_NAME);
  await Promise.all(
    shellFiles.map(async (entry) => {
      const url = new URL(entry.url, scope).href;
      // Always install the bytes that belong to this exact build. Old hashed
      // assets stay in the cache; filenames are content-addressed.
      const response = await fetch(new Request(url, { cache: 'no-store' }));
      if (!response.ok) throw new Error(`Lifelog shell asset failed: ${entry.url}`);
      await cache.put(url, response);
    })
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      await cacheShell();
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await self.clients.claim();
      // Stable filenames are replaced in the new cache at install time. Now that
      // this worker controls the origin, old shell / legacy Workbox caches are
      // no longer needed and should not accumulate after every deployment.
      const names = await caches.keys();
      await Promise.all(
        names
          .filter(
            (name) =>
              name !== CACHE_NAME &&
              name.startsWith(cachePrefix)
          )
          .map((name) => caches.delete(name))
      );
    })()
  );
});

async function handleNavigation(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    // Do not use the HTTP cache for the document: after a deployment, this is
    // what gets the new hashed JS/CSS names immediately on an ordinary refresh.
    const response = await fetch(request, { cache: 'no-store' });
    if (response && response.ok) {
      await cache.put(indexUrl, response.clone());
      await cache.put(rootUrl, response.clone());
    }
    return response;
  } catch {
    const cached =
      (await cache.match(indexUrl, { ignoreVary: true })) ||
      (await cache.match(rootUrl, { ignoreVary: true }));
    if (cached) return cached;
    return new Response(
      '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>此刻 · 离线</title><body style="font-family:serif;padding:3rem;background:#f3eee4;color:#2c2a24"><h1>此刻暂时离线</h1><p>本机记录仍然安全。请联网后再打开一次，让页面完成首次安装。</p></body></html>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }
}

async function handleAsset(request) {
  const cache = await caches.open(CACHE_NAME);
  const url = new URL(request.url);
  const refreshedOnEveryOnlineLoad =
    url.pathname.includes('/chunk-') || url.pathname.endsWith('/app.js') || url.pathname.endsWith('/styles.css');
  if (refreshedOnEveryOnlineLoad) {
    // The deployed file names are stable for simple GitHub uploads. After a
    // release, an online refresh must get the new JS/CSS immediately rather
    // than the previous worker's cached copy; offline still falls back below.
    try {
      const response = await fetch(request, { cache: 'no-store' });
      if (response && response.ok) {
        await cache.put(request, response.clone());
        return response;
      }
    } catch {
      // Network unavailable: use this build's cached shell.
    }
  }
  // Some hosts add Vary headers. The cache belongs only to this origin and
  // holds content-addressed app files, so header differences must not hide an
  // otherwise perfectly valid offline asset.
  const cached = await cache.match(request, { ignoreVary: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.ok) await cache.put(request, response.clone());
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (!url.href.startsWith(scope)) return;
  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }
  event.respondWith(handleAsset(request));
});
