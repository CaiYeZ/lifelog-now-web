import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import JSZip from 'jszip';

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
    const selectors = ['.shopping-toggle', '.quick-toggle', '.inline-tool-button', '.mobile-status', '.mobile-nav-item'];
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
  let cards = page.locator('.timeline-item');
  assert.equal(await cards.count(), 1);
  const firstTime = await cards.first().locator('.entry-time').innerText();
  assert.match(firstTime, /^\d{2}:\d{2}$/);
  assert.match(await cards.first().innerText(), /截止/);
  assert.match(await cards.first().innerText(), /吃午饭\(卤肉饭\)/);
  assert.match(await cards.first().innerText(), /希望以后不再漏掉细节/);
  assert.equal(await cards.first().locator('.entry-items li').count(), 2);
  const timelineLabelSizes = await cards.first().evaluate((card) => {
    const fontSize = (selector) => parseFloat(getComputedStyle(card.querySelector(selector)).fontSize);
    return {
      mode: fontSize('.mode-badge'),
      location: fontSize('.location-badge')
    };
  });
  assert.ok(timelineLabelSizes.mode >= 12, `模式标签字号应至少 12px：${timelineLabelSizes.mode}`);
  assert.ok(timelineLabelSizes.location >= 12, `地点标签字号应至少 12px：${timelineLabelSizes.location}`);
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
  assert.equal(
    await page.evaluate(() => Boolean(document.activeElement?.closest('#quick-palette'))),
    true,
    '打开常写抽屉后应把焦点移入抽屉'
  );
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
  assert.match(await cards.first().innerText(), /此刻/);
  assert.match(await cards.first().innerText(), /背景播放：看《一起同过窗 2》/);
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
  const takeaway = cards.first();
  assert.equal(await takeaway.locator('.entry-background').count(), 0);
  assert.equal(await takeaway.locator('.entry-items li').count(), 1);
  assert.equal(await page.locator('.timeline-item .entry-background').count(), 1);
  await page.locator('.active-background-card').waitFor();
  pass('新增其他事项时不会复制背景，也不把它算进新记录；背景仍保持为当前状态');

  // The capture-page timeline defaults to newest first and remembers a user's choice.
  cards = page.locator('.timeline-item');
  assert.match(await cards.first().innerText(), /拿外卖/);
  assert.match(await cards.last().innerText(), /吃午饭/);
  const orderToggle = page.locator('.timeline-order-toggle');
  assert.match(await orderToggle.innerText(), /最新在上/);
  await orderToggle.click();
  assert.match(await orderToggle.innerText(), /最早在上/);
  assert.match(await cards.first().innerText(), /吃午饭/);
  assert.match(await cards.last().innerText(), /拿外卖/);
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  assert.match(await page.locator('.timeline-order-toggle').innerText(), /最早在上/);
  assert.match(await page.locator('.timeline-item').first().innerText(), /吃午饭/);
  await page.locator('.timeline-order-toggle').click();
  assert.match(await page.locator('.timeline-order-toggle').innerText(), /最新在上/);
  assert.match(await page.locator('.timeline-item').first().innerText(), /拿外卖/);
  pass('落笔时间线默认最新在上，可切换为最早在上；选择在刷新后保留');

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
  assert.match(await cards.first().innerText(), /开始读一本书/);
  assert.match(await cards.first().locator('.mode-badge').innerText(), /^开始$/);
  assert.equal(await page.locator('.mode-tab-cutoff').getAttribute('aria-selected'), 'true');
  pass('开始式单独保留；保存后自动回到最常用的截止模式，减少下次记错模式');

  console.log('\n[3] 只改文字、保留历史版本');
  await page.locator('.mode-tab-cutoff').click();
  await page.locator('#items-input').fill('临时删除测试');
  await page.locator('.composer-card button[type="submit"]').click();
  await toast(page, '截止');
  cards = page.locator('.timeline-item');
  assert.equal(await cards.count(), 6);
  await cards.first().getByRole('button', { name: '删除', exact: true }).click();
  await cards.first().locator('.danger-button').click();
  await toast(page, '这一条已删除');
  assert.equal(await page.locator('.timeline-item').count(), 5);
  assert.ok(!(await page.locator('.timeline').innerText()).includes('临时删除测试'));
  pass('删除需二次确认，确认后从时间线消失');

  let first = page.locator('.timeline-item').filter({ hasText: '吃午饭(卤肉饭)' });
  const editedEntryId = await first.locator('.timeline-card').getAttribute('id');
  await first.getByRole('button', { name: '改文字', exact: true }).click();
  first = page.locator(`#${editedEntryId}`);
  await first.locator('.edit-form textarea').first().fill('睡觉\n吃午饭(牛肉饭)');
  await first.locator('.edit-form .primary-button').click();
  await toast(page, '文字已更新');
  assert.equal(await first.locator('.entry-time').innerText(), firstTime);
  assert.match(await first.innerText(), /牛肉饭/);
  assert.match(await first.locator('.mode-badge').innerText(), /^截止$/);
  await first.getByRole('button', { name: /历史 1/ }).click();
  assert.match(await first.locator('.history-panel').innerText(), /卤肉饭/);
  const diff = first.locator('.revision-diff');
  await diff.waitFor();
  assert.equal(await diff.locator('.revision-diff-line.is-added').filter({ hasText: '吃午饭(牛肉饭)' }).count(), 1);
  assert.equal(await diff.locator('.revision-diff-line.is-removed').filter({ hasText: '吃午饭(卤肉饭)' }).count(), 1);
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
  const offlineClockAfterSave = await page.locator('.big-clock').innerText();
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
  assert.match(await page.locator('.timeline-item').first().locator('.entry-time').innerText(), /^\d{2}:\d{2}$/);
  const reopenedTime = await page.locator('.timeline-item').first().locator('.entry-time').innerText();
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
  await desktopPage.locator('.side-nav-item').filter({ hasText: '落笔' }).click();
  await desktopPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  assert.equal(await desktopPage.evaluate(() => document.activeElement?.id), 'items-input');
  await desktopPage.locator('.timeline-stack').waitFor();
  assert.equal(await desktopPage.locator('.timeline-peek').count(), 5);
  assert.equal(await desktopPage.locator('.timeline-stack > .timeline-item').count(), 1);
  assert.match(await desktopPage.locator('.timeline-stack > .timeline-item .timeline-card').innerText(), /离线时买的奶茶/);
  const restoredCardStyle = await desktopPage.locator('.timeline-stack > .timeline-item .timeline-card').evaluate((card) => {
    const style = getComputedStyle(card);
    const time = card.querySelector('.entry-time');
    return {
      paddingTop: parseFloat(style.paddingTop),
      paddingBottom: parseFloat(style.paddingBottom),
      timeFontSize: time ? parseFloat(getComputedStyle(time).fontSize) : 0
    };
  });
  assert.ok(restoredCardStyle.paddingTop >= 16 && restoredCardStyle.paddingBottom >= 12, `时间线卡片应恢复原来的舒展内边距：${JSON.stringify(restoredCardStyle)}`);
  assert.ok(restoredCardStyle.timeFontSize >= 23, `时间线时间字号应恢复原来的大小：${JSON.stringify(restoredCardStyle)}`);
  const noTrailingBlank = async () => desktopPage.locator('.capture-timeline').evaluate((column) => {
    const stack = column.querySelector('.timeline-stack');
    const lastItem = stack?.lastElementChild;
    if (!stack || !lastItem) return null;
    return {
      gapBelowContent: column.getBoundingClientRect().bottom - lastItem.getBoundingClientRect().bottom,
      stackHeight: stack.getBoundingClientRect().height,
      peekCount: column.querySelectorAll('.timeline-peek').length
    };
  });
  const overviewGap = await noTrailingBlank();
  assert.ok(overviewGap !== null && overviewGap.gapBelowContent >= 0 && overviewGap.gapBelowContent < 8, `折叠清单不应在底部留下大块空白：${JSON.stringify(overviewGap)}`);
  await desktopPage.locator('.timeline-peek').filter({ hasText: '卤肉饭' }).click();
  await desktopPage.waitForFunction(() =>
    document.querySelector('.timeline-stack > .timeline-item .timeline-card')?.textContent?.includes('卤肉饭') &&
    document.activeElement?.id.startsWith('entry-')
  );
  assert.equal(await desktopPage.locator('.timeline-peek').count(), 5);
  assert.match(await desktopPage.locator('.timeline-stack > .timeline-item .timeline-card').innerText(), /卤肉饭/);
  const timelineTitleFits = await desktopPage.locator('.capture-timeline .day-nav-title h2').evaluate((title) =>
    title.scrollWidth <= title.clientWidth + 1
  );
  assert.equal(timelineTitleFits, true, '加宽编辑区后，右侧日期标题仍应完整显示');
  const overviewGapAfterSwitch = await noTrailingBlank();
  assert.ok(overviewGapAfterSwitch !== null && overviewGapAfterSwitch.gapBelowContent >= 0 && overviewGapAfterSwitch.gapBelowContent < 8, `切换节点后也不应留下大块空白：${JSON.stringify(overviewGapAfterSwitch)}`);
  const latestPeek = desktopPage.locator('.timeline-peek').first();
  assert.match(await latestPeek.innerText(), /离线时买的奶茶/);
  await latestPeek.focus();
  await desktopPage.keyboard.press('Enter');
  await desktopPage.waitForFunction(() => {
    const stage = document.querySelector('.timeline-stack > .timeline-item .timeline-card');
    return stage?.textContent?.includes('离线时买的奶茶') && document.activeElement?.id.startsWith('entry-');
  });
  pass('落笔时间线恢复原来的卡片比例；右侧改为折叠节点清单，默认展开最新一条，点选或键盘展开其他节点后清单仍然紧凑无大片空白');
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
  assert.ok((await desktopPage.locator('.timeline').innerText()).includes('离线时买的奶茶'));
  assert.ok(!(await desktopPage.locator('.timeline').innerText()).includes('临时删除测试'));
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

  await desktopPage.locator('.side-nav-item').filter({ hasText: '重读' }).click();
  await desktopPage.locator('h1').filter({ hasText: '重读，是另一半。' }).waitFor();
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
  await desktopPage.locator('.search-result-card').click();
  await desktopPage.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  assert.match(await desktopPage.locator('.timeline').innerText(), /离线时买的奶茶/);
  await desktopPage.locator('.timeline-card.is-search-hit mark').filter({ hasText: '奶茶' }).waitFor();
  await desktopPage.goBack();
  await desktopPage.getByPlaceholder('搜一个词，回到那一天…').waitFor();
  assert.equal(await desktopPage.getByPlaceholder('搜一个词，回到那一天…').inputValue(), '奶茶');
  await desktopPage.getByPlaceholder('搜一个词，回到那一天…').fill('');
  pass('重读页按天归档，可搜索原文并回到发生的那一天');

  console.log('\n[7] Markdown 链接与购物平台快捷输入');
  await desktopPage.locator('.side-nav-item').filter({ hasText: '落笔' }).click();
  await desktopPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  await desktopPage.locator('#location-input').focus();
  const recentLocationChip = desktopPage.locator('#recent-location-suggestions button').filter({ hasText: '株洲' });
  await recentLocationChip.waitFor();
  await recentLocationChip.click();
  assert.equal(await desktopPage.locator('#location-input').inputValue(), '株洲');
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
  const shoppingCard = desktopPage.locator('.timeline-item').filter({ hasText: '买@牙膏x2(¥18.80)' });
  await shoppingCard.waitFor();
  assert.equal(await shoppingCard.locator('.inline-tag').filter({ hasText: '京东' }).count(), 1);
  await noHorizontalOverflow(desktopPage, '电脑端加入购物助手后');
  pass('购物助手预览随数量、金额实时更新，按当前光标所在行插入 [京东] 买@牙膏x2(¥18.80)');

  await desktopPage.locator('#items-input').fill('读@[链接示例](https://example.com/a)');
  await desktopPage.locator('.composer-card button[type="submit"]').click();
  await desktopPage.locator('.timeline-item a.inline-link').waitFor();
  const linkedCard = desktopPage.locator('.timeline-item').filter({ has: desktopPage.locator('a.inline-link') });
  assert.equal(await linkedCard.locator('a.inline-link').innerText(), '链接示例');
  assert.equal(await linkedCard.locator('a.inline-link').getAttribute('href'), 'https://example.com/a');
  assert.equal(await linkedCard.locator('a.inline-link').getAttribute('rel'), 'noopener noreferrer');
  await linkedCard.getByRole('button', { name: /改文字/ }).click();
  const linkEditForm = desktopPage.locator('.edit-form');
  assert.equal(await linkEditForm.locator('textarea').first().inputValue(), '读@[链接示例](https://example.com/a)');
  await linkEditForm.locator('.edit-actions .soft-button').click();
  pass('时间线把 Markdown 链接显示成安全可点击的文字，编辑时仍保留原始语法');

  await desktopPage.locator('#items-input').fill('时间7:00--8:00，`--`原样，正文---结束');
  await desktopPage.locator('.composer-card button[type="submit"]').click();
  await toast(desktopPage, '已保存在本机');
  const dashCard = desktopPage.locator('.timeline-item').filter({ hasText: '正文' });
  await dashCard.locator('.entry-items li').waitFor();
  const dashRendered = await dashCard.locator('.entry-items li').innerText();
  assert.ok(dashRendered.includes('7:00–8:00'), `-- 应显示为 Typora 的 en dash：${dashRendered}`);
  assert.ok(dashRendered.includes('正文—结束'), `--- 应显示为 Typora 的 em dash：${dashRendered}`);
  assert.equal(await dashCard.locator('.inline-code').innerText(), '--');
  await dashCard.getByRole('button', { name: /改文字/ }).click();
  assert.equal(
    await dashCard.locator('.edit-form textarea').first().inputValue(),
    '时间7:00--8:00，`--`原样，正文---结束'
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
  assert.match(desktopPage.url(), /#\/today\/2026-12-24$/);
  await desktopPage.goBack();
  await desktopPage.locator('h1').filter({ hasText: '重读，是另一半。' }).waitFor();
  assert.equal(await desktopPage.getByPlaceholder('搜一个词，回到那一天…').inputValue(), '原文原样');
  assert.match(desktopPage.url(), /#\/review\?q=/);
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

  await page.locator('.review-filter-mobile').click();
  const filterSheet = page.locator('#review-filter-sheet');
  await filterSheet.waitFor();
  assert.equal(await filterSheet.evaluate((dialog) => dialog.open), true);
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    '关闭筛选'
  );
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
  await page.locator('.review-active-filter').click();
  assert.equal(await page.locator('.review-filter-count').count(), 0);
  pass('手机重读把筛选收进底部面板，Esc 关闭并返回焦点，已选条件用标签展示并可一键清除');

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

  console.log('\n[9] 同一浏览器两个标签页');
  const peerPage = await desktop.newPage();
  watch(peerPage, 'peer-tab');
  await peerPage.goto(`${BASE}#/capture`, { waitUntil: 'networkidle' });
  await peerPage.locator('h1').filter({ hasText: '此刻，写下来。' }).waitFor();
  await desktopPage.evaluate(() => { window.__tabMarker = 'still-the-same-tab'; });
  await peerPage.locator('#items-input').fill('另一个标签页刚写下的');
  await peerPage.locator('.composer-card button[type="submit"]').click();
  await toast(peerPage, '已保存在本机');
  await desktopPage.locator('.side-nav-item').filter({ hasText: '今日' }).click();
  await desktopPage.locator('.side-nav-item').filter({ hasText: '今日' }).click();
  await desktopPage.locator('.timeline-item').filter({ hasText: '另一个标签页刚写下的' }).waitFor();
  assert.equal(await desktopPage.evaluate(() => window.__tabMarker), 'still-the-same-tab');
  await peerPage.locator('#items-input').fill('第二个标签页接着写的');
  await peerPage.locator('.composer-card button[type="submit"]').click();
  await peerPage.locator('.timeline-stack > li').filter({ hasText: '第二个标签页接着写的' }).waitFor();
  await desktopPage.locator('.timeline-item').filter({ hasText: '第二个标签页接着写的' }).waitFor();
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
  const waitingCard = desktopPage.locator('.timeline-item').filter({ hasText: 'AI 生成完成' }).first();
  await waitingCard.waitFor();
  assert.match(await waitingCard.locator('.entry-background').innerText(), /正在等待：AI 生成完成/);
  assert.match(await waitingCard.locator('.mode-badge').first().innerText(), /^此刻$/);
  await desktopPage.locator('.background-dock').waitFor();
  assert.match(await desktopPage.locator('.background-dock').innerText(), /正在等待/);
  assert.match(await desktopPage.locator('.background-dock').innerText(), /AI 生成完成/);
  await desktopPage.screenshot({ path: path.join(RESULTS, 'desktop-waiting-background.png'), fullPage: true });
  await desktopPage.locator('.background-dock-stop').click();
  await toast(desktopPage, '结束等待已记入');
  const stoppedWait = desktopPage.locator('.timeline-item').filter({ hasText: '结束等待：AI 生成完成' });
  await stoppedWait.waitFor();
  assert.equal(await desktopPage.locator('.background-dock').count(), 0);
  assert.equal(await desktopPage.locator('.timeline-item').filter({ hasText: '结束背景播放：AI 生成完成' }).count(), 0);
  pass('等待可以像背景一样常驻并用准确时刻记下；界面、时间线与结束记录都使用“正在等待 / 结束等待”，不混成播放');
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
  pass('单日记录超过 40 条时先显示 40 条，可点“显示更多”分批展开剩余记录');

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

  console.log('\n[14] 标题对齐、今日与重读回退、同步时间与设备');
  const readHeading = async (navLabel, headingText) => {
    await desktopPage.locator('.side-nav-item').filter({ hasText: navLabel }).click();
    await desktopPage.locator('h1').filter({ hasText: headingText }).waitFor();
    await desktopPage.waitForTimeout(120);
    return desktopPage.locator('.view-heading h1').evaluate((h1) => {
      const heading = h1.closest('.view-heading');
      const view = h1.closest('.single-view, .capture-view');
      const paragraph = heading?.querySelector('p') ?? null;
      const rect = h1.getBoundingClientRect();
      const paragraphRect = paragraph?.getBoundingClientRect();
      return {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        containerWidth: view?.getBoundingClientRect().width ?? null,
        fontSize: parseFloat(getComputedStyle(h1).fontSize),
        paragraphLeft: paragraphRect?.left ?? null,
        paragraphTop: paragraphRect?.top ?? null
      };
    });
  };
  const captureHeading = await readHeading('落笔', '此刻，写下来。');
  for (const [label, headingText] of [
    ['今日', '一天，就是一页。'],
    ['重读', '重读，是另一半。'],
    ['设置', '让它一直在你手里。']
  ]) {
    const heading = await readHeading(label, headingText);
    assert.ok(Math.abs(heading.left - captureHeading.left) < 0.6, `${label}标题左边线应与落笔对齐：${JSON.stringify({ heading, captureHeading })}`);
    assert.ok(Math.abs(heading.top - captureHeading.top) < 0.6, `${label}标题顶部应与落笔对齐：${JSON.stringify({ heading, captureHeading })}`);
    assert.ok(Math.abs(heading.fontSize - captureHeading.fontSize) < 0.1, `${label}标题字号应与落笔一致：${JSON.stringify({ heading, captureHeading })}`);
    assert.ok(heading.paragraphLeft !== null && Math.abs(heading.paragraphLeft - heading.left) < 0.6, `${label}说明应与标题左对齐`);
    assert.ok(heading.paragraphTop !== null && heading.paragraphTop >= heading.top + heading.height, `${label}说明应排在标题下方`);
  }
  assert.equal(await desktopPage.locator('.view-heading h1').innerText(), '让它一直在你手里。');

  await desktopPage.locator('.side-nav-item').filter({ hasText: '今日' }).click();
  await desktopPage.locator('h1').filter({ hasText: '一天，就是一页。' }).waitFor();
  const revertedToday = await desktopPage.evaluate(() => ({
    items: document.querySelectorAll('.today-paper .timeline-item').length,
    peeks: document.querySelectorAll('.today-paper .timeline-peek').length,
    cards: document.querySelectorAll('.today-paper .timeline-card').length
  }));
  assert.ok(revertedToday.items >= 2 && revertedToday.cards === revertedToday.items, `今日页应恢复完整时间线卡片：${JSON.stringify(revertedToday)}`);
  assert.equal(revertedToday.peeks, 0, '今日页不应再出现折叠节点');
  const dayGlance = await desktopPage.evaluate(() => {
    const items = [...document.querySelectorAll('.day-glance-item')];
    return {
      count: items.length,
      visibleDetailCards: document.querySelectorAll('.today-paper .timeline-item').length,
      allHaveTime: items.every((item) => /\d{2}:\d{2}/.test(item.querySelector('.day-glance-time')?.textContent ?? '')),
      allHaveThing: items.every((item) => Boolean(item.querySelector('.day-glance-thing')?.textContent?.trim())),
      range: document.querySelector('.day-glance-range')?.textContent?.trim() ?? ''
    };
  });
  assert.ok(dayGlance.count > dayGlance.visibleDetailCards, `今日速览应覆盖整天所有记录，而不是只列出当前分页：${JSON.stringify(dayGlance)}`);
  assert.equal(dayGlance.allHaveTime, true);
  assert.equal(dayGlance.allHaveThing, true);
  assert.match(dayGlance.range, /^\d{2}:\d{2} — \d{2}:\d{2}$/);
  const firstGlance = desktopPage.locator('.day-glance-item').first();
  const glanceThing = await firstGlance.locator('.day-glance-thing').first().innerText();
  await firstGlance.click();
  await desktopPage.waitForFunction(() => {
    const hit = document.querySelector('.timeline-card.is-search-hit');
    return hit !== null && document.activeElement === hit;
  });
  const glanceHit = desktopPage.locator('.timeline-card.is-search-hit');
  assert.match(await glanceHit.innerText(), new RegExp(glanceThing.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  await desktopPage.waitForFunction(() => {
    const card = document.querySelector('.timeline-card.is-search-hit');
    if (!card) return false;
    const rect = card.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < window.innerHeight;
  });
  pass('今日页顶部新增“今天，做了什么”速览：覆盖全天全部节点（不受详情分页限制），每条显示时刻、模式和事项；点击速览会把焦点与高亮移到对应完整记录');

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

  pass('今日页恢复完整卡片时间线，重读页恢复原来的空月卡；四个页面标题同字号同边线同排版；设置页显示上次同步时间、本机与远端同步设备');

  assert.deepEqual(errors, [], `浏览器出现错误：\n${errors.join('\n')}`);
  pass('全程没有控制台错误或未捕获异常');
  console.log(`\nE2E 通过：${passes.length} 个检查组`);
} finally {
  await browser.close();
  stopPreview();
}
