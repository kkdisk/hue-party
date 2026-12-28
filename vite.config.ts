import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export default defineConfig({
  // 相對路徑：部署在 https://<user>.github.io/hue-party/ 子路徑也能載入資源
  base: './',
  // 遊戲本體、遊戲實驗室和連線測試各一頁
  build: { rolldownOptions: { input: ['index.html', 'lab.html', 'nettest.html'] } },
  define: { __APP_VERSION__: JSON.stringify(version) },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
});
