/* eslint-env serviceworker */
/*
 * Lifelog's offline worker.
 *
 * Pin stable URLs to the active build until all of its windows close.
 * Only the app shell is cached. Other paths on the host pass through.
 * `self.__WB_MANIFEST` is injected at build time by vite-plugin-pwa.
 */
const scope = self.registration.scope;
const cachePrefix = `lifelog-shell-${encodeURIComponent(scope)}:`;
const CACHE_NAME = cachePrefix + __LIFELOG_BUILD_ID__;
const indexUrl = new URL('index.html', scope).href;
const rootUrl = new URL('./', scope).href;
// The PWA plugin can append duplicate icon/manifest entries without integrity.
const shell = new Map();
for (const entry of self.__WB_MANIFEST) {
  const key = new URL(entry.url, scope).href;
  if (entry.integrity || !shell.has(key)) shell.set(key, entry.integrity);
}

async function fetchAsset(key) {
  const integrity = shell.get(key);
  if (!integrity) throw new Error('Missing shell integrity: ' + key);
  const response = await fetch(new Request(key, { cache: 'no-store', integrity }));
  if (response.status !== 200 ||
      (key !== indexUrl && response.headers.get('Content-Type')?.includes('text/html'))) {
    throw new Error('Invalid shell asset: ' + key);
  }
  return response;
}

async function cacheShell() {
  try {
    const cache = await caches.open(CACHE_NAME);
    const assets = await Promise.all([...shell.keys()].map(async key => [key, await fetchAsset(key)]));
    await Promise.all(assets.map(([key, response]) => cache.put(key, response)));
  } catch (error) {
    await caches.delete(CACHE_NAME);
    throw error;
  }
}

// Let the browser wait for the previous build's clients, including lazy imports.
self.addEventListener('install', event => event.waitUntil(cacheShell()));

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await self.clients.claim();
      // Other apps can share this origin, so clean up only our scope.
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

async function handleShell(request, key) {
  const cache = await caches.open(CACHE_NAME).catch(() => null);
  const hit = await cache?.match(key, { ignoreVary: true }).catch(() => undefined);
  if (hit) return hit;
  try {
    // An evicted entry may only be repaired with bytes from this same build.
    const response = await fetchAsset(key);
    if (cache) await cache.put(key, response.clone()).catch(() => undefined);
    return response;
  } catch {
    // Offline, missing, or the server has already switched builds.
  }
  if (request.mode === 'navigate') {
    return new Response(
      '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>此刻 · 离线</title><body style="font-family:serif;padding:3rem;background:#f3eee4;color:#2c2a24"><h1>此刻暂时离线</h1><p>本机记录仍然安全。请联网后再打开一次，让页面完成首次安装。</p></body></html>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }
  return Response.error();
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  url.hash = '';
  url.search = '';
  if (request.mode === 'navigate') {
    if (url.href === rootUrl || url.href === indexUrl) {
      event.respondWith(handleShell(request, indexUrl));
    }
    return;
  }
  if (request.url !== url.href || url.href === indexUrl || !shell.has(url.href)) return;
  event.respondWith(handleShell(request, url.href));
});
