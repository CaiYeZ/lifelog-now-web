import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import JSZip from 'jszip';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'http://127.0.0.1:4173/';
const RESULTS = path.join(ROOT, 'test-results');
fs.mkdirSync(RESULTS, { recursive: true });

const chromeCandidates = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium'
].filter(Boolean);
const executablePath = chromeCandidates.find((candidate) => fs.existsSync(candidate));
if (!executablePath) throw new Error('找不到 Chrome 或 Edge；可用 CHROME_PATH 指定。');

async function serverReady() {
  try {
    const response = await fetch(BASE);
    return response.ok;
  } catch {
    return false;
  }
}

let previewProcess = null;
if (!(await serverReady())) {
  previewProcess = spawn(
    process.execPath,
    [path.join(ROOT, 'node_modules/vite/bin/vite.js'), 'preview', '--host', '127.0.0.1', '--port', '4173', '--strictPort'],
    { cwd: ROOT, stdio: 'ignore' }
  );
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await serverReady()) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!(await serverReady())) throw new Error('预览服务器没有启动。');
}

const browser = await chromium.launch({ executablePath, headless: true });
const errors = [];
const passes = [];
function pass(message) {
  passes.push(message);
  console.log(`  ✓ ${message}`);
}
function watch(page, name) {
  page.on('pageerror', (error) => errors.push(`${name} PAGEERROR: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${name} CONSOLE: ${message.text()}`);
  });
}
async function toast(page, text) {
  const item = page.locator('.toast').filter({ hasText: text }).last();
  await item.waitFor({ state: 'visible', timeout: 8_000 });
}
async function noHorizontalOverflow(page, label) {
  const size = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth
  }));
  assert.ok(size.scroll <= size.client, `${label} 有横向溢出：${JSON.stringify(size)}`);
}

