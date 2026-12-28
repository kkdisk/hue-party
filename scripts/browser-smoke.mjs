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
  assert.ok((await page.locator('.gains .unlock').count()) > 0, `${name} 結算列出新外觀`);
  const wear = await page.locator('.unlock .btn').first().boundingBox();
  assert.ok(wear.y + wear.height <= next.y, `${name} 換上按鈕沒被遮住`);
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
  // 一回到牌桌就先暫停，免得對手在比對前就出 +2
  await page.getByRole('button', { name: '繼續牌局' }).evaluate((el) => {
    el.click();
    window.__game.pause();
  });
  await page.waitForTimeout(400);
  assert.equal(await hand(), before, '重新整理後手牌相同');
  await checkLayout(page, `${name} 接續牌局`);
  await page.evaluate(() => window.__game.resume());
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
      winStreak: 2,
      bestStreak: 2,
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
  assert.ok((await page.locator('dialog.result h2').textContent()).includes('3 連勝'), '結算顯示連勝');
  assert.equal(await page.locator('.seat .score:visible').count(), 0, '一局定勝負不顯示分數');
  // 新外觀直接在結算換上，重新整理後仍在
  const unlock = (label) => page.locator('.unlock', { hasText: label }).locator('.btn');
  await unlock('海洋藍').click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.table), 'ocean', '立即換上牌桌');
  assert.ok(await unlock('海洋藍').isDisabled());
  assert.ok(await unlock('黃金皇冠').isEnabled(), '牌背與牌桌分開選');
  await unlock('黃金皇冠').click();
  const worn = await page.evaluate(() => JSON.parse(localStorage.getItem('hue-party:settings:v1')));
  assert.deepEqual([worn.tableTheme, worn.cardBack], ['ocean', 'gold'], '換上的外觀有存檔');
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `artifacts/desktop-12-win${reduced ? '-reduced' : ''}.png` });
  assert.equal(await count('.fx .bit, .fx .stamp'), 0, '特效播完會移除');
  assert.deepEqual(errors, [], name);
  await context.close();
}

/** P1：規則預設包、手機觸控點兩下出牌、進階規則首次短提示。 */
/** 各種尺寸的主選單：按鈕都在畫面內、夠大、不重疊，實驗室開在新分頁。 */
async function menu() {
  const sizes = [
    [320, 568],
    [375, 667],
    [667, 375],
    [844, 390],
    [768, 1024],
    [1280, 720],
  ];
  const { page, errors, context } = await open({ width: 1280, height: 720 }, false);
  const checkSizes = async (state) => {
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      const problems = await page.evaluate(() => {
        const out = [];
        const root = document.documentElement;
        if (root.scrollWidth > innerWidth || root.scrollHeight > innerHeight) out.push('要捲動才看得完');
        const items = [...document.querySelectorAll('.menu .btn')].map((el) => [
          el.textContent,
          el.getBoundingClientRect(),
        ]);
        items.forEach(([name, r], i) => {
          if (Math.min(r.width, r.height) < 43) out.push(`${name} 太小`);
          for (const [other, q] of items.slice(i + 1))
            if (r.left < q.right && q.left < r.right && r.top < q.bottom && q.top < r.bottom)
              out.push(`${name} 與 ${other} 重疊`);
        });
        return out;
      });
      await page.screenshot({ path: `artifacts/menu-${state}-${width}.png` });
      assert.deepEqual(problems, [], `主選單（${state}）${width}×${height}`);
    }
  };
  await checkSizes('new');
  // 有牌局可以繼續時按鈕最多
  await page.getByRole('button', { name: '開始遊戲' }).click();
  await page.getByRole('button', { name: '開始' }).click();
  await page.locator('.table').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '回主選單' }).click();
  assert.equal(await page.locator('.menu .row .btn').count(), 6);
  await checkSizes('resume');

  const [lab] = await Promise.all([
    page.waitForEvent('popup'),
    page.locator('.menu').getByRole('link', { name: '實驗室' }).click(),
  ]);
  await lab.locator('#refereeStage h3').waitFor();
  assert.ok(await page.locator('.menu').isVisible(), '遊戲分頁停在主選單');
  assert.deepEqual(errors, [], '主選單');
  await context.close();
}

