// 用真的瀏覽器點擊試玩打包後的網站：各種螢幕尺寸並行，檢查版面、快捷鍵、存檔與整場流程。
// 需要先 npm run build；截圖放在 artifacts/。
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright-core';

const BASE = '/hue-party/'; // 模擬 GitHub Pages 的子路徑
const dist = new URL('../dist/', import.meta.url);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  const file = normalize(path.slice(BASE.length) || 'index.html');
  try {
    if (!path.startsWith(BASE) || file.startsWith('..')) throw new Error('outside');
    const body = await readFile(new URL(file.replaceAll('\\', '/'), dist));
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const url = `http://127.0.0.1:${server.address().port}${BASE}?dev`;
mkdirSync('artifacts', { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });

async function open(viewport, touch, storage = {}) {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch });
  await context.addInitScript((init) => {
    for (const [k, v] of Object.entries(init)) if (!localStorage.getItem(k)) localStorage.setItem(k, v);
  }, storage);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  await page.clock.install();
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready);
  return { page, errors, context };
}

/** 版面檢查：不可橫向捲動、主要元素都在畫面內、彼此不重疊、按鈕夠大。 */
async function checkLayout(page, name) {
  const problems = await page.evaluate(() => {
    const out = [];
    if (document.documentElement.scrollWidth > innerWidth) out.push('頁面可橫向捲動');
    const box = (s) => document.querySelector(s).getBoundingClientRect();
    const areas = ['.seats', '.deck', '.discard', '.status', '.actions', '.round-info', '.tools'];
    for (const s of [...areas, '.hand']) {
      const r = box(s);
      if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1)
        out.push(`${s} 超出畫面`);
    }
    areas.forEach((a, i) => {
      for (const b of areas.slice(i + 1)) {
        const [p, q] = [box(a), box(b)];
        const w = Math.min(p.right, q.right) - Math.max(p.left, q.left);
        const h = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
        if (w > 3 && h > 3) out.push(`${a} 與 ${b} 重疊 ${Math.round(w)}×${Math.round(h)}`);
      }
    });
    for (const c of document.querySelectorAll('.hand .card')) {
      const r = c.getBoundingClientRect();
      if (r.left < -4 || r.right > innerWidth + 4 || r.bottom > innerHeight + 8) out.push('手牌超出畫面');
      if (r.top < box('.status').bottom - 6) out.push('手牌蓋住狀態列');
    }
    for (const b of document.querySelectorAll('.actions .btn:not([hidden]), .tools .btn')) {
      const r = b.getBoundingClientRect();
      if (Math.min(r.width, r.height) < 43) out.push(`按鈕太小：${b.textContent}`);
    }
    return [...new Set(out)];
  });
  assert.deepEqual(problems, [], name);
}

/** 只用畫面上的按鈕玩到結算出現。 */
async function playRound(page, name) {
  for (let i = 0; i < 1500; i++) {
    await page.clock.runFor(400);
    const state = await page.evaluate(() => {
      const hit = (sel) => {
        const el = document.querySelector(sel);
        if (!el || el.disabled || el.hidden) return false;
        el.click();
        return true;
      };
      if (document.querySelector('dialog.result')) return 'over';
      if (hit('dialog.choice .options button')) return 'choice';
      if (hit('.last.pulse')) return 'last';
      if (!document.querySelector('.table.my-turn') && !document.querySelector('.hand .usable'))
        return 'wait';
      if (hit('.hand .usable')) return 'play';
      return hit('.actions .green') || hit('.actions .blue') ? 'draw' : 'wait';
    });
    if (state === 'over') return;
  }
  throw new Error(`${name}：一局打不完`);
}

const settings = (config) => ({
  'hue-party:settings:v1': JSON.stringify({ animSpeed: 2.5, lastConfig: { aiCount: 5, ...config } }),
});

async function playthrough(name, viewport, touch, config) {
  const { page, errors, context } = await open(viewport, touch, settings(config));
  const shot = (step) => page.screenshot({ path: join('artifacts', `${name}-${step}.png`) });
  await shot('1-menu');
  await page.getByRole('button', { name: '開始遊戲' }).click();
  await shot('2-setup');
  await page.getByRole('button', { name: '開始對戰' }).click();
  await page.clock.runFor(1500);
  await page.waitForTimeout(500);
  await checkLayout(page, `${name} 開局`);
  await shot('3-table');

  // 手牌很多時仍要點得到
  await page.evaluate(() => {
    const g = window.__game;
    g.pause();
    g.director.fastForward();
    const e = g.engine;
    e.players[0].hand.push(...e.drawPile.splice(-13));
    e.pendingDraw = 0;
    g.director.enqueue([], [], g.view());
  });
  await page.waitForTimeout(400);
  await checkLayout(page, `${name} 二十張手牌`);
  await shot('4-many');
  await page.evaluate(() => window.__game.resume());

  await playRound(page, name);
  await page.waitForTimeout(300);
  await shot('5-result');
  await page.locator('dialog.result .yellow').click();
  await page.clock.runFor(1500);
  assert.equal(await page.locator('dialog').count(), 0);
  assert.ok((await page.locator('.hand .card').count()) > 0, '下一局有發牌');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('hue-party:stats:v1')));
  assert.equal(saved.roundsPlayed, 1);
  assert.deepEqual(errors, [], name);
  await context.close();
}

