// 用真的瀏覽器點擊試玩打包後的網站：各種螢幕尺寸並行，檢查版面、快捷鍵、存檔與整場流程。
// 需要先 npm run build；截圖放在 artifacts/。加上名稱可以只跑其中幾項，例如：npm run test:browser -- tutorial-phone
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
  context.setDefaultTimeout(8000); // 找不到元素時早點失敗
  await context.addInitScript((init) => {
    for (const [k, v] of Object.entries(init)) if (!localStorage.getItem(k)) localStorage.setItem(k, v);
  }, storage);
  // 記下實際送進 WebAudio 播放的音效
  await context.addInitScript(() => {
    window.__sounds = [];
    window.__pans = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      window.__sounds.push({ sec: this.buffer.duration, rate: this.playbackRate.value });
      return start.apply(this, args);
    };
    const pan = AudioContext.prototype.createStereoPanner;
    AudioContext.prototype.createStereoPanner = function () {
      const node = pan.call(this);
      window.__pans.push(node.pan);
      return node;
    };
  });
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
    const [left, status] = [box('.deck-count'), box('.status')];
    if (left.bottom > status.top + 2 && left.right > status.left && left.left < status.right)
      out.push('狀態列蓋住剩餘張數');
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
  // 打完一局必定升級並解鎖外觀，結算面板是最高的狀態
  'hue-party:stats:v1': JSON.stringify({ xp: 240, roundsPlayed: 1, unlocked: [] }),
});

async function playthrough(name, viewport, touch, config) {
  const { page, errors, context } = await open(viewport, touch, settings(config));
  const shot = (step) => page.screenshot({ path: join('artifacts', `${name}-${step}.png`) });
  await shot('1-menu');
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight),
    `${name} 主選單不用捲動`,
  );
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
  const title = await page.locator('dialog.result h2').boundingBox();
  const panel = await page.locator('dialog.result').boundingBox();
  const next = await page.locator('dialog.result .yellow').boundingBox();
  assert.ok((await page.locator('.gains small').count()) > 0, `${name} 結算列出新外觀`);
  assert.ok(title.y >= panel.y, `${name} 結算標題看得到`);
  assert.ok(next.y + next.height <= panel.y + panel.height, `${name} 下一局按鈕看得到`);
  await page.locator('dialog.result .yellow').click();
  await page.clock.runFor(1500);
  assert.equal(await page.locator('dialog').count(), 0);
  assert.ok((await page.locator('.hand .card').count()) > 0, '下一局有發牌');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('hue-party:stats:v1')));
  assert.equal(saved.roundsPlayed, 2);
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
  await page.keyboard.press('Control+1');
  assert.equal(await page.locator('dialog.choice').count(), 1, '瀏覽器快捷鍵不會選到顏色');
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

