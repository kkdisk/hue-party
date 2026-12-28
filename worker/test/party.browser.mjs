// 兩台裝置只靠點畫面，用本機模擬的雲端裁判打完一局。需要先在專案根目錄 npm run build。
import assert from 'node:assert/strict';
import { artifacts, copied, devices, errors, open, origin, press, stop } from './browser.mjs';

const text = (page, selector, value) => page.locator(selector, { hasText: value }).first().waitFor();
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth > innerWidth);

/** 像玩家一樣點畫面上能點的東西；回傳做了什麼。 */
const step = (page) =>
  page.evaluate(() => {
    if (document.querySelector('dialog.result')) return 'over';
    const click = (selector) => {
      const el = document.querySelector(selector);
      el?.click();
      return Boolean(el);
    };
    if (click('dialog.choice .options .btn')) return 'choose';
    if (click('.btn.last.pulse')) return 'call';
    if (click('.table.my-turn .hand .card.usable')) return 'play';
    if (click('.table.my-turn .actions .btn.blue:not(:disabled)')) return 'pass';
    if (click('.table.my-turn .actions .btn.green:not(:disabled)')) return 'draw';
    return '';
  });

try {
  const settings = { animSpeed: 2.5, muted: true };
  const host = await open(`${origin}/index.html?party`, { ...devices['iPhone SE'], settings });
  await host.getByLabel('你的暱稱').fill('小明');
  await press(host, '開房間');
  await text(host, '.party', '還沒有人加入');
  assert.equal(await host.getByRole('button', { name: '開始' }).isDisabled(), true);
  await press(host, '複製連結');
  const link = await copied(host);
  assert.match(link, /\?party#join=[\w-]{22}$/);
  assert.equal(await overflow(host), false);
  await host.screenshot({ path: `${artifacts}party-lobby.png`, fullPage: true });

  const guest = await open(link, { ...devices['iPad Mini'], settings });
  await guest.getByLabel('你的暱稱').fill('小明');
  // 牌桌程式是另外載入的，畫面出現才代表讀過網址
  assert.equal(new URL(guest.url()).hash, '', '讀完就從網址列移除');
  await press(guest, '加入房間');
  await text(guest, '.party', '等房主同意');
  await press(host, '同意');
  await text(guest, '.party', '加入成功');
  await text(guest, '.people', '小明2'); // 同名自動加上編號
  await press(host, '開始');
  await Promise.all([host, guest].map((page) => page.locator('.table .hand .card').first().waitFor()));
  await Promise.all([text(host, '.seat', '小明2'), text(guest, '.seat', '小明')]);

  const done = { play: 0, draw: 0 };
  let reloads = 0;
  // 牌局是隨機的，長短差很多：看有沒有進展，不看總共多久
  const end = Date.now() + 240_000;
  let moved = Date.now();
  for (let i = 0; ; i++) {
    assert.ok(Date.now() < end, `一局太長：${JSON.stringify(done)}`);
    assert.ok(Date.now() - moved < 20_000, `牌局卡住：${JSON.stringify(done)}`);
    const acts = await Promise.all([step(host), step(guest)]);
    for (const act of acts) if (act) done[act] = (done[act] ?? 0) + 1;
    if (acts.some(Boolean)) moved = Date.now();
    if (acts.every((act) => act === 'over')) break;
    if (reloads < 2 && done.play >= 2 * (reloads + 1)) {
      // 任何人重新整理，都能回到同一張桌子
      const page = [host, guest][reloads++];
      const before = await page.locator('.hand .card').count();
      await page.reload();
      await page.locator('.table .hand .card').first().waitFor();
      assert.ok(Math.abs((await page.locator('.hand .card').count()) - before) <= 4);
    }
    if (i === 12)
      for (const [name, page] of Object.entries({ host, guest })) {
        await page.screenshot({ path: `${artifacts}party-${name}.png` });
        assert.equal(await overflow(page), false, name);
      }
    await new Promise((ok) => setTimeout(ok, 60));
  }
  assert.equal(reloads, 2);
  const titles = await Promise.all(
    [host, guest].map((page) => page.locator('dialog.result h2').textContent()),
  );
  assert.equal(titles.filter((t) => t.includes('奪冠') && t.includes('恭喜')).length, 1, titles.join('｜'));
  assert.equal(await guest.getByRole('button', { name: '再來一場' }).count(), 0, '只有房主能再開');
  await guest.screenshot({ path: `${artifacts}party-result.png` });

  // 再來一場：房主回等候室後再開，另一台自動跟上
  await press(host, '再來一場');
  await press(host, '開始');
  await guest.locator('dialog.result').waitFor({ state: 'detached' });
  await guest.locator('.table .hand .card').first().waitFor();

  // 時間到或離開的選單
  await guest.keyboard.press('Escape');
  await text(guest, 'dialog', '牌局不會暫停');
  await guest.getByRole('button', { name: '離開房間' }).click();
  await guest.locator('.menu').waitFor();
  assert.deepEqual(errors, []);
  console.log(`多人牌局：通過（${JSON.stringify(done)}）`);
} finally {
  await stop();
}
process.exit(0);