/** 同時開兩個遊戲分頁和實驗室：設定互通，存檔不會互相蓋掉。 */
async function tabs() {
  const { page, errors, context } = await open({ width: 1280, height: 720 }, false, {
    'hue-party:stats:v1': JSON.stringify({ roundsPlayed: 1 }),
  });
  await page.getByRole('button', { name: '開始遊戲' }).click();
  await page.getByRole('button', { name: '開始' }).click();
  await page.locator('.table').waitFor();

  // 真的切換分頁時會自動暫停；自動測試裡兩頁都算看得到，所以自己按
  await page.keyboard.press('Escape');
  await page.locator('dialog.pause').waitFor();

  const other = await context.newPage();
  other.on('pageerror', (e) => errors.push(String(e)));
  await other.goto(url.replace('?dev', 'lab.html'));
  const toggle = other.getByRole('button', { name: '色盲輔助' });
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.ok(await other.locator('.card .mark').first().isVisible(), '實驗室的牌顯示形狀記號');
  await page.waitForFunction(() => document.body.classList.contains('color-blind'));
  assert.equal(await page.locator('.other-tab').count(), 0, '改設定不會中斷牌局');
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('hue-party:settings:v1')));
  assert.equal(kept.lastConfig.mode, 'single', '其他設定還在');

  // 從實驗室回遊戲，接著玩；原本的分頁要停下來
  await other.getByRole('link', { name: '玩遊戲' }).click();
  await other.getByRole('button', { name: '繼續牌局' }).click();
  const save = (p) => p.evaluate(() => localStorage.getItem('hue-party:game:v1'));
  const before = await save(page);
  for (let i = 0; i < 40 && (await save(other)) === before; i++) {
    const deck = other.locator('.deck');
    if (await deck.isEnabled()) await deck.click({ force: true });
    await other.clock.runFor(500);
  }
  const latest = await save(other);
  assert.notEqual(latest, before, '第二個分頁有新進度');
  await page.locator('.other-tab').waitFor();
  await page.screenshot({ path: 'artifacts/desktop-other-tab.png' });
  await page.keyboard.press('Escape');
  await page.clock.runFor(20_000);
  assert.equal(await page.locator('.other-tab').count(), 1, '不能跳過提示');
  assert.equal(await save(page), await save(other), '舊分頁不會再寫入');

  await other.close();
  const newest = await save(page);
  await page.getByRole('button', { name: '在這裡繼續玩' }).click();
  await page.getByRole('button', { name: '繼續牌局' }).waitFor();
  assert.equal(await save(page), newest, '讀到最新的存檔');
  assert.equal(await page.locator('.other-tab').count(), 0);
  assert.deepEqual(errors, [], '多個分頁');
  await context.close();
}

