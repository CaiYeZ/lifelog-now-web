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
  const integrity = 'sha256-' + 'A'.repeat(43) + '=';
  runInNewContext(source, {
    URL, Request, Response, fetch,
    caches: { open: async () => cache },
    __LIFELOG_BUILD_ID__: 'test',
    self: {
      registration: { scope },
      __WB_MANIFEST: [{ url: 'index.html', integrity }, { url: 'app.js', integrity }],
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
  it('pins HTML and scripts to the installed build without network refresh', async () => {
    const { fetch, request, cache } = worker();
    expect(await (await request(''))?.text()).toBe('cached');
    expect(await (await request('app.js', 'cors'))?.text()).toBe('cached');
    expect(fetch).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('uses the online response when updating the cache fails', async () => {
    const { request, cache, fetch } = worker();
    cache.match.mockRejectedValue(new Error('missing'));
    cache.put.mockRejectedValue(new Error('quota'));
    expect(await (await request('index.html'))?.text()).toBe('online');
    expect(await (await request('app.js', 'cors'))?.text()).toBe('online');
    expect(fetch).toHaveBeenCalledWith(expect.objectContaining({ integrity: expect.stringMatching(/^sha256-/) }));
  });

  it('never repairs an evicted script with fallback HTML or another build', async () => {
    const { request, cache, fetch } = worker();
    cache.match.mockRejectedValue(new Error('missing'));
    fetch.mockResolvedValueOnce(new Response('<html>', { headers: { 'Content-Type': 'text/html' } }));
    fetch.mockRejectedValueOnce(new TypeError('integrity mismatch'));
    expect((await request('app.js', 'cors'))?.type).toBe('error');
    expect((await request('app.js', 'cors'))?.type).toBe('error');
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('leaves unrelated URLs and parameterized assets alone', () => {
    const { request, fetch } = worker();
    expect(request('other.html')).toBeUndefined();
    expect(request('private.json', 'cors')).toBeUndefined();
    expect(request('app.js?other', 'cors')).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });
});
