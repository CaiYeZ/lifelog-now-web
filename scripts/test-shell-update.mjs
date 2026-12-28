import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { build } from 'vite';
import JSZip from 'jszip';

// Exercise two real production builds at one origin. The server, not a page
// route, injects failures so the worker's own installation requests see them.
export async function testShellUpdate(browser, root, results) {
  const a = path.join(root, 'site');
  const b = path.join(results, 'shell-b');
  await build({
    root, logLevel: 'error', build: { outDir: b, emptyOutDir: false },
    plugins: [{
      name: 'mark-second-shell',
      enforce: 'post',
      transformIndexHtml: html => html.replace('<html ', '<html data-build="B" '),
      generateBundle(_, bundle) {
        bundle['app.js'].code += '\nwindow.shellBuild="B";';
        bundle['chunk-jszip.min.js'].code += '\nwindow.zipBuild="B";';
        bundle['styles.css'].source += '\n:root{--shell-build:B}';
      }
    }]
  });
  const files = new Set(fs.readdirSync(a));
  const types = { js: 'text/javascript', html: 'text/html', css: 'text/css',
    png: 'image/png', svg: 'image/svg+xml', webmanifest: 'application/manifest+json' };
  let version = a;
  let fault;
  let injected = 0;
  const server = createServer((req, res) => {
    const file = req.url === '/log/' ? 'index.html' : req.url.slice('/log/'.length);
    if (!files.has(file)) return res.writeHead(404).end();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', types[file.split('.').pop()]);
    if (file === fault?.file) {
      injected++;
      if (fault.status) return res.writeHead(fault.status).end('unavailable');
      if (fault.html) return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html>fallback</html>');
      return res.end(fs.readFileSync(path.join(a, file)));
    }
    res.end(fs.readFileSync(path.join(version, file)));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/log/';
  const context = await browser.newContext({ acceptDownloads: true });
  try {
    let page = await context.newPage();
    await page.goto(url);
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.locator('#items-input').fill('升级前保存的记录');
    await page.locator('.composer-card button[type="submit"]').click();
    await page.waitForFunction(() => document.querySelector('#items-input')?.value === '');
    await page.locator('#items-input').fill('升级前的草稿');
    await page.waitForFunction(() => Object.keys(localStorage).some(key =>
      key.startsWith('lifelog.composerDraft.v1:') && localStorage.getItem(key)?.includes('升级前的草稿')));

    const checkPage = async expected => {
      await page.locator('#items-input').waitFor();
      assert.equal(await page.locator('#items-input').inputValue(), '升级前的草稿');
      assert.deepEqual(await page.evaluate(() => [
        document.documentElement.dataset.build || 'A',
        window.shellBuild || 'A',
        getComputedStyle(document.documentElement).getPropertyValue('--shell-build').trim() || 'A'
      ]), [expected, expected, expected]);
    };
    const checkZip = async (expected, text) => {
      await page.locator('.side-nav-item').filter({ hasText: '设置' }).click();
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: /下载 ZIP/ }).click()
      ]);
      const zip = await JSZip.loadAsync(fs.readFileSync(await download.path()));
      const notes = await Promise.all(zip.file(/\.md$/).map(file => file.async('string')));
      assert.ok(notes.join('').includes(text));
      assert.equal(await page.evaluate(() => window.zipBuild || 'A'), expected);
    };
    const update = () => page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      const worker = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('update not found')), 15000);
        registration.addEventListener('updatefound', () => {
          clearTimeout(timer);
          resolve(registration.installing);
        }, { once: true });
        registration.update().catch(reject);
      });
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error('worker installation timed out')), 15000);
        const observe = () => {
          if (['installed', 'redundant', 'activated'].includes(worker.state)) {
            clearTimeout(timeout);
            resolve(worker.state);
          }
        };
        worker.addEventListener('statechange', observe);
        observe();
      });
    });
    version = b;
    for (const failure of [
      { file: 'app.js', status: 503 }, { file: 'styles.css', status: 404 },
      { file: 'chunk-jszip.min.js', html: true }, { file: 'app.js' }
    ]) {
      fault = failure;
      injected = 0;
      assert.equal(await update(), 'redundant');
      assert.ok(injected > 0);
      await checkPage('A');
      const assets = ['app.js', 'styles.css', 'chunk-jszip.min.js'];
      const served = await page.evaluate(paths => Promise.all(paths.map(async file =>
        (await fetch(file)).text())), assets);
      for (const [i, file] of assets.entries()) {
        assert.ok(served[i] === fs.readFileSync(path.join(a, file), 'utf8'), file + ' mixed versions');
      }
      assert.equal(await page.evaluate(async () => (await caches.keys()).length), 1);
    }
    await context.setOffline(true);
    await page.close();
    page = await context.newPage();
    await page.goto(url);
    await checkPage('A');
    await checkZip('A', '升级前保存的记录');
    await context.setOffline(false);
    fault = undefined;
    const edit = async tab => {
      await tab.goto(url + '#/today');
      const row = tab.locator('.agenda-row');
      if (tab === page) await row.click();
      assert.equal(await row.getAttribute('aria-expanded'), 'true');
      await row.hover();
      await tab.getByRole('button', { name: '修改', exact: true }).click();
      await tab.locator('.edit-items-input').fill('未保存的修改');
    };
    version = a;
    await edit(page);
    const peer = await context.newPage();
    await edit(peer);
    await peer.locator('.edit-items-input').fill('另一页的修改');
    await peer.locator('.edit-form .primary-button').click();
    await peer.locator('.agenda-row').waitFor();
    await peer.close();
    await page.locator('.edit-form .primary-button').click();
    await page.locator('.edit-form .form-error').waitFor();
    await page.evaluate(() => {
      window.changes = 0;
      navigator.serviceWorker.addEventListener('controllerchange', () => window.changes++);
    });
    version = b;
    assert.equal(await update(), 'installed');
    assert.equal(await page.evaluate(() => window.changes), 0);
    assert.equal(await page.locator('.edit-items-input').inputValue(), '未保存的修改');
    await page.goto(url);
    await checkPage('A');
    await checkZip('A', '另一页的修改');
    await page.close();
    await context.setOffline(true);
    page = await context.newPage();
    await page.goto(url);
    await checkPage('B');
    await checkZip('B', '另一页的修改');
    await page.goto(url + '#/today');
    const recover = page.getByRole('button', { name: /继续未保存的修改/ });
    await recover.click();
    assert.equal(await page.locator('.edit-items-input').inputValue(), '未保存的修改');
    await page.locator('.edit-form .primary-button').click();
    await page.locator('.edit-form .form-error').filter({ hasText: '已更新' }).waitFor();
    await page.getByRole('button', { name: '取消修改' }).click();
    await page.reload();
    await page.locator('.agenda-row').filter({ hasText: '另一页的修改' }).waitFor();
    assert.equal(await recover.count(), 0);
  } finally {
    await context.close();
    server.close();
    server.closeAllConnections();
  }
}
