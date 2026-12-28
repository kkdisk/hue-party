// 房間流程：從主選單進入、輸入房號、斷線代打、房主離開，以及各種螢幕的版面。需要先在專案根目錄 npm run build。
import assert from 'node:assert/strict';
import { artifacts, devices, errors, open, origin, press, stop } from './browser.mjs';

const text = (page, selector, value) => page.locator(selector, { hasText: value }).first().waitFor();
/** 超出畫面寬度，或互相蓋住的座位。 */
const layoutProblems = (page) =>
  page.evaluate(() => {
    const problems = document.documentElement.scrollWidth > innerWidth ? ['頁面可以橫向捲動'] : [];
    const boxes = [
      ...document.querySelectorAll('.seat, .seat .absent:not([hidden]), .status, .actions .btn'),
    ];
    for (const el of boxes) {
      const r = el.getBoundingClientRect();
      if (r.width && (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1))
        problems.push(`${el.className} 超出畫面`);
    }
    for (const el of document.querySelectorAll('.seat .name'))
      if (el.getBoundingClientRect().width < 24) problems.push(`${el.textContent} 的名字看不到`);
    const badges = [...document.querySelectorAll('.seat .absent:not([hidden])')].map((el) =>
      el.getBoundingClientRect(),
    );
    badges.forEach((a, i) => {
      if (
        badges
          .slice(i + 1)
          .some((b) => a.right > b.left && b.right > a.left && a.bottom > b.top && b.bottom > a.top)
      )
        problems.push('連線標示互相蓋住');
    });
    return problems;
  });

try {
  const settings = { animSpeed: 2.5, muted: true };
  const screens = {
    portrait: devices['iPhone SE'],
    landscape: devices['iPhone SE landscape'],
    tablet: devices['iPad Mini'],
    desktop: { viewport: { width: 1280, height: 720 } },
  };
  const [host, landscape, tablet, desktop] = await Promise.all(
    Object.values(screens).map((options) => open(`${origin}/index.html`, { ...options, settings })),
  );
  const pages = { portrait: host, landscape, tablet, desktop };
  await Promise.all(Object.values(pages).map((page) => press(page, '一起玩（beta）')));
  await host.getByLabel('你的暱稱').fill('一二三四五六七八九十甲乙');
  await press(host, '開房間');
  await host.locator('.code', { hasText: /\d{3} \d{3}/ }).waitFor();
  const code = await host.locator('.code').textContent();

  const guests = [landscape, tablet, desktop];
  await guests[0].getByLabel('或輸入朋友的房號').fill('12');
  await press(guests[0], '🙋 加入');
  await text(guests[0], '[role=alert]', '6 個數字');
  await Promise.all(
    guests.map(async (page, i) => {
      await page.getByLabel('你的暱稱').fill(`玩家名字很長第${i + 1}號`);
      await page.getByLabel('或輸入朋友的房號').fill(code);
      await press(page, '🙋 加入');
      await text(page, '.party', '等房主同意');
    }),
  );
  for (let left = 3; left > 0; left--) {
    await press(host, '同意').catch(() => host.getByRole('button', { name: '同意' }).first().click());
    await host.waitForFunction(
      (n) =>
        [...document.querySelectorAll('.party .people .btn')].filter((b) => b.textContent === '同意')
          .length === n,
      left - 1,
    );
  }
  await host.getByText('村規和電腦難度').click();
  for (const [name, page] of Object.entries(pages)) {
    assert.deepEqual(await layoutProblems(page), [], `${name} 等候室`);
    await page.screenshot({ path: `${artifacts}room-lobby-${name}.png`, fullPage: true });
  }
  await host.locator('.segments label', { hasText: /^2$/ }).last().click();
  await press(host, '開始');
  await Promise.all(Object.values(pages).map((page) => page.locator('.table .hand .card').first().waitFor()));
  await Promise.all(Object.values(pages).map((page) => page.locator('.clock').waitFor())); // 全桌都看得到倒數

  // 開局後房號失效
  const late = await open(`${origin}/index.html?party`, { settings });
  await late.getByLabel('或輸入朋友的房號').fill(code);
  await press(late, '🙋 加入');
  await text(late, '[role=alert]', '找不到這個房號');
  await late.context().close();

  // 一位關掉網頁：先顯示斷線，15 秒後代打
  const room = await tablet.evaluate(() => sessionStorage.getItem('hue-party:party:v1'));
  await tablet.goto(`${origin}/architecture.html`);
  await text(host, '.absent', '斷線');
  // 房主按離開：座位馬上代打，由下一位當房主
  await host.keyboard.press('Escape');
  await press(host, '離開房間');
  await host.locator('.menu').waitFor();
  // 三台同時加入，先到的人接手
  const leader = await Promise.any(
    [landscape, desktop].map((page) => text(page, '.hint', '由你當房主').then(() => page)),
  );
  await text(desktop, '.absent', '代打');
  await desktop.waitForFunction(
    () =>
      [...document.querySelectorAll('.absent')].filter((el) => el.textContent.includes('代打')).length === 2,
    null,
    { timeout: 25_000 },
  );
  for (const [name, page] of Object.entries({ landscape, desktop })) {
    assert.deepEqual(await layoutProblems(page), [], `${name} 牌桌`);
    await page.screenshot({ path: `${artifacts}room-table-${name}.png` });
  }
  await landscape.setViewportSize({ width: 375, height: 667 });
  assert.deepEqual(await layoutProblems(landscape), [], '直式牌桌');
  await landscape.screenshot({ path: `${artifacts}room-table-portrait.png` });

  // 回來就拿回座位
  await tablet.goto(`${origin}/index.html?party`);
  assert.equal(await tablet.evaluate(() => sessionStorage.getItem('hue-party:party:v1')), room);
  await tablet.locator('.table .hand .card').first().waitFor();
  await desktop.waitForFunction(() => [...document.querySelectorAll('.absent:not([hidden])')].length === 1);

  // 新房主在牌局中收到加入申請
  const session = JSON.parse(room);
  const friend = await open(`${origin}/index.html?party#join=${session.room}`, { settings });
  await friend.getByLabel('你的暱稱').fill('晚到的人');
  await press(friend, '加入房間');
  await text(leader, '.hint', '晚到的人 想加入');
  await leader.keyboard.press('Escape');
  await leader.locator('dialog').getByRole('button', { name: '同意' }).click();
  await text(friend, '.party', '下一場就能一起玩');
  await leader.screenshot({ path: `${artifacts}room-menu.png` });
  assert.deepEqual(errors, []);
  console.log('房間流程：通過');
} finally {
  await stop();
}
process.exit(0);
