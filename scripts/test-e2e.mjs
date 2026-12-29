import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import JSZip from 'jszip';
import { testShellUpdate } from './test-shell-update.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Always use a dedicated port so a developer preview left running on 4173
// (possibly with an older in-memory asset snapshot) cannot hide a regression.
const BASE = 'http://127.0.0.1:4174/';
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
if (await serverReady()) {
  throw new Error('端到端测试专用端口 4174 已被占用，请先关闭占用该端口的进程。');
}
previewProcess = spawn(
  process.execPath,
  [path.join(ROOT, 'node_modules/vite/bin/vite.js'), 'preview', '--host', '127.0.0.1', '--port', '4174', '--strictPort'],
  { cwd: ROOT, stdio: 'ignore' }
);
for (let attempt = 0; attempt < 40; attempt += 1) {
  if (await serverReady()) break;
  await new Promise((resolve) => setTimeout(resolve, 250));
}
if (!(await serverReady())) throw new Error('预览服务器没有启动。');

function stopPreview() {
  if (!previewProcess) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(previewProcess.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    previewProcess.kill('SIGTERM');
  }
  previewProcess = null;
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
async function assertReadableTextSizes(page, label) {
  const tooSmall = await page.evaluate(() => {
    const found = new Map();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const text = node.textContent?.replace(/\s+/g, ' ').trim();
      const element = node.parentElement;
      if (!text || !element || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'OPTION'].includes(element.tagName)) continue;
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = element.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      const fontSize = parseFloat(style.fontSize);
      if (fontSize < 11.9) {
        const key = `${fontSize}|${element.tagName}.${String(element.className).slice(0, 50)}|${text.slice(0, 24)}`;
        found.set(key, { fontSize, text: text.slice(0, 24), className: String(element.className).slice(0, 60) });
      }
    }
    return [...found.values()].slice(0, 20);
  });
  assert.deepEqual(tooSmall, [], `${label} 仍有小于 12px 的可见文字：${JSON.stringify(tooSmall)}`);
}
async function reportLowContrast(page, label) {
  const issues = await page.evaluate(() => {
    const parseColor = (value) => {
      const match = value.match(/rgba?\(([^)]+)\)/);
      if (!match) return { r: 0, g: 0, b: 0, a: 0 };
      const parts = match[1].split(',').map((part) => Number(part.trim()));
      return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
    };
    const blend = (top, bottom) => ({
      r: top.r * top.a + bottom.r * (1 - top.a),
      g: top.g * top.a + bottom.g * (1 - top.a),
      b: top.b * top.a + bottom.b * (1 - top.a),
      a: top.a + bottom.a * (1 - top.a)
    });
    const luminance = ({ r, g, b }) => {
      const channels = [r, g, b].map((value) => value / 255).map((value) =>
        value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
      );
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    };
    const contrast = (a, b) => {
      const first = luminance(a);
      const second = luminance(b);
      return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
    };
    const found = new Map();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const text = node.textContent?.replace(/\s+/g, ' ').trim();
      const element = node.parentElement;
      if (!text || !element) continue;
      if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'OPTION'].includes(element.tagName)) continue;
      if (element.closest('.sr-only, .visually-hidden-input, [aria-hidden="true"]')) continue;
      // Gradient-filled buttons were audited visually; the computed
      // backgroundColor fallback cannot represent their actual backdrop.
      if (element.closest('.primary-button, .brand-seal')) continue;
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = element.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1 || rect.bottom < 0 || rect.top > window.innerHeight * 2) continue;
      let opacity = 1;
      const layers = [];
      for (let current = element; current; current = current.parentElement) {
        const currentStyle = getComputedStyle(current);
        opacity *= Number(currentStyle.opacity || 1);
        const background = parseColor(currentStyle.backgroundColor);
        if (background.a > 0) {
          layers.push(background);
          if (background.a >= 0.999) break;
        }
      }
      if (opacity < 0.05) continue;
      let effectiveBackground = { r: 243, g: 238, b: 228, a: 1 };
      for (const layer of layers.reverse()) effectiveBackground = blend(layer, effectiveBackground);
      const foreground = parseColor(style.color);
      foreground.a *= opacity;
      const effectiveForeground = blend(foreground, effectiveBackground);
      const fontSize = parseFloat(style.fontSize);
      const fontWeight = Number(style.fontWeight) || 400;
      const large = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
      const required = large ? 3 : 4.5;
      const ratio = contrast(effectiveForeground, effectiveBackground);
      if (ratio < required) {
        const key = `${element.tagName}.${String(element.className).slice(0, 45)}|${style.color}|${Math.round(ratio * 10)}`;
        found.set(key, {
          ratio: Number(ratio.toFixed(2)),
          required,
          fontSize,
          fontWeight,
          text: text.slice(0, 30),
          element: `${element.tagName}.${String(element.className).slice(0, 55)}`
        });
      }
    }
    return [...found.values()].sort((a, b) => a.ratio - b.ratio).slice(0, 30);
  });
  assert.deepEqual(issues, [], `${label} 有对比度不足的文字：${JSON.stringify(issues)}`);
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
  await assertReadableTextSizes(page, '手机落笔页');
  await reportLowContrast(page, '手机落笔页');
  const mobileTargets = await page.evaluate(() => {
    const selectors = ['.backfill-toggle', '.shopping-toggle', '.quick-toggle', '.inline-tool-button', '.mobile-status', '.mobile-nav-item'];
    return selectors.flatMap((selector) =>
      [...document.querySelectorAll(selector)].map((element) => {
        const rect = element.getBoundingClientRect();
        return { selector, width: rect.width, height: rect.height };
      })
    );
  });
  for (const target of mobileTargets) {
    assert.ok(
      target.width >= 43.5 && target.height >= 43.5,
      `手机触控目标应至少 44px：${JSON.stringify(target)}`
    );
  }
  await page.locator('.quick-toggle').focus();
  await page.keyboard.press('Tab');
  const keyboardFocus = await page.evaluate(() => {
    const element = document.activeElement;
    if (!element) return null;
    const style = getComputedStyle(element);
    return {
      text: element.textContent?.trim(),
      outlineStyle: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth)
    };
  });
  assert.ok(keyboardFocus !== null);
  assert.match(keyboardFocus.text ?? '', /链接/);
  assert.notEqual(keyboardFocus.outlineStyle, 'none');
  assert.ok(keyboardFocus.outlineWidth >= 2, `键盘焦点环应清晰可见：${JSON.stringify(keyboardFocus)}`);
  await page.locator('.skip-link').focus();
  assert.equal(await page.locator('.skip-link').isVisible(), true);
  await page.locator('.skip-link').click();
  await page.waitForFunction(() => document.activeElement?.id === 'main-content');
  await page.locator('#items-input').click();
  const pointerFocus = await page.evaluate(() => {
    const element = document.activeElement;
    if (!element) return null;
    return { id: element.id, outlineStyle: getComputedStyle(element).outlineStyle };
  });
  assert.equal(pointerFocus?.id, 'items-input');
  assert.equal(pointerFocus?.outlineStyle, 'none');
  pass('手机主要控件达到 44px 触控目标，纯键盘导航有焦点环，鼠标或触摸输入后不再残留描边');
  await page.screenshot({ path: path.join(RESULTS, 'mobile-empty.png'), fullPage: true });
  pass('手机布局生效，空白页无横向溢出');

  await page.locator('#items-input').fill('睡觉\n吃午饭(卤肉饭)');
  await page.locator('#note-input').fill('今天试一下新的 Lifelog。\n\n希望以后不再漏掉细节。');
  await page.locator('#location-input').fill('株洲');
  await page.locator('.composer-card button[type="submit"]').click();
  await toast(page, '已保存在本机');
  assert.equal(await page.locator('#items-input').inputValue(), '');
  assert.equal(await page.locator('#note-input').inputValue(), '');
  assert.equal(await page.locator('#location-input').inputValue(), '株洲');
  await page.locator('.mobile-nav-item').filter({ hasText: '今日' }).click();
  await page.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  let cards = page.locator('.timeline-item');
  assert.equal(await cards.count(), 1);
  const firstTime = await cards.first().locator('.agenda-row-time').innerText();
  assert.match(firstTime, /^\d{2}:\d{2}$/);
  assert.match(await cards.first().locator('.agenda-node').getAttribute('title'), /截止/);
  assert.match(await cards.first().innerText(), /吃午饭\(卤肉饭\)/);
  await cards.first().locator('.agenda-row').click();
  assert.match(await cards.first().innerText(), /希望以后不再漏掉细节/);
  assert.equal(await cards.first().locator('.entry-items li').count(), 2);
  const firstActions = cards.first().locator('.agenda-actions');
  assert.equal(await firstActions.evaluate(el => getComputedStyle(el).opacity), '1', '触屏展开后直接显示操作');
  assert.equal(await firstActions.getByRole('button', { name: /历史版本/ }).isDisabled(), true);
  assert.equal(await cards.first().locator('.agenda-node').isVisible(), true);
  assert.equal(await cards.first().locator('.location-badge').isVisible(), false);
  const countBox = await page.locator('.agenda-date-count').boundingBox();
  const routeBox = await page.locator('.agenda-date-route').boundingBox();
  assert.ok(routeBox && countBox && routeBox.y >= countBox.y + countBox.height, '地点在记录数下方单独一行');
  await page.locator('.mobile-nav-item').filter({ hasText: '落笔' }).click();
  await page.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  pass('截止记录当场写入：时分精确到分钟，多条事项、感想、地点均显示');

  // Regression: a normal refresh after saving must render from the new app shell,
  // without Ctrl+F5 and without losing the record already in IndexedDB.
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  await page.locator('.mobile-nav-item').filter({ hasText: '今日' }).click();
  await page.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  assert.equal(await page.locator('.timeline-item').count(), 1);
  assert.match(await page.locator('.timeline-item').first().innerText(), /吃午饭\(卤肉饭\)/);
  await page.locator('.mobile-nav-item').filter({ hasText: '落笔' }).click();
  await page.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  pass('保存后进行普通刷新也能直接恢复页面与记录，无需强制刷新');

  // Shortcuts are created by the user, never inferred from saved frequency.
  assert.equal(
    await page.locator('.quick-chip').filter({ hasText: '吃午饭(卤肉饭)' }).count(),
    0
  );
  await page.locator('.quick-toggle').click();
  await page.locator('#quick-palette').waitFor();
  await page.locator('#quick-item-input').fill('吃午饭(卤肉饭)');
  await page.locator('.quick-manage-add').getByRole('button', { name: '添加', exact: true }).click();
  const lunchChip = page.locator('#quick-palette .quick-chip').filter({ hasText: '吃午饭(卤肉饭)' }).first();
  await lunchChip.waitFor();
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  assert.equal(await page.locator('#quick-palette').count(), 0);
  await page.locator('.quick-toggle').click();
  await page.locator('#quick-palette').waitFor();
  await lunchChip.waitFor();
  await page.waitForFunction(() => Boolean(document.activeElement?.closest('#quick-palette')));
  assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('#quick-palette'))), true, '打开常写抽屉后应把焦点移入抽屉');
  await lunchChip.click();
  assert.equal(await page.locator('#items-input').inputValue(), '吃午饭(卤肉饭)');
  assert.equal(await lunchChip.getAttribute('aria-pressed'), 'true');
  await lunchChip.click();
  assert.equal(await page.locator('#items-input').inputValue(), '');
  assert.equal(await lunchChip.getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('#quick-palette .quick-chip').count(), 1);
  await page.locator('.quick-palette-foot').getByRole('button', { name: '完成' }).click();
  assert.equal(await page.locator('#quick-palette').count(), 0);
  await page.waitForFunction(() => document.activeElement?.classList.contains('quick-toggle'));
  pass('常写只显示用户亲手创建的事项，刷新后保留；焦点进入抽屉并在完成后回到触发按钮');

  // A shortcut inserted while editing goes beside the caret's line, not to the end of the textarea.
  await page.locator('#items-input').fill('开头\n结尾');
  await page.locator('#items-input').evaluate((input) => input.setSelectionRange(2, 2));
  await page.locator('.quick-toggle').click();
  await page.locator('#quick-palette .quick-chip').filter({ hasText: '吃午饭(卤肉饭)' }).click();
  await page.waitForFunction(() => {
    const input = document.querySelector('#items-input');
    return input?.value === '开头\n吃午饭(卤肉饭)\n结尾' && input.selectionStart === 11;
  });
  await page.locator('.quick-palette-foot').getByRole('button', { name: '完成' }).click();
  await page.locator('#items-input').fill('');
  pass('常写按输入光标所在行插入，并把光标留在刚插入的事项之后');

  // Many shortcuts must not push the editor down: the palette floats above it and scrolls internally.
  const manyQuickItems = [
    '吃午饭(卤肉饭)',
    ...Array.from({ length: 19 }, (_, index) => `常写测试 ${String(index + 1).padStart(2, '0')}`)
  ];
  await page.evaluate((items) => {
    localStorage.setItem('lifelog.quickItems.v1', JSON.stringify(items));
  }, manyQuickItems);
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  assert.equal(await page.locator('.quick-chip').count(), 0);
  const inputTopBeforePalette = await page.locator('#items-input').evaluate((element) =>
    element.getBoundingClientRect().top + window.scrollY
  );
  await page.locator('.quick-toggle').click();
  const quickPalette = page.locator('#quick-palette');
  await quickPalette.waitFor();
  assert.equal(await quickPalette.locator('.quick-chip').count(), 20);
  assert.equal(await page.locator('.quick-tool-count').innerText(), '20');
  await page.screenshot({ path: path.join(RESULTS, 'mobile-quick-palette.png') });
  await page.waitForTimeout(450);
  const quickLayout = await page.evaluate(() => {
    const palette = document.querySelector('#quick-palette');
    const list = palette?.querySelector('.quick-options');
    const input = document.querySelector('#items-input');
    const chip = palette?.querySelector('.quick-chip');
    const mark = palette?.querySelector('.quick-option-mark');
    if (!palette || !list || !input || !chip || !mark) return null;
    return {
      palettePosition: getComputedStyle(palette).position,
      paletteTop: palette.getBoundingClientRect().top,
      listOverflow: getComputedStyle(list).overflowY,
      listScrollHeight: list.scrollHeight,
      listClientHeight: list.clientHeight,
      inputDocumentTop: input.getBoundingClientRect().top + window.scrollY,
      inputBottom: input.getBoundingClientRect().bottom,
      chipHeight: chip.getBoundingClientRect().height,
      markWidth: mark.getBoundingClientRect().width,
      markHeight: mark.getBoundingClientRect().height,
      paletteBottom: palette.getBoundingClientRect().bottom,
      perItemDeleteButtons: palette.querySelectorAll('.quick-option-remove').length
    };
  });
  assert.ok(quickLayout !== null);
  assert.equal(quickLayout.palettePosition, 'relative');
  assert.equal(quickLayout.listOverflow, 'auto');
  assert.ok(quickLayout.listScrollHeight > quickLayout.listClientHeight, `常写很多时应在面板内部滚动：${JSON.stringify(quickLayout)}`);
  assert.ok(Math.abs(quickLayout.inputDocumentTop - inputTopBeforePalette) < 1, `常写面板不应把输入框挤下去：${JSON.stringify({ inputTopBeforePalette, quickLayout })}`);
  assert.ok(quickLayout.paletteTop >= quickLayout.inputBottom, `常写面板不应遮住输入区：${JSON.stringify(quickLayout)}`);
  assert.ok(quickLayout.chipHeight >= 43.5, `常写抽屉内的操作也应达到 44px 触控目标：${JSON.stringify(quickLayout)}`);
  assert.equal(quickLayout.perItemDeleteButtons, 0, '常写每一项不再带单独的删除按钮');
  assert.ok(
    quickLayout.markWidth >= 16 && Math.abs(quickLayout.markWidth - quickLayout.markHeight) < 1 && quickLayout.markWidth <= 22,
    `常写勾选标记应是小圆形，不应被文字布局撑开：${JSON.stringify(quickLayout)}`
  );
  assert.ok(quickLayout.paletteBottom <= 844, `常写抽屉打开后应进入视口：${JSON.stringify(quickLayout)}`);
  await page.locator('.quick-palette-foot').getByRole('button', { name: '完成' }).click();
  assert.equal(await page.locator('#quick-palette').count(), 0);
  pass('常写按钮在链接旁；面板位于输入框下方、不遮挡也不挤动输入区，数量多时内部滚动');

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
  assert.match(await page.locator('.draft-paper').innerText(), /写到一半的草稿/);
  pass('未保存的事项、模式、背景与感想在普通刷新后仍完整保留');

  // Clear the draft so it does not leak into the following checks.
  await page.locator('.mode-tab-cutoff').click();
  await page.locator('#items-input').fill('');
  await page.locator('#note-input').fill('');
  await page.waitForTimeout(100);
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('lifelog.composerDraft.v1'))), []);

  await page.locator('.mode-tab-now').click();
  await page.locator('#items-input').fill('制作 mod');
  await page.locator('#background-input').fill('看《一起同过窗 2》');
  await page.locator('#note-input').fill('主线剧情✅');
  await page.locator('.composer-card button[type="submit"]').click();
  await toast(page, '此刻');
  assert.equal(await page.locator('.mode-tab-cutoff').getAttribute('aria-selected'), 'true');
  await page.locator('.active-background-card').waitFor();
  assert.match(await page.locator('.active-background-card').innerText(), /看《一起同过窗 2》/);
  assert.match(await page.locator('.active-background-card').getAttribute('title'), /背景仍在播放/);
  assert.equal(await page.locator('.background-dock').isVisible(), false);
  await page.locator('.mobile-nav-item').filter({ hasText: '今日' }).click();
  await page.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  cards = page.locator('.timeline-item');
  assert.equal(await cards.count(), 2);
  assert.match(await cards.last().locator('.agenda-node').getAttribute('title'), /此刻/);
  await cards.last().locator('.agenda-row').click();
  assert.match(await cards.last().innerText(), /背景播放：看《一起同过窗 2》/);
  await page.locator('.mobile-nav-item').filter({ hasText: '落笔' }).click();
  await page.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  pass('此刻记录保存后自动回到截止；手机端只在输入框下方保留紧凑的背景状态，不重复占空间');

  await page.locator('.mode-tab-cutoff').click();
  await page.locator('.active-background-card').waitFor();
  assert.equal(await page.locator('.active-background-card input[type="checkbox"]').isChecked(), false);
  await page.locator('#items-input').fill('拿外卖');
  await page.locator('.composer-card button[type="submit"]').click();
  await toast(page, '截止');
  await page.locator('.mobile-nav-item').filter({ hasText: '今日' }).click();
  await page.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  cards = page.locator('.timeline-item');
  assert.equal(await cards.count(), 3);
  const takeaway = cards.last();
  assert.equal(await takeaway.locator('.entry-background').count(), 0);
  assert.equal(await takeaway.locator('.entry-items li').count(), 1);
  assert.equal(await page.locator('.timeline-item .entry-background').count(), 1);
  await page.locator('.mobile-nav-item').filter({ hasText: '落笔' }).click();
  await page.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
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
  assert.equal(await page.locator('.mode-tab-cutoff').getAttribute('aria-selected'), 'true');
  await page.locator('.mobile-nav-item').filter({ hasText: '今日' }).click();
  await page.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  cards = page.locator('.timeline-item');
  assert.equal(await cards.count(), 5);
  assert.match(await cards.last().innerText(), /开始读一本书/);
  assert.match(await cards.last().locator('.agenda-node').getAttribute('title'), /^开始$/);
  pass('开始式单独保留；保存后自动回到最常用的截止模式，减少下次记错模式');

  console.log('\n[3] 只改文字、保留历史版本');
  await page.locator('.mobile-nav-item').filter({ hasText: '落笔' }).click();
  await page.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  await page.locator('.mode-tab-cutoff').click();
  await page.locator('#items-input').fill('临时删除测试');
  await page.locator('.composer-card button[type="submit"]').click();
  await toast(page, '截止');
  await page.locator('.mobile-nav-item').filter({ hasText: '今日' }).click();
  await page.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  cards = page.locator('.timeline-item');
  assert.equal(await cards.count(), 6);
  await cards.last().locator('.agenda-row').click();
  await cards.last().getByRole('button', { name: '删除', exact: true }).click();
  await cards.last().locator('.danger-button').click();
  await toast(page, '这一条已删除');
  assert.equal(await page.locator('.timeline-item').count(), 5);
  assert.ok(!(await page.locator('.timeline').innerText()).includes('临时删除测试'));
  pass('删除需二次确认，确认后从时间线消失');

  let first = page.locator('.timeline-item').filter({ hasText: '吃午饭(卤肉饭)' });
  const editedEntryId = await first.locator('.timeline-card').getAttribute('id');
  await first.locator('.agenda-row').click();
  await first.getByRole('button', { name: '修改', exact: true }).click();
  first = page.locator(`#${editedEntryId}`);
  await first.locator('.edit-form textarea').first().fill('睡觉\n吃午饭(牛肉饭)');
  await first.locator('.edit-form .primary-button').click();
  await toast(page, '文字已更新');
  assert.equal(await first.locator('.agenda-row-time').innerText(), firstTime);
  assert.match(await first.innerText(), /牛肉饭/);
  assert.match(await first.locator('.agenda-node').getAttribute('title'), /^截止$/);
  await first.getByRole('button', { name: /历史版本 1/ }).click();
  assert.match(await first.locator('.history-panel').innerText(), /卤肉饭/);
  const diff = first.locator('.revision-diff');
  await diff.waitFor();
  assert.equal(await diff.locator('.revision-diff-line.is-added').filter({ hasText: '吃午饭(牛肉饭)' }).count(), 1);
  assert.equal(await diff.locator('.revision-diff-line.is-removed').filter({ hasText: '吃午饭(卤肉饭)' }).count(), 1);
  await first.locator('.history-panel .history-version .text-button').first().click();
  await toast(page, '旧版本的内容已恢复');
  assert.match(await first.innerText(), /卤肉饭/);
  assert.equal(await first.locator('.agenda-row-time').innerText(), firstTime);
  await first.getByRole('button', { name: /历史版本 2/ }).waitFor();
  pass('改文字不改变原记录时刻和模式；旧版本可查看、可恢复，恢复也追加历史');

  console.log('\n[4] 飞行模式、关闭重开、回到正确时间');
  await page.locator('.mobile-nav-item').filter({ hasText: '落笔' }).click();
  await page.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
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
  const offlineClockAfterSave = await page.locator('.big-clock').innerText();
  assert.equal(await page.evaluate(() => localStorage.getItem('lifelog.dirty.v1')), '1');
  await page.locator('.mobile-nav-item').filter({ hasText: '今日' }).click();
  await page.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  assert.equal(await page.locator('.timeline-item').count(), 6);
  await page.screenshot({ path: path.join(RESULTS, 'mobile-offline.png'), fullPage: true });
  await noHorizontalOverflow(page, '手机有记录页面');
  await page.close();

  page = await mobile.newPage();
  watch(page, 'mobile-reopen');
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 20_000 });
  await page.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  await page.locator('.mobile-nav-item').filter({ hasText: '今日' }).click();
  await page.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  await page.locator('.timeline-item').first().waitFor();
  await page.locator('.timeline-item').last().locator('.agenda-row').click();
  assert.equal(await page.locator('.timeline-item').last().locator('.agenda-row').getAttribute('aria-expanded'), 'true');
  const bodyOffline = await page.locator('body').innerText();
  assert.match(bodyOffline, /离线时买的奶茶/);
  assert.match(bodyOffline, /在外面的细节，当场记下/);
  assert.equal(await page.locator('.timeline-item').count(), 6);
  assert.equal(await page.evaluate(() => localStorage.getItem('lifelog.dirty.v1')), '1');
  assert.match(await page.locator('.timeline-item').last().locator('.agenda-row-time').innerText(), /^\d{2}:\d{2}$/);
  const reopenedTime = await page.locator('.timeline-item').last().locator('.agenda-row-time').innerText();
  assert.ok(
    offlineClock.includes(reopenedTime) || offlineClockAfterSave.includes(reopenedTime),
    `离线记录时刻应与保存前后钟点一致：${JSON.stringify({ offlineClock, offlineClockAfterSave, reopenedTime })}`
  );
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
  assert.equal(await page.locator('.settings-jump-nav button').count(), 5);
  assert.equal(await page.locator('.settings-save-state').innerText(), '偏好已保存');
  await page.locator('.settings-jump-nav button').filter({ hasText: '备份与恢复' }).click();
  await page.waitForFunction(() => {
    const target = document.getElementById('settings-backup');
    const rect = target?.getBoundingClientRect();
    return rect !== undefined && rect.top >= 70 && rect.top < window.innerHeight * 0.8;
  });
  assert.ok(await page.locator('#settings-backup h2').evaluate(el => el === document.activeElement));
  await page.keyboard.press('Tab');
  assert.ok(await page.locator('#settings-backup .backup-actions button').first()
    .evaluate(el => el === document.activeElement));
  const driveConfigToggle = page.locator('.drive-config-head button');
  assert.equal(await driveConfigToggle.getAttribute('aria-expanded'), 'true');
  await driveConfigToggle.click();
  await page.locator('#client-id').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.drive-config-head button').getAttribute('aria-expanded'), 'false');
  pass('手机设置页可通过页内导航跳到分区，显示偏好保存状态，并可折叠同步连接配置');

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
  const readExportedEntries = async () => {
    const [download] = await Promise.all([
      desktopPage.waitForEvent('download'),
      desktopPage.getByRole('button', { name: '导出 JSON' }).click()
    ]);
    return JSON.parse(fs.readFileSync(await download.path(), 'utf8')).entries;
  };
  const beforeInvalidImport = await readExportedEntries();
  const brokenBackup = { ...backup, entries: [
    { ...firstBackup, id: 'should-not-be-imported' },
    { ...firstBackup, rev: 1e100 }
  ] };
  await desktopPage.locator('input[type="file"]').setInputFiles({
    name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(brokenBackup))
  });
  await toast(desktopPage, '未导入');
  await desktopPage.reload();
  await desktopPage.locator('input[type="file"]').waitFor({ state: 'attached' });
  assert.deepEqual(await readExportedEntries(), beforeInvalidImport);
  pass('备份中后续记录修订号损坏时整份拒绝，刷新后导出既有记录完全一致');
  await desktopPage.locator('.side-nav-item').filter({ hasText: '落笔' }).click();
  await desktopPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  assert.equal(await desktopPage.evaluate(() => document.activeElement?.id), 'items-input');
  const draftPreview = desktopPage.locator('.draft-paper');
  await draftPreview.waitFor();
  assert.equal(await desktopPage.locator('.paper-pin').count(), 0, '落笔编辑纸已移除旧纸胶带装饰，改用白纸细线');
  assert.match(await desktopPage.locator('.draft-preview-column').innerText(), /成稿预览/);
  assert.match(await draftPreview.innerText(), /还没有写下内容/);
  assert.equal(await desktopPage.locator('.timeline-item').count(), 0);
  assert.equal(await desktopPage.locator('.capture-timeline').count(), 0);
  const captureAlignment = await desktopPage.evaluate(() => {
    const rect = (selector) => {
      const box = document.querySelector(selector).getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, width: box.width };
    };
    return {
      composer: rect('.composer-card'),
      preview: rect('.draft-paper'),
      composerColumn: rect('.composer-column'),
      previewColumn: rect('.draft-preview-column')
    };
  });
  assert.ok(Math.abs(captureAlignment.composer.top - captureAlignment.preview.top) < 0.6, `编辑卡与预览卡顶部应对齐：${JSON.stringify(captureAlignment)}`);
  assert.ok(Math.abs(captureAlignment.composerColumn.bottom - captureAlignment.previewColumn.bottom) < 0.6, `左右两列底部应平齐：${JSON.stringify(captureAlignment)}`);

  // The right-hand sheet updates as the user writes and mirrors final reading order.
  await desktopPage.locator('#items-input').fill('预览里的第一件事\n第二件事');
  await desktopPage.locator('#note-input').fill('这是还没保存的旁白。');
  await desktopPage.locator('#location-input').fill('株洲');
  await desktopPage.locator('.mode-tab-now').click();
  await desktopPage.locator('#background-input').fill('预览里的背景播放');
  await desktopPage.waitForFunction(() => {
    const preview = document.querySelector('.draft-paper')?.textContent ?? '';
    return preview.includes('预览里的第一件事')
      && preview.includes('第二件事')
      && preview.includes('这是还没保存的旁白。')
      && preview.includes('株洲')
      && preview.includes('预览里的背景播放');
  });
  await desktopPage.waitForTimeout(300);
  assert.equal(await desktopPage.locator('.timeline-item').count(), 0, '未点击保存的草稿不应写入今日');
  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-live-preview.png') });
  const capturePaint = await desktopPage.evaluate(() => {
    const pick = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        fontSize: parseFloat(style.fontSize),
        fontFamily: style.fontFamily,
        fontWeight: style.fontWeight,
        color: style.color,
        backgroundColor: style.backgroundColor,
        backgroundImage: style.backgroundImage,
        borderTopColor: style.borderTopColor,
        borderRadius: style.borderTopLeftRadius,
        boxShadow: style.boxShadow
      };
    };
    return {
      composer: pick('.composer-card'),
      clock: pick('.big-clock'),
      modeNow: pick('.mode-tab-now.is-active'),
      modeNowHint: pick('.mode-tab-now.is-active small'),
      items: pick('#items-input'),
      background: pick('.background-field'),
      note: pick('.note-wrap'),
      noteInput: pick('#note-input'),
      submit: pick('.composer-submit-row .primary-button'),
      previewTitle: pick('.draft-preview-head h2'),
      previewIntro: pick('.draft-preview-intro'),
      previewStatus: pick('.draft-preview-status'),
      paper: pick('.draft-paper'),
      time: pick('.draft-time'),
      badge: pick('.mode-badge'),
      draftItems: pick('.draft-items'),
      draftNote: pick('.draft-note'),
      gradients: [...document.querySelectorAll('.capture-view *')]
        .filter((element) => getComputedStyle(element).backgroundImage !== 'none')
        .map((element) => String(element.className))
    };
  });
  assert.equal(capturePaint.composer.backgroundColor, 'rgb(255, 255, 255)', '落笔编辑纸应是纯白纸面');
  assert.equal(capturePaint.composer.backgroundImage, 'none', '落笔编辑纸不应残留旧纸渐变');
  assert.equal(capturePaint.composer.borderTopColor, 'rgb(231, 232, 233)');
  assert.equal(capturePaint.composer.borderRadius, '20px');
  assert.match(capturePaint.composer.boxShadow, /^rgba\(20, 20, 20, 0\.0\d+\) 0px 1px 2px 0px/, '落笔纸面应使用与今日页一致的极轻中性投影');
  assert.ok(capturePaint.clock.fontFamily.includes('Microsoft YaHei UI'), '记录时刻应为无衬线数字');
  assert.equal(capturePaint.clock.fontWeight, '600');
  assert.equal(capturePaint.modeNow.color, 'rgb(63, 119, 93)', '此刻模式保留绿色状态色');
  assert.equal(capturePaint.modeNow.backgroundColor, 'rgb(233, 242, 237)');
  assert.equal(capturePaint.modeNowHint.fontSize, 12);
  assert.equal(capturePaint.modeNowHint.color, 'rgb(63, 119, 93)');
  assert.equal(capturePaint.items.backgroundColor, 'rgb(250, 250, 250)');
  assert.equal(capturePaint.items.borderTopColor, 'rgb(231, 232, 233)');
  assert.equal(capturePaint.items.borderRadius, '12px');
  assert.equal(capturePaint.items.fontSize, 15);
  assert.equal(capturePaint.background.backgroundColor, 'rgb(250, 250, 250)');
  assert.equal(capturePaint.background.borderTopColor, 'rgb(231, 232, 233)');
  assert.equal(capturePaint.background.boxShadow, 'none');
  assert.equal(capturePaint.note.backgroundColor, 'rgb(250, 250, 250)');
  assert.equal(capturePaint.note.borderTopColor, 'rgb(231, 232, 233)');
  assert.equal(capturePaint.note.borderRadius, '12px');
  assert.ok(capturePaint.noteInput.fontFamily.includes('Microsoft YaHei UI'));
  assert.equal(capturePaint.noteInput.fontSize, 14);
  assert.equal(capturePaint.submit.backgroundColor, 'rgb(155, 62, 40)', '落笔主按钮应使用赭棕主题色');
  assert.equal(capturePaint.submit.color, 'rgb(255, 255, 255)');
  assert.equal(capturePaint.submit.borderRadius, '10px');
  assert.equal(capturePaint.submit.boxShadow, 'none');
  assert.equal(capturePaint.previewTitle.fontFamily.includes('Microsoft YaHei UI'), true, '成稿预览标题应为无衬线，不再用旧衬线眉题');
  assert.equal(capturePaint.previewTitle.fontSize, 24);
  assert.equal(capturePaint.previewIntro.fontSize, 13);
  assert.equal(capturePaint.previewStatus.color, 'rgb(155, 62, 40)');
  assert.equal(capturePaint.paper.backgroundColor, 'rgb(255, 255, 255)');
  assert.equal(capturePaint.paper.backgroundImage, 'none');
  assert.equal(capturePaint.paper.borderTopColor, 'rgb(231, 232, 233)');
  assert.equal(capturePaint.paper.borderRadius, '20px');
  assert.equal(capturePaint.time.fontSize, 26);
  assert.equal(capturePaint.badge.fontSize, 12, '模式标签不小于 12px');
  assert.equal(capturePaint.badge.color, 'rgb(63, 119, 93)');
  assert.equal(capturePaint.draftItems.fontSize, 15.5);
  assert.equal(capturePaint.draftNote.fontSize, 15);
  assert.deepEqual(capturePaint.gradients, [], '落笔页不应残留任何旧背景渐变');
  pass('落笔页与静态预览一致：白纸细线、无纸胶带与旧渐变，赭棕主按钮、绿色此刻状态，成稿预览标题 24px / 时刻 26px / 事项 15.5px / 旁白 15px');
  await desktopPage.locator('.mode-tab-cutoff').click();
  await desktopPage.locator('#items-input').fill('');
  await desktopPage.locator('#note-input').fill('');
  await desktopPage.locator('#location-input').fill('');
  await desktopPage.waitForFunction(() => document.querySelector('.draft-paper')?.textContent?.includes('还没有写下内容'));
  pass('落笔右侧实时成稿预览：随事项、地点、模式、背景与旁白同步排版；未保存草稿不进入今日，清空后回到空预览');
  await desktopPage.setViewportSize({ width: 2006, height: 1276 });
  await desktopPage.waitForFunction(() => {
    const left = document.querySelector('.composer-column')?.getBoundingClientRect();
    const right = document.querySelector('.draft-preview-column')?.getBoundingClientRect();
    return left && right && Math.abs(left.width - right.width) < 1;
  });
  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-capture-aligned-wide.png') });
  await desktopPage.setViewportSize({ width: 1440, height: 1000 });
  await desktopPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  pass('落笔左右两列顶部与底部对齐，宽屏下等宽；左侧编辑器保持 720px 宽');
  const editorCardWidth = await desktopPage.locator('.composer-card').evaluate((card) => card.getBoundingClientRect().width);
  assert.ok(editorCardWidth >= 700, `桌面编辑区应明显加宽：${editorCardWidth}`);
  const restoredPreferences = await desktopPage.evaluate(() => ({
    quickItems: JSON.parse(localStorage.getItem('lifelog.quickItems.v1') ?? '[]'),
    order: localStorage.getItem('lifelog.captureTimelineOrder.v1'),
    backgroundKind: localStorage.getItem('lifelog.lastBackgroundKind.v1')
  }));
  assert.equal(restoredPreferences.quickItems.length, 20);
  assert.ok(restoredPreferences.quickItems.includes('吃午饭(卤肉饭)'));
  assert.equal(restoredPreferences.order, 'newest');
  assert.equal(restoredPreferences.backgroundKind, 'media');
  await desktopPage.locator('.quick-toggle').click();
  await desktopPage.locator('#quick-palette').waitFor();
  assert.equal(await desktopPage.locator('#quick-palette .quick-chip').count(), 20);
  assert.equal(await desktopPage.locator('#quick-palette .quick-chip').filter({ hasText: '吃午饭(卤肉饭)' }).count(), 1);
  const packedQuickItems = await desktopPage.locator('#quick-palette .quick-option').evaluateAll((options) => {
    const rows = new Map();
    for (const option of options) {
      const top = Math.round(option.getBoundingClientRect().top);
      rows.set(top, (rows.get(top) ?? 0) + 1);
    }
    return Math.max(...rows.values());
  });
  assert.ok(packedQuickItems >= 3, `短常写项应自动并排多个，而不是固定每排两个：${packedQuickItems}`);
  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-quick-palette.png') });
  assert.equal(await desktopPage.locator('#quick-palette .quick-option-remove').count(), 0);
  await desktopPage.locator('.quick-palette .quick-delete-start').click();
  await desktopPage.locator('#quick-item-input').waitFor({ state: 'detached' });
  const deleteChip18 = desktopPage.locator('#quick-palette .quick-chip').filter({ hasText: '常写测试 18' });
  const deleteChip19 = desktopPage.locator('#quick-palette .quick-chip').filter({ hasText: '常写测试 19' });
  await deleteChip18.click();
  await deleteChip19.click();
  assert.equal(await deleteChip18.getAttribute('aria-pressed'), 'true');
  assert.equal(await deleteChip19.getAttribute('aria-pressed'), 'true');
  const deleteSubmit = desktopPage.locator('.quick-delete-submit');
  assert.match(await deleteSubmit.innerText(), /删除所选（2）/);
  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-quick-delete-selected.png') });
  await deleteSubmit.click();
  await desktopPage.locator('.quick-palette-foot').filter({ hasText: '再次确认' }).waitFor();
  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-quick-delete-confirm.png') });
  await desktopPage.locator('.quick-delete-confirm').click();
  await desktopPage.waitForFunction(() => document.querySelectorAll('#quick-palette .quick-chip').length === 18);
  assert.equal(await desktopPage.locator('#quick-palette .quick-chip').filter({ hasText: '常写测试 18' }).count(), 0);
  assert.equal(await desktopPage.locator('#quick-palette .quick-chip').filter({ hasText: '常写测试 19' }).count(), 0);
  assert.match(await desktopPage.locator('.quick-palette .quick-manage-head').innerText(), /共 18 项/);
  pass('常写删除集中在“批量删除”入口：勾选两项、二次确认后一次删除，单项不再带删除按钮');
  await desktopPage.locator('.quick-palette-foot').getByRole('button', { name: '完成' }).click();
  const brandTagline = await desktopPage.locator('.sidebar .brand-tagline').evaluate((element) => {
    const sidebar = element.closest('.sidebar');
    return {
      text: element.textContent,
      complete: element.scrollWidth <= element.clientWidth + 1,
      insideSidebar: sidebar !== null && element.getBoundingClientRect().right <= sidebar.getBoundingClientRect().right
    };
  });
  assert.equal(brandTagline.text, '日子经过，就留下痕迹');
  assert.equal(brandTagline.complete, true);
  assert.equal(brandTagline.insideSidebar, true);
  await noHorizontalOverflow(desktopPage, '电脑页面');
  await assertReadableTextSizes(desktopPage, '电脑落笔与时间线');
  await reportLowContrast(desktopPage, '电脑落笔与时间线');
  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-populated.png'), fullPage: true });
  pass('全新浏览器只靠备份就恢复了记录、历史、删除状态与正确时分');
  await desktopPage.locator('.side-nav-item').filter({ hasText: '今日' }).click();
  await desktopPage.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  assert.ok((await desktopPage.locator('.timeline').innerText()).includes('离线时买的奶茶'));
  assert.ok(!(await desktopPage.locator('.timeline').innerText()).includes('临时删除测试'));
  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-today.png'), fullPage: true });
  const agendaOverview = await desktopPage.evaluate(() => {
    const rows = [...document.querySelectorAll('.agenda-item')];
    return {
      rows: rows.length,
      periods: [...document.querySelectorAll('.agenda-period span')].map((label) => label.textContent?.trim()),
      openRows: rows.filter((row) => row.classList.contains('is-open')).length,
      withTime: rows.filter((row) => /^\d{2}:\d{2}$/.test(row.querySelector('.agenda-row-time')?.textContent?.trim() ?? '')).length,
      withSummary: rows.filter((row) => Boolean(row.querySelector('.agenda-row-summary')?.textContent?.trim())).length,
      paperShadow: getComputedStyle(document.querySelector('.today-paper')).boxShadow,
      tableLight: getComputedStyle(document.body).backgroundImage,
      dayNavBottom: document.querySelector('.today-paper .agenda-day-nav').getBoundingClientRect().bottom,
      firstPeriodTop: document.querySelector('.today-paper .agenda-period span').getBoundingClientRect().top,
      timeFontSize: parseFloat(getComputedStyle(document.querySelector('.today-paper .agenda-row-time')).fontSize),
      periodFontSize: parseFloat(getComputedStyle(document.querySelector('.today-paper .agenda-period')).fontSize)
    };
  });
  assert.equal(agendaOverview.rows, 6);
  assert.ok(agendaOverview.periods.length >= 1 && agendaOverview.periods.every((period) => ['凌晨', '上午', '中午', '下午', '晚上'].includes(period ?? '')));
  assert.equal(agendaOverview.openRows, 0);
  assert.equal(agendaOverview.withTime, agendaOverview.rows);
  assert.equal(agendaOverview.withSummary, agendaOverview.rows);
  assert.equal(await desktopPage.locator('.today-paper-ribbon').count(), 0, '清爽单页日程不再叠放小缎带');
  assert.equal(agendaOverview.paperShadow, 'none', '今日纸页只使用细边框');
  assert.equal(agendaOverview.tableLight, 'none', '简约风使用干净的纯色背景');
  assert.ok(agendaOverview.firstPeriodTop - agendaOverview.dayNavBottom >= 16, '日期页头和首个时段标题之间应保留 16px 间距');
  assert.ok(Math.abs(agendaOverview.timeFontSize - 18) < 0.1, `今日记录的时刻应为预览的 18px：${agendaOverview.timeFontSize}`);
  assert.ok(Math.abs(agendaOverview.periodFontSize - 17) < 0.1, `时段标题应为预览的 17px：${agendaOverview.periodFontSize}`);
  const todayTypeScale = await desktopPage.evaluate(() => {
    const size = (selector) => parseFloat(getComputedStyle(document.querySelector(selector)).fontSize);
    return {
      dayNumber: size('.today-paper .agenda-day-number'),
      month: size('.today-paper .agenda-year-month'),
      weekday: size('.today-paper .agenda-date-copy h2'),
      count: size('.today-paper .agenda-date-count'),
      route: size('.today-paper .agenda-date-route'),
      summary: size('.today-paper .agenda-row-summary'),
      footButton: size('.today-paper .day-nav-actions .agenda-review')
    };
  });
  assert.deepEqual(todayTypeScale, {
    dayNumber: 58,
    month: 13,
    weekday: 19,
    count: 11.5,
    route: 12,
    summary: 16,
    footButton: 11.5
  }, '今日页字号应逐项与确认的静态预览一致');
  assert.equal(await desktopPage.locator('.agenda-notes-toggle, .agenda-note-preview').count(), 0, '今日页不保留参考图的“显示旁白”复制控件');
  assert.match(await desktopPage.locator('.agenda-date-count').innerText(), /^今天 · 6 条记录$/);
  assert.equal(await desktopPage.locator('.agenda-toolbar').count(), 0, '今日页取消单独的工具栏横条，记录数并入日期区');
  assert.match(await desktopPage.locator('.agenda-date-route').innerText(), /株洲/);
  assert.equal(
    await desktopPage.locator('.agenda-route-stop').first().evaluate((stop) => getComputedStyle(stop, '::before').content),
    'none',
    '地点前不再绘制圆点'
  );
  const todayModeColors = await desktopPage.evaluate(() => Object.fromEntries(
    ['now', 'cutoff', 'start'].map((mode) => [
      mode,
      getComputedStyle(document.querySelector(`.today-paper .timeline-${mode} .agenda-node`)).backgroundColor
    ])
  ));
  assert.equal(new Set(Object.values(todayModeColors)).size, 3, `此刻 / 截止 / 开始 应保持三种状态色：${JSON.stringify(todayModeColors)}`);
  const firstAgendaRow = desktopPage.locator('.agenda-item').first().locator('.agenda-row');
  assert.equal(await firstAgendaRow.getAttribute('aria-expanded'), 'false');
  await firstAgendaRow.click();
  assert.equal(await firstAgendaRow.getAttribute('aria-expanded'), 'true');
  assert.equal(await desktopPage.locator('.agenda-item').first().locator('.entry-note').isVisible(), true);
  await firstAgendaRow.hover();
  await desktopPage.waitForTimeout(260);
  assert.equal(await desktopPage.locator('.agenda-item.is-open .timeline-card').evaluate(
    card => getComputedStyle(card).backgroundColor
  ), 'rgb(248, 249, 250)', '悬停时整行显示浅灰底色');
  await desktopPage.mouse.move(0, 0);
  await desktopPage.waitForTimeout(260);
  const openCardPaint = await desktopPage.locator('.agenda-item.is-open .timeline-card').evaluate((card) => {
    const style = getComputedStyle(card);
    return {
      borderTopWidth: style.borderTopWidth,
      borderRightWidth: style.borderRightWidth,
      borderBottomWidth: style.borderBottomWidth,
      borderLeftWidth: style.borderLeftWidth,
      borderLeftStyle: style.borderLeftStyle,
      backgroundImage: style.backgroundImage,
      backgroundColor: style.backgroundColor,
      boxShadow: style.boxShadow
    };
  });
  assert.equal(openCardPaint.borderLeftWidth, '0px', '展开行不应残留按模式着色的左边框');
  assert.equal(openCardPaint.borderLeftStyle, 'none');
  assert.equal(openCardPaint.borderTopWidth, '0px');
  assert.equal(openCardPaint.borderRightWidth, '0px');
  assert.equal(openCardPaint.borderBottomWidth, '0px');
  assert.equal(openCardPaint.backgroundImage, 'none', '展开行不能叠加旧渐变');
  assert.equal(openCardPaint.backgroundColor, 'rgba(0, 0, 0, 0)', '鼠标移开后展开行不保留底色');
  assert.equal(openCardPaint.boxShadow, 'none', '展开行不应出现切断时间轴的描边或阴影');
  assert.equal(await desktopPage.locator('.agenda-period i').count(), 0);
  const firstPeriod = desktopPage.locator('.period-toggle').first();
  const periodFill = () => firstPeriod.evaluate(button => getComputedStyle(button.parentElement, '::before').backgroundColor);
  await firstPeriod.click();
  assert.equal(await firstPeriod.getAttribute('aria-expanded'), 'false');
  assert.equal(await firstPeriod.evaluate(button => button === document.activeElement), true);
  assert.equal(await periodFill(), 'rgb(164, 71, 48)');
  assert.equal(await firstAgendaRow.isVisible(), false);
  await firstPeriod.press('Enter');
  assert.equal(await firstPeriod.getAttribute('aria-expanded'), 'true');
  assert.equal(await periodFill(), 'rgb(255, 255, 255)');
  assert.equal(await desktopPage.locator('.agenda-item').first().locator('.entry-note').isVisible(), true);
  pass('点击时段收起记录并聚焦，键盘展开后恢复旁白，实心圆切换为空心圆');
  const openDetailType = await desktopPage.evaluate(() => ({
    items: parseFloat(getComputedStyle(document.querySelector('.agenda-item.is-open .entry-items')).fontSize),
    note: parseFloat(getComputedStyle(document.querySelector('.agenda-item.is-open .entry-note')).fontSize)
  }));
  assert.deepEqual(openDetailType, { items: 16, note: 15 }, '展开后的正文和旁白字号应与预览一致');
  await desktopPage.locator('.agenda-item').first().locator('.entry-note').click();
  assert.equal(await firstAgendaRow.getAttribute('aria-expanded'), 'false');
  await firstAgendaRow.click();
  const actions = desktopPage.locator('.agenda-actions');
  await desktopPage.mouse.move(0, 0);
  assert.equal(await actions.evaluate(el => getComputedStyle(el).opacity), '0');
  await desktopPage.keyboard.press('Tab');
  assert.equal(await actions.evaluate(el => getComputedStyle(el).opacity), '1', '键盘聚焦时显示图标');
  await firstAgendaRow.hover();
  assert.equal(await actions.locator('button').count(), 3);
  assert.equal(await actions.getByRole('button', { name: '修改' }).isVisible(), true);
  assert.equal(await actions.getByRole('button', { name: /历史版本/ }).isVisible(), true);
  await actions.getByRole('button', { name: '删除' }).click();
  await desktopPage.locator('.agenda-delete-confirm').waitFor();
  await desktopPage.keyboard.press('Escape');
  assert.equal(await desktopPage.locator('.agenda-delete-confirm').count(), 0);
  const secondAgendaRow = desktopPage.locator('.agenda-item').nth(1).locator('.agenda-row');
  await secondAgendaRow.click();
  assert.equal(await desktopPage.locator('.agenda-item.is-open').count(), 1, '同一时间只能展开一条记录');
  assert.equal(await firstAgendaRow.getAttribute('aria-expanded'), 'false');
  assert.equal(await secondAgendaRow.getAttribute('aria-expanded'), 'true');
  await secondAgendaRow.click();
  assert.equal(await desktopPage.locator('.agenda-item.is-open').count(), 0);
  await desktopPage.locator('.today-paper .entry-body').first().waitFor({ state: 'hidden' });
  pass('今日页使用时间轴，展开单条记录显示三个直接操作，Esc 取消删除');

  await desktopPage.setViewportSize({ width: 900, height: 1000 });
  await desktopPage.waitForTimeout(100);
  const compactTodayType = await desktopPage.evaluate(() => {
    const size = (selector) => parseFloat(getComputedStyle(document.querySelector(selector)).fontSize);
    return {
      dayNumber: size('.today-paper .agenda-day-number'),
      month: size('.today-paper .agenda-year-month'),
      weekday: size('.today-paper .agenda-date-copy h2'),
      period: size('.today-paper .agenda-period span'),
      time: size('.today-paper .agenda-row-time'),
      summary: size('.today-paper .agenda-row-summary')
    };
  });
  assert.deepEqual(compactTodayType, {
    dayNumber: 48,
    month: 12,
    weekday: 18,
    period: 17,
    time: 16,
    summary: 14
  }, '900px 及以下应与静态预览使用同一套紧凑字号，不能等缩到手机宽才切换');
  await desktopPage.setViewportSize({ width: 1440, height: 1000 });
  await desktopPage.waitForTimeout(100);

  await desktopPage.locator('.side-nav-item').filter({ hasText: '重读' }).click();
  await desktopPage.locator('h1').filter({ hasText: '重读，是另一半。' }).waitFor();
  await desktopPage.locator('.month-card').first().waitFor();
  const reviewDefaultPaint = await desktopPage.evaluate(() => {
    const pick = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        fontSize: parseFloat(style.fontSize),
        color: style.color,
        backgroundColor: style.backgroundColor,
        backgroundImage: style.backgroundImage,
        borderTopColor: style.borderTopColor,
        borderTopWidth: style.borderTopWidth,
        borderTopStyle: style.borderTopStyle,
        borderRadius: style.borderTopLeftRadius,
        boxShadow: style.boxShadow,
        opacity: style.opacity
      };
    };
    const gradients = [];
    const warmBackgrounds = [];
    const themeAccent = '.review-hero-mark, .activity-icon, .heatmap-cell, .heatmap-swatch, .review-view .primary-button';
    for (const element of document.querySelectorAll('.review-view *')) {
      const style = getComputedStyle(element);
      if (style.backgroundImage !== 'none') gradients.push(String(element.className));
      const match = style.backgroundColor.match(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?/);
      if (!match) continue;
      const alpha = match[4] === undefined ? 1 : Number(match[4]);
      if (
        alpha > 0
        && Number(match[1]) > Number(match[2]) + 6
        && Number(match[1]) > Number(match[3]) + 6
        && !element.closest(themeAccent)
      ) {
        warmBackgrounds.push(String(element.className));
      }
    }
    return {
      hero: pick('.review-hero'),
      heroMark: pick('.review-hero-mark'),
      heroKicker: pick('.review-hero .eyebrow'),
      heroTitle: pick('.review-hero h2'),
      heroNote: pick('.review-hero p'),
      searchInput: pick('.search-box input'),
      activity: pick('.activity-card'),
      activityIcon: pick('.activity-icon'),
      activityTitle: pick('.activity-title h2'),
      activityCount: pick('.activity-summary strong'),
      activityCaption: pick('.activity-caption'),
      month: pick('.month-card:not(.is-empty)'),
      monthNumber: pick('.month-card:not(.is-empty) .month-card-date strong'),
      monthMeta: pick('.month-card:not(.is-empty) .month-card-meta'),
      emptyMonth: pick('.month-card.is-empty'),
      gradients,
      warmBackgrounds
    };
  });
  assert.equal(reviewDefaultPaint.hero.backgroundColor, 'rgb(255, 255, 255)', '重读首屏应是纯白纸面');
  assert.equal(reviewDefaultPaint.hero.backgroundImage, 'none', '重读首屏不应再有旧暖纸渐变');
  assert.equal(reviewDefaultPaint.hero.borderRadius, '20px');
  assert.equal(reviewDefaultPaint.hero.borderTopColor, 'rgb(231, 232, 233)', '重读纸面应使用中性细线');
  assert.equal(reviewDefaultPaint.hero.borderTopWidth, '1px');
  assert.match(reviewDefaultPaint.hero.boxShadow, /^rgba\(20, 20, 20, 0\.0\d+\) 0px 1px 2px 0px/, '重读纸面投影应与今日页同为极轻中性投影');
  assert.equal(reviewDefaultPaint.heroMark.color, 'rgb(70, 73, 74)', '重读本子图标不强制使用主题色；改用中性 ink-soft');
  assert.equal(reviewDefaultPaint.heroMark.backgroundColor, 'rgb(242, 242, 243)', '重读本子图标底应为中性浅灰而非主题色浅底');
  assert.equal(reviewDefaultPaint.activityIcon.color, 'rgb(70, 73, 74)', '足迹图标不强制使用主题色；改用中性 ink-soft');
  assert.equal(reviewDefaultPaint.activityIcon.backgroundColor, 'rgb(242, 242, 243)', '足迹图标底应为中性浅灰而非主题色浅底');
  assert.equal(reviewDefaultPaint.heroKicker.color, 'rgb(155, 62, 40)', '重读强调色应是单一赭棕');
  assert.equal(reviewDefaultPaint.heroKicker.fontSize, 12);
  assert.equal(reviewDefaultPaint.heroTitle.fontSize, 24, '重读本子标题与预览一致为 24px 无衬线');
  assert.equal(reviewDefaultPaint.heroTitle.color, 'rgb(32, 33, 34)');
  assert.equal(reviewDefaultPaint.heroNote.fontSize, 13);
  assert.equal(reviewDefaultPaint.searchInput.fontSize, 13);
  assert.equal(reviewDefaultPaint.activity.backgroundColor, 'rgb(255, 255, 255)');
  assert.equal(reviewDefaultPaint.activity.backgroundImage, 'none');
  assert.equal(reviewDefaultPaint.activity.borderRadius, '20px');
  assert.equal(reviewDefaultPaint.activityTitle.fontSize, 17);
  assert.equal(reviewDefaultPaint.activityCount.fontSize, 15);
  assert.equal(reviewDefaultPaint.activityCaption.fontSize, 12.5);
  assert.equal(reviewDefaultPaint.month.backgroundColor, 'rgb(255, 255, 255)', '月卡应是平铺白底而不是暖纸渐变卡');
  assert.equal(reviewDefaultPaint.month.backgroundImage, 'none');
  assert.equal(reviewDefaultPaint.month.borderTopColor, 'rgb(231, 232, 233)');
  assert.equal(reviewDefaultPaint.month.borderTopWidth, '1px');
  assert.equal(reviewDefaultPaint.month.borderRadius, '14px');
  assert.equal(reviewDefaultPaint.month.boxShadow, 'none', '月卡不应保留旧重投影');
  assert.equal(reviewDefaultPaint.monthNumber.fontSize, 30, '重读月数字应与预览一致为 30px 无衬线');
  assert.equal(reviewDefaultPaint.monthMeta.fontSize, 12);
  assert.equal(reviewDefaultPaint.emptyMonth.borderTopStyle, 'dashed');
  assert.equal(reviewDefaultPaint.emptyMonth.backgroundColor, 'rgb(251, 251, 251)');
  assert.equal(reviewDefaultPaint.emptyMonth.opacity, '1');
  assert.deepEqual(reviewDefaultPaint.gradients, [], '重读页不应残留旧背景渐变');
  assert.deepEqual(reviewDefaultPaint.warmBackgrounds, [], '重读页不应残留暖色背景');
  pass('重读页默认状态与静态预览一致：白纸细线、赭棕单一强调、24px 本子标题、17px 足迹标题、30px 月数字、12px 说明，无暖纸渐变或暖色卡片');
  assert.equal(await desktopPage.locator('.year-card').count(), 0);
  const decemberCard = desktopPage.locator('.month-card[aria-controls="month-days-2026-12"]');
  await decemberCard.waitFor();
  assert.equal(await decemberCard.getAttribute('aria-expanded'), 'false');
  assert.equal(await desktopPage.locator('.day-card').count(), 0);
  await decemberCard.click();
  await desktopPage.waitForFunction(() =>
    document.querySelector('.month-card[aria-controls="month-days-2026-12"]')?.getAttribute('aria-expanded') === 'true'
  );
  assert.equal(await decemberCard.getAttribute('aria-expanded'), 'true');
  await desktopPage.locator('.day-card').first().waitFor();
  await desktopPage.waitForFunction(() => {
    const active = document.activeElement;
    return active?.classList.contains('day-card') &&
      Boolean(active.closest('.month-days-panel'));
  });
  const focusedDayCardBox = await desktopPage.evaluate(() => {
    const rect = document.activeElement.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, viewport: window.innerHeight };
  });
  assert.ok(
    focusedDayCardBox.top >= 0 && focusedDayCardBox.bottom <= focusedDayCardBox.viewport,
    `聚焦后的日卡应完整进入视口：${JSON.stringify(focusedDayCardBox)}`
  );
  const reviewOpenPaint = await desktopPage.evaluate(() => {
    const pick = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        fontSize: parseFloat(style.fontSize),
        backgroundColor: style.backgroundColor,
        backgroundImage: style.backgroundImage,
        borderTopColor: style.borderTopColor,
        borderTopWidth: style.borderTopWidth,
        borderRadius: style.borderTopLeftRadius,
        boxShadow: style.boxShadow
      };
    };
    return {
      selectedMonth: pick('.month-card[aria-expanded="true"]'),
      panelHeading: pick('.month-days-heading strong'),
      dayCard: pick('.day-card'),
      dayNumber: pick('.day-card-date strong'),
      dayWeekday: pick('.day-card-date small'),
      dayMeta: pick('.day-card-meta'),
      daySnippet: pick('.day-card-snippet')
    };
  });
  assert.equal(reviewOpenPaint.selectedMonth.backgroundColor, 'rgb(251, 241, 235)', '选中的月份应是轻赭棕底');
  assert.equal(reviewOpenPaint.selectedMonth.backgroundImage, 'none');
  assert.equal(reviewOpenPaint.selectedMonth.borderTopColor, 'rgba(155, 62, 40, 0.42)');
  assert.equal(reviewOpenPaint.panelHeading.fontSize, 14);
  assert.equal(reviewOpenPaint.dayCard.backgroundColor, 'rgb(255, 255, 255)');
  assert.equal(reviewOpenPaint.dayCard.backgroundImage, 'none');
  assert.equal(reviewOpenPaint.dayCard.borderTopColor, 'rgb(231, 232, 233)');
  assert.equal(reviewOpenPaint.dayCard.borderRadius, '14px');
  assert.equal(reviewOpenPaint.dayCard.boxShadow, 'none');
  assert.equal(reviewOpenPaint.dayNumber.fontSize, 28, '展开后的日数字应为 28px 无衬线');
  assert.equal(reviewOpenPaint.dayWeekday.fontSize, 12);
  assert.equal(reviewOpenPaint.dayMeta.fontSize, 12);
  assert.equal(reviewOpenPaint.daySnippet.fontSize, 13.5, '日卡摘要应与预览一致为 13.5px');
  pass('重读页展开月份与静态预览一致：选中月卡为赭棕浅底描边，日卡白底细线无投影，日数字 28px、摘要 13.5px、说明 12px');
  pass('重读页的月份默认收起为月卡；只有一年时不显示年卡，点击月份展开日卡并自动聚焦到第一张日卡');
  assert.ok((await desktopPage.locator('.day-card').count()) >= 1);
  const dayCardText = await desktopPage.locator('.day-card').first().innerText();
  assert.match(dayCardText, /6 笔记录/);
  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-review.png'), fullPage: true });
  await decemberCard.click();
  assert.equal(await desktopPage.locator('.day-card').count(), 0);
  await desktopPage.getByPlaceholder('搜一个词，回到那一天…').fill('奶茶');
  await desktopPage.locator('.search-result-card').waitFor();
  assert.equal(await desktopPage.locator('.search-result-card').count(), 1);
  assert.match(await desktopPage.locator('.search-result-card').innerText(), /离线时买的奶茶/);
  const reviewSearchPaint = await desktopPage.evaluate(() => {
    const pick = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        fontSize: parseFloat(style.fontSize),
        backgroundColor: style.backgroundColor,
        backgroundImage: style.backgroundImage,
        borderTopWidth: style.borderTopWidth,
        borderBottomWidth: style.borderBottomWidth,
        borderBottomColor: style.borderBottomColor,
        borderRadius: style.borderTopLeftRadius,
        boxShadow: style.boxShadow
      };
    };
    return {
      heading: pick('.section-heading h2'),
      card: pick('.search-result-card'),
      date: pick('.search-result-date'),
      text: pick('.search-result-text'),
      mark: pick('.search-result-text mark')
    };
  });
  assert.equal(reviewSearchPaint.heading.fontSize, 17);
  assert.equal(reviewSearchPaint.card.backgroundColor, 'rgba(0, 0, 0, 0)', '搜索结果应改为扁平细线行，不再是暖色卡片');
  assert.equal(reviewSearchPaint.card.backgroundImage, 'none');
  assert.equal(reviewSearchPaint.card.borderTopWidth, '0px');
  assert.equal(reviewSearchPaint.card.borderBottomWidth, '1px');
  assert.equal(reviewSearchPaint.card.borderBottomColor, 'rgb(242, 242, 243)');
  assert.equal(reviewSearchPaint.card.borderRadius, '0px');
  assert.equal(reviewSearchPaint.card.boxShadow, 'none');
  assert.equal(reviewSearchPaint.date.fontSize, 12);
  assert.equal(reviewSearchPaint.text.fontSize, 13.5);
  assert.equal(reviewSearchPaint.mark.backgroundColor, 'rgb(246, 232, 223)', '搜索命中应使用浅赭棕底色而不是旧暖黄');
  pass('重读页搜索结果为无边框细线行，正文 13.5px，命中词使用浅赭棕底而不是旧暖黄高亮');
  await desktopPage.locator('.search-result-card').click();
  await desktopPage.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  assert.match(await desktopPage.locator('.timeline').innerText(), /离线时买的奶茶/);
  await desktopPage.locator('.timeline-card.is-search-hit .entry-body mark').filter({ hasText: '奶茶' }).first().waitFor();
  await desktopPage.goBack();
  await desktopPage.getByPlaceholder('搜一个词，回到那一天…').waitFor();
  assert.equal(await desktopPage.getByPlaceholder('搜一个词，回到那一天…').inputValue(), '奶茶');
  await desktopPage.getByPlaceholder('搜一个词，回到那一天…').fill('');
  pass('重读页按天归档，可搜索原文并回到发生的那一天');

  await desktopPage.setViewportSize({ width: 900, height: 1000 });
  await desktopPage.waitForTimeout(150);
  const compactReviewType = await desktopPage.evaluate(() => {
    const size = (selector) => parseFloat(getComputedStyle(document.querySelector(selector)).fontSize);
    const radius = (selector) => getComputedStyle(document.querySelector(selector)).borderTopLeftRadius;
    return {
      heroTitle: size('.review-hero h2'),
      heroNote: size('.review-hero p'),
      activityTitle: size('.activity-title h2'),
      activityCount: size('.activity-summary strong'),
      monthNumber: size('.month-card:not(.is-empty) .month-card-date strong'),
      heroRadius: radius('.review-hero'),
      activityRadius: radius('.activity-card')
    };
  });
  assert.deepEqual(compactReviewType, {
    heroTitle: 20,
    heroNote: 12.5,
    activityTitle: 16,
    activityCount: 14,
    monthNumber: 27,
    heroRadius: '16px',
    activityRadius: '16px'
  }, '900px 及以下重读页应与静态预览使用同一套紧凑字号与圆角');
  await desktopPage.locator('.month-card[aria-controls="month-days-2026-12"]').click();
  await desktopPage.locator('.day-card').first().waitFor();
  const compactReviewExpanded = await desktopPage.evaluate(() => ({
    dayNumber: parseFloat(getComputedStyle(document.querySelector('.day-card-date strong')).fontSize),
    daySnippet: parseFloat(getComputedStyle(document.querySelector('.day-card-snippet')).fontSize),
    dayMeta: parseFloat(getComputedStyle(document.querySelector('.day-card-meta')).fontSize),
    panelHeading: parseFloat(getComputedStyle(document.querySelector('.month-days-heading strong')).fontSize)
  }));
  assert.deepEqual(compactReviewExpanded, { dayNumber: 25, daySnippet: 13, dayMeta: 12, panelHeading: 13.5 }, '900px 展开日卡字号应与预览一致');
  await desktopPage.locator('.month-card[aria-controls="month-days-2026-12"]').click();
  await desktopPage.setViewportSize({ width: 1440, height: 1000 });
  await desktopPage.waitForTimeout(100);
  pass('900px 断点下重读页切换到紧凑档：本子标题 20px、足迹标题 16px、月数字 27px、日数字 25px、摘要 13px，纸页圆角 16px');

  console.log('\n[7] Markdown 链接与购物平台快捷输入');
  await desktopPage.locator('.side-nav-item').filter({ hasText: '落笔' }).click();
  await desktopPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  await desktopPage.locator('#location-input').focus();
  const recentLocationChip = desktopPage.locator('#recent-location-suggestions button').filter({ hasText: '株洲' });
  await recentLocationChip.waitFor();
  await recentLocationChip.click();
  assert.equal(await desktopPage.locator('#location-input').inputValue(), '株洲');
  const locationInput = desktopPage.locator('#location-input');
  await locationInput.fill('');
  await desktopPage.locator('#items-input').focus();
  await locationInput.focus();
  await recentLocationChip.waitFor();
  await locationInput.press('Tab');
  // Allow the former 120 ms blur timer to fire before the user chooses a place.
  await desktopPage.waitForTimeout(300);
  const focusedPlace = desktopPage.locator('#recent-location-suggestions button:focus');
  assert.equal(await focusedPlace.count(), 1);
  const place = (await focusedPlace.innerText()).trim();
  await desktopPage.keyboard.press('Enter');
  assert.equal(await locationInput.inputValue(), place);
  assert.ok(await locationInput.evaluate(el => document.activeElement === el));
  await locationInput.fill('株洲');
  pass('地点输入框可一键选择最近使用过的地点，减少重复输入和同地异写');
  await desktopPage.locator('#items-input').fill('开头结尾');
  await desktopPage.locator('#items-input').evaluate((input) => input.setSelectionRange(2, 2));
  const inputDocTopBeforeLink = await desktopPage.locator('#items-input').evaluate((input) => input.getBoundingClientRect().top + window.scrollY);
  await desktopPage.locator('.inline-tool-button').filter({ hasText: '链接' }).first().click();
  const linkHelper = desktopPage.locator('.link-helper');
  await linkHelper.waitFor();
  const linkHelperLayout = await desktopPage.evaluate(() => {
    const input = document.querySelector('#items-input');
    const helper = document.querySelector('.link-helper');
    if (!input || !helper) return null;
    return {
      inputDocumentTop: input.getBoundingClientRect().top + window.scrollY,
      inputBottom: input.getBoundingClientRect().bottom,
      helperTop: helper.getBoundingClientRect().top
    };
  });
  assert.ok(linkHelperLayout !== null);
  assert.ok(Math.abs(linkHelperLayout.inputDocumentTop - inputDocTopBeforeLink) < 1);
  assert.ok(linkHelperLayout.helperTop >= linkHelperLayout.inputBottom, '链接助手应出现在输入框下方而不是把它推下去');
  await linkHelper.locator('input').nth(0).fill('示例链接');
  await linkHelper.locator('input').nth(1).fill('example.com/path');
  await linkHelper.getByRole('button', { name: '插入链接' }).click();
  assert.equal(
    await desktopPage.locator('#items-input').inputValue(),
    '开头[示例链接](https://example.com/path)结尾'
  );
  await desktopPage.locator('#items-input').fill('');
  pass('链接助手按当前光标插入到文字中间，并为省略协议的地址补上 https://');

  await desktopPage.locator('#items-input').fill('');
  await desktopPage.locator('#items-input').focus();
  await desktopPage.keyboard.insertText('买');
  await desktopPage.keyboard.press('(');
  await desktopPage.waitForFunction(() => {
    const input = document.querySelector('#items-input');
    return input?.value === '买()' && input.selectionStart === 2;
  });
  await desktopPage.keyboard.insertText('牙膏');
  await desktopPage.waitForFunction(() => {
    const input = document.querySelector('#items-input');
    return input?.value === '买(牙膏)' && input.selectionStart === 4;
  });
  await desktopPage.keyboard.press(')');
  await desktopPage.waitForFunction(() => {
    const input = document.querySelector('#items-input');
    return input?.value === '买(牙膏)' && input.selectionStart === 5;
  });
  await desktopPage.locator('#items-input').fill('');
  await desktopPage.locator('#items-input').focus();
  await desktopPage.keyboard.press('(');
  await desktopPage.waitForFunction(() => {
    const input = document.querySelector('#items-input');
    return input?.value === '()' && input.selectionStart === 1;
  });
  await desktopPage.keyboard.press('Backspace');
  await desktopPage.waitForFunction(() => document.querySelector('#items-input')?.value === '');
  await desktopPage.keyboard.insertText('（');
  await desktopPage.waitForFunction(() => {
    const input = document.querySelector('#items-input');
    return input?.value === '（）' && input.selectionStart === 1;
  });
  await desktopPage.keyboard.insertText('备注');
  await desktopPage.waitForFunction(() => document.querySelector('#items-input')?.value === '（备注）');
  await desktopPage.locator('#items-input').fill('');
  pass('输入括号、引号、书名号时自动补全右半边；再打闭括号可越过，退格可删掉空括号对');

  await desktopPage.locator('#items-input').fill('很长的单行记录'.repeat(36));
  const singleLineEditor = await desktopPage.locator('#items-input').evaluate((input) => {
    const style = getComputedStyle(input);
    return {
      wrap: input.getAttribute('wrap'),
      whiteSpace: style.whiteSpace,
      scrollWidth: input.scrollWidth,
      clientWidth: input.clientWidth,
      scrollHeight: input.scrollHeight,
      clientHeight: input.clientHeight
    };
  });
  assert.equal(singleLineEditor.wrap, 'off');
  assert.equal(singleLineEditor.whiteSpace, 'pre');
  assert.ok(singleLineEditor.scrollWidth > singleLineEditor.clientWidth);
  assert.ok(singleLineEditor.scrollHeight <= singleLineEditor.clientHeight + 1, `单行记录不应被软换行：${JSON.stringify(singleLineEditor)}`);
  await desktopPage.locator('#items-input').fill('');
  pass('记事区一行就是一条记录：长行横向滚动而不是伪装成新行，编辑旧记录时同样保持');

  await desktopPage.locator('.inline-tool-button').filter({ hasText: '链接' }).first().click();
  let commonHelper = desktopPage.locator('.link-helper');
  await commonHelper.locator('input').nth(0).fill('常用示例');
  await commonHelper.locator('input').nth(1).fill('https://example.com/common');
  await commonHelper.getByRole('button', { name: '存为常用' }).click();
  await commonHelper.locator('.link-helper-notice').filter({ hasText: '已把「常用示例」存为常用链接' }).waitFor();
  await commonHelper.locator('.link-helper-actions').getByRole('button', { name: '取消', exact: true }).click();
  await desktopPage.reload({ waitUntil: 'networkidle' });
  await desktopPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  await desktopPage.locator('.inline-tool-button').filter({ hasText: '链接' }).first().click();
  commonHelper = desktopPage.locator('.link-helper');
  const commonExample = commonHelper.locator('.common-link-item').filter({ hasText: '常用示例' });
  await commonExample.waitFor();
  assert.equal(await commonExample.locator('a').getAttribute('href'), 'https://example.com/common');
  assert.equal(await commonExample.locator('a').getAttribute('target'), '_blank');
  await commonExample.locator('.common-link-edit').click();
  assert.equal(await commonHelper.locator('input').nth(0).inputValue(), '常用示例');
  assert.equal(await commonHelper.locator('input').nth(1).inputValue(), 'https://example.com/common');
  await commonHelper.locator('input').nth(0).fill('常用入口');
  await commonHelper.locator('input').nth(1).fill('https://example.com/common-updated');
  await commonHelper.getByRole('button', { name: '保存修改' }).click();
  await commonHelper.locator('.link-helper-notice').filter({ hasText: '已更新常用链接「常用入口」' }).waitFor();
  const editedCommon = commonHelper.locator('.common-link-item').filter({ hasText: '常用入口' });
  await editedCommon.waitFor();
  assert.equal(await editedCommon.locator('a').getAttribute('href'), 'https://example.com/common-updated');
  assert.equal(await commonHelper.locator('.common-link-item').filter({ hasText: '常用示例' }).count(), 0);
  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-common-links.png'), fullPage: true });
  await editedCommon.locator('.common-link-insert').click();
  assert.equal(await desktopPage.locator('#items-input').inputValue(), '[常用入口](https://example.com/common-updated)');
  await desktopPage.locator('#items-input').fill('');
  pass('常用链接由用户自己保存、修改名称与地址，刷新后仍在；点名称可插入，箭头可直接打开');

  await desktopPage.locator('#items-input').fill('早餐\n午餐');
  await desktopPage.locator('#items-input').evaluate((input) => input.setSelectionRange(3, 3));
  const inputDocTopBeforeShopping = await desktopPage.locator('#items-input').evaluate((input) => input.getBoundingClientRect().top + window.scrollY);
  await desktopPage.locator('.shopping-toggle').click();
  await desktopPage.locator('.shopping-helper').waitFor();
  const shoppingHelperLayout = await desktopPage.evaluate(() => {
    const input = document.querySelector('#items-input');
    const helper = document.querySelector('.shopping-helper');
    if (!input || !helper) return null;
    return {
      inputDocumentTop: input.getBoundingClientRect().top + window.scrollY,
      inputBottom: input.getBoundingClientRect().bottom,
      helperTop: helper.getBoundingClientRect().top
    };
  });
  assert.ok(shoppingHelperLayout !== null);
  assert.ok(Math.abs(shoppingHelperLayout.inputDocumentTop - inputDocTopBeforeShopping) < 1);
  assert.ok(shoppingHelperLayout.helperTop >= shoppingHelperLayout.inputBottom, '买一笔助手应出现在输入框下方而不是把它推下去');
  await desktopPage.locator('.shopping-platform').filter({ hasText: '京东' }).click();
  await desktopPage.locator('#shopping-product-input').fill('牙膏');
  await desktopPage.locator('#shopping-quantity-input').fill('2');
  assert.equal(
    await desktopPage.locator('.shopping-preview code').innerText(),
    '[京东] 买@牙膏x2'
  );
  await desktopPage.locator('#shopping-amount-input').fill('abc');
  await desktopPage.locator('.shopping-helper').getByRole('button', { name: '加入输入' }).click();
  assert.match(await desktopPage.locator('.shopping-helper .link-helper-error').innerText(), /金额请写成数字/);
  assert.equal(await desktopPage.locator('#items-input').inputValue(), '早餐\n午餐');
  await desktopPage.locator('#shopping-amount-input').fill('18.80');
  assert.equal(
    await desktopPage.locator('.shopping-preview code').innerText(),
    '[京东] 买@牙膏x2(¥18.80)'
  );
  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-composer-tools.png'), fullPage: true });
  await desktopPage.locator('.shopping-helper').getByRole('button', { name: '加入输入' }).click();
  assert.equal(
    await desktopPage.locator('#items-input').inputValue(),
    '早餐\n[京东] 买@牙膏x2(¥18.80)\n午餐'
  );
  await desktopPage.locator('.composer-card button[type="submit"]').click();
  await toast(desktopPage, '已保存在本机');
  await desktopPage.locator('.side-nav-item').filter({ hasText: '今日' }).click();
  await desktopPage.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  const shoppingCard = desktopPage.locator('.timeline-item').filter({ hasText: '买@牙膏x2(¥18.80)' });
  await shoppingCard.waitFor();
  assert.equal(await shoppingCard.locator('.entry-body .inline-tag').filter({ hasText: '京东' }).count(), 1);
  await noHorizontalOverflow(desktopPage, '电脑端加入购物助手后');
  await desktopPage.locator('.side-nav-item').filter({ hasText: '落笔' }).click();
  await desktopPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  pass('购物助手预览随数量、金额实时更新，按当前光标所在行插入 [京东] 买@牙膏x2(¥18.80)');

  await desktopPage.locator('#items-input').fill('读@[链接示例](https://example.com/a)');
  await desktopPage.locator('.composer-card button[type="submit"]').click();
  await desktopPage.locator('.side-nav-item').filter({ hasText: '今日' }).click();
  await desktopPage.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  const linkedCard = desktopPage.locator('.timeline-item').filter({ hasText: '链接示例' });
  await linkedCard.locator('.agenda-row').click();
  await desktopPage.locator('.timeline-item a.inline-link').waitFor();
  assert.equal(await linkedCard.locator('a.inline-link').innerText(), '链接示例');
  assert.equal(await linkedCard.locator('a.inline-link').getAttribute('href'), 'https://example.com/a');
  assert.equal(await linkedCard.locator('a.inline-link').getAttribute('rel'), 'noopener noreferrer');
  await linkedCard.getByRole('button', { name: /修改/ }).click();
  const linkEditForm = desktopPage.locator('.edit-form');
  assert.equal(await linkEditForm.locator('textarea').first().inputValue(), '读@[链接示例](https://example.com/a)');
  await linkEditForm.locator('.edit-actions .soft-button').click();
  await desktopPage.locator('.side-nav-item').filter({ hasText: '落笔' }).click();
  await desktopPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  pass('时间线把 Markdown 链接显示成安全可点击的文字，编辑时仍保留原始语法');

  const unfinished = '['.repeat(4096);
  const dashSource = '时间7:00--8:00，`--`原样，正文---结束' + unfinished;
  await desktopPage.locator('#items-input').fill(dashSource);
  await desktopPage.locator('.composer-card button[type="submit"]').click();
  await toast(desktopPage, '已保存在本机');
  await desktopPage.locator('.side-nav-item').filter({ hasText: '今日' }).click();
  await desktopPage.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  const dashCard = desktopPage.locator('.timeline-item').filter({ hasText: '正文' });
  await dashCard.locator('.agenda-row').click();
  await dashCard.locator('.entry-items li').waitFor();
  const dashRendered = await dashCard.locator('.entry-items li').innerText();
  assert.ok(dashRendered.endsWith(unfinished));
  assert.ok(dashRendered.includes('7:00–8:00'), `-- 应显示为 Typora 的 en dash：${dashRendered}`);
  assert.ok(dashRendered.includes('正文—结束'), `--- 应显示为 Typora 的 em dash：${dashRendered}`);
  assert.equal(await dashCard.locator('.entry-body .inline-code').innerText(), '--');
  await dashCard.getByRole('button', { name: /修改/ }).click();
  assert.equal(
    await dashCard.locator('.edit-form textarea').first().inputValue(),
    dashSource
  );
  await dashCard.locator('.edit-actions .soft-button').click();
  pass('渲染遵循 Typora Smart Dashes：-- 为 en dash，--- 为 em dash，行内代码与原文保留');

  await page.locator('.mobile-nav-item').filter({ hasText: '落笔' }).click();
  await page.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  await page.locator('.shopping-toggle').click();
  await page.locator('.shopping-platform').filter({ hasText: '京东' }).click();
  await page.locator('#shopping-product-input').fill('洗衣液');
  await page.locator('#shopping-quantity-input').fill('1');
  await page.locator('#shopping-amount-input').fill('19.90');
  assert.equal(
    await page.locator('.shopping-preview code').innerText(),
    '[京东] 买@洗衣液x1(¥19.90)'
  );
  await noHorizontalOverflow(page, '手机购物助手');
  await page.screenshot({ path: path.join(RESULTS, 'mobile-shopping-helper.png') });
  await page.locator('.shopping-helper .icon-button-quiet').click();
  pass('手机购物助手可同时填写商品、数量与金额，预览与字段无横向溢出');

  console.log('\n[8] 历史原稿、活力图与日期路由');
  const legacyBackupPath = path.join(RESULTS, 'e2e-legacy-backup.json');
  const legacyContent = '@某地\n\n**次日 00:30 截止**\n\n- [原文商品](https://example.com/item) [淘宝] 买@原稿里的商品\n\n> 原文原样保留\n\n- [本地附件](./assets/未授权.png)\n';
  const legacyTimestamp = Date.now() - 86_400_000;
  fs.writeFileSync(legacyBackupPath, JSON.stringify({
    app: 'lifelog-now',
    schema: 1,
    exportedAt: Date.now(),
    entries: [],
    legacyDocuments: [
      {
        id: 'legacy-2026-12-24',
        dayKey: '2026-12-24',
        sourcePath: '2026-12/2026-12-24.md',
        content: legacyContent,
        contentHash: 'synthetic-legacy-hash-for-e2e',
        importedAt: legacyTimestamp,
        history: []
      },
      {
        id: 'legacy-2025-12-31',
        dayKey: '2025-12-31',
        sourcePath: '2025-12/2025-12-31.md',
        content: '**21:00 截止**\n\n- 旧年的原稿\n',
        contentHash: 'synthetic-legacy-hash-2025',
        importedAt: legacyTimestamp,
        history: []
      }
    ]
  }));
  await desktopPage.locator('.side-nav-item').filter({ hasText: '设置' }).click();
  await desktopPage.locator('h1').filter({ hasText: '让它一直在你手里。' }).waitFor();
  const settingsLayout = await desktopPage.evaluate(() => {
    const preferences = document.querySelector('#settings-preferences');
    const grid = document.querySelector('.settings-grid');
    if (!preferences || !grid) return null;
    const rows = [...preferences.querySelectorAll('.settings-form-row')].map((row) => Math.round(row.getBoundingClientRect().top));
    return {
      preferencesWidth: preferences.getBoundingClientRect().width,
      gridWidth: grid.getBoundingClientRect().width,
      display: getComputedStyle(preferences).display,
      rowTops: [...new Set(rows)]
    };
  });
  assert.ok(settingsLayout !== null);
  assert.ok(settingsLayout.preferencesWidth >= settingsLayout.gridWidth - 1, `偏好卡应与设置页其他卡片等宽：${JSON.stringify(settingsLayout)}`);
  assert.equal(settingsLayout.display, 'grid');
  assert.equal(settingsLayout.rowTops.length, 1, `两个偏好字段应在同一行，利用宽屏空间：${JSON.stringify(settingsLayout)}`);
  pass('桌面设置页把“作息与称呼”铺满整行，两个偏好字段并排，与其他设置卡片左右对齐');
  await desktopPage.locator('input[type="file"]').setInputFiles(legacyBackupPath);
  await toast(desktopPage, '历史原稿新增 2');
  await desktopPage.locator('.side-nav-item').filter({ hasText: '重读' }).click();
  await desktopPage.locator('h1').filter({ hasText: '重读，是另一半。' }).waitFor();
  assert.ok((await desktopPage.locator('.activity-card').innerText()).includes('个时间块'));
  assert.equal(await desktopPage.locator('.year-card').count(), 2);
  assert.equal(await desktopPage.locator('.month-grid').count(), 2);
  assert.equal(await desktopPage.locator('.month-card').count(), 24);
  assert.equal(await desktopPage.locator('.month-card.is-empty').count(), 22);
  assert.equal(await desktopPage.locator('.month-card[aria-expanded="true"]').count(), 0);
  const year2025 = desktopPage.locator('.year-card').filter({ hasText: '2025' });
  await year2025.click();
  assert.equal(await year2025.getAttribute('aria-expanded'), 'false');
  assert.equal(await desktopPage.locator('.month-card[aria-controls="month-days-2025-12"]').count(), 0);
  await year2025.click();
  await desktopPage.locator('.month-card[aria-controls="month-days-2025-12"]').waitFor();
  pass('有多年的记录时出现年卡，可整年收起/展开；每个月的日卡默认收起');
  const locationFilterSelect = desktopPage.locator('.location-filter select');
  await locationFilterSelect.selectOption('某地');
  await desktopPage.locator('.month-card[aria-controls="month-days-2026-12"]').waitFor();
  assert.equal(await desktopPage.locator('.year-card').count(), 0);
  assert.equal(await desktopPage.locator('.month-card.is-empty').count(), 11);
  await desktopPage.locator('.month-card[aria-controls="month-days-2026-12"]').click();
  const filteredDayCards = desktopPage.locator('.month-days-panel .day-card');
  await filteredDayCards.first().waitFor();
  assert.equal(await filteredDayCards.count(), 1);
  assert.match(await filteredDayCards.first().innerText(), /历史原稿/);
  await desktopPage.locator('.review-clear-filters').click();
  await desktopPage.locator('.year-card').first().waitFor();
  pass('重读页可按地点筛选，同时筛选新版记录与历史原稿；清除筛选恢复全部年月');
  const legacyCell = desktopPage.locator('.heatmap-cell[aria-label^="2026年12月24日"]');
  await legacyCell.waitFor();
  assert.match(await legacyCell.getAttribute('aria-label'), /留下 1 个时间块/);
  await legacyCell.click();
  await desktopPage.locator('.legacy-document').waitFor();
  const legacyView = desktopPage.locator('.legacy-document');
  assert.equal(await desktopPage.locator('.day-panel > .timeline .timeline-item').count(), 0);
  await legacyView.locator('.legacy-content').waitFor();
  assert.equal(await legacyView.getByRole('button', { name: '适配视图', exact: true }).count(), 0);
  assert.equal(await legacyView.getByRole('button', { name: '收起原稿', exact: true }).count(), 0);
  assert.match(await legacyView.innerText(), /次日 00:30 截止/);
  assert.match(await legacyView.innerText(), /原文原样保留/);
  assert.equal(await legacyView.locator('a.inline-link').getAttribute('href'), 'https://example.com/item');
  assert.equal(await legacyView.locator('.inline-tag').filter({ hasText: '淘宝' }).count(), 1);
  assert.equal(await legacyView.locator('.location-badge').filter({ hasText: '某地' }).count(), 1);
  const legacyPaint = await desktopPage.evaluate(() => {
    const pick = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        fontSize: parseFloat(style.fontSize),
        fontFamily: style.fontFamily,
        fontWeight: style.fontWeight,
        lineHeight: parseFloat(style.lineHeight),
        color: style.color,
        backgroundColor: style.backgroundColor,
        backgroundImage: style.backgroundImage,
        borderTopColor: style.borderTopColor,
        borderTopStyle: style.borderTopStyle,
        borderBottomColor: style.borderBottomColor,
        borderBottomStyle: style.borderBottomStyle,
        borderRadius: style.borderTopLeftRadius,
        boxShadow: style.boxShadow
      };
    };
    const leftovers = { gradients: [], warmBackgrounds: [], shadows: [] };
    for (const element of document.querySelectorAll('.legacy-document, .legacy-document *')) {
      const style = getComputedStyle(element);
      if (style.backgroundImage !== 'none') leftovers.gradients.push(String(element.className));
      const match = style.backgroundColor.match(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?/);
      if (match) {
        const alpha = match[4] === undefined ? 1 : Number(match[4]);
        if (
          alpha > 0
          && Number(match[1]) > Number(match[2]) + 6
          && Number(match[1]) > Number(match[3]) + 6
          && !element.closest('.location-badge, .inline-tag')
        ) {
          leftovers.warmBackgrounds.push(String(element.className));
        }
      }
      if (style.boxShadow !== 'none') leftovers.shadows.push(String(element.className));
    }
    return {
      doc: pick('.legacy-document'),
      head: pick('.legacy-document-head'),
      title: pick('.legacy-document-head h3'),
      time: pick('.legacy-time'),
      content: pick('.legacy-content'),
      badge: pick('.legacy-location .location-badge'),
      footer: pick('.legacy-document-footer'),
      deleteButton: pick('.legacy-delete-button'),
      leftovers
    };
  });
  assert.equal(legacyPaint.doc.backgroundColor, 'rgb(250, 250, 250)', '历史原稿应改为浅灰中性纸面而不是旧暖米色');
  assert.equal(legacyPaint.doc.backgroundImage, 'none', '历史原稿不应残留旧渐变');
  assert.equal(legacyPaint.doc.borderTopColor, 'rgb(231, 232, 233)', '历史原稿应使用中性细线');
  assert.equal(legacyPaint.doc.borderTopStyle, 'solid');
  assert.equal(legacyPaint.doc.borderRadius, '14px');
  assert.equal(legacyPaint.doc.boxShadow, 'none');
  assert.equal(legacyPaint.head.borderBottomStyle, 'solid');
  assert.equal(legacyPaint.head.borderBottomColor, 'rgb(231, 232, 233)');
  assert.equal(legacyPaint.title.fontSize, 18, '原稿标题字号保持 18px，不因换色而改变');
  assert.ok(legacyPaint.title.fontFamily.includes('Noto Serif SC'), '原稿标题保留衬线声线');
  assert.equal(legacyPaint.time.fontSize, 17, '原稿时间标题字号保持 17px');
  assert.equal(legacyPaint.content.fontSize, 14, '原稿正文字号保持 14px');
  assert.equal(legacyPaint.content.lineHeight, 25.9);
  assert.equal(legacyPaint.badge.fontSize, 12);
  assert.equal(legacyPaint.badge.backgroundColor, 'rgba(235, 227, 224, 0.58)');
  assert.equal(legacyPaint.badge.borderRadius, '99px');
  assert.equal(legacyPaint.footer.borderTopStyle, 'solid');
  assert.equal(legacyPaint.deleteButton.fontSize, 12);
  assert.deepEqual(legacyPaint.leftovers, { gradients: [], warmBackgrounds: [], shadows: [] }, '历史原稿内部不应残留渐变、暖色背景或投影');
  pass('历史原稿统一到中性纸面：浅灰底 + 中性细线 + 无投影、无渐变，保留 18/17/14px 衬线原稿字号与只读结构');
  await legacyView.locator('.inline-attachment').filter({ hasText: '本地附件' }).click();
  await legacyView.locator('.attachment-error').waitFor();
  assert.match(await legacyView.locator('.attachment-error').innerText(), /重新选择一次 Lifelogs 文件夹/);
  assert.equal(await desktopPage.locator('.day-panel > .timeline .timeline-item').count(), 0);
  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-legacy-raw.png'), fullPage: true });
  assert.match(desktopPage.url(), /#\/today\/2026-12-24$/);
  await desktopPage.reload({ waitUntil: 'networkidle' });
  await desktopPage.locator('.legacy-document').waitFor();
  assert.match(desktopPage.url(), /#\/today\/2026-12-24$/);
  await desktopPage.goBack();
  await desktopPage.locator('h1').filter({ hasText: '重读，是另一半。' }).waitFor();
  assert.equal(await desktopPage.locator('.activity-card').count(), 1);
  pass('原稿恢复只读原文且没有收起/适配视图；它是空白日期唯一的内容，地点标签、链接和特殊时间都保留');

  await desktopPage.getByPlaceholder('搜一个词，回到那一天…').fill('原文原样');
  const legacyResult = desktopPage.locator('.search-result-card.is-legacy');
  await legacyResult.waitFor();
  assert.equal(await legacyResult.count(), 1);
  assert.match(await legacyResult.innerText(), /历史原稿/);
  await legacyResult.click();
  await desktopPage.locator('.legacy-document').waitFor();
  await desktopPage.locator('.legacy-document mark').first().waitFor();
  const legacyHitPaint = await desktopPage.locator('.legacy-document mark').first().evaluate((mark) => {
    const style = getComputedStyle(mark);
    return { text: mark.textContent, backgroundColor: style.backgroundColor, color: style.color };
  });
  assert.equal(legacyHitPaint.text, '原文原样');
  assert.equal(legacyHitPaint.backgroundColor, 'rgb(246, 232, 223)', '原稿搜索命中应使用浅赭棕底而不是旧暖黄');
  pass('历史原稿的搜索命中高亮改为浅赭棕底，不再是旧暖黄色');
  assert.match(desktopPage.url(), /#\/today\/2026-12-24$/);
  await desktopPage.goBack();
  await desktopPage.locator('h1').filter({ hasText: '重读，是另一半。' }).waitFor();
  assert.equal(await desktopPage.getByPlaceholder('搜一个词，回到那一天…').inputValue(), '原文原样');
  assert.match(desktopPage.url(), /#\/review$/);
  await desktopPage.getByPlaceholder('搜一个词，回到那一天…').fill('');
  assert.match(desktopPage.url(), /#\/review$/);
  pass('重读搜索同时覆盖新版记录与历史原稿，并能回到原稿所在的那一天');

  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-legacy-day.png'), fullPage: true });
  await desktopPage.locator('.side-nav-item').filter({ hasText: '重读' }).click();
  await desktopPage.locator('.activity-card').waitFor();
  const reviewGaps = await desktopPage.evaluate(() => {
    const hero = document.querySelector('.review-hero')?.getBoundingClientRect();
    const activity = document.querySelector('.activity-card')?.getBoundingClientRect();
    const nextHeading = document.querySelector('.archive .year-card, .archive .month-card')?.getBoundingClientRect();
    return {
      above: hero && activity ? Math.round(activity.top - hero.bottom) : null,
      below: activity && nextHeading ? Math.round(nextHeading.top - activity.bottom) : null
    };
  });
  assert.ok(
    reviewGaps.above !== null &&
      reviewGaps.below !== null &&
      Math.abs(reviewGaps.above - reviewGaps.below) <= 1,
    `活力图上下间隔应一致：${JSON.stringify(reviewGaps)}`
  );
  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-activity.png'), fullPage: true });
  await page.locator('.mobile-nav-item').filter({ hasText: '重读' }).click();
  await page.locator('.activity-card').waitFor();
  assert.equal(await page.locator('.year-card').count(), 0);
  assert.equal(await page.locator('.month-card:visible').count(), 1);
  assert.equal(await page.locator('.month-card.is-empty:visible').count(), 0);
  await noHorizontalOverflow(page, '手机重读与活力图');
  await page.screenshot({ path: path.join(RESULTS, 'mobile-activity.png'), fullPage: true });
  pass('电脑与手机都没有因活力图产生页面级横向溢出');

  const mobileReviewPaint = await page.evaluate(() => {
    const pick = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        fontSize: parseFloat(style.fontSize),
        backgroundColor: style.backgroundColor,
        backgroundImage: style.backgroundImage,
        borderRadius: style.borderTopLeftRadius,
        display: style.display,
        minHeight: style.minHeight
      };
    };
    return {
      hero: pick('.review-hero'),
      heroTitle: pick('.review-hero h2'),
      heroNote: pick('.review-hero p'),
      activityTitle: pick('.activity-title h2'),
      monthNumber: pick('.month-card:not(.is-empty) .month-card-date strong'),
      month: pick('.month-card:not(.is-empty)'),
      filterMobile: pick('.review-filter-mobile')
    };
  });
  assert.equal(mobileReviewPaint.hero.backgroundColor, 'rgb(255, 255, 255)');
  assert.equal(mobileReviewPaint.hero.backgroundImage, 'none');
  assert.equal(mobileReviewPaint.hero.borderRadius, '16px');
  assert.equal(mobileReviewPaint.heroTitle.fontSize, 20);
  assert.equal(mobileReviewPaint.heroNote.fontSize, 12.5);
  assert.equal(mobileReviewPaint.activityTitle.fontSize, 16);
  assert.equal(mobileReviewPaint.monthNumber.fontSize, 26);
  assert.equal(mobileReviewPaint.month.borderRadius, '12px');
  assert.ok(['inline-flex', 'flex'].includes(mobileReviewPaint.filterMobile.display), '手机端筛选按钮应可见（Chromium 会把 inline-flex 的计算值规范成 flex）');
  assert.equal(mobileReviewPaint.filterMobile.minHeight, '44px');
  assert.equal(mobileReviewPaint.filterMobile.fontSize, 13);
  pass('手机重读页与静态预览一致：白纸圆角 16px，本子标题 20px、足迹标题 16px、月数字 26px，筛选按钮保持 44px 触控高度');

  await page.locator('.review-filter-mobile').click();
  const filterSheet = page.locator('#review-filter-sheet');
  await filterSheet.waitFor();
  assert.equal(await filterSheet.evaluate((dialog) => dialog.open), true);
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    '关闭筛选'
  );
  const mobileSheetPaint = await page.evaluate(() => {
    const pick = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        fontSize: parseFloat(style.fontSize),
        backgroundColor: style.backgroundColor,
        backgroundImage: style.backgroundImage,
        borderTopColor: style.borderTopColor,
        borderRadius: style.borderTopLeftRadius,
        opacity: style.opacity
      };
    };
    return {
      sheet: pick('.filter-sheet'),
      title: pick('.filter-sheet-head h2'),
      select: pick('.filter-sheet-field select'),
      primary: pick('.filter-sheet-actions .primary-button'),
      clear: pick('.filter-sheet-actions .text-button')
    };
  });
  assert.equal(mobileSheetPaint.sheet.backgroundColor, 'rgb(255, 255, 255)', '手机筛选面板应使用白纸底，不再是暖色卡片');
  assert.equal(mobileSheetPaint.sheet.backgroundImage, 'none');
  assert.equal(mobileSheetPaint.sheet.borderRadius, '18px', '手机筛选面板顶部应为 18px 圆角');
  assert.equal(mobileSheetPaint.sheet.borderTopColor, 'rgb(231, 232, 233)');
  assert.equal(mobileSheetPaint.title.fontSize, 19, '手机筛选标题应为 19px 无衬线');
  assert.equal(mobileSheetPaint.select.backgroundColor, 'rgb(250, 250, 250)');
  assert.equal(mobileSheetPaint.select.fontSize, 14);
  assert.equal(mobileSheetPaint.primary.backgroundColor, 'rgb(155, 62, 40)', '筛选确认按钮应使用赭棕强调色');
  assert.equal(mobileSheetPaint.primary.opacity, '1');
  assert.equal(mobileSheetPaint.clear.opacity, '0.65', '没有筛选条件时清除按钮应处于禁用状态');
  await page.screenshot({ path: path.join(RESULTS, 'mobile-filter-sheet.png') });
  await page.keyboard.press('Escape');
  await filterSheet.waitFor({ state: 'hidden' });
  assert.equal(
    await page.evaluate(() => document.activeElement?.classList.contains('review-filter-mobile')),
    true
  );
  await page.locator('.review-filter-mobile').click();
  await filterSheet.waitFor();
  await filterSheet.locator('label').filter({ hasText: '地点' }).locator('select').selectOption('株洲');
  await page.screenshot({ path: path.join(RESULTS, 'mobile-filter-sheet-active.png') });
  await filterSheet.getByRole('button', { name: /查看 \d+ 天/ }).click();
  await filterSheet.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.review-active-filter').count(), 1);
  assert.equal(await page.locator('.review-filter-count').innerText(), '1');
  const mobileActiveFilterPaint = await page.evaluate(() => {
    const chip = getComputedStyle(document.querySelector('.review-active-filter'));
    const count = getComputedStyle(document.querySelector('.review-filter-count'));
    return {
      chipBackground: chip.backgroundColor,
      chipColor: chip.color,
      chipBorder: chip.borderTopColor,
      chipRadius: chip.borderTopLeftRadius,
      countBackground: count.backgroundColor,
      countColor: count.color
    };
  });
  assert.equal(mobileActiveFilterPaint.chipBackground, 'rgb(245, 225, 215)', '已选筛选条件应为浅赭棕标签');
  assert.equal(mobileActiveFilterPaint.chipColor, 'rgb(128, 48, 25)');
  assert.equal(mobileActiveFilterPaint.chipBorder, 'rgba(155, 62, 40, 0.24)');
  assert.equal(mobileActiveFilterPaint.chipRadius, '99px');
  assert.equal(mobileActiveFilterPaint.countBackground, 'rgb(155, 62, 40)', '手机筛选数量徽标应为赭棕');
  assert.equal(mobileActiveFilterPaint.countColor, 'rgb(255, 255, 255)');
  await page.locator('.review-active-filter').click();
  assert.equal(await page.locator('.review-filter-count').count(), 0);
  pass('手机重读把筛选收进底部面板，Esc 关闭并返回焦点，已选条件用标签展示并可一键清除');
  pass('手机重读筛选面板与预览一致：白底 18px 圆角、赭棕确认按钮、禁用态清除按钮与浅赭棕已选标签');

  await page.locator('.month-card[aria-controls="month-days-2026-12"]').click();
  await page.locator('.day-card').first().waitFor();
  await page.waitForTimeout(450);
  const mobileExpandedPaint = await page.evaluate(() => {
    const pick = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        fontSize: parseFloat(style.fontSize),
        backgroundColor: style.backgroundColor,
        borderRadius: style.borderTopLeftRadius
      };
    };
    return {
      selectedMonth: pick('.month-card[aria-expanded="true"]'),
      dayNumber: pick('.day-card-date strong'),
      dayMeta: pick('.day-card-meta'),
      daySnippet: pick('.day-card-snippet')
    };
  });
  assert.equal(mobileExpandedPaint.selectedMonth.backgroundColor, 'rgb(251, 241, 235)');
  assert.equal(mobileExpandedPaint.selectedMonth.borderRadius, '12px');
  assert.equal(mobileExpandedPaint.dayNumber.fontSize, 24, '手机展开日卡数字应为 24px');
  assert.equal(mobileExpandedPaint.dayMeta.fontSize, 12);
  assert.equal(mobileExpandedPaint.daySnippet.fontSize, 13, '手机日卡摘要应为 13px');
  await page.screenshot({ path: path.join(RESULTS, 'mobile-review-expanded.png'), fullPage: true });
  await page.locator('.month-card[aria-controls="month-days-2026-12"]').click();
  pass('手机重读展开月份与预览一致：选中月卡浅赭棕底、日卡白底细线，日数字 24px、摘要 13px');

  console.log('\n[8b] 删除历史原稿');
  await desktopPage.goto(`${BASE}#/today/2026-12-24`, { waitUntil: 'networkidle' });
  await desktopPage.locator('.legacy-document').waitFor();
  await desktopPage.locator('.legacy-delete-button').click();
  assert.match(await desktopPage.locator('.legacy-delete-confirm').innerText(), /删除这份原稿/);
  await desktopPage.getByRole('button', { name: '确认删除' }).click();
  await toast(desktopPage, '历史原稿已删除');
  await desktopPage.locator('.legacy-document').waitFor({ state: 'detached' });
  assert.equal(await desktopPage.locator('.empty-day').isVisible(), true);
  await desktopPage.reload({ waitUntil: 'networkidle' });
  await desktopPage.locator('.empty-day').waitFor();
  assert.equal(await desktopPage.locator('.legacy-document').count(), 0);
  pass('历史原稿可以二次确认后删除，删除后当天恢复为空页，刷新不会重新出现');
  await desktopPage.goto(`${BASE}#/settings`);
  const [afterDelete] = await Promise.all([
    desktopPage.waitForEvent('download'),
    desktopPage.getByRole('button', { name: '导出 JSON' }).click()
  ]);
  const savedBackup = JSON.parse(fs.readFileSync(await afterDelete.path(), 'utf8'));
  const tombstone = savedBackup.legacyDocuments.find(doc => doc.dayKey === '2026-12-24');
  assert.ok(tombstone?.deletedAt > legacyTimestamp);
  assert.equal(tombstone.content, legacyContent);
  await desktopPage.goto(`${BASE}#/today/2026-12-24`);
  await desktopPage.locator('.empty-day').waitFor();
  pass('完整备份保留已删除原稿及删除标记，界面继续隐藏原稿');

  console.log('\n[9] 同一浏览器两个标签页');
  const peerPage = await desktop.newPage();
  watch(peerPage, 'peer-tab');
  await peerPage.goto(`${BASE}#/capture`, { waitUntil: 'networkidle' });
  await peerPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  await desktopPage.evaluate(() => { window.__tabMarker = 'still-the-same-tab'; });
  for (const tab of [desktopPage, peerPage]) {
    await tab.evaluate(() => {
      window.__reads = { all: 0, single: 0 };
      window.__storesRead = [];
      const store = IDBObjectStore.prototype;
      const { getAll, get } = store;
      store.getAll = function (...args) {
        if (this.name === 'entries' || this.name === 'legacyDocuments') {
          window.__reads.all++;
          window.__storesRead.push(this.name);
        }
        return getAll.apply(this, args);
      };
      store.get = function (...args) {
        if (this.name === 'entries') window.__reads.single++;
        return get.apply(this, args);
      };
      window.__restoreReads = () => Object.assign(store, { getAll, get });
    });
  }
  await peerPage.locator('#items-input').fill('另一个标签页刚写下的');
  await peerPage.locator('.composer-card button[type="submit"]').click();
  await toast(peerPage, '已保存在本机');
  await desktopPage.locator('.side-nav-item').filter({ hasText: '今日' }).click();
  await desktopPage.locator('.side-nav-item').filter({ hasText: '今日' }).click();
  await desktopPage.locator('.timeline-item').filter({ hasText: '另一个标签页刚写下的' }).waitFor();
  assert.equal(await desktopPage.evaluate(() => window.__tabMarker), 'still-the-same-tab');
  assert.equal(await peerPage.evaluate(() => window.__reads.all), 0, '首次保存应复用初始化快照');
  assert.deepEqual(await desktopPage.evaluate(() => window.__reads), { all: 0, single: 1 });
  // Simulate a missed update. Neither tab can safely patch its old snapshot.
  await peerPage.evaluate(() => localStorage.setItem('lifelog.lastEntryWrite', crypto.randomUUID()));
  await peerPage.locator('#items-input').fill('第二个标签页接着写的');
  await peerPage.locator('.composer-card button[type="submit"]').click();
  await toast(peerPage, '已保存在本机');
  await desktopPage.locator('.timeline-item').filter({ hasText: '第二个标签页接着写的' }).waitFor();
  assert.deepEqual(await peerPage.evaluate(() => window.__storesRead.sort()), ['entries', 'legacyDocuments']);
  assert.equal(await desktopPage.evaluate(() => window.__reads.all), 2);
  await desktopPage.evaluate(() => { window.__restoreReads(); });
  pass('首次保存不重读全库，另一页只读一条；缺少中间版本时自动重新加载');
  assert.match(desktopPage.url(), /#\/today\/\d{4}-\d{2}-\d{2}$/);
  await peerPage.close();
  pass('一个标签页保存后，另一个无需刷新即可看到；两个标签页先后写入的记录都保留');

  console.log('\n[10] 背景播放之外的“正在等待”');
  await desktopPage.locator('.side-nav-item').filter({ hasText: '落笔' }).click();
  await desktopPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  await desktopPage.locator('.mode-tab-now').click();
  await desktopPage.locator('.background-kind-tab').filter({ hasText: '正在等待' }).click();
  assert.equal(
    await desktopPage.locator('.background-kind-tab').filter({ hasText: '正在等待' }).getAttribute('aria-pressed'),
    'true'
  );
  assert.equal(await desktopPage.locator('[for="background-input"], label[for="background-input"]').innerText(), '此刻正在等待什么');
  await desktopPage.locator('#items-input').fill('看剧');
  await desktopPage.locator('#background-input').fill('AI 生成完成');
  await desktopPage.locator('.composer-card button[type="submit"]').click();
  await toast(desktopPage, '此刻');
  await desktopPage.locator('.background-dock').waitFor();
  assert.match(await desktopPage.locator('.background-dock').innerText(), /正在等待/);
  assert.match(await desktopPage.locator('.background-dock').innerText(), /AI 生成完成/);
  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-waiting-background.png'), fullPage: true });
  await desktopPage.locator('.background-dock-stop').click();
  await toast(desktopPage, '结束等待已记入');
  await desktopPage.locator('.side-nav-item').filter({ hasText: '今日' }).click();
  await desktopPage.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  const waitingCard = desktopPage.locator('.timeline-item').filter({ hasText: 'AI 生成完成' }).first();
  await waitingCard.waitFor();
  await waitingCard.locator('.agenda-row').click();
  assert.match(await waitingCard.locator('.entry-background').innerText(), /正在等待：AI 生成完成/);
  assert.match(await waitingCard.locator('.agenda-node').getAttribute('title'), /^此刻$/);
  const stoppedWait = desktopPage.locator('.timeline-item').filter({ hasText: '结束等待：AI 生成完成' });
  await stoppedWait.waitFor();
  assert.equal(await desktopPage.locator('.background-dock').count(), 0);
  assert.equal(await desktopPage.locator('.timeline-item').filter({ hasText: '结束背景播放：AI 生成完成' }).count(), 0);
  pass('等待可以像背景一样常驻并用准确时刻记下；界面、时间线与结束记录都使用“正在等待 / 结束等待”，不混成播放');
  await desktopPage.locator('.side-nav-item').filter({ hasText: '落笔' }).click();
  await desktopPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  await desktopPage.reload({ waitUntil: 'networkidle' });
  await desktopPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  await desktopPage.locator('.mode-tab-now').click();
  assert.equal(
    await desktopPage.locator('.background-kind-tab').filter({ hasText: '正在等待' }).getAttribute('aria-pressed'),
    'true'
  );
  await desktopPage.locator('.mode-tab-cutoff').click();
  pass('上次选择的“正在等待”保存在本机，刷新后仍会沿用');

  console.log('\n[11] 侧栏状态变成快捷同步');
  const quickSyncButton = desktopPage.locator('.sync-mini');
  assert.match(await quickSyncButton.innerText(), /设置同步/);
  assert.match(await quickSyncButton.innerText(), /先配置 Google Drive/);
  await quickSyncButton.click();
  await toast(desktopPage, '先到设置里填写 Google Drive 同步配置');
  await desktopPage.locator('h1').filter({ hasText: '让它一直在你手里。' }).waitFor();
  assert.match(desktopPage.url(), /#\/settings$/);
  pass('侧栏状态按钮改成快捷同步入口：未配置时提示并进入设置，不再只是静态状态');
  await page.locator('.mobile-status').click();
  await toast(page, '先到设置里填写 Google Drive 同步配置');
  await page.locator('h1').filter({ hasText: '让它一直在你手里。' }).waitFor();
  assert.match(page.url(), /#\/settings$/);
  pass('手机顶部状态同样作为快捷同步入口，和桌面侧栏行为一致');

  console.log('\n[12] 长时间线分批显示');
  const timelineDayKey = [...new Set(backup.entries.map((entry) => entry.dayKey))].sort().at(-1);
  assert.ok(timelineDayKey);
  const timelineSeedBase = new Date(`${timelineDayKey}T12:00:00+08:00`).getTime();
  const manyBackupPath = path.join(RESULTS, 'e2e-many-timeline.json');
  fs.writeFileSync(manyBackupPath, JSON.stringify({
    app: 'lifelog-now',
    schema: 1,
    exportedAt: Date.now(),
    entries: Array.from({ length: 45 }, (_, index) => {
      const observedAt = timelineSeedBase - index * 60_000;
      return {
        id: `many-timeline-${index + 1}`,
        createdAt: observedAt,
        updatedAt: observedAt,
        updatedBy: 'e2e-many-timeline',
        observedAt,
        offsetMinutes: -480,
        dayKey: timelineDayKey,
        mode: 'cutoff',
        items: [`长时间线测试 ${index + 1}`],
        note: '',
        background: null,
        location: null,
        deletedAt: null,
        rev: 1,
        history: []
      };
    }),
    legacyDocuments: []
  }));
  await desktopPage.locator('input[type="file"]').first().setInputFiles(manyBackupPath);
  await toast(desktopPage, '备份已合并：新增 45 条');
  await desktopPage.locator('.side-nav-item').filter({ hasText: '今日' }).click();
  await desktopPage.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  await desktopPage.locator('.timeline-item').first().waitFor();
  assert.equal(await desktopPage.locator('.timeline-item').count(), 40);
  const timelineMore = desktopPage.locator('.timeline-more');
  await timelineMore.waitFor();
  assert.match(await timelineMore.innerText(), /显示更多（还有 \d+ 条）/);
  await timelineMore.click();
  await desktopPage.waitForFunction(() => !document.querySelector('.timeline-more'));
  assert.ok(await desktopPage.locator('.timeline-item').count() > 40);
  assert.equal(
    await desktopPage.locator('.timeline-item').filter({ hasText: '长时间线测试' }).count(),
    45
  );
  const lastRow = desktopPage.locator('.agenda-row').last();
  if (await lastRow.getAttribute('aria-expanded') === 'false') await lastRow.click();
  const lastId = await desktopPage.locator('.agenda-item.is-open .timeline-card').getAttribute('id');
  await desktopPage.reload();
  await timelineMore.waitFor();
  assert.equal(await desktopPage.locator('.timeline-item').count(), 40);
  await timelineMore.click();
  await desktopPage.locator('.agenda-item.is-open .timeline-card').waitFor();
  assert.equal(await desktopPage.locator('.agenda-item.is-open .timeline-card').getAttribute('id'), lastId);
  pass('单日记录超过 40 条时先显示 40 条，显示更多后恢复后续页展开项');

  console.log('\n[13] 开始模式：窄桌面宽度下的单行工具栏');
  const midDesktop = await browser.newContext({
    viewport: { width: 1180, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai'
  });
  const midPage = await midDesktop.newPage();
  watch(midPage, 'mid-desktop');
  await midPage.goto(BASE, { waitUntil: 'networkidle' });
  await midPage.locator('.mode-tab-start').click();
  const midToolbar = await midPage.evaluate(() => {
    const label = document.querySelector('.field-label-wrap > label');
    const link = [...document.querySelectorAll('.field-label-tools .inline-tool-button')]
      .find((element) => element.textContent?.includes('链接'));
    if (!label || !link) return null;
    const labelRect = label.getBoundingClientRect();
    const linkRect = link.getBoundingClientRect();
    const buttons = [...document.querySelectorAll('.field-label-wrap .field-label-tools button')].map((button) => {
      const rect = button.getBoundingClientRect();
      return { top: Math.round(rect.top), height: rect.height };
    });
    return {
      labelText: label.textContent?.trim(),
      labelHeight: labelRect.height,
      labelTop: labelRect.top,
      linkTop: linkRect.top,
      buttonTops: [...new Set(buttons.map((button) => button.top))],
      buttonHeights: [...new Set(buttons.map((button) => Math.round(button.height)))],
      hintDisplay: getComputedStyle(document.querySelector('.field-label-tools > small')).display
    };
  });
  assert.ok(midToolbar !== null);
  assert.equal(midToolbar.labelText, '即将开始的事');
  assert.ok(midToolbar.labelHeight < 30, `开始模式的标题不应换行：${JSON.stringify(midToolbar)}`);
  assert.ok(
    Math.max(...midToolbar.buttonTops) - Math.min(...midToolbar.buttonTops) <= 2,
    `三个工具按钮应在同一行：${JSON.stringify(midToolbar)}`
  );
  assert.ok(midToolbar.buttonHeights[0] >= 32);
  assert.equal(midToolbar.hintDisplay, 'none');
  assert.ok(Math.abs(midToolbar.labelTop - midToolbar.linkTop) < 12);
  await midPage.screenshot({ path: path.join(RESULTS, 'desktop-start-toolbar.png') });
  const writingAreaSize = await midPage.locator('#items-input').evaluate((input) => {
    const style = getComputedStyle(input);
    return {
      height: input.getBoundingClientRect().height,
      minHeight: parseFloat(style.minHeight)
    };
  });
  assert.ok(writingAreaSize.height >= 176 && writingAreaSize.minHeight >= 176, `桌面记事区应明显加高：${JSON.stringify(writingAreaSize)}`);
  await midDesktop.close();
  pass('开始模式在 1180px 窄桌面下标题、买一笔、常写、链接保持同一行，不再把标题或链接挤到第二行');
  pass('桌面与平板宽度的记事区加高到约 178px');

  console.log('\n[14] 标题层级、今日清爽单页、同步时间与设备');
  const readHeading = async (navLabel, headingText) => {
    await desktopPage.locator('.side-nav-item').filter({ hasText: navLabel }).click();
    await desktopPage.locator('h1').filter({ hasText: headingText }).waitFor();
    await desktopPage.waitForTimeout(120);
    return desktopPage.locator('.view-heading h1').evaluate((h1) => {
      const heading = h1.closest('.view-heading');
      const view = h1.closest('.single-view, .capture-view');
      const paragraph = heading?.querySelector('p') ?? null;
      const style = getComputedStyle(h1);
      const rect = h1.getBoundingClientRect();
      const paragraphRect = paragraph?.getBoundingClientRect();
      return {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        containerWidth: view?.getBoundingClientRect().width ?? null,
        fontSize: parseFloat(style.fontSize),
        fontFamily: style.fontFamily,
        fontWeight: style.fontWeight,
        lineHeight: style.lineHeight,
        letterSpacing: style.letterSpacing,
        color: style.color,
        marginTop: style.marginTop,
        paragraphLeft: paragraphRect?.left ?? null,
        paragraphTop: paragraphRect?.top ?? null
      };
    });
  };
  const sharedHeadingTypography = ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'color', 'marginTop'];
  const captureHeading = await readHeading('落笔', '此刻，写下来。');
  for (const [label, headingText] of [
    ['重读', '重读，是另一半。'],
    ['设置', '让它一直在你手里。']
  ]) {
    const heading = await readHeading(label, headingText);
    assert.ok(Math.abs(heading.left - captureHeading.left) < 0.6, `${label}标题左边线应与落笔对齐：${JSON.stringify({ heading, captureHeading })}`);
    assert.ok(Math.abs(heading.top - captureHeading.top) < 0.6, `${label}标题顶部应与落笔对齐：${JSON.stringify({ heading, captureHeading })}`);
    assert.ok(Math.abs(heading.fontSize - captureHeading.fontSize) < 0.1, `${label}标题字号应与落笔一致：${JSON.stringify({ heading, captureHeading })}`);
    for (const property of sharedHeadingTypography) {
      assert.equal(heading[property], captureHeading[property], `${label}标题样式 ${property} 应与落笔一致`);
    }
    assert.ok(heading.paragraphLeft !== null && Math.abs(heading.paragraphLeft - heading.left) < 0.6, `${label}说明应与标题左对齐`);
    assert.ok(heading.paragraphTop !== null && heading.paragraphTop >= heading.top + heading.height, `${label}说明应排在标题下方`);
  }
  assert.equal(await desktopPage.locator('.view-heading h1').innerText(), '让它一直在你手里。');

  const todayHeading = await readHeading('今日', '一天，就是一页。');
  for (const property of sharedHeadingTypography) {
    assert.equal(todayHeading[property], captureHeading[property], `今日标题样式 ${property} 应与落笔一致`);
  }
  assert.ok(Math.abs(todayHeading.left - captureHeading.left) < 0.6, `今日标题左边线应与其他页面一致：${JSON.stringify({ todayHeading, captureHeading })}`);
  const todayHeadingMeta = await desktopPage.locator('.today-view .view-heading h1').evaluate((title) => ({
    hasEyebrow: Boolean(title.closest('.view-heading').querySelector('.eyebrow')),
    eyebrowText: title.closest('.view-heading').querySelector('.eyebrow')?.textContent?.trim() ?? '',
    eyebrowDisplay: title.closest('.view-heading').querySelector('.eyebrow')
      ? getComputedStyle(title.closest('.view-heading').querySelector('.eyebrow')).display
      : 'none',
    hasDescription: Boolean(title.closest('.view-heading').querySelector('p'))
  }));
  assert.equal(todayHeadingMeta.hasEyebrow, true, '今日页应恢复英文眉题');
  assert.equal(todayHeadingMeta.eyebrowText, 'ONE DAY, ONE PAGE');
  assert.notEqual(todayHeadingMeta.eyebrowDisplay, 'none');
  assert.equal(todayHeadingMeta.hasDescription, true, '今日页显示说明文字');
  const revertedToday = await desktopPage.evaluate(() => ({
    items: document.querySelectorAll('.today-paper .timeline-item').length,
    peeks: document.querySelectorAll('.today-paper .timeline-peek').length,
    cards: document.querySelectorAll('.today-paper .timeline-card').length
  }));
  assert.ok(revertedToday.items >= 2 && revertedToday.cards === revertedToday.items, `今日页应恢复完整时间线卡片：${JSON.stringify(revertedToday)}`);
  assert.equal(revertedToday.peeks, 0, '今日页不应再出现折叠节点');
  assert.equal(await desktopPage.locator('.day-glance').count(), 0);
  const flatToday = await desktopPage.locator('.today-paper .timeline-card').first().evaluate((card) => {
    const style = getComputedStyle(card);
    return {
      backgroundColor: style.backgroundColor,
      borderLeftWidth: style.borderLeftWidth,
      borderBottomWidth: style.borderBottomWidth,
      borderRadius: style.borderRadius,
      boxShadow: style.boxShadow,
      columns: getComputedStyle(card.closest('.timeline')).columnCount
    };
  });
  assert.equal(flatToday.backgroundColor, 'rgba(0, 0, 0, 0)', `今日记录不应是有独立底色的卡片：${JSON.stringify(flatToday)}`);
  assert.equal(flatToday.borderLeftWidth, '0px');
  assert.equal(flatToday.borderBottomWidth, '0px');
  assert.equal(flatToday.borderRadius, '0px');
  assert.equal(flatToday.boxShadow, 'none');
  assert.equal(flatToday.columns, 'auto', '今日页应使用单列连续日程，而不是多栏文章排版');
  pass('今日页取消每笔记录独立卡片，改为一页连续日程：无独立底色、圆角或阴影，只用时段分隔与细线区分时间节点');

  await desktopPage.locator('.side-nav-item').filter({ hasText: '重读' }).click();
  await desktopPage.locator('h1').filter({ hasText: '重读，是另一半。' }).waitFor();
  const revertedReviewHeight = await desktopPage.locator('.month-card.is-empty').first().evaluate((card) => card.getBoundingClientRect().height);
  assert.ok(revertedReviewHeight >= 100, `重读页的空月卡应恢复原来的高度：${revertedReviewHeight}`);

  await desktopPage.locator('.side-nav-item').filter({ hasText: '设置' }).click();
  await desktopPage.locator('h1').filter({ hasText: '让它一直在你手里。' }).waitFor();
  const syncStamp = await desktopPage.evaluate(() => {
    const stamp = new Date(2026, 11, 26, 12, 15).getTime();
    const raw = localStorage.getItem('lifelog.settings.v1');
    const saved = raw ? JSON.parse(raw) : {};
    saved.deviceName = '书房电脑';
    saved.lastSyncAt = stamp;
    saved.lastSyncDevices = [
      { deviceId: 'local-device', deviceName: '书房电脑', generatedAt: stamp, isCurrent: true },
      { deviceId: 'remote-phone-device', deviceName: '随身手机', generatedAt: stamp - 60000, isCurrent: false }
    ];
    localStorage.setItem('lifelog.settings.v1', JSON.stringify(saved));
    return stamp;
  });
  assert.ok(syncStamp > 0);
  await desktopPage.reload({ waitUntil: 'networkidle' });
  await desktopPage.locator('.sync-meta').waitFor();
  const syncMetaText = await desktopPage.locator('.sync-meta').innerText();
  assert.match(syncMetaText, /上次同步/);
  assert.match(syncMetaText, /2026-12-26 12:15/);
  assert.match(syncMetaText, /同步设备/);
  assert.match(syncMetaText, /书房电脑/);
  assert.match(syncMetaText, /本机/);
  assert.match(syncMetaText, /随身手机/);
  const currentSyncDevice = desktopPage.locator('.sync-device-chip.is-current');
  assert.equal(await currentSyncDevice.count(), 1);
  assert.equal(await currentSyncDevice.getAttribute('title'), 'local-device');
  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-sync-meta.png'), fullPage: false });

  pass('落笔、重读、设置、今日四页标题采用同一套衬线字号、字重、行高与边线，今日保留英文眉题和简约日程；重读保留原月卡高度；设置页显示上次同步时间、本机与远端同步设备');

  const settingsPaint = await desktopPage.evaluate(() => {
    const pick = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        fontSize: parseFloat(style.fontSize),
        fontFamily: style.fontFamily,
        fontWeight: style.fontWeight,
        color: style.color,
        backgroundColor: style.backgroundColor,
        backgroundImage: style.backgroundImage,
        borderTopColor: style.borderTopColor,
        borderRadius: style.borderTopLeftRadius,
        boxShadow: style.boxShadow
      };
    };
    return {
      card: pick('.settings-card'),
      icon: pick('.settings-icon'),
      title: pick('.settings-card h2'),
      description: pick('.settings-card-head p'),
      jump: pick('.settings-jump-nav button'),
      input: pick('#device-name'),
      save: pick('#settings-preferences .primary-button'),
      soft: pick('.legacy-import-actions .soft-button'),
      hint: pick('.settings-hint'),
      code: pick('.settings-card code'),
      gradients: [...document.querySelectorAll('.settings-view *')]
        .filter((element) => getComputedStyle(element).backgroundImage !== 'none')
        .map((element) => String(element.className))
    };
  });
  assert.equal(settingsPaint.card.backgroundColor, 'rgb(255, 255, 255)', '设置卡片应是白底细线纸面');
  assert.equal(settingsPaint.card.backgroundImage, 'none', '设置卡片不应残留旧暖色渐变');
  assert.equal(settingsPaint.card.borderTopColor, 'rgb(231, 232, 233)');
  assert.equal(settingsPaint.card.borderRadius, '20px');
  assert.match(settingsPaint.card.boxShadow, /^rgba\(20, 20, 20, 0\.0\d+\) 0px 1px 2px 0px/, '设置卡片应使用与今日页一致的极轻中性投影');
  assert.equal(settingsPaint.icon.color, 'rgb(70, 73, 74)', '设置图标不强制使用主题色；改用中性 ink-soft');
  assert.equal(settingsPaint.icon.backgroundColor, 'rgb(242, 242, 243)', '设置图标底色统一为中性浅灰而非主题色浅底');
  assert.ok(settingsPaint.title.fontFamily.includes('Microsoft YaHei UI'), '设置卡片标题应为无衬线');
  assert.equal(settingsPaint.title.fontSize, 18);
  assert.equal(settingsPaint.title.fontWeight, '600');
  assert.equal(settingsPaint.description.fontSize, 12.5);
  assert.equal(settingsPaint.jump.fontSize, 12.5);
  assert.equal(settingsPaint.jump.backgroundColor, 'rgb(255, 255, 255)');
  assert.equal(settingsPaint.input.fontSize, 13);
  assert.equal(settingsPaint.input.backgroundColor, 'rgb(250, 250, 250)');
  assert.equal(settingsPaint.input.borderTopColor, 'rgb(231, 232, 233)');
  assert.equal(settingsPaint.input.borderRadius, '9px');
  assert.equal(settingsPaint.save.backgroundColor, 'rgb(155, 62, 40)', '设置主按钮应为赭棕主题色');
  assert.equal(settingsPaint.save.color, 'rgb(255, 255, 255)');
  assert.equal(settingsPaint.soft.backgroundColor, 'rgb(255, 255, 255)');
  assert.equal(settingsPaint.soft.borderTopColor, 'rgb(231, 232, 233)');
  assert.equal(settingsPaint.hint.fontSize, 12.5);
  assert.ok(settingsPaint.code.fontSize >= 12, `设置内联代码保持不小于 12px：${settingsPaint.code.fontSize}`);
  assert.deepEqual(settingsPaint.gradients, [], '设置页不应残留任何旧背景渐变');
  pass('设置页与静态预览一致：白底细线卡片、统一中性浅灰图标与赭棕主按钮，卡片标题 18px 无衬线、说明 12.5px、输入 13px、无旧渐变');

  await desktopPage.setViewportSize({ width: 1440, height: 1000 });
  await desktopPage.locator('.side-nav-item').filter({ hasText: '落笔' }).click();
  await desktopPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  await desktopPage.waitForTimeout(150);
  await desktopPage.setViewportSize({ width: 900, height: 1000 });
  await desktopPage.waitForTimeout(200);
  const captureCompact = await desktopPage.evaluate(() => {
    const pick = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        fontSize: parseFloat(style.fontSize),
        borderRadius: style.borderTopLeftRadius,
        padding: style.padding,
        display: style.display
      };
    };
    return {
      composer: pick('.composer-card'),
      title: pick('.draft-preview-head h2'),
      paper: pick('.draft-paper'),
      clock: pick('.big-clock')
    };
  });
  assert.equal(captureCompact.composer.borderRadius, '16px');
  assert.equal(captureCompact.composer.padding, '29px 28px 27px');
  assert.equal(captureCompact.title.fontSize, 22);
  assert.equal(captureCompact.paper.borderRadius, '16px');
  assert.equal(captureCompact.clock.fontSize, 56);

  await desktopPage.setViewportSize({ width: 390, height: 844 });
  await desktopPage.waitForTimeout(200);
  const captureNarrow = await desktopPage.evaluate(() => {
    const pick = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      return { fontSize: parseFloat(style.fontSize), borderRadius: style.borderTopLeftRadius, padding: style.padding, display: style.display };
    };
    const tool = document.querySelector('.inline-tool-button');
    return {
      composer: pick('.composer-card'),
      title: pick('.draft-preview-head h2'),
      intro: pick('.capture-heading > p'),
      items: pick('#items-input'),
      draftTime: pick('.draft-time'),
      toolHeight: tool ? tool.getBoundingClientRect().height : 0
    };
  });
  assert.equal(captureNarrow.composer.borderRadius, '16px');
  assert.equal(captureNarrow.composer.padding, '20px 17px 16px');
  assert.equal(captureNarrow.title.fontSize, 20);
  assert.equal(captureNarrow.intro.display, 'none', '手机落笔沿用紧凑页头：说明收起');
  assert.equal(captureNarrow.items.fontSize, 14);
  assert.equal(captureNarrow.draftTime.fontSize, 24);
  assert.ok(captureNarrow.toolHeight >= 44, `手机落笔工具按钮保持 44px 触控高度：${captureNarrow.toolHeight}`);

  await desktopPage.setViewportSize({ width: 1440, height: 1000 });
  await desktopPage.locator('.side-nav-item').filter({ hasText: '设置' }).click();
  await desktopPage.locator('h1').filter({ hasText: '让它一直在你手里。' }).waitFor();
  await desktopPage.waitForTimeout(150);
  await desktopPage.setViewportSize({ width: 390, height: 844 });
  await desktopPage.waitForTimeout(200);
  const settingsNarrow = await desktopPage.evaluate(() => {
    const pick = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      return { fontSize: parseFloat(style.fontSize), borderRadius: style.borderTopLeftRadius, padding: style.padding };
    };
    const jump = document.querySelector('.settings-jump-nav button');
    return {
      card: pick('.settings-card'),
      title: pick('.settings-card h2'),
      input: pick('#device-name'),
      jumpHeight: jump ? jump.getBoundingClientRect().height : 0
    };
  });
  assert.equal(settingsNarrow.card.borderRadius, '16px');
  assert.equal(settingsNarrow.card.padding, '20px 16px');
  assert.equal(settingsNarrow.title.fontSize, 18);
  assert.equal(settingsNarrow.input.fontSize, 13);
  assert.ok(settingsNarrow.jumpHeight >= 44, `手机设置分区按钮保持 44px 触控高度：${settingsNarrow.jumpHeight}`);

  const readNarrowPageTitle = () => desktopPage.locator('.view-heading h1').evaluate((h1) => {
    const style = getComputedStyle(h1);
    return {
      fontFamily: style.fontFamily,
      fontSize: parseFloat(style.fontSize),
      fontWeight: style.fontWeight,
      lineHeight: style.lineHeight,
      letterSpacing: style.letterSpacing,
      color: style.color,
      marginTop: style.marginTop
    };
  });
  const narrowSettingsHeading = await readNarrowPageTitle();
  await desktopPage.locator('.mobile-nav-item').filter({ hasText: '今日' }).click();
  await desktopPage.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  await desktopPage.waitForTimeout(150);
  const narrowTodayHeading = await readNarrowPageTitle();
  assert.deepEqual(narrowTodayHeading, narrowSettingsHeading, '手机端今日页标题样式应与其他页面一致');

  await desktopPage.setViewportSize({ width: 1440, height: 1000 });
  pass('900px 与 390px 下两页与预览一致：落笔卡片/预览圆角 16px，成稿标题 22→20px，手机输入 14px、工具按钮 44px；设置卡片 16px 圆角、标题 18px、分区按钮 44px；手机端今日页标题与其他页面一致');

  console.log('\n[15] 跨页同步与会话过期（模拟 Drive）');
  const activityContext = await browser.newContext();
  await activityContext.addInitScript(() => {
    Object.defineProperty(navigator, 'locks', { value: undefined });
  });
  const activity = await activityContext.newPage();
  watch(activity, 'activity');
  await activity.goto(BASE);
  await activity.locator('.mode-tab-now').click();
  await activity.locator('.background-kind-tab').filter({ hasText: '正在等待' }).click();
  await activity.locator('#background-input').fill('模拟等待');
  await activity.locator('.composer-card button[type="submit"]').click();
  await activity.locator('.background-dock-stop').waitFor();
  await activity.evaluate(() => {
    const remove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function(key) {
      if (key.startsWith('lifelog.activeBackground.v1')) throw new DOMException('模拟清除中断', 'InvalidStateError');
      remove.call(this, key);
    };
  });
  await activity.locator('.background-dock-stop').click();
  await activity.locator('.background-dock').waitFor({state:'detached'});
  await activity.goto(BASE + '#/today');
  await activity.reload();
  const ended = activity.locator('.timeline-item').filter({hasText:'结束等待：模拟等待'});
  await ended.first().waitFor();
  assert.equal(await ended.count(), 1);
  assert.equal(await activity.locator('.background-dock-stop').count(), 0);
  const activityPending = () => activity.evaluate(() => localStorage.getItem('lifelog.pendingSaves.v1'));
  assert.equal(await activityPending(), '2');
  await activity.goto(BASE);
  await activity.locator('.mode-tab-now').click();
  await activity.locator('#background-input').fill('模拟等待');
  await activity.locator('.composer-card button[type="submit"]').click();
  await activity.locator('.background-dock-stop').waitFor();
  await activity.goto(BASE + '#/today');
  const otherActivity = await activityContext.newPage();
  watch(otherActivity, 'activity-peer');
  await otherActivity.goto(BASE + '#/today');
  await otherActivity.locator('.background-dock-stop').waitFor();
  await Promise.all([activity, otherActivity].map(tab =>
    tab.evaluate(() => document.querySelector('.background-dock-stop')?.click())));
  await ended.nth(1).waitFor();
  await otherActivity.locator('.background-dock').waitFor({ state: 'detached' });
  await activity.reload();
  await ended.first().waitFor();
  assert.equal(await ended.count(), 2);
  assert.equal(await activityPending(), '4');
  assert.equal(await activity.locator('.background-dock-stop').count(), 0);
  await activityContext.close();
  pass('清除活动标记中断后重开不再重复结束，同名新活动在无 Web Locks 的两页同时结束只记一次');

  const drafts = await browser.newContext();
  const openComposer = async () => {
    const tab = await drafts.newPage();
    await tab.goto(BASE);
    await tab.locator('#items-input').waitFor();
    return tab;
  };
  const draftA = await openComposer();
  const draftB = await openComposer();
  await draftA.locator('#items-input').fill('甲页未保存');
  await draftB.locator('#items-input').fill('乙页未保存');
  await draftA.reload();
  await draftB.reload();
  assert.equal(await draftA.locator('#items-input').inputValue(), '甲页未保存');
  assert.equal(await draftB.locator('#items-input').inputValue(), '乙页未保存');
  const third = await openComposer();
  assert.equal(await third.locator('#items-input').inputValue(), '');
  await third.close();
  await draftA.close();
  await draftB.close();
  const recovered = await openComposer();
  const firstText = await recovered.locator('#items-input').inputValue();
  assert.ok(['甲页未保存', '乙页未保存'].includes(firstText));
  await recovered.locator('.composer-card button[type="submit"]').click();
  await recovered.waitForFunction(() => document.querySelector('#items-input')?.value === '');
  await recovered.getByRole('button', { name: '继续其他草稿' }).click();
  const otherText = firstText === '甲页未保存' ? '乙页未保存' : '甲页未保存';
  await recovered.waitForFunction(value => document.querySelector('#items-input')?.value === value, otherText);
  await recovered.locator('#items-input').fill('');
  await recovered.reload();
  assert.equal(await recovered.locator('#items-input').inputValue(), '');
  await recovered.goto(BASE + '#/today');
  await recovered.locator('.timeline-item').first().waitFor();
  assert.equal(await recovered.locator('.timeline-item').count(), 1);
  await recovered.evaluate(() => localStorage.setItem('lifelog.composerDraft.v1',
    JSON.stringify({ mode: 'cutoff', itemsText: '旧版落笔' })));
  await recovered.close();
  const legacyDraft = await openComposer();
  assert.equal(await legacyDraft.locator('#items-input').inputValue(), '旧版落笔');
  await legacyDraft.locator('#items-input').fill('');
  await legacyDraft.reload();
  assert.equal(await legacyDraft.locator('#items-input').inputValue(), '');
  await drafts.close();
  pass('落笔草稿按页恢复，全部关闭后可逐份继续，保存和清空互不影响，兼容旧版');

  const noLocks = await browser.newContext();
  await noLocks.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }));
  const openDraftTab = async () => {
    const tab = await noLocks.newPage();
    await tab.goto(BASE);
    await tab.locator('#items-input').waitFor();
    return tab;
  };
  const originalDraft = await openDraftTab();
  await originalDraft.locator('#items-input').fill('复制前的草稿');
  const draftKeys = tab => tab.evaluate(() =>
    Object.keys(localStorage).filter(key => key.startsWith('lifelog.composerDraft.v1')));
  const originalKeys = await draftKeys(originalDraft);
  const [duplicate] = await Promise.all([
    noLocks.waitForEvent('page'),
    originalDraft.evaluate(() => { window.open(location.href, '_blank'); })
  ]);
  assert.equal(await duplicate.locator('#items-input').inputValue(), '复制前的草稿');
  assert.deepEqual(await draftKeys(duplicate), originalKeys, '仅恢复不能搬走原页草稿');
  await originalDraft.locator('#items-input').fill('原页新内容');
  await duplicate.locator('#items-input').fill('复制页新内容');
  await Promise.all([originalDraft.reload(), duplicate.reload()]);
  assert.equal(await originalDraft.locator('#items-input').inputValue(), '原页新内容');
  assert.equal(await duplicate.locator('#items-input').inputValue(), '复制页新内容');
  await duplicate.locator('#items-input').fill('');
  await duplicate.close();
  await originalDraft.close();

  const contenders = await Promise.all([openDraftTab(), openDraftTab()]);
  await Promise.all(contenders.map(tab => tab.getByRole('button', { name: '继续其他草稿' }).click()));
  for (const tab of contenders) assert.equal(await tab.locator('#items-input').inputValue(), '原页新内容');
  await Promise.all(contenders.map(tab => tab.locator('.composer-card button[type="submit"]').click()));
  await Promise.all(contenders.map(tab => tab.waitForFunction(() =>
    document.querySelector('#items-input')?.value === '' || document.querySelector('#composer-form-error'))));
  assert.deepEqual((await Promise.all(contenders.map(tab => tab.locator('#items-input').inputValue()))).sort(),
    ['', '原页新内容']);
  const savedDraft = await openDraftTab();
  await savedDraft.goto(BASE + '#/today');
  await savedDraft.locator('.timeline-item').first().waitFor();
  assert.equal(await savedDraft.locator('.timeline-item').count(), 1);
  assert.deepEqual(await draftKeys(savedDraft), []);
  await noLocks.close();
  pass('无 Web Locks 时复制页独立续写，两页争用同一草稿只保存一次');

  const preferencePage = await browser.newPage();
  watch(preferencePage, 'preference-recovery');
  await preferencePage.goto(BASE + '#/settings');
  const time = Date.UTC(2025, 0, 2, 12);
  const payload = {
    app: 'lifelog-now', schema: 1, exportedAt: time,
    entries: [{ id: 'preference-check', createdAt: time, updatedAt: time, observedAt: time,
      offsetMinutes: 0, dayKey: '2025-01-02', mode: 'cutoff', updatedBy: 'mock',
      items: ['模拟恢复'], note: '', background: null, location: null, deletedAt: null, rev: 1, history: [] }],
    preferences: { quickItems: ['备份常写'], commonLinks: [], captureTimelineOrder: 'oldest',
      backgroundKind: 'waiting', customShoppingPlatforms: ['备份平台'] }
  };
  const importPrefs = () => preferencePage.locator('input[type="file"]').first().setInputFiles({
    name: 'preferences.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(payload))
  });
  await preferencePage.evaluate(() => {
    localStorage.setItem('lifelog.quickItems.v1', '["本机常写"]');
    localStorage.setItem('lifelog.captureTimelineOrder.v1', 'newest');
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'lifelog.shoppingPlatforms.v1') throw new DOMException('quota', 'QuotaExceededError');
      write.call(this, key, value);
    };
  });
  const prefsState = () => preferencePage.evaluate(() =>
    ['quickItems', 'captureTimelineOrder', 'lastBackgroundKind', 'shoppingPlatforms', 'pendingSaves']
      .map(key => localStorage.getItem('lifelog.' + key + '.v1')));
  await importPrefs();
  await toast(preferencePage, '记录与原稿已合并，偏好未完整恢复');
  assert.deepEqual(await prefsState(), ['["本机常写"]', 'newest', null, null, '1']);
  await preferencePage.reload();
  await importPrefs();
  await toast(preferencePage, '新增 0 条，更新 0 条；偏好恢复常写 1 项');
  const restored = ['["本机常写","备份常写"]', 'oldest', 'waiting', '["备份平台"]', '1'];
  assert.deepEqual(await prefsState(), restored);
  await preferencePage.reload();
  await importPrefs();
  await toast(preferencePage, '新增 0 条，更新 0 条。');
  assert.deepEqual(await prefsState(), restored);
  await preferencePage.goto(BASE + '#/today/2025-01-02');
  await preferencePage.locator('.timeline-item').filter({ hasText: '模拟恢复' }).waitFor();
  assert.equal(await preferencePage.locator('.timeline-item').count(), 1);
  await preferencePage.close();
  pass('偏好写入失败时保留已合并记录并回退偏好，重试不重复记录或待同步计数');

  const cutoffPage = await browser.newPage();
  watch(cutoffPage, 'cutoff');
  const zoneSession = await cutoffPage.context().newCDPSession(cutoffPage);
  await zoneSession.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Shanghai' });
  const stopTime = new Date('2026-12-25T03:59:59+08:00');
  await cutoffPage.clock.setFixedTime(new Date('2026-12-25T03:55:00+08:00'));
  await cutoffPage.goto(BASE);
  await cutoffPage.locator('.mode-tab-now').click();
  await cutoffPage.locator('#background-input').fill('跨日播放');
  await cutoffPage.locator('.composer-card button[type="submit"]').click();
  await cutoffPage.locator('.background-dock-stop').waitFor();
  await cutoffPage.clock.setFixedTime(stopTime);
  await cutoffPage.evaluate(() => new Promise(ready => {
    void navigator.locks.request('lifelog-write', () => new Promise(release => {
      window.releaseCutoff = release;
      ready(true);
    }));
  }));
  try {
    await cutoffPage.locator('.background-dock-stop').click();
    await cutoffPage.waitForFunction(async () =>
      (await navigator.locks.query()).pending.some(lock => lock.name === 'lifelog-write'));
    await cutoffPage.locator('#items-input').fill('排队期间的新草稿');
    await cutoffPage.clock.setFixedTime(new Date('2026-12-25T04:00:01+08:00'));
    await zoneSession.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Tokyo' });
  } finally {
    await cutoffPage.evaluate(() => window.releaseCutoff());
  }
  await cutoffPage.locator('.background-dock').waitFor({ state: 'detached' });
  await cutoffPage.reload();
  assert.equal(await cutoffPage.locator('#items-input').inputValue(), '排队期间的新草稿');
  await cutoffPage.goto(BASE + '#/settings');
  const [cutoffBackup] = await Promise.all([
    cutoffPage.waitForEvent('download'),
    cutoffPage.getByRole('button', { name: '导出 JSON' }).click()
  ]);
  const cutoffRows = JSON.parse(fs.readFileSync(await cutoffBackup.path(), 'utf8')).entries;
  assert.equal(cutoffRows.length, 2);
  assert.equal(cutoffRows.find(row => row.mode === 'now').dayKey, '2026-12-24');
  const stopped = cutoffRows.find(row => row.mode === 'cutoff');
  assert.deepEqual([stopped.dayKey, stopped.offsetMinutes, stopped.observedAt],
    ['2026-12-24', -480, stopTime.getTime()]);
  await cutoffPage.goto(BASE + '#/today/2026-12-24');
  await cutoffPage.locator('.timeline-item').filter({ hasText: '结束背景播放：跨日播放' }).waitFor();
  await cutoffPage.close();
  pass('结束背景排队跨日并切换时区，按点击时刻归档且新草稿保留');

  const dbPage = await browser.newPage();
  watch(dbPage, 'storage-failure');
  await dbPage.addInitScript(() => {
    const fault = sessionStorage.getItem('simulated-db-fault');
    if (fault === 'open') {
      const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function(name, ...args) {
        if (name === 'lifelog-now') throw new DOMException('模拟打开失败', 'UnknownError');
        return open.call(this, name, ...args);
      };
    }
    if (fault === 'read') {
      const read = IDBObjectStore.prototype.getAll;
      IDBObjectStore.prototype.getAll = function(...args) {
        if (this.name === 'entries') throw new DOMException('模拟读取失败', 'UnknownError');
        return read.apply(this, args);
      };
    }
  });
  await dbPage.goto(BASE);
  await dbPage.locator('#items-input').fill('故障前已保存');
  await dbPage.locator('.composer-card button[type="submit"]').click();
  await dbPage.waitForFunction(() => document.querySelector('#items-input')?.value === '');
  await dbPage.locator('#items-input').fill('故障前草稿');
  await dbPage.goto(BASE + '#/today');
  await dbPage.locator('.timeline-item').filter({ hasText: '故障前已保存' }).waitFor();
  for (const fault of ['open', 'read']) {
    await dbPage.evaluate(value => sessionStorage.setItem('simulated-db-fault', value), fault);
    await dbPage.reload();
    await dbPage.getByRole('alert').filter({ hasText: '无法确认本机记录' }).waitFor();
    assert.equal(await dbPage.locator('.empty-day, .timeline-item, .composer-card').count(), 0);
    await dbPage.goto(BASE + '#/settings');
    assert.equal(await dbPage.locator('.settings-view, .side-nav-item').count(), 0);
    assert.equal(await dbPage.evaluate(() => localStorage.getItem('lifelog.pendingSaves.v1')), '1');
    await dbPage.evaluate(() => sessionStorage.removeItem('simulated-db-fault'));
    await dbPage.getByRole('button', { name: '重新打开记录库' }).click();
    await dbPage.locator('.settings-view').waitFor();
    await dbPage.goto(BASE + '#/capture');
    assert.equal(await dbPage.locator('#items-input').inputValue(), '故障前草稿');
    await dbPage.goto(BASE + '#/today');
    await dbPage.locator('.timeline-item').filter({ hasText: '故障前已保存' }).waitFor();
    assert.equal(await dbPage.locator('.timeline-item').count(), 1);
  }
  await dbPage.close();
  pass('打开或读取记录库失败不会显示空库，重试后原记录、待同步计数与落笔草稿保留');

  {
    const ctx = await browser.newContext();
    const writer = await ctx.newPage();
    const exporter = await ctx.newPage();
    watch(writer, '导出前写入');
    watch(exporter, '无跨页通知导出');
    await exporter.addInitScript(() => Object.defineProperty(window, 'BroadcastChannel', { value: undefined }));
    await writer.goto(BASE);
    const save = async text => {
      await writer.locator('#items-input').fill(text);
      await writer.locator('.composer-card button[type=submit]').click();
      await writer.waitForFunction(() => document.querySelector('#items-input')?.value === '');
    };
    await save('待删除样本');
    await exporter.goto(BASE + '#/settings');
    await exporter.getByRole('button', { name: '导出 JSON' }).waitFor();
    await save('新增样本');
    await writer.goto(BASE + '#/today');
    const row = writer.locator('.agenda-row').filter({ hasText: '待删除样本' });
    await row.click();
    await writer.getByRole('button', { name: '删除', exact: true }).click();
    await writer.locator('.agenda-delete-confirm .danger-button').click();
    await row.waitFor({ state: 'detached' });
    const download = async name => {
      const [file] = await Promise.all([
        exporter.waitForEvent('download'), exporter.getByRole('button', { name }).click()
      ]);
      return fs.readFileSync(await file.path());
    };
    const rows = JSON.parse((await download('导出 JSON')).toString('utf8')).entries;
    const archive = await JSZip.loadAsync(await download(/下载 ZIP/));
    const body = (await Promise.all(archive.file(/\.md$/).map(file => file.async('string')))).join('');
    assert.equal(rows.length, 2);
    assert.equal(rows.filter(row => row.deletedAt !== null).length, 1);
    assert.match(JSON.stringify(rows.find(row => row.deletedAt === null)), /新增样本/);
    assert.match(body, /新增样本/);
    assert.doesNotMatch(body, /待删除样本/);
    pass('没有跨页通知时，JSON 保留删除标记，Markdown ZIP 只导出最新有效记录');
    await ctx.close();
  }

  {
    const ctx = await browser.newContext();
    const writer = await ctx.newPage();
    const reader = await ctx.newPage();
    watch(writer, '跨页写入');
    watch(reader, '无广播恢复今日');
    await reader.addInitScript(() => Object.defineProperty(window, 'BroadcastChannel', { value: undefined }));
    await writer.goto(BASE);
    const save = async text => {
      await writer.locator('#items-input').fill(text);
      await writer.locator('.composer-card button[type=submit]').click();
      await writer.waitForFunction(() => document.querySelector('#items-input')?.value === '');
    };
    await save('编辑原文');
    await reader.goto(BASE + '#/today');
    await reader.locator('.agenda-row').filter({ hasText: '编辑原文' }).click();
    await reader.getByRole('button', { name: '修改', exact: true }).click();
    const draft = reader.locator('.edit-form textarea').first();
    await draft.fill('保留未提交编辑');
    await writer.bringToFront();
    await save('后台新增记录');
    await reader.bringToFront();
    await reader.evaluate(() => window.dispatchEvent(new Event('focus')));
    await reader.locator('.agenda-row').filter({ hasText: '后台新增记录' }).waitFor();
    assert.equal(await draft.inputValue(), '保留未提交编辑');
    await ctx.close();
    pass('缺少广播时今日页恢复焦点补读另一页的记录，未提交编辑保留');
  }

  {
    const tab = await browser.newPage({ viewport: { width: 390, height: 844 } });
    watch(tab, '本机存储与备份');
    await tab.addInitScript(() => {
      window.requests = 0;
      const mode = sessionStorage.getItem('storage-mode');
      Object.defineProperty(navigator, 'storage', { value: mode === 'missing' ? undefined : {
        persisted: async () => {
          if (mode === 'invalid') throw new Error('unavailable');
          return false;
        },
        estimate: async () => mode === 'invalid' ? { usage: -1, quota: 0 } : { usage: 95e6, quota: 1e8 },
        persist: async () => ++window.requests > 1
      } });
    });
    await tab.goto(BASE);
    await tab.locator('#items-input').fill('窗台上的薄荷');
    await tab.locator('.composer-card button[type=submit]').click();
    await tab.waitForFunction(() => document.querySelector('#items-input')?.value === '');
    await tab.goto(BASE + '#/settings');
    await tab.locator('.backup-health').first().waitFor();
    const panel = tab.locator('[aria-label="站点存储"]');
    await panel.getByText(/95%/).waitFor();
    assert.match(await panel.innerText(), /导出 JSON/);
    assert.match(await panel.innerText(), /Journey/);
    assert.equal(await tab.evaluate(() => window.requests), 0);
    assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const request = panel.getByRole('button', { name: '申请持久存储' });
    await request.click();
    await panel.getByText(/未获批准/).waitFor();
    await request.click();
    await panel.getByText(/已启用/).waitFor();
    assert.equal(await request.count(), 0);
    for (const mode of ['invalid', 'missing']) {
      await tab.evaluate(value => sessionStorage.setItem('storage-mode', value), mode);
      await tab.reload();
      await panel.getByText(/无法估算/).waitFor();
      assert.doesNotMatch(await panel.innerText(), /NaN|Infinity|配额紧张|已启用/);
    }
    assert.equal(await request.count(), 0);
    const [backupFile] = await Promise.all([
      tab.waitForEvent('download'), tab.getByRole('button', { name: '导出 JSON' }).click()
    ]);
    assert.deepEqual(JSON.parse(fs.readFileSync(await backupFile.path(), 'utf8')).entries[0].items, ['窗台上的薄荷']);
    await tab.close();
    pass('站点配额与持久存储状态可见，仅点击才申请，拒绝、异常或缺失时仍可导出 JSON');
  }

  {
    const layout = await browser.newPage();
    watch(layout, '三端落笔布局');
    await layout.goto(BASE);
    const input = layout.locator('#items-input');
    await input.fill('沿河散步，捡了几片银杏叶');
    for (const [width, height, rail, split] of [
      [390, 844, 0, false], [660, 900, 0, false], [661, 960, 88, false],
      [768, 1024, 88, false], [900, 1100, 88, false], [901, 1150, 88, false],
      [959, 720, 88, false], [960, 720, 88, true], [1024, 768, 88, true],
      [1024, 1366, 88, false], [1080, 800, 88, true], [1081, 780, 88, true],
      [1179, 820, 88, true], [1180, 820, 238, true], [1440, 960, 238, true],
      [2560, 1440, 238, true]
    ]) {
      await layout.setViewportSize({ width, height });
      const state = await layout.evaluate(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect();
        const paper = box(document.querySelector('.draft-paper').offsetWidth ? '.draft-paper' : '.draft-preview-heading');
        const card = box('.composer-card');
        const buttons = [...document.querySelectorAll('nav[aria-label="主导航"] button')]
          .filter(button => button.offsetWidth);
        return {
          rail: box('.sidebar').width,
          bottom: box('.mobile-nav').height > 0,
          labels: buttons.map(button => button.innerText.split('\n')[0].trim()),
          touch: buttons.every(button => button.offsetHeight >= 44 && button.offsetWidth >= 44),
          split: paper.left >= card.right && Math.abs(card.top - paper.top) < 2,
          stacked: paper.top >= card.bottom,
          fits: card.left >= box('.sidebar').width && paper.right <= innerWidth &&
            box('.capture-view').width <= 1500 && document.documentElement.scrollWidth <= innerWidth
        };
      });
      assert.deepEqual(state, {
        rail, bottom: !rail, labels: ['落笔', '今日', '重读', '设置'], touch: true,
        split, stacked: !split, fits: true
      }, `落笔布局 ${width}×${height}: ${JSON.stringify(state)}`);
      assert.equal(await input.evaluate(el => document.activeElement === el), true);
    }
    await layout.setViewportSize({ width: 768, height: 1024 });
    const nav = layout.getByRole('navigation', { name: '主导航' });
    await nav.getByRole('button', { name: /今日/ }).press('Enter');
    await layout.getByRole('heading', { name: '一天，就是一页。' }).waitFor();
    await nav.getByRole('button', { name: /落笔/ }).click();
    assert.equal(await input.inputValue(), '沿河散步，捡了几片银杏叶');
    await layout.close();
    pass('三端导航和落笔在断点与旋转后不遮挡，输入焦点、键盘导航和草稿保留');
  }

  {
    const phone = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
    watch(phone, '手机落笔首屏');
    await phone.clock.setFixedTime(new Date('2026-10-17T17:42:12+08:00'));
    await phone.goto(BASE);
    const items = phone.locator('#items-input');
    await items.fill('散步到河边');
    await phone.locator('#note-input').fill('落日映在水面');
    for (const [width, height] of [[320, 568], [360, 740], [375, 812], [390, 844], [430, 932], [640, 360], [844, 390]]) {
      await phone.setViewportSize({ width, height });
      await phone.evaluate(() => window.scrollTo(0, 0));
      const bounds = await phone.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const save = rect('.composer-card button[type=submit]');
        const backfill = rect('.backfill-toggle');
        return {
          fits: document.documentElement.scrollWidth <= innerWidth && backfill.right <= rect('.composer-card').right,
          input: rect('#items-input').top,
          saveVisible: save.bottom <= rect('.mobile-nav').top,
          target: backfill.height
        };
      });
      assert.ok(bounds.fits && bounds.target >= 44 && bounds.input < 370, JSON.stringify({ width, bounds }));
      if (height >= 812) assert.ok(bounds.saveVisible, '保存按钮应完整显示在底部导航上方');
    }
    await phone.setViewportSize({ width: 320, height: 568 });
    await phone.locator('.backfill-toggle').tap();
    assert.ok((await phone.locator('#backfill-date').boundingBox()).width >= 180);
    await phone.locator('#backfill-time').fill('15:30');
    await phone.reload();
    assert.equal(await items.inputValue(), '散步到河边');
    assert.equal(await phone.locator('#note-input').inputValue(), '落日映在水面');
    assert.equal(await phone.locator('#backfill-time').inputValue(), '15:30');
    await items.press('Control+Enter');
    await toast(phone, '已补记到');
    await phone.close();
    pass('手机落笔首屏时钟与补记按钮不越界，旋转、刷新与快捷键补记保留内容');
  }

  {
    const view = await browser.newPage({ viewport: { width: 390, height: 844 } });
    watch(view, '按需预览');
    await view.goto(BASE);
    const text = view.locator('#items-input');
    const toggle = view.locator('.preview-toggle');
    const paper = view.locator('.draft-paper');
    await text.fill('河畔散步');
    await view.locator('.backfill-toggle').click();
    // The fine-pointer date picker takes focus on the frame after opening.
    await view.locator('#backfill-date:focus').waitFor();
    await view.locator('#backfill-time').fill('08:15');
    assert.equal(await paper.isVisible(), false);
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await toggle.press('Enter');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await toggle.evaluate(el => el === document.activeElement), true);
    await paper.waitFor();
    assert.match(await paper.innerText(), /08:15/);
    assert.match(await paper.innerText(), /河畔散步/);
    await toggle.press('Space');
    await text.focus();
    for (const [width, height, split] of [[1024,768,true], [768,1024,false], [1440,960,true]]) {
      await view.setViewportSize({ width, height });
      assert.equal(await toggle.isVisible(), !split);
      assert.equal(await paper.isVisible(), split);
      assert.equal(await text.evaluate(el => el === document.activeElement), true);
    }
    assert.ok((await paper.boundingBox()).height < 400);
    const long = '河畔散步'.repeat(300) + '日落归家';
    await text.fill(long);
    await paper.getByText(/日落归家/).waitFor();
    assert.ok(await paper.evaluate(el => el.offsetHeight > 400 && el.scrollWidth <= el.clientWidth));
    await view.setViewportSize({ width: 390, height: 844 });
    await toggle.click();
    await paper.getByText(/日落归家/).waitFor();
    assert.equal(await text.inputValue(), long);
    assert.equal(await view.locator('#backfill-time').inputValue(), '08:15');
    await view.close();
    pass('单栏键盘展开补记预览，旋转后双栏实时显示，短稿不拉伸、长稿完整保留');
  }

  {
    const day = await browser.newPage({ viewport: { width: 320, height: 568 }, hasTouch: true, timezoneId: 'Asia/Shanghai' });
    watch(day, '日期跳转');
    await day.clock.setFixedTime(new Date('2026-12-24T03:30:00+08:00'));
    await day.goto(BASE + '#/today');
    const pick = day.getByRole('button', { name: /选择归属日/ });
    const date = day.getByLabel('选择归属日', { exact: true }).and(day.locator('input'));
    const go = day.getByRole('button', { name: '前往', exact: true });
    const check = key => day.locator('.day-panel[aria-label="' + key + ' 的记录"]').waitFor();
    await check('2026-12-23');
    assert.ok((await pick.boundingBox()).height >= 44);
    await pick.tap();
    assert.equal(await date.getAttribute('max'), '2026-12-23');
    await date.fill('2026-12-24');
    await go.click();
    assert.equal(await date.isVisible(), true);
    await date.fill('2024-02-29');
    await go.press('Enter');
    await check('2024-02-29');
    await pick.press('Enter');
    assert.equal(await date.inputValue(), '2024-02-29');
    await date.press('Escape');
    assert.ok(await pick.evaluate(el => el === document.activeElement));
    await day.getByLabel('后一天', { exact: true }).tap();
    await check('2024-03-01');
    await day.getByLabel('回到今天', { exact: true }).tap();
    await check('2026-12-23');
    await day.close();
    pass('凌晨按归属日限制日期，触控和键盘可跳至闰日、取消并返回今天');
  }

  {
    const page = await browser.newPage({ hasTouch: true, viewport: { width: 360, height: 800 } });
    watch(page, '今日长地点轨迹');
    await page.goto(BASE);
    for (let i = 0; i < 12; i++) {
      await page.fill('#items-input', '沿河散步' + i);
      await page.fill('#location-input', '河滨公园第' + i + '号观景平台');
      await page.press('#items-input', 'Control+Enter');
      await page.waitForFunction(() => document.querySelector('#items-input').value === '');
    }
    await page.locator('.mobile-nav-item').filter({ hasText: '今日' }).tap();
    const toggle = page.locator('.agenda-route-toggle');
    const stops = page.locator('.agenda-route-stop:visible');
    const first = page.locator('.agenda-row').first();
    await toggle.waitFor();
    assert.ok(await first.evaluate(el => el.getBoundingClientRect().bottom + scrollY < 720));
    assert.equal(await stops.count(), 0);
    await toggle.tap();
    assert.equal(await stops.count(), 12);
    assert.match(await stops.last().innerText(), /第11号/);
    await toggle.press('Enter');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    for (const [width, height] of [[768, 1024], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      assert.equal(await toggle.isVisible(), false);
      assert.equal(await stops.count(), 12);
    }
    await page.setViewportSize({ width: 360, height: 800 });
    assert.equal(await stops.count(), 0);
    await page.close();
    pass('手机长地点轨迹可触摸展开、键盘收起，平板和桌面始终显示全部站点');
  }

  {
    const review = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    watch(review, '重读返回');
    await review.goto(BASE);
    for (let i = 0; i < 12; i++) {
      await review.fill('#items-input', '晴天读书' + i);
      await review.fill('#location-input', '书屋');
      await review.press('#items-input', 'Control+Enter');
      await review.waitForFunction(() => document.querySelector('#items-input').value === '');
    }
    const nav = review.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: /重读/ });
    await nav.click();
    const location = review.locator('.location-filter select:visible');
    await location.selectOption('书屋');
    const search = review.getByPlaceholder('搜一个词，回到那一天…');
    await search.fill('晴天');
    const card = review.locator('.search-result-card').nth(9);
    for (const [width, height] of [[1440, 900], [768, 1024], [390, 844]]) {
      await review.setViewportSize({ width, height });
      await card.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const before = await card.boundingBox();
      await card.click();
      await review.waitForSelector('.day-panel');
      await review.goBack();
      await review.waitForSelector('.search-result-card:focus');
      assert.equal(await search.inputValue(), '晴天');
      assert.equal(await review.locator('.review-active-filter').count(), 1);
      assert.match(review.url(), /#\/review$/);
      assert.ok(Math.abs((await card.boundingBox()).y - before.y) < 2);
    }
    await search.fill('');
    await review.click('.month-card:not(.is-empty):visible');
    await review.click('.day-card');
    await review.waitForSelector('.day-panel');
    await review.setViewportSize({ width: 1440, height: 900 });
    await nav.click();
    await review.waitForSelector('.day-card:focus');
    assert.equal(await location.inputValue(), '书屋');
    await location.selectOption('all');
    assert.equal(await location.inputValue(), 'all');
    await review.close();
    pass('重读三端返回保留筛选与结果位置，跨布局返回展开日卡，搜索词不进入网址');
  }

  {
    const p = await browser.newPage({ hasTouch: true, isMobile: true, timezoneId: 'Asia/Shanghai', viewport: { width: 390, height: 844 } });
    watch(p, '今日展开记忆');
    const nav = label => p.locator('.mobile-nav button').filter({ hasText: label }).click();
    const add = async (hour, text) => {
      await p.clock.setFixedTime(new Date('2026-12-24T' + hour + ':00:00+08:00'));
      await p.fill('#items-input', text);
      await p.press('#items-input', 'Control+Enter');
      await p.waitForFunction(() => document.querySelector('#items-input').value === '');
    };
    await p.clock.setFixedTime(new Date('2026-12-24T09:00:00+08:00'));
    await p.goto(BASE);
    await add('09', '晨读');
    await add('16', '看日落');
    await nav('今日');
    const morning = p.locator('.period-toggle').first();
    const row = p.locator('.agenda-row').filter({ hasText: '看日落' });
    const state = el => el.getAttribute('aria-expanded');
    await row.click();
    await morning.click();
    const check = async () => {
      assert.equal(await state(row), 'true');
      assert.equal(await state(morning), 'false');
    };
    await nav('落笔');
    await nav('今日');
    await check();
    await p.reload();
    await check();
    await p.getByLabel('前一天', { exact: true }).click();
    await p.locator('.empty-day').waitFor();
    await p.getByLabel('后一天', { exact: true }).click();
    await check();
    await p.getByRole('button', { name: '修改', exact: true }).click();
    await p.getByLabel('取消修改').click();
    await check();
    await nav('重读');
    await p.getByPlaceholder('搜一个词，回到那一天…').fill('晨读');
    await p.click('.search-result-card');
    await p.locator('.is-open .agenda-row').filter({ hasText: '晨读' }).waitFor();
    assert.equal(await state(row), 'false');
    await p.reload();
    await check();
    await row.click();
    await p.reload();
    assert.equal(await state(row), 'false');
    await row.click();
    const cache = () => p.evaluate(() => localStorage.getItem('lifelog.agenda.v1'));
    const id = await p.locator('.is-open .timeline-card').getAttribute('id');
    assert.ok((await cache()).includes(id.slice(6)));
    assert.doesNotMatch(await cache(), /晨读|看日落/);
    await p.getByRole('button', { name: '删除', exact: true }).click();
    await p.locator('.agenda-delete-confirm .danger-button').click();
    await row.waitFor({ state: 'detached' });
    await p.waitForFunction(id => !localStorage.getItem('lifelog.agenda.v1')?.includes(id), id.slice(6));
    await p.evaluate(() => localStorage.setItem('lifelog.agenda.v1', '{bad'));
    await p.reload();
    assert.equal(await state(morning), 'true');
    await p.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'lifelog.agenda.v1') throw new DOMException('full', 'QuotaExceededError');
        return set.call(this, key, value);
      };
    });
    await p.click('.agenda-row');
    assert.equal(await state(p.locator('.agenda-row')), 'true');
    await p.close();
    pass('今日按日期记忆展开项和折叠时段，定位与编辑不覆盖偏好，删除清理和异常存储安全降级');
  }

  {
    const tab = await browser.newPage({ viewport: { width: 360, height: 800 } });
    watch(tab, '移除同步设备');
    await tab.route('https://**/*', route => route.abort());
    await tab.addInitScript(() => {
      localStorage.setItem('lifelog.deviceId.v1', 'mine');
      localStorage.setItem('lifelog.settings.v1', JSON.stringify({ googleClientId: 'mock', deviceName: '我的设备' }));
      sessionStorage.setItem('lifelog.driveToken.v1', JSON.stringify({
        clientId: 'mock', accessToken: 'mock', expiresAt: Date.now() + 3600000
      }));
      const snapshot = deviceId => ({ app: 'lifelog-now-sync', schema: 1, deviceId, deviceName: '我的设备',
        generatedAt: Date.now(), entries: [], legacyDocuments: [] });
      const files = { mine: snapshot('mine'), peer: { ...snapshot('peer'), deviceGroup: '书房' }, old: snapshot('old') };
      window.peerSnapshot = files.peer;
      window.reads = { mine: 0, peer: 0, old: 0 };
      window.writes = [];
      const original = window.fetch.bind(window);
      window.fetch = async (url, init) => {
        const path = String(url);
        if (!path.startsWith('https://www.googleapis.com/')) return original(url, init);
        if (path.includes('mimeType')) return Response.json({ files: [{ id: 'folder' }] });
        if (path.includes('/upload/')) {
          if (!path.includes('/mine?')) throw new Error('不能修改其他实例');
          files.mine = JSON.parse(init.body);
          window.writes.push(files.mine);
          return Response.json({ id: 'mine' });
        }
        if (path.includes('alt=media')) {
          const id = path.split('?')[0].split('/').at(-1);
          window.reads[id]++;
          return Response.json(files[id]);
        }
        const fields = new URL(path).searchParams.get('fields');
        const listed = Object.keys(files).map(id => ({ id, name: 'lifelog-device-' + id + '.json' }));
        if (fields.includes('sha256Checksum') && fields.includes('version')) {
          const bytes = new TextEncoder().encode(JSON.stringify(files.peer));
          const digest = await crypto.subtle.digest('SHA-256', bytes);
          listed[1].sha256Checksum = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
          listed[1].version = '1';
        }
        return Response.json({ files: listed });
      };
    });
    await tab.goto(BASE + '#/settings');
    const chips = tab.locator('.sync-device-chip');
    const sync = tab.locator('.settings-view button').filter({ hasText: '立即同步' });
    const peer = tab.locator('.sync-device-chip[title="peer"]');
    await chips.nth(2).waitFor();
    assert.equal(await tab.locator('.sync-device-chip.is-current button').count(), 0);
    assert.equal(await tab.locator('#device-group').count(), 0);
    await peer.getByRole('button', { name: /移除/ }).click();
    assert.deepEqual(await chips.evaluateAll(nodes => nodes.map(el => el.title)), ['mine', 'old']);
    assert.ok(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await tab.reload();
    await tab.waitForFunction(() => window.writes.length === 1);
    await sync.waitFor();
    assert.equal(await chips.count(), 2);
    assert.equal(await peer.count(), 0);
    const original = await tab.evaluate(() => {
      const first = { rev: 1, updatedBy: 'peer', updatedAt: 1000, observedAt: 1000, offsetMinutes: 0,
        dayKey: '1970-01-01', mode: 'cutoff', items: ['原稿'], note: '', deletedAt: null };
      window.peerSnapshot.entries.push({ ...first, id: 'peer-row', createdAt: 1000,
        updatedAt: 2000, rev: 2, items: ['修改后'], history: [first] });
      return JSON.stringify(window.peerSnapshot);
    });
    await sync.click();
    await tab.waitForFunction(() => window.writes.length === 2);
    await sync.waitFor();
    await sync.click();
    await tab.waitForFunction(() => window.writes.length === 3);
    await sync.waitFor();
    assert.deepEqual(await tab.evaluate(() => window.reads), { mine: 3, peer: 2, old: 3 });
    const uploaded = await tab.evaluate(() => window.writes.at(-1));
    assert.equal(uploaded.deviceId, 'mine');
    assert.ok(!('deviceGroup' in uploaded));
    assert.deepEqual(uploaded.entries[0].items, ['修改后']);
    assert.deepEqual(uploaded.entries[0].history[0].items, ['原稿']);
    assert.equal(await tab.evaluate(() => JSON.stringify(window.peerSnapshot)), original);
    assert.equal(await peer.count(), 0);
    await tab.getByRole('button', { name: '恢复已移除的设备' }).click();
    await peer.waitFor();
    assert.equal(await chips.count(), 3);
    await tab.evaluate(() => localStorage.setItem('lifelog.hiddenSyncDevices.v1', '{bad'));
    await tab.reload();
    await chips.nth(2).waitFor();
    assert.equal(await tab.locator('.sync-device-chip.is-current').getAttribute('title'), 'mine');
    await tab.close();
    pass('已移除设备刷新和同步后仍隐藏，同名设备与本机可见，旧快照和历史仍合并，可恢复显示');
  }

  {
    const tab = await browser.newPage();
    watch(tab, '重读高亮');
    await tab.goto(BASE);
    await tab.fill('#items-input', '中文中文 aAaAa [a+b]? <em>文本</em> İCoffee 北京');
    await tab.press('#items-input', 'Control+Enter');
    await tab.waitForFunction(() => document.querySelector('#items-input').value === '');
    await tab.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: /重读/ }).click();
    const search = tab.getByPlaceholder('搜一个词，回到那一天…');
    const text = tab.locator('.search-result-text');
    for (const [width, height] of [[1440, 900], [768, 1024], [390, 844]]) {
      await tab.setViewportSize({ width, height });
      for (const [term, expected] of [
        ['中文', ['中文', '中文']], ['aaa', ['aAaAa']], ['[a+b]?', ['[a+b]?']],
        ['<em>', ['<em>']], ['coffee', ['Coffee']], ['北京', ['北京']]
      ]) {
        await search.fill(term);
        await text.waitFor();
        assert.deepEqual(await text.locator('mark').allTextContents(), expected);
        assert.equal(await text.locator('em, a, script').count(), 0);
        assert.match(tab.url(), /#\/review$/);
        assert.ok(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }
    }
    await tab.close();
    pass('重读三端按原文高亮中文、大小写、重叠和特殊字符，HTML 保持纯文本');
  }

  {
    const tab = await browser.newPage({ hasTouch: true, timezoneId: 'Asia/Shanghai' });
    watch(tab, '热力图日期');
    await tab.clock.setFixedTime(new Date('2026-06-15T12:00:00+08:00'));
    await tab.goto(BASE);
    await tab.fill('#items-input', '夏日散步');
    await tab.press('#items-input', 'Control+Enter');
    await tab.waitForFunction(() => document.querySelector('#items-input').value === '');
    const nav = tab.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: /重读/ });
    const cell = tab.locator('.heatmap-cell:enabled');
    const inside = el => {
      const box = el.getBoundingClientRect();
      const viewport = el.closest('.heatmap-scroll').getBoundingClientRect();
      return box.left >= viewport.left && box.right <= viewport.right;
    };
    await tab.setViewportSize({ width: 390, height: 844 });
    await nav.click();
    await cell.waitFor();
    const track = tab.locator('.heatmap-scroll');
    const check = async () => {
      await tab.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await tab.waitForFunction(inside, await cell.elementHandle(), { timeout: 3000 });
      assert.ok(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    };
    await check();
    await cell.tap();
    await tab.locator('.day-panel[aria-label="2026-06-15 的记录"]').waitFor();
    await nav.click();
    await cell.waitFor();
    for (const [width, height] of [[844, 390], [768, 1024], [1024, 768], [1440, 900], [390, 844]]) {
      await tab.setViewportSize({ width, height });
      await check();
    }
    await track.evaluate(el => { el.scrollLeft = 0; });
    await tab.setViewportSize({ width: 360, height: 740 });
    await tab.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await track.evaluate(el => el.scrollLeft), 0);
    await track.focus();
    await tab.keyboard.press('Tab');
    assert.ok(await cell.evaluate(el => el === document.activeElement));
    await tab.keyboard.press('Enter');
    await tab.locator('.day-panel[aria-label="2026-06-15 的记录"]').waitFor();
    await tab.close();
    pass('年度足迹首屏与旋转后可见今天，保留手动横滚，触控和键盘打开正确日期');
  }

  const rollover = await browser.newPage({ timezoneId: 'Asia/Shanghai' });
  watch(rollover, 'rollover');
  await rollover.clock.install({ time: new Date('2026-12-24T05:59:40+08:00') });
  await rollover.addInitScript(() => {
    localStorage.setItem('lifelog.settings.v1', JSON.stringify({ dayBoundaryHour: 6 }));
  });
  await rollover.goto(BASE + '#/today');
  const expectDay = day => rollover.locator('.day-panel[aria-label="' + day + ' 的记录"]').waitFor({ timeout: 5000 });
  await expectDay('2026-12-23');
  await rollover.clock.fastForward(30000);
  await expectDay('2026-12-24');
  await rollover.getByLabel('前一天', { exact: true }).click();
  await expectDay('2026-12-23');
  const resumeDay = async time => {
    await rollover.clock.setSystemTime(new Date(time));
    await rollover.evaluate(() => window.dispatchEvent(new Event('pageshow')));
  };
  await resumeDay('2026-12-25T08:00:00+08:00');
  await expectDay('2026-12-23');
  await rollover.getByLabel('回到今天', { exact: true }).click();
  await expectDay('2026-12-25');
  await rollover.reload();
  await expectDay('2026-12-25');
  await resumeDay('2026-12-27T09:00:00+08:00');
  await expectDay('2026-12-27');
  assert.match(rollover.url(), /#\/today\/2026-12-27$/);
  await rollover.close();
  pass('自定义日界自动换日，历史日期保持选中，回到今天后刷新与休眠恢复继续跟随');

  const importContext = await browser.newContext();
  const previewFolder = async texts => {
    const tab = await importContext.newPage();
    watch(tab, 'legacy-preview');
    await tab.addInitScript(contents => {
      window.showDirectoryPicker = async () => ({
        async *values() {
          for (const [index, text] of contents.entries()) {
            yield { kind: 'file', name: '2025-01-0' + (index + 1) + '.md',
              getFile: async () => new File([text], 'sample.md') };
          }
        }
      });
    }, texts);
    await tab.goto(BASE + '#/settings');
    await tab.locator('.legacy-import-actions button').click();
    await tab.locator('.legacy-import-preview').waitFor();
    return tab;
  };
  const silentReader = await importContext.newPage();
  watch(silentReader, '无广播原稿刷新');
  await silentReader.addInitScript(() => Object.defineProperty(window, 'BroadcastChannel', { value: undefined }));
  await silentReader.goto(BASE + '#/today/2025-01-01');
  await silentReader.locator('.empty-day').waitFor();
  const resumeReader = async () => {
    await silentReader.bringToFront();
    await silentReader.evaluate(() => window.dispatchEvent(new Event('focus')));
  };
  const manuscript = '@[附件](assets/a.pdf)\n\n@[未完成' + unfinished;
  const importer = await previewFolder(['之前预览的原稿', manuscript]);
  const otherImporter = await previewFolder(['另一个页面刚导入的原稿']);
  await otherImporter.getByText('确认导入 1 份').click();
  await toast(otherImporter, '历史原稿已保留');
  await importer.locator('#settings-legacy .connection-pill').filter({ hasText: '已保留 1 份' }).waitFor();
  await resumeReader();
  await silentReader.locator('.legacy-document').filter({ hasText: '另一个页面刚导入的原稿' }).waitFor();
  const pendingImport = () => importer.evaluate(() => localStorage.getItem('lifelog.pendingSaves.v1'));
  const initialCount = await pendingImport();
  await importer.getByText('确认导入 2 份').click();
  await toast(importer, '请重新预览');
  assert.equal(await importer.locator('.legacy-import-preview').count(), 0);
  const readManuscripts = async () => {
    await importer.reload();
    const [download] = await Promise.all([
      importer.waitForEvent('download'),
      importer.getByRole('button', { name: '导出 JSON' }).click()
    ]);
    return JSON.parse(fs.readFileSync(await download.path(), 'utf8')).legacyDocuments;
  };
  const remaining = await readManuscripts();
  assert.deepEqual(remaining.map(doc => doc.content), ['另一个页面刚导入的原稿']);
  assert.equal(await pendingImport(), initialCount);
  await importer.locator('.legacy-import-actions button').click();
  await importer.getByText('确认导入 2 份').click();
  await toast(importer, '新增 1 份，更新 1 份');
  const imported = await readManuscripts();
  assert.equal(imported.length, 2);
  assert.equal(imported[0].history[0].content, '另一个页面刚导入的原稿');
  assert.equal(imported[1].content, manuscript);
  await importer.goto(BASE + '#/today/2025-01-02');
  await importer.locator('.legacy-paragraph').filter({ hasText: '@[未完成' + unfinished }).waitFor();
  await resumeReader();
  await silentReader.locator('.legacy-document').filter({ hasText: '之前预览的原稿' }).waitFor();
  await otherImporter.goto(BASE + '#/today/2025-01-01');
  await otherImporter.locator('.legacy-delete-button').click();
  await otherImporter.getByRole('button', { name: '确认删除' }).click();
  await otherImporter.locator('.empty-day').waitFor();
  await resumeReader();
  await silentReader.locator('.empty-day').waitFor();
  pass('缺少广播时恢复焦点能读到另一页新增、更新和删除的历史原稿');
  await importContext.close();
  pass('另一页导入后拒绝已过期的整批原稿预览，重新核对后更新并保留历史');

  {
    const ctx = await browser.newContext();
    const writer = await ctx.newPage();
    const blocker = await ctx.newPage();
    watch(writer, '编辑排队');
    watch(blocker, '另一页持锁');
    await blocker.goto(BASE);
    await blocker.locator('#items-input').waitFor();
    await writer.goto(BASE);
    await writer.fill('#items-input', '原文');
    await writer.press('#items-input', 'Control+Enter');
    await writer.waitForFunction(() => document.querySelector('#items-input').value === '');
    await writer.goto(BASE + '#/today');
    await writer.locator('.agenda-row').click();
    await writer.getByRole('button', { name: '修改', exact: true }).click();
    const form = writer.locator('.edit-form');
    const items = form.locator('textarea').first();
    await items.fill('本次修改');
    await blocker.evaluate(() => new Promise(ready => {
      void navigator.locks.request('lifelog-write', () => new Promise(release => {
        window.releaseEditLock = release;
        ready(true);
      }));
    }));
    await form.locator('.primary-button').click();
    await writer.waitForFunction(async () =>
      (await navigator.locks.query()).pending.some(lock => lock.name === 'lifelog-write'));
    assert.equal(await form.locator('textarea:read-write, input:read-write, button:enabled').count(), 0);
    await blocker.evaluate(() => window.releaseEditLock());
    await writer.locator('.edit-form').waitFor({ state: 'detached' });
    await writer.reload();
    await writer.locator('.agenda-row').filter({ hasText: '本次修改' }).waitFor();
    assert.equal(await writer.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('lifelog.entryEdit.v1.')).length), 0);
    await ctx.close();
    pass('跨页写锁排队时修改表单只读，不能误取消，保存后重开内容正确且无残余草稿');
  }

  {
    const ctx = await browser.newContext();
    const writer = await ctx.newPage();
    const blocker = await ctx.newPage();
    watch(writer, '落笔排队失败');
    watch(blocker, '另一页持锁');
    await blocker.goto(BASE);
    await blocker.locator('#items-input').waitFor();
    await writer.goto(BASE);
    await writer.fill('#items-input', '原文');
    await blocker.evaluate(() => new Promise(ready => {
      void navigator.locks.request('lifelog-write', () => new Promise(release => {
        window.releaseEditLock = release;
        ready(true);
      }));
    }));
    await writer.evaluate(() => {
      const add = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (...args) {
        if (this.name === 'entries') {
          IDBObjectStore.prototype.add = add;
          throw new DOMException('模拟写入失败', 'QuotaExceededError');
        }
        return add.apply(this, args);
      };
    });
    await writer.press('#items-input', 'Control+Enter');
    await writer.waitForFunction(async () =>
      (await navigator.locks.query()).pending.some(lock => lock.name === 'lifelog-write'));
    await writer.fill('#items-input', '排队时写的下一笔');
    await blocker.evaluate(() => window.releaseEditLock());
    await writer.locator('#composer-form-error').waitFor();
    const drafts = () => writer.evaluate(() => Object.keys(localStorage)
      .filter(key => key.startsWith('lifelog.composerDraft.v1'))
      .map(key => JSON.parse(localStorage.getItem(key)).itemsText).sort());
    assert.deepEqual(await drafts(), ['原文', '排队时写的下一笔']);
    await writer.getByRole('button', { name: '继续其他草稿' }).click();
    await writer.waitForFunction(() => document.querySelector('#items-input')?.value === '原文');
    await writer.press('#items-input', 'Control+Enter');
    await writer.waitForFunction(() => document.querySelector('#items-input')?.value === '');
    assert.deepEqual(await drafts(), ['排队时写的下一笔']);
    await writer.reload();
    await writer.waitForFunction(() => document.querySelector('#items-input')?.value === '排队时写的下一笔');
    await ctx.close();
    pass('落笔排队写入失败后可恢复原稿，重试成功保留期间续写的下一笔');
  }

  const editContext = await browser.newContext();
  const editor = await editContext.newPage();
  const peerEditor = await editContext.newPage();
  watch(editor, 'editor');
  watch(peerEditor, 'peer-editor');
  await editor.goto(BASE);
  await editor.locator('.mode-tab-now').click();
  await editor.locator('#background-input').fill('并行删除背景');
  await editor.locator('#items-input').fill('并行编辑原文');
  await editor.locator('.composer-card button[type="submit"]').click();
  await editor.waitForFunction(() => document.querySelector('#items-input')?.value === '');
  const openEditor = async (tab, text) => {
    const row = tab.locator('.agenda-row');
    if (await row.getAttribute('aria-expanded') === 'false') await row.click();
    await row.hover();
    await tab.getByRole('button', { name: '修改', exact: true }).click();
    await tab.locator('.edit-form textarea').first().fill(text);
  };
  for (const tab of [editor, peerEditor]) await tab.goto(BASE + '#/today');
  await editor.locator('.agenda-row').click();
  await editor.getByRole('button', { name: '删除', exact: true }).click();
  await openEditor(peerEditor, '删除确认期间的新版本');
  await peerEditor.locator('.edit-form .primary-button').click();
  await editor.locator('.agenda-row').filter({ hasText: '删除确认期间的新版本' }).waitFor();
  const deleteState = () => editor.evaluate(() => ({
    pending: localStorage.getItem('lifelog.pendingSaves.v1'),
    background: Object.keys(localStorage).filter(key => key.startsWith('lifelog.activeBackground.v1'))
      .map(key => localStorage.getItem(key))
  }));
  const beforeDelete = await deleteState();
  assert.equal(beforeDelete.background.length, 1);
  await editor.locator('.danger-button').click();
  await editor.locator('.agenda-delete-confirm').waitFor({ state: 'detached' });
  assert.deepEqual(await deleteState(), beforeDelete);
  await toast(editor, '记录已更新');
  await editor.reload();
  await editor.locator('.agenda-row').filter({ hasText: '删除确认期间的新版本' }).waitFor();
  await peerEditor.reload();
  pass('旧删除确认不删除其他页面的新修订，不增加待同步计数或清空背景');
  await openEditor(editor, '刷新后继续修改');
  await editor.locator('.edit-form textarea').last().fill('感想草稿');
  await editor.locator('.edit-form input').first().fill('背景草稿');
  await editor.locator('.edit-form input').last().fill('地点草稿');
  await editor.reload();
  const recover = editor.getByRole('button', { name: /继续未保存的修改/ });
  await recover.click();
  assert.equal(await editor.locator('.edit-items-input').inputValue(), '刷新后继续修改');
  assert.equal(await editor.locator('.edit-form textarea').last().inputValue(), '感想草稿');
  assert.equal(await editor.locator('.edit-form input').first().inputValue(), '背景草稿');
  assert.equal(await editor.locator('.edit-form input').last().inputValue(), '地点草稿');
  await editor.locator('.edit-form .primary-button').click();
  await editor.locator('.agenda-row').filter({ hasText: '刷新后继续修改' }).waitFor();
  await editor.reload();
  await editor.locator('.agenda-row').waitFor();
  assert.equal(await recover.count(), 0);
  await peerEditor.reload();
  pass('手动编辑刷新后恢复四个字段，保存后清除草稿');
  await openEditor(editor, '尚未提交的草稿');
  await openEditor(peerEditor, '另一页先保存');
  await peerEditor.locator('.edit-form .primary-button').click();
  await peerEditor.locator('.agenda-row').filter({ hasText: '另一页先保存' }).waitFor();
  const editorDraft = editor.locator('.edit-form textarea').first();
  await editor.locator('.edit-form .primary-button').click();
  await editor.locator('.edit-form .form-error, .agenda-row').first().waitFor();
  assert.equal(await editorDraft.count(), 1, '不能用旧表单覆盖新修订');
  assert.equal(await editorDraft.inputValue(), '尚未提交的草稿');
  assert.match(await editor.locator('.edit-form .form-error').innerText(), /已更新/);
  await peerEditor.reload();
  const reopened = peerEditor.locator('.agenda-row').filter({ hasText: '另一页先保存' });
  assert.equal(await reopened.getAttribute('aria-expanded'), 'true');
  await reopened.hover();
  await peerEditor.getByRole('button', { name: '删除', exact: true }).click();
  await peerEditor.locator('.danger-button').click();
  await editor.locator('.edit-form').filter({ hasText: '已删除' }).waitFor();
  assert.equal(await editorDraft.inputValue(), '尚未提交的草稿');
  assert.equal(await editor.locator('.edit-form .primary-button').isDisabled(), true);
  await editor.getByRole('button', { name: '取消修改' }).click();
  await editor.locator('.empty-day').waitFor();
  assert.equal(await recover.count(), 0);
  await editContext.close();
  pass('另一页修改或删除后保留编辑草稿，不覆盖新版本或复活已删除记录');

  const lockContext = await browser.newContext();
  await lockContext.route('https://**/*', route => route.abort());
  let remoteBody = JSON.stringify({ app: 'lifelog-now-sync', schema: 1, deviceId: 'lock-test',
    generatedAt: 1, entries: [], legacyDocuments: [] });
  const uploads = [];
  await lockContext.exposeFunction('readSnapshot', () => remoteBody);
  await lockContext.exposeFunction('writeSnapshot', body => {
    uploads.push(body);
    remoteBody = body;
  });
  await lockContext.addInitScript(() => {
    Object.defineProperty(navigator, 'locks', { value: undefined });
    localStorage.setItem('lifelog.deviceId.v1', 'lock-test');
    if (!localStorage.getItem('lifelog.settings.v1')) {
      localStorage.setItem('lifelog.settings.v1', JSON.stringify({ googleClientId: 'mock', syncEveryRecords: 100 }));
    }
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const path = String(url);
      if (!path.startsWith('https://www.googleapis.com/')) return originalFetch(url, init);
      if (path.includes('mimeType')) return Response.json({ files: [{ id: 'folder' }] });
      if (path.includes('alt=media')) return new Response(await window.readSnapshot());
      if (path.includes('/upload/')) {
        if (window.pauseUpload) await new Promise(resolve => { window.resumeUpload = resolve; });
        if (window.failUpload) throw new TypeError('offline');
        await window.writeSnapshot(init.body);
        return Response.json({ id: 'own' });
      }
      return Response.json({ files: [{ id: 'own', name: 'lifelog-device-lock-test.json' }] });
    };
  });
  const firstSync = await lockContext.newPage();
  const secondSync = await lockContext.newPage();
  watch(firstSync, 'first-sync');
  watch(secondSync, 'second-sync');
  const addBeforeSync = async (tab, text) => {
    await tab.goto(BASE);
    await tab.locator('#items-input').fill(text);
    await tab.locator('.composer-card button[type="submit"]').click();
    await tab.waitForFunction(() => document.querySelector('#items-input')?.value === '');
    // Connect only after saving. Otherwise a slow page can auto-pull an empty snapshot.
    await tab.evaluate(() => sessionStorage.setItem('lifelog.driveToken.v1', JSON.stringify({
      clientId: 'mock', accessToken: 'mock', expiresAt: Date.now() + 3600000
    })));
    await tab.goto(BASE + '#/settings');
    await tab.reload();
  };
  const startSync = tab => tab.locator('.settings-view button').filter({ hasText: '立即同步' }).click();
  await addBeforeSync(firstSync, '第一条');
  await firstSync.evaluate(() => { window.pauseUpload = true; });
  await startSync(firstSync);
  await firstSync.waitForFunction(() => Boolean(window.resumeUpload));
  await addBeforeSync(secondSync, '第二条');
  await startSync(secondSync);
  await toast(secondSync, '其他页面正在同步');
  assert.equal(uploads.length, 0);
  const pending = () => secondSync.evaluate(() => localStorage.getItem('lifelog.pendingSaves.v1'));
  assert.equal(await pending(), '2');
  await firstSync.evaluate(() => window.resumeUpload());
  await toast(firstSync, '同步完成');
  assert.equal(await pending(), '1');
  assert.equal(JSON.parse(remoteBody).entries.length, 1);
  await secondSync.evaluate(() => { window.failUpload = true; });
  await startSync(secondSync);
  await toast(secondSync, '上传本机快照失败');
  assert.equal(await pending(), '1');
  await secondSync.evaluate(() => { window.failUpload = false; });
  await startSync(secondSync);
  await toast(secondSync, '同步完成');
  assert.deepEqual(uploads.map(body => JSON.parse(body).entries.length), [1, 2]);
  assert.equal(await pending(), null);
  pass('无 Web Locks 时两页同步互斥，上传中新增记录保留，网络失败后可重试');
  await lockContext.close();

  {
    const ctx = await browser.newContext();
    await ctx.route('https://**/*', route => route.abort());
    const tab = await ctx.newPage();
    watch(tab, 'Drive 会话到期');
    await tab.addInitScript(() => {
      localStorage.setItem('lifelog.settings.v1', JSON.stringify({ googleClientId: 'mock' }));
      const now = Date.now;
      window.shift = 0;
      Date.now = () => now() + window.shift;
      window.prompts = 0;
      window.calls = 0;
      window.google = { accounts: { oauth2: { initTokenClient: ({ callback }) => ({
        requestAccessToken() {
          window.prompts++;
          callback({ access_token: 'fake', expires_in: 3600 });
        }
      }) } } };
      const original = window.fetch.bind(window);
      window.fetch = async (url, init) => {
        if (!String(url).startsWith('https://www.googleapis.com/')) return original(url, init);
        window.calls++;
        if (window.fail) return Response.json({}, { status: 503 });
        if (String(url).includes('mimeType')) return Response.json({ files: [{ id: 'folder' }] });
        return Response.json({ files: [], id: 'snapshot' });
      };
    });
    await tab.goto(BASE + '#/settings');
    const button = name => tab.locator('.settings-view button').filter({ hasText: name });
    const connect = button('连接 Drive 并同步');
    const sync = button('立即同步');
    await connect.click();
    await sync.waitFor();
    await tab.reload();
    await sync.waitFor();
    await tab.evaluate(() => { window.fail = true; });
    await sync.click();
    await tab.waitForFunction(() => window.calls > 0);
    await sync.waitFor();
    const before = await tab.evaluate(() => {
      window.fail = false;
      window.shift = 3700000;
      window.dispatchEvent(new Event('focus'));
      return window.calls;
    });
    await connect.waitFor({ timeout: 3000 });
    assert.deepEqual(await tab.evaluate(() => [window.calls, window.prompts]), [before, 0]);
    await connect.click();
    await sync.waitFor();
    assert.equal(await tab.evaluate(() => window.prompts), 1);
    await ctx.close();
    pass('刷新复用 Drive 会话，503 保留连接，休眠过期后不自动弹窗，点击一次重新连接');
  }

  {
    const ctx = await browser.newContext();
    await ctx.route('https://**/*', route => route.abort());
    const tab = await ctx.newPage();
    watch(tab, '快照下载重试');
    await tab.addInitScript(() => {
      localStorage.setItem('lifelog.settings.v1', JSON.stringify({ googleClientId: 'mock' }));
      sessionStorage.setItem('lifelog.driveToken.v1', JSON.stringify({
        clientId: 'mock', accessToken: 'mock', expiresAt: Date.now() + 3600000
      }));
      window.reads = window.uploads = 0;
      const original = window.fetch.bind(window);
      window.fetch = async (url, init) => {
        const path = String(url);
        if (!path.startsWith('https://www.googleapis.com/')) return original(url, init);
        if (path.includes('mimeType')) return Response.json({ files: [{ id: 'folder' }] });
        if (path.includes('/upload/')) {
          window.uploads++;
          return Response.json({ id: 'local' });
        }
        if (!path.includes('alt=media')) return Response.json({
          files: [{ id: 'other', name: 'lifelog-device-other.json' }]
        });
        window.reads++;
        if (window.reads !== 2) return Response.json({}, { status: 503 });
        return Response.json({ app: 'lifelog-now-sync', schema: 1, deviceId: 'other',
          deviceName: '模拟平板', generatedAt: Date.now(), entries: [], legacyDocuments: [] });
      };
    });
    await tab.goto(BASE + '#/settings');
    const sync = tab.locator('.settings-view button').filter({ hasText: '立即同步' });
    await tab.waitForFunction(() => window.uploads === 1);
    await sync.waitFor();
    const counts = () => tab.evaluate(() => [window.reads, window.uploads]);
    const lastSync = () => tab.evaluate(() => JSON.parse(localStorage.getItem('lifelog.settings.v1')).lastSyncAt);
    assert.deepEqual(await counts(), [2, 1]);
    await tab.getByText('模拟平板', { exact: true }).first().waitFor();
    const completed = await lastSync();
    assert.ok(completed);
    await sync.click();
    await tab.locator('.sync-status-line').filter({ hasText: '部分同步' }).waitFor();
    await sync.waitFor();
    assert.deepEqual(await counts(), [5, 2]);
    assert.equal(await lastSync(), completed);
    await ctx.close();
    pass('其他设备快照遇到 503 仅重试下载，恢复后只上传一次，重试耗尽提示部分同步并保留上次完整同步时间');
  }

  {
    const ctx = await browser.newContext();
    await ctx.route('https://**/*', route => route.abort());
    const tab = await ctx.newPage();
    watch(tab, '自动补传');
    await tab.addInitScript(() => {
      localStorage.setItem('lifelog.settings.v1', JSON.stringify({ googleClientId: 'mock' }));
      sessionStorage.setItem('lifelog.driveToken.v1', JSON.stringify({
        clientId: 'mock', accessToken: 'mock', expiresAt: Date.now() + 3600000
      }));
      localStorage.setItem('lifelog.deviceId.v1', 'mine');
      window.attempts = [];
      window.snapshot = { app: 'lifelog-now-sync', schema: 1, deviceId: 'mine',
        generatedAt: Date.now(), entries: [], legacyDocuments: [] };
      const original = window.fetch.bind(window);
      window.fetch = async (url, init) => {
        const path = String(url);
        if (!path.startsWith('https://www.googleapis.com/')) return original(url, init);
        if (path.includes('mimeType')) return Response.json({ files: [{ id: 'folder' }] });
        if (path.includes('/upload/')) {
          window.attempts.push(init.method);
          if (window.attempts.length === 2 || window.failAll) return Response.json({}, { status: 503 });
          window.snapshot = JSON.parse(init.body);
          return Response.json({ id: 'local' });
        }
        if (path.includes('alt=media')) return Response.json(window.snapshot);
        return Response.json({ files: [{ id: 'local', name: 'lifelog-device-mine.json' }] });
      };
    });
    await tab.goto(BASE);
    await tab.waitForFunction(() => JSON.parse(localStorage.getItem('lifelog.settings.v1')).lastSyncAt);
    const save = async text => {
      await tab.locator('#items-input').fill(text);
      await tab.locator('.composer-card button[type=submit]').click();
      await tab.waitForFunction(() => window.attempts.length >= 2 && localStorage.getItem('lifelog.dirty.v1'));
    };
    await save('断网后自动补传');
    await tab.waitForFunction(() => !localStorage.getItem('lifelog.dirty.v1'), null, { timeout: 7000 });
    assert.deepEqual(await tab.evaluate(() => window.attempts), ['PATCH', 'PATCH', 'PATCH']);
    assert.equal(await tab.evaluate(() => window.snapshot.entries.length), 1);
    await tab.evaluate(() => { window.failAll = true; });
    await save('持续故障仍留本机');
    await tab.waitForFunction(() => window.attempts.length === 6, null, { timeout: 9000 });
    await tab.waitForTimeout(1800);
    assert.deepEqual(await tab.evaluate(() => [
      window.attempts.length, localStorage.getItem('lifelog.pendingSaves.v1'),
      Boolean(sessionStorage.getItem('lifelog.driveToken.v1'))
    ]), [6, '1', true]);
    await tab.locator('.side-nav-item').filter({ hasText: '设置' }).click();
    const status = await tab.locator('.sync-status-line').innerText();
    assert.match(status, /本次同步未完成/);
    assert.doesNotMatch(status, /已同步|同步已完成/);
    assert.match(await tab.locator('.sync-cadence-status').innerText(), /1 \/ 1 次保存/);
    assert.match(await tab.locator('.inline-alert.error').innerText(), /503/);
    await ctx.close();
    pass('自动更新已有快照遇到 503 无需再保存即可补传，连续失败两次重试后停止并保留待同步记录');
  }

  const syncContext = await browser.newContext();
  await syncContext.route('https://**/*', route => route.abort());
  const writer = await syncContext.newPage();
  watch(writer, 'sync-writer');
  await writer.goto(BASE);
  await writer.evaluate(() => {
    localStorage.setItem('lifelog.settings.v1', JSON.stringify({
      googleClientId: 'test-client', syncEveryRecords: 10
    }));
  });
  await writer.reload();
  const writeLocal = async text => {
    await writer.locator('#items-input').fill(text);
    await writer.locator('.composer-card button[type="submit"]').click();
    await writer.waitForFunction(() => document.querySelector('#items-input')?.value === '');
  };
  await writeLocal('同步前');
  const syncTab = await syncContext.newPage();
  watch(syncTab, 'sync-reader');
  await syncTab.addInitScript(() => {
    sessionStorage.setItem('lifelog.driveToken.v1', JSON.stringify({
      clientId: 'test-client', accessToken: 'mock', expiresAt: Date.now() + 3600000
    }));
    const fetchLocal = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      if (!String(url).startsWith('https://www.googleapis.com/')) return fetchLocal(url, init);
      if (String(url).includes('mimeType')) return Response.json({ files: [{ id: 'folder' }] });
      if (!String(url).includes('/upload/')) return Response.json({ files: [] });
      if (window.expireNext) return Response.json({ error: { message: 'expired' } }, { status: 401 });
      window.uploadBody = init.body;
      if (!window.releaseUploads) await new Promise(resolve => { window.finishUpload = resolve; });
      return Response.json({ id: 'snapshot' });
    };
  });
  await syncTab.goto(`${BASE}#/settings`);
  const syncNow = syncTab.locator('.settings-view button').filter({ hasText: '立即同步' });
  await syncNow.click();
  await syncTab.waitForFunction(() => Boolean(window.finishUpload));
  assert.match(await syncTab.evaluate(() => window.uploadBody), /同步前/);
  await writeLocal('上传期间');
  await syncTab.evaluate(() => window.finishUpload());
  await syncTab.locator('.sync-cadence-status').filter({ hasText: '1 / 10' }).waitFor();
  await writeLocal('上传之后');
  await syncTab.locator('.sync-cadence-status').filter({ hasText: '2 / 10' }).waitFor();
  pass('上传期间另一个标签页的新记录保留待同步状态，后续保存不会重复累加已上传批次');
  await syncTab.evaluate(() => { window.expireNext = true; });
  await syncNow.click();
  await syncTab.locator('.settings-view button').filter({ hasText: '连接 Drive 并同步' }).waitFor();
  assert.equal(await syncTab.evaluate(() => sessionStorage.getItem('lifelog.driveToken.v1')), null);
  assert.equal(await writer.evaluate(() => localStorage.getItem('lifelog.pendingSaves.v1')), '2');
  // Hold a real UI-triggered request across a target change in another tab.
  const changeTarget = async (selector, value) => {
    await writer.goto(BASE + '#/settings');
    await writer.getByText('展开配置', { exact: true }).click();
    await writer.locator(selector).fill(value);
    await writer.getByText('保存同步配置', { exact: true }).click();
    await toast(writer, 'Google Drive 配置已保存');
    await writer.goto(BASE);
  };
  await syncTab.evaluate(() => { window.expireNext = false; window.finishUpload = null; });
  const connectDrive = syncTab.locator('.settings-view button').filter({ hasText: '连接 Drive 并同步' });
  await syncTab.evaluate(() => {
    window.google = { accounts: { oauth2: { initTokenClient: ({ callback }) => ({
      requestAccessToken() {
        window.grant = () => callback({ access_token: 'new-token', expires_in: 3600 });
      }
    }) } } };
  });
  const connect = async () => {
    await syncTab.evaluate(() => { window.grant = null; });
    await connectDrive.click();
    await syncTab.waitForFunction(() => Boolean(window.grant));
  };
  await connect();
  await syncTab.evaluate(() => window.grant());
  await syncTab.waitForFunction(() => Boolean(window.finishUpload));
  await changeTarget('#drive-folder', 'second-folder');
  await writeLocal('切换后新增');
  await syncTab.evaluate(() => window.finishUpload());
  await connectDrive.waitFor({ timeout: 4000 });
  const checkPending = async () => {
    const state = await syncTab.evaluate(() => ({
      count: localStorage.getItem('lifelog.pendingSaves.v1'),
      dirty: localStorage.getItem('lifelog.dirty.v1'),
      settings: JSON.parse(localStorage.getItem('lifelog.settings.v1')),
      token: sessionStorage.getItem('lifelog.driveToken.v1')
    }));
    assert.equal(state.count, '3');
    assert.equal(state.dirty, '1');
    assert.equal(state.token, null);
    assert.equal(state.settings.lastSyncAt, null);
    assert.equal(state.settings.lastSyncDevices, null);
    assert.equal(state.settings.driveFolderName, 'second-folder');
  };
  await checkPending();
  pass('跨页更换目录后旧上传不能结算新目标');
  await connect();
  await changeTarget('#client-id', 'second-client');
  await syncTab.evaluate(() => { window.finishUpload = null; window.grant(); });
  await connectDrive.waitFor({ timeout: 4000 });
  await checkPending();
  assert.equal(await syncTab.evaluate(() => window.finishUpload === null), true);
  await connect();
  await syncTab.evaluate(() => window.grant());
  await syncTab.waitForFunction(() => Boolean(window.finishUpload));
  // The reconnect timer can start a background pull before the next manual sync.
  // Only the previous uploads are test barriers; let later uploads finish normally.
  await syncTab.evaluate(() => { window.releaseUploads = true; window.finishUpload(); });
  await syncNow.waitFor();
  await syncTab.waitForFunction(() => !localStorage.getItem('lifelog.dirty.v1'));
  pass('延迟授权失效，新客户端连接后正常同步');
  await writer.goto(BASE + '#/settings');
  await writer.locator('#sync-every-records').fill('9');
  await writer.locator('#sync-every-records').press('Enter');
  await syncTab.waitForFunction(() => document.querySelector('#sync-every-records')?.value === '9');
  assert.equal(await syncNow.isEnabled(), true);
  await writer.goto(BASE);
  await writeLocal('切回原配置');
  await syncTab.evaluate(() => {
    const previous = window.fetch;
    window.finishUpload = null;
    window.fetch = async (url, init) => {
      if (String(url).startsWith('https://www.googleapis.com/') && !String(url).includes('mimeType')) {
        await new Promise(resolve => { window.resumeListing = resolve; });
        return Response.json({ files: [] });
      }
      return previous(url, init);
    };
  });
  await syncNow.click();
  await syncTab.waitForFunction(() => Boolean(window.resumeListing));
  await changeTarget('#drive-folder', 'temporary-folder');
  await changeTarget('#drive-folder', 'second-folder');
  await syncTab.evaluate(() => window.resumeListing());
  await connectDrive.waitFor({ timeout: 4000 });
  assert.equal(await syncTab.evaluate(() => localStorage.getItem('lifelog.pendingSaves.v1')), '1');
  assert.equal(await syncTab.evaluate(() => sessionStorage.getItem('lifelog.driveToken.v1')), null);
  pass('仅修改频率保持连接，列举快照时切换再切回原目录仍中止旧同步');
  // Startup also needs lifelog-write. Block the save only after the composer is ready.
  await writer.locator('#items-input').fill('已经提交的一笔');
  await syncTab.evaluate(() => new Promise(ready => {
    void navigator.locks.request('lifelog-write', () => new Promise(release => {
      window.releaseWrite = release;
      ready(true);
    }));
  }));
  try {
    const submit = writer.locator('.composer-card button[type="submit"]');
    await submit.click();
    await writer.waitForFunction(async () =>
      (await navigator.locks.query()).pending.some(lock => lock.name === 'lifelog-write')
    );
    assert.equal(await submit.isDisabled(), true);
    await writer.locator('#items-input').fill('保存期间写的新草稿');
  } finally {
    await syncTab.evaluate(() => window.releaseWrite());
  }
  await writer.waitForFunction(() => !document.querySelector('.composer-card button[type="submit"]')?.disabled);
  assert.equal(await writer.locator('#items-input').inputValue(), '保存期间写的新草稿');
  await writer.reload();
  await writer.locator('#items-input').waitFor();
  assert.equal(await writer.locator('#items-input').inputValue(), '保存期间写的新草稿');
  pass('另一页占用写锁时继续输入，已提交记录保存后新草稿仍可刷新恢复');
  await writer.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('lifelog.composerDraft.v1')) throw new DOMException('quota', 'QuotaExceededError');
      original.call(this, key, value);
    };
    window.restoreStorage = () => { Storage.prototype.setItem = original; };
  });
  await writer.locator('#items-input').fill('存储空间不足时的内容');
  await writer.getByText('草稿自动保存失败', { exact: false }).waitFor();
  assert.equal(await writer.locator('#items-input').inputValue(), '存储空间不足时的内容');
  await writer.evaluate(() => window.restoreStorage());
  await writer.locator('#items-input').fill('继续输入后恢复');
  await writer.getByText('草稿自动保存失败', { exact: false }).waitFor({ state: 'detached' });
  await writer.evaluate(() => localStorage.setItem('lifelog.settings.v1', JSON.stringify({
    deviceName: 5, driveFolderName: null, googleClientId: [], lastSyncAt: {}
  })));
  await writer.reload();
  await writer.locator('#items-input').waitFor();
  assert.equal(await writer.locator('#items-input').inputValue(), '继续输入后恢复');
  pass('草稿写入失败时保留输入并提示，空间恢复和配置异常后仍能打开页面并恢复新稿');
  await syncContext.close();
  pass('上传遇到 401 清除失效凭据、提示重新连接并保留待同步计数');

  console.log('\n[16] 补记：漏掉的时刻按所选时间归入当天');
  const backfillContext = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai'
  });
  const backfillPage = await backfillContext.newPage();
  watch(backfillPage, 'backfill');
  await backfillPage.goto(BASE, { waitUntil: 'networkidle' });
  await backfillPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  const backfillDates = await backfillPage.evaluate(() => {
    const now = new Date();
    const ymd = (date) =>
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    return {
      yesterday: ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)),
      tomorrow: ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))
    };
  });
  const [backfillYear, backfillMonth, backfillDay] = backfillDates.yesterday.split('-').map(Number);
  assert.equal(await backfillPage.locator('.backfill-toggle').getAttribute('aria-pressed'), 'false');
  await backfillPage.locator('.backfill-toggle').click();
  await backfillPage.locator('#backfill-panel').waitFor();
  assert.equal(await backfillPage.locator('.backfill-toggle').getAttribute('aria-pressed'), 'true');
  await backfillPage.locator('#items-input').fill('补记：昨天的晚饭');
  await backfillPage.locator('#note-input').fill('当时忘了写');
  await backfillPage.locator('#backfill-date').fill(backfillDates.yesterday);
  await backfillPage.locator('#backfill-time').fill('08:15');
  await backfillPage.locator('#backfill-date').press('Tab');
  assert.match(await backfillPage.locator('#backfill-status').innerText(), /将记到：昨天 08:15/);
  const backfillPreview = await backfillPage.locator('.draft-paper').innerText();
  assert.match(backfillPreview, /08:15/);
  assert.match(backfillPreview, new RegExp(`${backfillYear}年${backfillMonth}月${backfillDay}日`));
  assert.match(backfillPreview, /补记/);
  assert.match(await backfillPage.locator('.composer-card button[type="submit"]').innerText(), /补记这一笔/);
  pass('补记面板可选过去的日期与时刻，成稿预览按所选时刻显示并标注补记');

  // A missed moment cannot be in the future; the form stays intact for correction.
  await backfillPage.locator('#backfill-date').fill(backfillDates.tomorrow);
  await backfillPage.locator('#backfill-time').fill('00:00');
  await backfillPage.locator('.composer-card button[type="submit"]').click();
  await backfillPage.locator('#composer-form-error').filter({ hasText: '不能晚于现在' }).waitFor();
  assert.match(await backfillPage.locator('#backfill-status').innerText(), /不能晚于现在/);
  assert.equal(await backfillPage.locator('#items-input').inputValue(), '补记：昨天的晚饭');
  await backfillPage.locator('#backfill-date').fill(backfillDates.yesterday);
  await backfillPage.locator('#backfill-time').fill('08:15');
  assert.match(await backfillPage.locator('#backfill-status').innerText(), /将记到：昨天 08:15/);
  pass('晚于现在的补记时刻被拒绝并提示，已填写的内容不丢失');

  await backfillPage.waitForTimeout(100);
  await backfillPage.reload({ waitUntil: 'networkidle' });
  await backfillPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  assert.equal(await backfillPage.locator('#backfill-panel').count(), 1);
  assert.equal(await backfillPage.locator('#backfill-date').inputValue(), backfillDates.yesterday);
  assert.equal(await backfillPage.locator('#backfill-time').inputValue(), '08:15');
  assert.equal(await backfillPage.locator('#items-input').inputValue(), '补记：昨天的晚饭');
  await backfillPage.locator('.composer-card button[type="submit"]').click();
  await toast(backfillPage, '已补记到 昨天 08:15 截止');
  assert.equal(await backfillPage.locator('#backfill-panel').count(), 0);
  assert.equal(await backfillPage.locator('.backfill-toggle').getAttribute('aria-pressed'), 'false');
  await backfillPage.locator('.side-nav-item').filter({ hasText: '今日' }).click();
  await backfillPage.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  assert.equal(await backfillPage.evaluate(() => location.hash), `#/today/${backfillDates.yesterday}`);
  const backfilledCard = backfillPage.locator('.timeline-item').filter({ hasText: '补记：昨天的晚饭' });
  await backfilledCard.waitFor();
  assert.match(await backfilledCard.innerText(), /08:15/);
  assert.equal(await backfilledCard.locator('.agenda-row .backfill-badge').isVisible(), true);
  await backfilledCard.locator('.agenda-row').click();
  assert.match(await backfilledCard.innerText(), /当时忘了写/);
  pass('补记的开关、日期、时刻与草稿一起刷新保留；保存后归入所选那一天并带补记标记');

  // Backfilled 此刻 with a background is historical content, not the current state.
  await backfillPage.locator('.side-nav-item').filter({ hasText: '落笔' }).click();
  await backfillPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  await backfillPage.locator('.mode-tab-now').click();
  await backfillPage.locator('#items-input').fill('补记的此刻');
  await backfillPage.locator('#background-input').fill('当时在听的歌');
  await backfillPage.locator('.backfill-toggle').click();
  await backfillPage.locator('#backfill-date').fill(backfillDates.yesterday);
  await backfillPage.locator('#backfill-time').fill('20:00');
  assert.equal(await backfillPage.locator('.active-background-card').count(), 0);
  assert.equal(await backfillPage.locator('.active-background-inline').count(), 0);
  await backfillPage.locator('.composer-card button[type="submit"]').click();
  await toast(backfillPage, '已补记到 昨天 20:00 此刻');
  await backfillPage.waitForTimeout(200);
  assert.equal(await backfillPage.locator('.active-background-card').count(), 0);
  assert.equal(await backfillPage.locator('.background-dock').count(), 0);
  await backfillPage.locator('.side-nav-item').filter({ hasText: '今日' }).click();
  await backfillPage.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  const backfilledNow = backfillPage.locator('.timeline-item').filter({ hasText: '补记的此刻' });
  await backfilledNow.waitFor();
  await backfilledNow.locator('.agenda-row').click();
  assert.match(await backfilledNow.innerText(), /背景播放：当时在听的歌/);
  assert.equal(await backfillPage.locator('.active-background-card').count(), 0);
  assert.equal(await backfillPage.locator('.background-dock').count(), 0);
  pass('补记的此刻保存了当时的背景文字，但不会开启或替换现在的背景状态');
  await backfillContext.close();

  await testShellUpdate(browser, ROOT, RESULTS);
  pass('双版本更新遇到 503、404、HTML 或旧脚本时保留整套旧版，新版就绪后离线重开并导出记录，草稿保留');
  assert.deepEqual(errors, [], `浏览器出现错误：\n${errors.join('\n')}`);
  pass('全程没有控制台错误或未捕获异常');
  console.log(`\nE2E 通过：${passes.length} 个检查组`);
} finally {
  await browser.close();
  stopPreview();
}