/** 教學局：每一步都檢查版面，照狀態列的提示走到完成；進行中的牌局與戰績不受影響。 */
async function tutorial(name, viewport, touch) {
  const { page, errors, context } = await open(viewport, touch);
  const stats = () => page.evaluate(() => localStorage.getItem('hue-party:stats:v1'));
  await page.getByRole('button', { name: '先看教學' }).click();
  for (let step = 1; step <= 7; step++) {
    for (let i = 0; i < 60; i++) {
      await page.clock.runFor(200);
      const ready = await page.evaluate(() => {
        const g = window.__game;
        return !g.director.busy && (g.isMyTurn() || g.engine.phase === 'game_over');
      });
      if (ready) break;
    }
    assert.ok(
      (await page.locator('.round-info').textContent()).includes(`${step} / 7`),
      `${name} 第 ${step} 步`,
    );
    await page.waitForTimeout(350);
    await checkLayout(page, `${name} 教學第 ${step} 步`);
    if (step === 3 || step === 6) await page.screenshot({ path: `artifacts/${name}-tutorial-${step}.png` });
    if (step === 3) await page.locator('.deck').click();
    else {
      if (step === 6) await page.locator('.last').click({ force: true });
      await page.locator('.hand .usable').click({ position: { x: 14, y: 24 } });
      if (step === 4) await page.locator('dialog.choice').getByRole('button', { name: '黃' }).click();
    }
  }
  await page.clock.runFor(6000);
  await page.getByText('教學完成').waitFor();
  assert.ok((await page.locator('dialog .ribbon').count()) > 0, '完成教學有彩帶');
  await page.waitForTimeout(900);
  await page.screenshot({ path: `artifacts/${name}-tutorial-done.png` });
  assert.equal(await stats(), null, '教學不計戰績');
  await page.getByRole('button', { name: '開始第一場' }).click();
  await page.getByText('第一場先用基本規則').waitFor();
  await page.screenshot({ path: `artifacts/${name}-first-setup.png` });
  await page.getByRole('button', { name: '返回' }).click();
  assert.equal(await page.getByRole('button', { name: '先看教學' }).count(), 0, '看過教學就不再主推');

  // 牌局進行到一半去看教學，回來仍可繼續
  await page.getByRole('button', { name: '開始遊戲' }).click();
  await page.getByRole('button', { name: '開始對戰' }).click();
  await page.clock.runFor(1500);
  await page.locator('.tools .icon').last().click();
  await page.getByRole('button', { name: '回主選單' }).click();
  await page.getByRole('button', { name: '教學' }).click();
  await page.locator('.tools .icon').last().click();
  await page.getByRole('button', { name: '跳過教學' }).click();
  await page.getByRole('button', { name: '繼續牌局' }).click();
  assert.equal(await page.locator('.seat').count(), 2, '第一場 2 個對手');

  // 關掉分頁再打開，牌局接續；打完第一場後介紹進階規則
  const hand = () => page.locator('.hand .card').evaluateAll((els) => els.map((e) => e.dataset.uid).join());
  await page.locator('.tools .icon').last().click();
  await page.clock.runFor(3000);
  const before = await hand();
  await page.reload();
  await page.getByRole('button', { name: '繼續牌局' }).click();
  await page.waitForTimeout(400);
  assert.equal(await hand(), before, '重新整理後手牌相同');
  await checkLayout(page, `${name} 接續牌局`);
  await playRound(page, name);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `artifacts/${name}-first-result.png` });
  assert.equal(
    await page.evaluate(() => localStorage.getItem('hue-party:game:v1')),
    'null',
    '打完就清掉存檔',
  );
  // 直接再來一場，或先回主選單（還重新整理）再開局，都會看到介紹
  if (touch) {
    await page.locator('dialog.result').getByRole('button', { name: '主選單' }).click();
    await page.reload();
    await page.getByRole('button', { name: '開始遊戲' }).click();
  } else await page.getByRole('button', { name: '再來一場' }).click();
  await page.getByText('第一場完成').waitFor();
  assert.ok(await page.getByText('同號連出').locator('xpath=ancestor::label//input').isChecked());
  await page.screenshot({ path: `artifacts/${name}-second-setup.png` });
  assert.deepEqual(errors, [], name);
  await context.close();
}

