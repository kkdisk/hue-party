// 瀏覽器測試共用：提供 dist/ 網頁、本機模擬的 Worker，以及互相獨立的瀏覽器環境。
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './helpers.mjs';

const root = new URL('../../', import.meta.url);
export const { chromium, devices } = createRequire(new URL('package.json', root))('playwright-core');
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
export const origin = `http://127.0.0.1:${web.address().port}`;
export const { harness, url: relay } = await startServer({ ALLOWED_ORIGINS: origin });
export const browser = await chromium.launch({ channel: 'chrome' });
export const artifacts = fileURLToPath(new URL('artifacts/', root));
mkdirSync(artifacts, { recursive: true });

export const errors = [];
export async function open(url, { settings, ...options } = {}) {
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
  if (settings)
    await context.addInitScript(
      (value) => localStorage.setItem('hue-party:settings:v1', value),
      JSON.stringify(settings),
    );
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url);
  return page;
}
export const press = (page, name) => page.getByRole('button', { name }).click();
export const copied = (page) => page.evaluate(() => window.__copied);

export async function stop() {
  await browser.close();
  web.close();
  await harness.close().catch(() => {});
}
