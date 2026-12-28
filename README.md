# 四色派對 Hue Party

打開瀏覽器就能玩的卡牌對戰：同色、同數字就能出牌，搶先出完手牌。單人對 1–5 位電腦，桌機、平板、手機都能玩。

**線上試玩**：https://kkdisk.github.io/hue-party/

- **四種模式**：一局定勝負（預設，幾分鐘一場）、經典（先達目標分數）、快速局（起手 5 張、每回合 12 秒）、淘汰賽（每局手牌最多的人出局）
- **可開關的村規**：同號連出、+2/+4 疊加、質疑 +4、7-0 換手牌、插隊、抽到能出為止
- **三種電腦難度**，只依公開資訊與自己的手牌做決定；五位對手各有頭像和台詞
- **互動教學**：7 個步驟的固定牌局，提示直接顯示在狀態列；不計入戰績與經驗值
- **等級與外觀**：出牌、贏牌、解鎖成就累積經驗值，解鎖 5 種牌背與 5 種牌桌；另有連勝紀錄
- 粒子、COMBO／插隊印章與獲勝彩帶；音效全部即時合成，依座位分左右聲道
- 第一場自動使用基本規則和簡單對手；牌局自動存檔，關掉分頁也能接著玩
- 設定、戰績與成就存在瀏覽器的 localStorage，不需要帳號或伺服器
- 色盲輔助、減少動態效果、完整鍵盤快捷鍵（遊戲內「玩法」有列表）

## 開發

需要 Node.js 22.12 以上。

```sh
npm ci
npm run dev           # http://127.0.0.1:5173/
npm test              # 規則、AI、流程測試
npm run lint
npm run build
npm run test:browser  # 用本機 Chrome 試玩 dist/，截圖在 artifacts/
npm run test:browser -- phone rewards  # 只跑其中幾項
```

推到 `main` 後，GitHub Actions 會測試、打包並部署到 GitHub Pages。

| 路徑 | 內容 |
|---|---|
| `src/game/` | 規則引擎、AI、設定、成就、經驗值、教學劇本（純邏輯，不碰 DOM） |
| `src/app/` | 流程控制、演出佇列、存檔 |
| `src/ui/` | 畫面、卡牌 SVG、特效、音效（`synth.ts` 是純運算的合成器） |
| `lab.html`、`src/lab.ts` | 遊戲實驗室（獨立的一頁，題目和情境在 `src/game/referee.ts`、`src/game/thinking.ts`） |
| `nettest.html`、`src/net/` | 多人連線（開發中，主選單還沒有入口，見[計畫](doc/multiplayer-plan.md)）和連線測試頁 |
| `worker/` | Cloudflare Worker：多人牌局的雲端裁判，直接使用 `src/game/` 的規則；獨立安裝和部署 |
| `tests/fixtures/replays.json` | 由原本的 Python 桌面版錄下的 48 場對戰，用來逐步比對規則與經驗值是否一致 |

多人連線（`/?party`）和連線測試頁要搭配本機的 Worker，需要 Node.js 22.19 以上，不用登入 Cloudflare：

```sh
cd worker
npm ci
npm run dev           # 另開一個終端機執行 npm run dev，再打開 http://127.0.0.1:5173/?party 或 /nettest.html
npm test
npm run test:browser  # 需要先在根目錄 npm run build
npx wrangler deploy   # 部署，需要先 npx wrangler login
```

介面新增中文字後，請重跑 `scripts/subset-fonts.py`，否則新字會用系統字型顯示。

## 系統架構

![四色派對系統架構圖](doc/architecture.svg)

也可以打開[互動版](https://kkdisk.github.io/hue-party/architecture.html)，一步步點選流程動畫或下載 PNG 圖片（原始檔：`public/architecture.html`）。

想動手試試，可以到[遊戲實驗室](https://kkdisk.github.io/hue-party/lab.html)當一次裁判，或看電腦怎麼替每張牌打分數。裡面用的就是遊戲真正的規則引擎和 AI。兩個活動都有題號，全班輸入同一個號碼就會看到同樣的題目；也可以按「複製連結」，把網址直接貼給學生。

## 授權與聲明

- 本作為獨立製作，與任何市售卡牌遊戲的廠商或商標無關；牌面為原創設計。
- QR code 由 [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator)（MIT，Kazuhiko Arase）產生
- 內嵌字型皆為 SIL OFL 1.1（全文在 `public/licenses/`）：
  - Hue Round TC：[jf open 粉圓](https://github.com/justfont/open-huninn-font) 的子集修改版
  - [Fredoka](https://github.com/hafontia/Fredoka-One) 的子集