/** 外觀解鎖、經驗值結算、特效與音效。 */
async function rewards(reduced) {
  const name = reduced ? '減少動態' : '特效';
  const { page, errors, context } = await open({ width: 1280, height: 720 }, false, {
    'hue-party:settings:v1': JSON.stringify({ reducedMotion: reduced, tutorialSeen: true }),
    'hue-party:stats:v1': JSON.stringify({
      xp: 90,
      roundsPlayed: 3,
      bestCombo: 2,
      unlocked: ['stack_master', 'first_combo'],
    }),
  });
  await page.getByRole('button', { name: '外觀' }).click();
  assert.equal(await page.locator('.looks input:disabled').count(), 7, '未解鎖的不能選');
  await page.locator('.looks input[value="night"]').check();
  await page.waitForTimeout(200);
  if (!reduced) await page.screenshot({ path: 'artifacts/desktop-9-looks.png' });
  await page.locator('dialog').getByRole('button', { name: '關閉' }).click();
  await page.reload();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.table), 'night', '牌桌主題有存檔');

  await page.getByRole('button', { name: '開始遊戲' }).click();
  await page.getByRole('button', { name: '開始對戰' }).click();
  await page.clock.runFor(1500);
  const take = (hands, current, rules = {}) =>
    page.evaluate(
      ([hands, current, rules]) => {
        const g = window.__game;
        g.pause();
        g.director.fastForward();
        const e = g.engine;
        let uid = 900 + Math.floor(Math.random() * 1e6);
        const card = ([color, rank]) => ({ color, rank, uid: uid++ });
        Object.assign(e, {
          current,
          direction: 1,
          pendingDraw: 0,
          drawnCard: null,
          comboRank: null,
          comboSteps: 1,
          lastVulnerable: null,
          currentColor: 'red',
          phase: 'playing',
        });
        Object.assign(e.rules, rules);
        e.discard = [card(['red', '5'])];
        hands.forEach((h, i) => {
          e.players[i].hand = h.map(card);
        });
        e.popEvents();
        g.director.enqueue([], [], g.view());
        window.__sounds.length = window.__pans.length = 0;
      },
      [hands, current, rules],
    );
  const count = (sel) => page.locator(sel).count();
  const filler = [
    ['yellow', '1'],
    ['yellow', '2'],
    ['yellow', '3'],
  ];

  // 連出三張：印章、粒子、逐次升高的音
  await take(
    [
      [
        ['red', '4'],
        ['blue', '4'],
        ['green', '4'],
        ['blue', '1'],
        ['blue', '2'],
      ],
    ],
    0,
  );
  await page.locator('.hand .usable').first().click();
  await page.clock.runFor(460);
  assert.equal((await count('.fx .bit')) > 0, !reduced, `${name}：粒子`);
  await page.locator('.hand .usable').first().click();
  assert.equal(await count('.fx .stamp'), reduced ? 0 : 1, `${name}：COMBO 印章`);
  await page.waitForTimeout(320);
  if (!reduced) await page.screenshot({ path: 'artifacts/desktop-10-combo.png' });
  else assert.ok((await page.locator('.banner').textContent()).includes('COMBO ×2'));
  await page.clock.runFor(460);
  await page.locator('.hand .usable').first().click();
  const heard = await page.evaluate(() => window.__sounds);
  const combo = heard.filter((s) => Math.abs(s.sec - 0.44) < 0.005).map((s) => s.rate);
  assert.equal(combo.length, 2, `連出音效 ${JSON.stringify(heard)}`);
  assert.ok(combo[1] > combo[0], 'COMBO 音高遞增');

  // 對手插隊：印章，且聲音偏向座位那一側
  await take(
    [
      filler,
      filler,
      [
        ['green', '9'],
        ['green', '8'],
      ],
      [
        ['red', '5'],
        ['blue', '6'],
        ['blue', '7'],
      ],
    ],
    1,
    { jumpIn: true },
  );
  await page.evaluate(() => {
    const g = window.__game;
    g.engine.play(3, g.engine.players[3].hand[0]);
    g.sync();
  });
  assert.equal(await count('.fx .stamp'), reduced ? 0 : 1, `${name}：插隊印章`);
  assert.ok(
    await page.evaluate(() => window.__pans.length > 0 && window.__pans.every((p) => p.value > 0)),
    '右側對手在右聲道',
  );
  await page.waitForTimeout(320);
  if (!reduced) await page.screenshot({ path: 'artifacts/desktop-11-jump.png' });

  // 玩家獲勝：彩帶、經驗值與升級
  await take([[['red', '9']], filler, filler, filler], 0);
  await page.evaluate(() => window.__game.resume());
  await page.locator('.hand .usable').first().click();
  await page.clock.runFor(4000);
  await page.locator('dialog.result').waitFor();
  assert.equal((await count('dialog.result .ribbon')) > 0, !reduced, `${name}：彩帶`);
  assert.ok((await page.locator('.gains').textContent()).includes('升級'));
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `artifacts/desktop-12-win${reduced ? '-reduced' : ''}.png` });
  assert.equal(await count('.fx .bit, .fx .stamp'), 0, '特效播完會移除');
  assert.deepEqual(errors, [], name);
  await context.close();
}

const JOBS = {
  desktop: () =>
    playthrough('desktop', { width: 1280, height: 720 }, false, {
      mode: 'classic',
      jumpIn: true,
      sevenZero: true,
    }),
  wide: () => playthrough('wide', { width: 1920, height: 1080 }, false, { aiCount: 3, mode: 'quick' }),
  phone: () => playthrough('phone', { width: 375, height: 667 }, true, { sevenZero: true }),
  'phone-tall': () =>
    playthrough('phone-tall', { width: 412, height: 915 }, true, { aiCount: 2, mode: 'elimination' }),
  landscape: () => playthrough('landscape', { width: 844, height: 390 }, true, { mode: 'quick' }),
  tablet: () => playthrough('tablet', { width: 768, height: 1024 }, true, { mode: 'elimination' }),
  interactions,
  'tutorial-desktop': () => tutorial('desktop', { width: 1280, height: 720 }, false),
  'tutorial-phone': () => tutorial('phone', { width: 375, height: 667 }, true),
  'tutorial-phone-small': () => tutorial('phone-small', { width: 320, height: 568 }, true),
  'tutorial-landscape': () => tutorial('landscape', { width: 844, height: 390 }, true),
  'tutorial-landscape-small': () => tutorial('landscape-small', { width: 667, height: 375 }, true),
  'tutorial-tablet': () => tutorial('tablet', { width: 768, height: 1024 }, true),
  rewards: () => rewards(false),
  'rewards-reduced': () => rewards(true),
};
const picked = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(JOBS);
const results = await Promise.allSettled(picked.map((name) => JOBS[name]()));
await browser.close();
server.close();
let failed = 0;
results.forEach((r, i) => {
  if (r.status === 'fulfilled') return;
  failed += 1;
  console.error(`✗ ${picked[i]}：${r.reason?.message ?? r.reason}`);
});
console.log(`瀏覽器試玩：${results.length - failed} / ${results.length} 通過`);
process.exit(failed ? 1 : 0);
