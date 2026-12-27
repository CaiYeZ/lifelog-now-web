/* eslint-env serviceworker */
/*
 * Lifelog's offline worker.
 *
 * Stable HTML, JS and CSS names require a network refresh while online.
 * Only the app shell is cached. Other paths on the host pass through.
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

function isUnexpectedHtml(url, response) {
  return url !== indexUrl && url !== rootUrl &&
    response.headers.get('Content-Type')?.includes('text/html');
}

async function cacheShell() {
  const cache = await caches.open(CACHE_NAME);
  await Promise.all(
    shellFiles.map(async (entry) => {
      const url = new URL(entry.url, scope).href;
      const response = await fetch(new Request(url, { cache: 'no-store' }));
      if (response.status !== 200 || isUnexpectedHtml(url, response)) {
        throw new Error(`Lifelog shell asset failed: ${entry.url}`);
      }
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

const shellUrls = new Set(shellFiles.map(entry => new URL(entry.url, scope).href));

async function handleShell(request, key, refresh) {
  // Cache failures must never turn a successful network response into an outage.
  const cache = await caches.open(CACHE_NAME).catch(() => null);
  const cached = () => cache?.match(key, { ignoreVary: true }).catch(() => undefined);
  if (!refresh) {
    const hit = await cached();
    if (hit) return hit;
  }
  let response;
  try {
    response = await fetch(request, { cache: 'no-store' });
  } catch {
    // Offline or a failed connection. Fall back to the last usable build.
  }
  const htmlInsteadOfAsset = response?.status === 200 && isUnexpectedHtml(key, response);
  if (response?.status === 200 && !htmlInsteadOfAsset) {
    if (cache) await cache.put(key, response.clone()).catch(() => undefined);
    return response;
  }
  if (!response || htmlInsteadOfAsset || response.status >= 500 ||
      [404, 408, 429].includes(response.status)) {
    const hit = await cached();
    if (hit) return hit;
  }
  if (response) return response;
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
      event.respondWith(handleShell(request, indexUrl, true));
    }
    return;
  }
  if (request.url !== url.href || url.href === indexUrl || !shellUrls.has(url.href)) return;
  event.respondWith(handleShell(request, url.href, /\.(js|css)$/.test(url.pathname)));
});