/** 從「玩法」打開架構圖解，並把小測驗做完。 */
async function guide(name, viewport, touch) {
  const { page, errors, context } = await open(viewport, touch);
  await page.getByRole('button', { name: '玩法' }).click();
  const link = page.locator('dialog.help .guide-link');
  await link.scrollIntoViewIfNeeded();
  assert.ok((await link.boundingBox()).height >= 44, '圖解入口夠大');
  await page.screenshot({ path: `artifacts/${name}-guide-link.png` });
  const [doc] = await Promise.all([page.waitForEvent('popup'), link.click()]);
  doc.on('pageerror', (e) => errors.push(String(e)));
  await doc.waitForLoadState();
  assert.ok(doc.url().endsWith('/architecture.html'));
  assert.ok(
    await doc.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    '圖解頁不會橫向捲動',
  );

  // 點卡片要跳到有亮著這張卡片的步驟
  for (const id of ['node-ui', 'node-app', 'node-game', 'node-store']) {
    await doc.locator('.step-btn[data-mode="all"]').click();
    await doc.locator(`#${id}`).click();
    assert.equal(await doc.locator(`#${id}.dimmed`).count(), 0, `${id} 不會變暗`);
  }

  const pick = (label) => doc.locator('.quiz').getByRole('button', { name: label }).click();
  await pick('規則裁判室');
  assert.match(await doc.locator('.feedback').first().textContent(), /不是喔/);
  for (const label of ['畫面與音效組', '算出過了', '比較會挑牌']) await pick(label);
  assert.match(await doc.locator('#quizScore').textContent(), /有 2 題一次就答對/);
  await doc.screenshot({ path: `artifacts/${name}-guide.png`, fullPage: true });
  await pick('再玩一次');
  assert.equal(await doc.locator('#quizEnd').isVisible(), false);
  for (const label of ['畫面與音效組', '算出過了', '比較會挑牌']) await pick(label);
  assert.match(await doc.locator('#quizScore').textContent(), /全部一次答對/);

  // 遊戲實驗室：從圖解頁進入，答完一輪
  await doc.getByRole('link', { name: '遊戲實驗室' }).click();
  await doc.waitForURL('**/lab.html');
  const lab = doc.locator('#refereeStage');
  let correct = 0;
  for (let i = 1; i <= 10; i++) {
    assert.match(await lab.locator('h3').textContent(), new RegExp(`第 ${i} / 10 題`));
    const yes = lab.getByRole('button', { name: '可以出' });
    const { bottom, high } = await yes.evaluate((el) => ({
      bottom: el.getBoundingClientRect().bottom + scrollY,
      high: innerHeight,
    }));
    assert.ok(bottom <= high, `第 ${i} 題不用捲動就能作答`);
    if (i === 8) await doc.screenshot({ path: `artifacts/${name}-lab-ask.png` });
    await yes.click();
    correct += await lab.locator('.verdict.right').count();
    assert.ok(
      await doc.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      '實驗室不會橫向捲動',
    );
    const next = lab.getByRole('button', { name: i < 10 ? '下一題' : '看成績' });
    assert.ok(await next.evaluate((el) => el === document.activeElement), '鍵盤可以直接按下一題');
    if (i === 8) await doc.screenshot({ path: `artifacts/${name}-lab-reply.png` });
    await next.click();
  }
  assert.equal(correct, 5, '全部選「可以出」剛好對一半');
  assert.match(await lab.locator('h3').textContent(), /答對 5 \/ 10/);
  assert.equal(await lab.locator('.dots .right').count(), 5);
  assert.equal(await lab.locator('.review li').count(), 5, '列出判錯的 5 題');
  assert.match(await lab.locator('.review li').first().textContent(), /正確答案是「不行」/);
  await doc.screenshot({ path: `artifacts/${name}-lab-review.png`, fullPage: true });
  await lab.getByRole('button', { name: '再試一次' }).click();
  assert.equal(await lab.locator('.dots .right, .dots .wrong').count(), 0);
  for (let i = 1; i <= 10; i++) {
    await lab.getByRole('button', { name: '不行' }).click();
    await lab.getByRole('button', { name: i < 10 ? '下一題' : '看成績' }).click();
  }
  await lab.getByRole('button', { name: '再玩一輪' }).click();
  assert.match(await lab.locator('h3').textContent(), /第 1 \/ 10 題/);

  // 裁判的題號：同號碼同一輪題目，答到一半也能換
  const referee = doc.locator('#referee');
  const roundNumber = referee.getByLabel('題號');
  const question = () => lab.locator('figure b').allTextContents();
  await roundNumber.fill('25');
  await roundNumber.press('Enter');
  const asked = await question();
  assert.equal(
    await roundNumber.evaluate((el) => el === document.activeElement),
    false,
    '出題後收起手機鍵盤',
  );
  await lab.getByRole('button', { name: '可以出' }).click();
  await lab.getByRole('button', { name: '下一題' }).click();
  await roundNumber.fill('0');
  await referee.getByRole('button', { name: '出這題' }).click();
  assert.match(await doc.locator('#roundNumberNote').textContent(), /1 到 999/);
  assert.match(await lab.locator('h3').textContent(), /第 2 \/ 10 題/, '題號打錯不會中斷這一輪');
  await roundNumber.fill('25');
  await referee.getByRole('button', { name: '出這題' }).click();
  assert.match(await lab.locator('h3').textContent(), /第 1 \/ 10 題/);
  assert.deepEqual(await question(), asked, '同題號是同一輪題目');
  await doc.screenshot({ path: `artifacts/${name}-lab-round.png` });

  // 看電腦怎麼想：猜牌、看計分、換難度、想 100 次
  const cpu = doc.locator('#thinkingStage');
  const press = (label) => cpu.getByRole('button', { name: label, exact: true }).click();
  await press('下一位只剩 2 張');
  await press('困難');
  assert.equal(await cpu.locator('.cpu-hand button').count(), 5);
  assert.equal(await cpu.locator('.scores').count(), 0, '猜之前不公布分數');
  await cpu.locator('.cpu-hand button:enabled').first().click();
  assert.equal(await cpu.locator('.scores > li').count(), 5);
  assert.match(await cpu.locator('.scores > .chosen').textContent(), /攔住下一位|反轉方向/);
  await press('讓它想 100 次');
  const sums = await cpu
    .locator('.tally tbody tr')
    .evaluateAll((rows) =>
      rows
        .map((r) => [...r.querySelectorAll('td')].map((c) => Number(c.textContent)))
        .reduce((a, b) => a.map((n, i) => n + b[i])),
    );
  assert.deepEqual(sums, [100, 100, 100], '每種難度都想了 100 次');
  assert.ok(
    await doc.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    '實驗室不會橫向捲動',
  );
  await cpu.screenshot({ path: `artifacts/${name}-lab-think.png` });
  assert.equal(await cpu.locator('.cpu-hand .chosen .tag').count(), 1, '標出電腦選的牌');
  assert.equal(await cpu.locator('.cpu-hand .guessed .tag').count(), 1, '標出你猜的牌');
  const bars = await cpu
    .locator('.tally td')
    .evaluateAll((cells) =>
      cells.every((c) => c.querySelector('.bar').style.getPropertyValue('--share') === `${c.textContent}%`),
    );
  assert.ok(bars, '長條長度和次數一致');
  await press('簡單');
  assert.equal(await cpu.locator('.scores > li').count(), 5, '換難度後用同一手牌重新計分');
  await press('換一手牌');
  assert.equal(await cpu.locator('.scores, .tally').count(), 0);
  await cpu.screenshot({ path: `artifacts/${name}-lab-guess.png` });

  // 題號：同號碼同一手牌，亂填會提醒
  const number = cpu.getByLabel('題號');
  const cards = () => cpu.locator('.scene figure b, .cpu-hand button').allTextContents();
  await number.fill('25');
  await number.press('Enter');
  assert.equal(await number.evaluate((el) => el === document.activeElement), false, '出題後收起手機鍵盤');
  const first = await cards();
  await number.fill('26');
  await press('出這題');
  assert.notDeepEqual(await cards(), first, '換題號會換牌');
  await number.fill('0');
  await press('出這題');
  assert.match(await cpu.locator('#handNumberNote').textContent(), /1 到 999/);
  await number.fill('25');
  await press('出這題');
  assert.deepEqual(await cards(), first, '同題號是同一手牌');
  await cpu.screenshot({ path: `artifacts/${name}-lab-number.png` });

  // 複製連結：打開就是同一題
  // 系統剪貼簿是整台電腦共用的，同時跑的測試會互相蓋掉，所以換成這一頁自己的
  await doc.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text) => void (window.__copied = text) },
    }),
  );
  const copied = async (area) => {
    await area.getByRole('button', { name: '複製連結' }).click();
    await area.getByText('已複製連結').waitFor();
    return doc.evaluate(() => window.__copied);
  };
  await press('普通');
  const [roundUrl, handUrl] = [await copied(referee), await copied(cpu)];
  const askedNow = await question();
  await doc.goto(handUrl);
  assert.deepEqual(await cards(), first, '連結打開同一手牌');
  assert.equal(await cpu.locator('[data-id="normal"]').getAttribute('aria-pressed'), 'true');
  assert.ok(
    await doc
      .locator('#thinking')
      .evaluate((el) => Math.abs(el.getBoundingClientRect().top) < innerHeight / 2),
    '捲到看電腦怎麼想',
  );
  await doc.goto(roundUrl);
  assert.deepEqual(await question(), askedNow, '連結打開同一輪題目');
  assert.deepEqual(errors, [], `${name} 圖解與實驗室`);
  await context.close();
}

