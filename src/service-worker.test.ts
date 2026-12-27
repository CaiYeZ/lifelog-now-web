import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const source = readFileSync(new URL('./service-worker.js', import.meta.url), 'utf8');
const scope = 'https://example.invalid/lifelog/';

function worker() {
  const cache = {
    match: vi.fn(async () => new Response('cached')),
    put: vi.fn(async () => undefined)
  };
  const fetch = vi.fn(async () => new Response('online'));
  const listeners = new Map<string, (event: unknown) => void>();
  runInNewContext(source, {
    URL, Request, Response, fetch,
    caches: { open: async () => cache },
    __LIFELOG_BUILD_ID__: 'test',
    self: {
      registration: { scope },
      __WB_MANIFEST: [{ url: 'index.html' }, { url: 'app.js' }],
      addEventListener: (name: string, fn: (event: unknown) => void) => listeners.set(name, fn)
    }
  });
  function request(path: string, mode = 'navigate') {
    let pending: Promise<Response> | undefined;
    listeners.get('fetch')!({
      request: { url: new URL(path, scope).href, method: 'GET', mode },
      respondWith: (response: Promise<Response>) => { pending = response; }
    });
    return pending;
  }
  return { cache, fetch, request };
}

describe('offline shell', () => {
  it('serves cached HTML on transient errors and preserves the bundle on host fallback', async () => {
    const { fetch, request, cache } = worker();
    fetch.mockResolvedValueOnce(new Response('down', { status: 503 }));
    expect(await (await request(''))?.text()).toBe('cached');
    fetch.mockResolvedValueOnce(new Response('<html>', { headers: { 'Content-Type': 'text/html' } }));
    expect(await (await request('app.js', 'cors'))?.text()).toBe('cached');
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('uses the online response when updating the cache fails', async () => {
    const { request, cache } = worker();
    cache.put.mockRejectedValue(new Error('quota'));
    expect(await (await request('index.html'))?.text()).toBe('online');
    expect(await (await request('app.js', 'cors'))?.text()).toBe('online');
  });

  it('leaves unrelated URLs and parameterized assets alone', () => {
    const { request, fetch } = worker();
    expect(request('other.html')).toBeUndefined();
    expect(request('private.json', 'cors')).toBeUndefined();
    expect(request('app.js?other', 'cors')).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });
});