/** 暫停、快捷鍵、選色視窗、設定保存與暱稱安全。 */
async function interactions() {
  const { page, errors, context } = await open({ width: 1280, height: 720 }, false);
  await page.getByRole('button', { name: '開始遊戲' }).click();
  await page.locator('#name').fill('<b>x</b>');
  await page.getByRole('button', { name: '開始對戰' }).click();
  await page.clock.runFor(1200);

  const turns = () =>
    page.evaluate(() => window.__game.engine.discard.length + window.__game.engine.drawPile.length * 1000);
  await page.keyboard.press('Escape');
  await page.locator('dialog.pause').waitFor();
  await page.clock.runFor(3000); // 已排入的演出播完
  const before = await turns();
  await page.clock.runFor(20_000);
  assert.equal(await turns(), before, '暫停時 AI 不行動');
  await page.locator('dialog.pause').getByRole('button', { name: '設定' }).click();
  await page.getByText('色盲輔助').click();
  await page.locator('dialog.settings').getByRole('button', { name: '關閉' }).click();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('dialog').count(), 0);

  // 換成固定盤面：用數字鍵出萬用牌、Esc 取消、再用數字選色
  await page.evaluate(() => {
    const g = window.__game;
    g.pause();
    g.director.fastForward();
    const e = g.engine;
    const take = (color, rank) => ({ color, rank, uid: 900 + Math.floor(Math.random() * 1e6) });
    Object.assign(e, {
      current: 0,
      pendingDraw: 0,
      drawnCard: null,
      comboRank: null,
      currentColor: 'red',
      phase: 'playing',
    });
    e.discard = [take('red', '5')];
    e.players[0].hand = [take('wild', 'wild'), take('blue', '1'), take('blue', '2')];
    g.popped = e.popEvents();
    g.director.enqueue([], [], g.view());
    g.resume();
  });
  await page.keyboard.press('1');
  await page.locator('dialog.choice').waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'artifacts/desktop-6-colors.png' });
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.__game.engine.players[0].hand.length), 3);
  await page.keyboard.press('1');
  await page.keyboard.press('4');
  assert.equal(await page.evaluate(() => window.__game.engine.currentColor), 'blue');

  // 回主選單再繼續
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '回主選單' }).click();
  await page.getByRole('button', { name: '玩法' }).click();
  await page.waitForTimeout(200);
  await page.screenshot({ path: 'artifacts/desktop-7-help.png' });
  await page.locator('dialog').getByRole('button', { name: '關閉' }).click();
  await page.getByRole('button', { name: '戰績' }).click();
  await page.waitForTimeout(200);
  await page.screenshot({ path: 'artifacts/desktop-8-stats.png' });
  await page.locator('dialog').getByRole('button', { name: '關閉' }).click();
  await page.getByRole('button', { name: '繼續牌局' }).click();
  await page.locator('.table').waitFor();

  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('hue-party:settings:v1')));
  assert.equal(saved.colorBlind, true);
  assert.equal(saved.lastConfig.name, '<b>x</b>');
  await page.reload();
  assert.ok(await page.evaluate(() => document.body.classList.contains('color-blind')), '重新整理後設定仍在');
  assert.deepEqual(errors, [], '操作測試');
  await context.close();
}

const jobs = [
  playthrough('desktop', { width: 1280, height: 720 }, false, { jumpIn: true, sevenZero: true }),
  playthrough('wide', { width: 1920, height: 1080 }, false, { aiCount: 3, mode: 'quick' }),
  playthrough('phone', { width: 375, height: 667 }, true, { sevenZero: true }),
  playthrough('phone-tall', { width: 412, height: 915 }, true, { aiCount: 2, mode: 'elimination' }),
  playthrough('landscape', { width: 844, height: 390 }, true, { mode: 'quick' }),
  playthrough('tablet', { width: 768, height: 1024 }, true, { mode: 'elimination' }),
  interactions(),
];
const results = await Promise.allSettled(jobs);
await browser.close();
server.close();
const failed = results.filter((r) => r.status === 'rejected');
for (const f of failed) console.error(f.reason?.message ?? f.reason);
console.log(`瀏覽器試玩：${results.length - failed.length} / ${results.length} 通過`);
process.exit(failed.length ? 1 : 0);