try {
  console.log('\n[1] PWA 清单与离线资源');
  const manifestResponse = await fetch(`${BASE}manifest.webmanifest`);
  assert.equal(manifestResponse.status, 200);
  const manifest = await manifestResponse.json();
  assert.equal(manifest.short_name, '此刻');
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.icons.some((icon) => icon.sizes === '192x192'));
  assert.ok(manifest.icons.some((icon) => icon.purpose === 'maskable'));
  for (const icon of manifest.icons) {
    assert.equal((await fetch(new URL(icon.src, BASE))).status, 200, `图标 ${icon.src}`);
  }
  for (const file of ['app.js', 'styles.css', 'service-worker.js']) {
    assert.equal((await fetch(`${BASE}${file}`)).status, 200, `${file} 应可读取`);
  }
  const builtHtml = await (await fetch(BASE)).text();
  assert.match(builtHtml, /src="\.\/app\.js"/);
  assert.match(builtHtml, /href="\.\/styles\.css"/);
  assert.ok(!builtHtml.includes('registerSW.js'));
  pass('发布文件均为可读名称，清单、图标和 Service Worker 均可读取');

  console.log('\n[2] 安卓尺寸：截止 / 此刻 / 开始');
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    acceptDownloads: true
  });
  let page = await mobile.newPage();
  watch(page, 'mobile');
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  await page.waitForTimeout(500);
  assert.equal(await page.locator('.sidebar').evaluate((el) => getComputedStyle(el).display), 'none');
  assert.equal(await page.locator('.mobile-nav').evaluate((el) => getComputedStyle(el).display), 'grid');
  await noHorizontalOverflow(page, '手机空白页');
  await page.screenshot({ path: path.join(RESULTS, 'mobile-empty.png'), fullPage: true });
  pass('手机布局生效，空白页无横向溢出');

  await page.locator('#items-input').fill('睡觉\n吃午饭(卤肉饭)');
  await page.locator('#note-input').fill('今天试一下新的 Lifelog。\n\n希望以后不再漏掉细节。');
  await page.locator('#location-input').fill('株洲');
  await page.locator('.composer-card button[type="submit"]').click();
  await toast(page, '已保存在本机');
  let cards = page.locator('.timeline-item');
  assert.equal(await cards.count(), 1);
  const firstTime = await cards.first().locator('.entry-time').innerText();
  assert.match(firstTime, /^\d{2}:\d{2}$/);
  assert.match(await cards.first().innerText(), /截止/);
  assert.match(await cards.first().innerText(), /吃午饭\(卤肉饭\)/);
  assert.match(await cards.first().innerText(), /希望以后不再漏掉细节/);
  assert.equal(await cards.first().locator('.entry-items li').count(), 2);
  assert.equal(await page.locator('#items-input').inputValue(), '');
  assert.equal(await page.locator('#note-input').inputValue(), '');
  assert.equal(await page.locator('#location-input').inputValue(), '株洲');
  pass('截止记录当场写入：时分精确到分钟，多条事项、感想、地点均显示');

  // Regression: a normal refresh after saving must render from the new app shell,
  // without Ctrl+F5 and without losing the record already in IndexedDB.
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  assert.equal(await page.locator('.timeline-item').count(), 1);
  assert.match(await page.locator('.timeline-item').first().innerText(), /吃午饭\(卤肉饭\)/);
  pass('保存后进行普通刷新也能直接恢复页面与记录，无需强制刷新');

  // Frequent matters sit directly above the input: one tap adds, another removes.
  const lunchChip = page.locator('.quick-chip').filter({ hasText: '吃午饭(卤肉饭)' }).first();
  await lunchChip.waitFor();
  await lunchChip.click();
  assert.equal(await page.locator('#items-input').inputValue(), '吃午饭(卤肉饭)');
  assert.equal(await lunchChip.getAttribute('aria-pressed'), 'true');
  await lunchChip.click();
  assert.equal(await page.locator('#items-input').inputValue(), '');
  assert.equal(await lunchChip.getAttribute('aria-pressed'), 'false');
  pass('常写事项就在输入框上方，可一点加入、再点移出');

  // An unfinished observation must survive a refresh, including its time mode
  // and background field, instead of losing details the user was in the middle of typing.
  await page.locator('.mode-tab-now').click();
  await page.locator('#items-input').fill('写到一半的草稿');
  await page.locator('#background-input').fill('正在听的背景');
  await page.locator('#note-input').fill('千万别丢的细节');
  await page.waitForTimeout(80);
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  assert.equal(await page.locator('.mode-tab-now').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('#items-input').inputValue(), '写到一半的草稿');
  assert.equal(await page.locator('#background-input').inputValue(), '正在听的背景');
  assert.equal(await page.locator('#note-input').inputValue(), '千万别丢的细节');
  assert.equal(await page.locator('.timeline-item').count(), 1);
  pass('未保存的事项、模式、背景与感想在普通刷新后仍完整保留');

  // Clear the draft so it does not leak into the following checks.
  await page.locator('.mode-tab-cutoff').click();
  await page.locator('#items-input').fill('');
  await page.locator('#note-input').fill('');
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => localStorage.getItem('lifelog.composerDraft.v1')), null);

  await page.locator('.mode-tab-now').click();
  await page.locator('#items-input').fill('制作 mod');
  await page.locator('#background-input').fill('看《一起同过窗 2》');
  await page.locator('#note-input').fill('主线剧情✅');
  await page.locator('.composer-card button[type="submit"]').click();
  await toast(page, '此刻');
  cards = page.locator('.timeline-item');
  assert.equal(await cards.count(), 2);
  assert.match(await cards.last().innerText(), /此刻/);
  assert.match(await cards.last().innerText(), /背景播放：看《一起同过窗 2》/);
  assert.equal(await page.locator('.mode-tab-cutoff').getAttribute('aria-selected'), 'true');
  await page.locator('.active-background-card').waitFor();
  assert.match(await page.locator('.active-background-card').innerText(), /看《一起同过窗 2》/);
  assert.match(await page.locator('.active-background-card').getAttribute('title'), /背景仍在播放/);
  assert.equal(await page.locator('.background-dock').isVisible(), false);
  pass('此刻记录保存后自动回到截止；手机端只在输入框下方保留紧凑的背景状态，不重复占空间');

  await page.locator('.mode-tab-cutoff').click();
  await page.locator('.active-background-card').waitFor();
  assert.equal(await page.locator('.active-background-card input[type="checkbox"]').isChecked(), false);
  await page.locator('#items-input').fill('拿外卖');
  await page.locator('.composer-card button[type="submit"]').click();
  await toast(page, '截止');
  cards = page.locator('.timeline-item');
  assert.equal(await cards.count(), 3);
  const takeaway = cards.last();
  assert.equal(await takeaway.locator('.entry-background').count(), 0);
  assert.equal(await takeaway.locator('.entry-items li').count(), 1);
  assert.equal(await page.locator('.timeline-item .entry-background').count(), 1);
  await page.locator('.active-background-card').waitFor();
  pass('新增其他事项时不会复制背景，也不把它算进新记录；背景仍保持为当前状态');

  await page.locator('.mobile-nav-item').filter({ hasText: '今日' }).click();
  await page.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  await page.locator('.background-dock').waitFor();
  assert.match(await page.locator('.background-dock').innerText(), /看《一起同过窗 2》/);
  await page.locator('.background-dock-stop').click();
  await toast(page, '结束背景播放已记入');
  assert.equal(await page.locator('.background-dock').count(), 0);
  cards = page.locator('.timeline-item');
  assert.equal(await cards.count(), 4);
  assert.match(await cards.last().innerText(), /结束背景播放：看《一起同过窗 2》/);
  pass('背景状态在其他页面也可见，可直接结束并生成一条准确时刻的截止记录');

  await page.locator('.mobile-nav-item').filter({ hasText: '落笔' }).click();
  await page.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  assert.equal(await page.locator('.background-dock').count(), 0);
  assert.equal(await page.locator('.active-background-card').count(), 0);

  await page.locator('.mode-tab-start').click();
  await page.locator('#items-input').fill('开始读一本书');
  await page.locator('.composer-card button[type="submit"]').click();
  await toast(page, '开始');
  cards = page.locator('.timeline-item');
  assert.equal(await cards.count(), 5);
  assert.match(await cards.last().innerText(), /开始读一本书/);
  assert.match(await cards.last().locator('.mode-badge').innerText(), /^开始$/);
  assert.equal(await page.locator('.mode-tab-cutoff').getAttribute('aria-selected'), 'true');
  pass('开始式单独保留；保存后自动回到最常用的截止模式，减少下次记错模式');

  console.log('\n[3] 只改文字、保留历史版本');
  await page.locator('.mode-tab-cutoff').click();
  await page.locator('#items-input').fill('临时删除测试');
  await page.locator('.composer-card button[type="submit"]').click();
  await toast(page, '截止');
  cards = page.locator('.timeline-item');
  assert.equal(await cards.count(), 6);
  await cards.last().getByRole('button', { name: '删除', exact: true }).click();
  await cards.last().locator('.danger-button').click();
  await toast(page, '这一条已删除');
  assert.equal(await page.locator('.timeline-item').count(), 5);
  assert.ok(!(await page.locator('.timeline').innerText()).includes('临时删除测试'));
  pass('删除需二次确认，确认后从时间线消失');

  const first = page.locator('.timeline-item').first();
  await first.getByRole('button', { name: '改文字', exact: true }).click();
  await first.locator('.edit-form textarea').first().fill('睡觉\n吃午饭(牛肉饭)');
  await first.locator('.edit-form .primary-button').click();
  await toast(page, '文字已更新');
  assert.equal(await first.locator('.entry-time').innerText(), firstTime);
  assert.match(await first.innerText(), /牛肉饭/);
  assert.match(await first.locator('.mode-badge').innerText(), /^截止$/);
  await first.getByRole('button', { name: /历史 1/ }).click();
  assert.match(await first.locator('.history-panel').innerText(), /卤肉饭/);
  await first.locator('.history-panel .history-version .text-button').first().click();
  await toast(page, '旧版本的内容已恢复');
  assert.match(await first.innerText(), /卤肉饭/);
  assert.equal(await first.locator('.entry-time').innerText(), firstTime);
  await first.getByRole('button', { name: /历史 2/ }).waitFor();
  pass('改文字不改变原记录时刻和模式；旧版本可查看、可恢复，恢复也追加历史');

  console.log('\n[4] 飞行模式、关闭重开、回到正确时间');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true });
      });
    }
  });
  await mobile.setOffline(true);
  await page.waitForFunction(() => !navigator.onLine);
  await page.locator('.mobile-status').filter({ hasText: '离线' }).waitFor();
  const offlineClock = await page.locator('.big-clock').innerText();
  await page.locator('#items-input').fill('离线时买的奶茶');
  await page.locator('#note-input').fill('在外面的细节，当场记下。');
  await page.locator('.composer-card button[type="submit"]').click();
  await toast(page, '已保存在本机');
  assert.equal(await page.locator('.timeline-item').count(), 6);
  assert.equal(await page.evaluate(() => localStorage.getItem('lifelog.dirty.v1')), '1');
  await page.screenshot({ path: path.join(RESULTS, 'mobile-offline.png'), fullPage: true });
  await noHorizontalOverflow(page, '手机有记录页面');
  await page.close();

  page = await mobile.newPage();
  watch(page, 'mobile-reopen');
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 20_000 });
  await page.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  await page.locator('.timeline-item').first().waitFor();
  const bodyOffline = await page.locator('body').innerText();
  assert.match(bodyOffline, /离线时买的奶茶/);
  assert.match(bodyOffline, /在外面的细节，当场记下/);
  assert.equal(await page.locator('.timeline-item').count(), 6);
  assert.equal(await page.evaluate(() => localStorage.getItem('lifelog.dirty.v1')), '1');
  assert.match(await page.locator('.timeline-item').last().locator('.entry-time').innerText(), /^\d{2}:\d{2}$/);
  assert.ok(offlineClock.includes(await page.locator('.timeline-item').last().locator('.entry-time').innerText()));
  await mobile.setOffline(false);
  await page.waitForFunction(() => navigator.onLine);
  pass('飞行模式下写入成功；彻底关闭页面再离线打开，记录、文字和原始时分都还在');

  console.log('\n[5] 导出完整备份与 Typora Markdown');
  await page.locator('.mobile-nav-item').filter({ hasText: '设置' }).click();
  await page.locator('h1').filter({ hasText: '让它一直在你手里。' }).waitFor();
  assert.equal(await page.locator('#client-id').inputValue(), '');
  assert.equal(await page.getByRole('button', { name: /连接 Drive 并同步/ }).isDisabled(), true);
  await noHorizontalOverflow(page, '手机设置页面');
  await page.screenshot({ path: path.join(RESULTS, 'mobile-settings.png'), fullPage: true });

  const backupPath = path.join(RESULTS, 'e2e-backup.json');
  const [backupDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '导出 JSON' }).click()
  ]);
  await backupDownload.saveAs(backupPath);
  const backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
  assert.equal(backup.app, 'lifelog-now');
  assert.equal(backup.schema, 1);
  assert.equal(backup.entries.length, 7);
  assert.equal(backup.entries.filter((entry) => entry.deletedAt !== null).length, 1);
  const firstBackup = backup.entries.find((entry) => entry.items[0] === '睡觉');
  assert.equal(firstBackup.history.length, 2);
  assert.equal(firstBackup.rev, 3);
  pass('完整 JSON 备份含 6 条可见记录、1 条删除墓碑和全部历史版本');

  const zipPath = path.join(RESULTS, 'e2e-markdown.zip');
  const [zipDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /下载 ZIP/ }).click()
  ]);
  await zipDownload.saveAs(zipPath);
  const zip = await JSZip.loadAsync(fs.readFileSync(zipPath));
  const names = Object.keys(zip.files).filter((name) => name.endsWith('.md'));
  assert.equal(names.length, 1);
  const markdown = await zip.file(names[0]).async('string');
  assert.match(markdown, /@株洲\n\n\*\*\d{2}:\d{2} 截止\*\*/);
  assert.match(markdown, /\*\*\d{2}:\d{2} 此刻\*\*\n\n- 制作 mod\n- 背景播放：看《一起同过窗 2》/);
  assert.match(markdown, /> 今天试一下新的 Lifelog。\n>\n> 希望以后不再漏掉细节。/);
  assert.match(markdown, /结束背景播放：看《一起同过窗 2》/);
  assert.ok(!markdown.includes('临时删除测试'));
  assert.ok(!markdown.includes('牛肉饭'));
  assert.ok(!/(\d+\s*(分钟|小时))|大约|估计/.test(markdown));
  pass('Markdown 保留原有写法、感想和背景视觉区分；不输出推测时长或已删除内容');

  console.log('\n[6] 在全新电脑浏览器中恢复备份并重读');
  const desktop = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    acceptDownloads: true
  });
  const desktopPage = await desktop.newPage();
  watch(desktopPage, 'desktop');
  await desktopPage.goto(BASE, { waitUntil: 'networkidle' });
  await desktopPage.locator('.side-nav-item').filter({ hasText: '设置' }).click();
  await desktopPage.locator('.side-nav-item').filter({ hasText: '设置' }).waitFor();
  await desktopPage.locator('input[type="file"]').setInputFiles(backupPath);
  await toast(desktopPage, '备份已合并：新增 7 条');
  await desktopPage.locator('.side-nav-item').filter({ hasText: '落笔' }).click();
  await desktopPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  assert.equal(await desktopPage.evaluate(() => document.activeElement?.id), 'items-input');
  assert.equal(await desktopPage.locator('.timeline-item').count(), 6);
  assert.ok((await desktopPage.locator('.timeline').innerText()).includes('卤肉饭'));
  assert.ok(!(await desktopPage.locator('.timeline').innerText()).includes('临时删除测试'));
  await noHorizontalOverflow(desktopPage, '电脑页面');
  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-populated.png'), fullPage: true });
  pass('全新浏览器只靠备份就恢复了记录、历史、删除状态与正确时分');

  await desktopPage.locator('.side-nav-item').filter({ hasText: '重读' }).click();
  await desktopPage.locator('h1').filter({ hasText: '重读，是另一半。' }).waitFor();
  assert.ok((await desktopPage.locator('.day-card').count()) >= 1);
  const dayCardText = await desktopPage.locator('.day-card').first().innerText();
  assert.match(dayCardText, /6 笔记录/);
  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-review.png'), fullPage: true });
  await desktopPage.getByPlaceholder('搜一个词，回到那一天…').fill('奶茶');
  await desktopPage.locator('.search-result-card').waitFor();
  assert.equal(await desktopPage.locator('.search-result-card').count(), 1);
  assert.match(await desktopPage.locator('.search-result-card').innerText(), /离线时买的奶茶/);
  await desktopPage.locator('.search-result-card').click();
  await desktopPage.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  assert.match(await desktopPage.locator('.timeline').innerText(), /离线时买的奶茶/);
  pass('重读页按天归档，可搜索原文并回到发生的那一天');

  assert.deepEqual(errors, [], `浏览器出现错误：\n${errors.join('\n')}`);
  pass('全程没有控制台错误或未捕获异常');
  console.log(`\nE2E 通过：${passes.length} 个检查组`);
} finally {
  await browser.close();
  if (previewProcess) previewProcess.kill();
}