async function p1() {
  const { page, errors, context } = await open({ width: 375, height: 667 }, true, {
    'hue-party:settings:v1': JSON.stringify({ tutorialSeen: true, animSpeed: 2.5, touchConfirm: true }),
    'hue-party:stats:v1': JSON.stringify({ roundsPlayed: 1 }),
  });

  // 1. 規則預設包雙向同步
  await page.getByRole('button', { name: '開始遊戲' }).click();
  const presetBtn = (label) => page.locator('.presets button', { hasText: label });
  const ruleChecks = () =>
    page.locator('.toggles input[type="checkbox"]').evaluateAll((els) => els.map((e) => e.checked));
  assert.equal(await presetBtn('派對').getAttribute('aria-pressed'), 'true', '預設為派對');
  assert.equal(await page.locator('.preset-custom').isHidden(), true, '預設不顯示自選');
  await presetBtn('基本').click();
  assert.deepEqual(await ruleChecks(), [false, false, false, false, false, false], '基本全關');
  assert.equal(await presetBtn('基本').getAttribute('aria-pressed'), 'true');
  await presetBtn('混亂全開').click();
  assert.deepEqual(await ruleChecks(), [true, true, true, true, true, true], '混亂全開全開');
  assert.equal(await presetBtn('混亂全開').getAttribute('aria-pressed'), 'true');
  await page.getByText('同號連出').click();
  assert.equal(await presetBtn('基本').getAttribute('aria-pressed'), 'false');
  assert.equal(await presetBtn('派對').getAttribute('aria-pressed'), 'false');
  assert.equal(await presetBtn('混亂全開').getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('.preset-custom').isVisible(), true, '微調後顯示自選');

  // 切回派對再進牌局
  await presetBtn('派對').click();
  await page.getByRole('button', { name: '開始對戰' }).click();
  await page.clock.runFor(1500);

  const rig = (hands, current = 0, extra = {}) =>
    page.evaluate(
      ([hands, current, extra]) => {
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
          wd4Suspect: null,
          wd4Bluffed: false,
          wd4PrevColor: null,
          currentColor: 'red',
          phase: 'playing',
          ...extra,
        });
        e.discard = [card(['red', '5'])];
        hands.forEach((h, i) => {
          e.players[i].hand = h.map(card);
        });
        e.popEvents();
        g.director.enqueue([], [], g.view());
      },
      [hands, current, extra],
    );

  // 2. 手機觸控點兩下出牌
  await rig([
    [
      ['red', '2'],
      ['blue', '2'],
      ['green', '9'],
    ],
  ]);
  const firstUsable = page.locator('.hand .usable').first();
  await firstUsable.tap();
  assert.equal(await page.locator('.hand .card').count(), 3, '點第一下不直接出牌');
  assert.ok(await firstUsable.evaluate((el) => el.classList.contains('armed')), '點第一下選取');
  assert.equal(await firstUsable.getAttribute('aria-pressed'), 'true');
  assert.ok((await page.locator('.status').textContent()).includes('再點一次'), '狀態列提示再點一次');

  // 點空白處取消預選
  await page.locator('.center').tap({ position: { x: 10, y: 10 } });
  assert.equal(await page.locator('.hand .card.armed').count(), 0, '點空白取消預選');
  assert.ok(!(await page.locator('.status').textContent()).includes('再點一次'), '取消後狀態列復原');

  // 連點兩下同一張牌成功打出，並觸發首次「同號連出」短提示
  await firstUsable.tap();
  await firstUsable.tap();
  await page.clock.runFor(600);
  assert.equal(await page.locator('.hand .card').count(), 2, '點兩下成功出牌');
  assert.ok((await page.locator('.hint.coach.show').textContent()).includes('同號連出'), '首次連出提示');
  const tipsAfterCombo = await page.evaluate(
    () => JSON.parse(localStorage.getItem('hue-party:settings:v1')).seenTips,
  );
  assert.ok(tipsAfterCombo.includes('combo'), 'seenTips 記錄 combo');

  // 再次連出不重複提示
  await rig([
    [
      ['red', '4'],
      ['blue', '4'],
      ['green', '9'],
    ],
  ]);
  await page.evaluate(() => document.querySelector('.hint').classList.remove('show', 'coach'));
  await page.locator('.hand .usable').first().tap();
  await page.locator('.hand .usable').first().tap();
  await page.clock.runFor(600);
  assert.equal(await page.locator('.hint.coach.show').count(), 0, '看過的提示不再彈出');

  // 質疑 +4 短提示
  await rig(
    [
      [
        ['blue', '1'],
        ['blue', '2'],
      ],
    ],
    0,
    { pendingDraw: 4, wd4Suspect: 1, wd4Bluffed: true, wd4PrevColor: 'red', currentColor: 'blue' },
  );
  assert.ok((await page.locator('.hint.coach.show').textContent()).includes('質疑 +4'), '首次質疑提示');

  // 關閉「觸控點兩下出牌」後，點一下立刻打出
  await page.locator('.tools .icon').last().click();
  await page.locator('dialog.pause').getByRole('button', { name: '設定' }).click();
  await page.getByText('觸控點兩下出牌').click();
  await page.locator('dialog.settings').getByRole('button', { name: '關閉' }).click();
  await page.locator('dialog.pause').getByRole('button', { name: '繼續' }).click();
  await rig([
    [
      ['red', '3'],
      ['blue', '8'],
    ],
  ]);
  await page.locator('.hand .usable').first().tap();
  await page.clock.runFor(600);
  assert.equal(await page.locator('.hand .card').count(), 1, '關閉確認後點一下即出');

  // 圖解玩法：手機不會橫向捲動，也不列鍵盤快捷鍵
  await page.locator('.tools .icon').last().click();
  await page.locator('dialog.pause').getByRole('button', { name: '玩法' }).click();
  const help = page.locator('dialog.help');
  assert.ok(await help.evaluate((el) => el.scrollWidth <= el.clientWidth), '玩法說明不用橫向捲動');
  assert.ok((await help.locator('.figure .card').count()) > 10, '玩法說明有牌面圖');
  const [box, shut] = [
    await help.boundingBox(),
    await help.getByRole('button', { name: '關閉' }).boundingBox(),
  ];
  assert.ok(shut.y + shut.height <= box.y + box.height, '不用捲到底就能關閉');
  assert.equal(await help.locator('.shortcuts').isVisible(), false, '手機不顯示快捷鍵');
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'artifacts/phone-help.png' });

  assert.deepEqual(errors, [], 'P1 測試');
  await context.close();
}

