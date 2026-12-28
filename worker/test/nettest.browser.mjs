// 用真的瀏覽器測連線測試頁：一位房主加三台裝置，中繼站在本機模擬。需要先在專案根目錄 npm run build。
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestHarness } from 'wrangler';

const root = new URL('../../', import.meta.url);
const { chromium, devices } = createRequire(new URL('package.json', root))('playwright-core');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const web = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  try {
    const body = await readFile(new URL(`dist${pathname}`, root));
    res.writeHead(200, { 'content-type': TYPES[extname(pathname)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((ok) => web.listen(0, '127.0.0.1', ok));
const origin = `http://127.0.0.1:${web.address().port}`;
const harness = createTestHarness({
  workers: [
    {
      configPath: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)),
      vars: { ALLOWED_ORIGINS: origin },
    },
  ],
});
const relay = (await harness.listen()).url;
const browser = await chromium.launch({ channel: 'chrome' });
const artifacts = fileURLToPath(new URL('artifacts/', root));
mkdirSync(artifacts, { recursive: true });

const errors = [];
async function open(url, options = {}) {
  const context = await browser.newContext(options);
  context.setDefaultTimeout(10_000);
  // 網頁固定連 8787；測試用的中繼站是隨機連接埠，避免和正在開發的撞在一起
  await context.addInitScript((port) => {
    const Real = window.WebSocket;
    const { fetch } = window;
    window.WebSocket = class extends Real {
      constructor(target, protocols) {
        super(target.replace(':8787', `:${port}`), protocols);
      }
    };
    window.fetch = (target, init) => fetch(String(target).replace(':8787', `:${port}`), init);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text) => void (window.__copied = text) },
    });
  }, relay.port);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url);
  return page;
}
const state = (page, text) => page.locator('.link-state', { hasText: text }).waitFor();
const press = (page, name) => page.getByRole('button', { name }).click();
const copied = (page) => page.evaluate(() => window.__copied);

try {
  const host = await open(`${origin}/nettest.html`, { viewport: { width: 1280, height: 900 } });
  await press(host, '開測試房');
  await state(host, '房間開好了');
  await press(host, '複製連結');
  const link = await copied(host);
  assert.match(link, /\/nettest\.html#join=[\w-]{22}\.[\w-]{22}$/);

  const small = { ...devices['iPhone SE'], viewport: { width: 320, height: 568 } };
  const guests = await Promise.all(
    [small, devices['Pixel 7'], { viewport: { width: 1024, height: 768 } }].map(async (options) => {
      const page = await open(link, options);
      assert.equal(new URL(page.url()).hash, '', '讀完就從網址列移除');
      await press(page, '加入測試');
      await state(page, '已經和房主連上了');
      return page;
    }),
  );
  const [phone, android, computer] = guests;
  await state(host, '3 台裝置');
  for (const kind of ['iPhone', 'Android']) await host.locator('.device', { hasText: kind }).waitFor();

  // 三件事同時測：連續加入、重新整理接回、網址不完整
  await Promise.all([
    (async () => {
      await press(phone, '連續加入 10 次');
      await phone.getByRole('button', { name: '再測 10 次' }).waitFor({ timeout: 30_000 });
      await phone.locator('#mine', { hasText: '成功 10／10 次' }).waitFor();
      assert.match(await phone.locator('#mine').textContent(), /中斷 0 次/, '主動重新加入不算中斷');
      await host.locator('.device', { hasText: '成功 10／10 次' }).waitFor();
    })(),
    (async () => {
      const name = await android.locator('h2', { hasText: '的結果' }).textContent();
      await android.reload();
      await state(android, '已經和房主連上了');
      await android.locator('h2', { hasText: name }).waitFor();
    })(),
    (async () => {
      const broken = await open(`${link.slice(0, -4)}AAAA`);
      await press(broken, '加入測試');
      await state(broken, '加入網址不完整');
      await host.locator('.device', { hasText: '加入網址不完整' }).waitFor();
      await broken.context().close();
    })(),
  ]);

  // 模擬鎖屏：頁面隱藏一段時間再回來
  await computer.evaluate(async () => {
    const show = (value) => {
      Object.defineProperty(document, 'visibilityState', { value, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    show('hidden');
    await new Promise((ok) => setTimeout(ok, 5200));
    show('visible');
  });
  await computer.locator('#mine', { hasText: '離開後接回：成功 1／1 次' }).waitFor();

  await host.reload();
  await state(host, '3 台裝置');
  await Promise.all(guests.map((page) => state(page, '已經和房主連上了')));
  await host.locator('.device', { hasText: '成功 10／10 次' }).waitFor();
  await host.getByLabel('現在用的是哪一種網路？').selectOption('學校 Wi-Fi');
  await press(host, '複製測試結果');
  const text = await copied(host);
  assert.match(text, /學校 Wi-Fi[\s\S]*iPhone[\s\S]*成功 10／10 次/);
  assert.ok(!/\d+\.\d+\.\d+\.\d+/.test(text) && !text.includes(link.split('#join=')[1].slice(0, 22)));

  for (const [name, page] of Object.entries({ host, phone, android, computer })) {
    await page.screenshot({ path: `${artifacts}nettest-${name}.png`, fullPage: true });
    const outside = await page.evaluate(() => {
      const limit = document.querySelector('.sheet').getBoundingClientRect().right - 10;
      const boxes = [...document.querySelectorAll('#stage *')];
      const over = boxes.filter((el) => el.getBoundingClientRect().right > limit).map((el) => el.outerHTML);
      return document.documentElement.scrollWidth > innerWidth ? ['頁面可以橫向捲動', ...over] : over;
    });
    assert.deepEqual(outside, [], `${name} 有東西超出版面`);
  }

  // 同一個房主開了第二個分頁：舊的停下來並說明原因，不會互相搶
  const second = await host.context().newPage();
  const saved = await host.evaluate(() => ({ ...sessionStorage }));
  await second.addInitScript((data) => {
    for (const [k, v] of Object.entries(data)) sessionStorage.setItem(k, v);
  }, saved);
  await second.goto(`${origin}/nettest.html`);
  await state(second, '房間開好了');
  await state(host, '另一個分頁');

  // 中繼站整個連不上時，說得出原因
  await harness.close();
  await state(phone, '連不到中繼站');
  assert.deepEqual(errors, []);
  console.log('連線測試頁：通過');
} finally {
  await browser.close();
  web.close();
  await harness.close().catch(() => {});
}
process.exit(0);