/** 觸控防誤觸：牌很擠時改點隔壁、牌還在飛時點牌、插隊，以及重新整理後的規則提示。 */
async function touchPlay(name, viewport) {
  const { page, errors, context } = await open(viewport, true, {
    'hue-party:settings:v1': JSON.stringify({ tutorialSeen: true }),
    'hue-party:stats:v1': JSON.stringify({ roundsPlayed: 1 }),
  });
  await page.getByRole('button', { name: '開始遊戲' }).click();
  await page.getByRole('button', { name: '開始對戰' }).click();
  await page.clock.runFor(1500);
  /** 用整副牌裡的牌擺盤面，存檔才還原得了；沒指定的牌留在牌堆。 */
  const rig = async (hands, extra = {}, top = 'red 5') => {
    await page.evaluate(
      ([hands, extra, top]) => {
        const g = window.__game;
        g.pause();
        g.director.fastForward();
        const e = g.engine;
        const deck = [...e.players.flatMap((p) => p.hand), ...e.drawPile, ...e.discard];
        const take = (key) =>
          deck.splice(
            deck.findIndex((c) => `${c.color} ${c.rank}` === key),
            1,
          )[0];
        e.discard = [take(top)];
        e.players.forEach((p, i) => {
          p.hand = (hands[i] ?? ['yellow 1', 'yellow 2', 'yellow 3']).map(take);
        });
        e.drawPile = deck;
        Object.assign(e, {
          current: 0,
          direction: 1,
          pendingDraw: 0,
          drawnCard: null,
          comboRank: null,
          comboSteps: 1,
          lastVulnerable: null,
          wd4Suspect: null,
          currentColor: 'red',
          phase: 'playing',
          ...extra,
        });
        e.popEvents();
        g.director.enqueue([], [], g.view());
      },
      [hands, extra, top],
    );
    // 等手牌移動到定位才點得準
    await page.evaluate(() =>
      Promise.all(
        document
          .querySelector('.hand')
          .getAnimations({ subtree: true })
          .map((a) => a.finished.catch(() => {})),
      ),
    );
  };
  const held = () => page.evaluate(() => window.__game.engine.players[0].hand.length);

  // 直向手機：手牌變多就提早分成兩排，每張都露出夠寬
  const reds = [1, 2, 3, 4, 6, 7, 8, 9].flatMap((n) => [`red ${n}`, `red ${n}`]);
  reds.push('red skip', 'red skip', 'red reverse', 'red reverse');
  if (viewport.height > viewport.width)
    for (let n = 2; n <= 12; n++) {
      await rig([reds.slice(0, n)]);
      const strip = await page.evaluate(() => {
        const [a, b] = [...document.querySelectorAll('.hand .card')].map(
          (el) => new DOMMatrix(el.style.transform).e,
        );
        return b - a;
      });
      assert.ok(strip >= 40, `${name} ${n} 張：露出 ${Math.round(strip)}px`);
    }

  // 預設點一下就出；打開「點兩下出牌」後才需要確認
  await rig([reds.slice(0, 7)]);
  await page.locator('.hand .card').last().tap();
  assert.equal(await held(), 6, '預設點一下就出');
  await page.keyboard.press('Escape');
  await page.locator('dialog.pause').getByRole('button', { name: '設定' }).click();
  await page.getByText('觸控點兩下出牌').click();
  await page.locator('dialog.settings').getByRole('button', { name: '關閉' }).click();
  await page.locator('dialog.pause').getByRole('button', { name: '繼續' }).click();
  for (const n of [7, 10, 14, 20]) {
    await rig([reds.slice(0, n)]);
    // 每張牌露出部分的中央；要在選取之前量，玩家看到的就是這個位置
    const spots = await page.evaluate(() =>
      [...document.querySelectorAll('.hand .card')].map((el) => {
        const r = el.getBoundingClientRect();
        const pts = [];
        for (let x = r.left + 1; x < r.right; x += 2)
          for (let y = r.top + 2; y < r.bottom; y += 4)
            if (document.elementFromPoint(x, y)?.closest('.card') === el) pts.push([x, y]);
        const mid = [0, 1].map((k) => pts.reduce((sum, p) => sum + p[k], 0) / pts.length);
        const far = (p) => Math.hypot(p[0] - mid[0], p[1] - mid[1]);
        return { uid: el.dataset.uid, at: pts.sort((a, b) => far(a) - far(b))[0] };
      }),
    );
    // 從頭依序改點下一張，再從尾巴改點回來
    for (const spot of [...spots, ...spots.toReversed().slice(1)]) {
      await page.touchscreen.tap(...spot.at);
      assert.equal(await held(), n, `${name} ${n} 張：改點別張不會出牌`);
      assert.equal(
        await page.locator('.hand .armed').getAttribute('data-uid'),
        spot.uid,
        `${name} ${n} 張：選到點的牌`,
      );
    }
    await page.waitForTimeout(200);
    if (n === 20) await page.screenshot({ path: `artifacts/${name}-armed.png` });
    await page.touchscreen.tap(...spots[0].at);
    assert.equal(await held(), n - 1, `${name} ${n} 張：同一位置點兩下出牌`);
  }

  // 對手的牌還在飛：畫面沒更新，但引擎已經輪到玩家
  await rig(
    [
      ['red 1', 'red 2', 'red 3'],
      ['red 9', 'blue 1', 'blue 3'],
    ],
    { current: 1, direction: -1 },
  );
  await page.evaluate(() => {
    const g = window.__game;
    g.engine.play(1, g.engine.players[1].hand[0]);
    g.sync();
  });
  assert.ok(await page.evaluate(() => window.__game.director.stale && window.__game.isMyTurn()));
  await page.locator('.hand .card').first().tap({ force: true });
  assert.equal(await held(), 3, '牌還在飛時點一下只會選取');
  assert.equal(await page.locator('.hand .armed').count(), 1, '牌還在飛時也選得到');
  await page.clock.runFor(600);
  assert.equal(await page.locator('.hand .armed').count(), 1, '落地後仍是選取狀態');

  // 插隊：點一下就搶出
  await page.evaluate(() => {
    window.__game.engine.rules.jumpIn = true;
  });
  await rig([['red 5', 'blue 1', 'blue 2']], { current: 1 });
  await page.locator('.hand .usable').tap();
  assert.equal(await held(), 2, '插隊點一下就出');

  // 被 +4 攻擊時重新整理：提示要等回到牌桌才出現
  await rig([['blue 1', 'blue 2']], { pendingDraw: 4, wd4Suspect: 1 }, 'wild wild4');
  await page.evaluate(() => {
    window.__game.onStatsChanged();
    const key = 'hue-party:settings:v1';
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), seenTips: [] }));
  });
  await page.reload();
  await page.clock.runFor(6000);
  const seen = () => page.evaluate(() => JSON.parse(localStorage.getItem('hue-party:settings:v1')).seenTips);
  assert.deepEqual(await seen(), [], '在主選單不會用掉提示');
  await page.getByRole('button', { name: '繼續牌局' }).click();
  assert.ok((await page.locator('.hint.coach.show').textContent()).includes('質疑 +4'), '回到牌桌才提示');
  assert.deepEqual(await seen(), ['challenge']);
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
  menu,
  tabs,
  'guide-desktop': () => guide('desktop', { width: 1280, height: 720 }, false),
  'guide-phone': () => guide('phone', { width: 375, height: 667 }, true),
  p1,
  'touch-phone': () => touchPlay('phone', { width: 375, height: 667 }),
  'touch-phone-small': () => touchPlay('phone-small', { width: 320, height: 568 }),
  'touch-landscape': () => touchPlay('landscape', { width: 844, height: 390 }),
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
// 全部一起開的話，筆電的 CPU 會滿載，點擊和檢查都可能等太久而失敗
const AT_ONCE = 4;
const results = [];
const queue = picked.map((name, i) => [name, i]);
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let job = queue.shift(); job; job = queue.shift())
      [results[job[1]]] = await Promise.allSettled([JOBS[job[0]]()]);
  }),
);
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
