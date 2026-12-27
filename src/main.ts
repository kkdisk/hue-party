import './style.css';
import { GameController } from './app/controller';
import { loadSettings, loadStats, openStore, saveSettings, saveStats } from './app/storage';
import type { GameConfig } from './game/config';
import type { DialogHandle } from './ui/dom';
import {
  helpDialog,
  menuScreen,
  pauseDialog,
  resultDialog,
  settingsDialog,
  setupScreen,
  statsDialog,
} from './ui/screens';
import { Sound } from './ui/sound';
import { TableScreen } from './ui/table';

const root = document.querySelector<HTMLElement>('#app')!;
const store = openStore();
const settings = loadSettings(store, matchMedia('(prefers-reduced-motion: reduce)').matches);
const game = new GameController(loadStats(store));
const sound = new Sound();
const persist = () => saveSettings(store, settings);
const table = new TableScreen(game, settings, sound, { pause, saveSettings: persist });

let pauseMenu: DialogHandle | null = null;
let result: DialogHandle | null = null;

const atTable = () => table.el.isConnected;
const openSettings = () =>
  settingsDialog(settings, () => {
    table.syncTools();
    persist();
  });

function show(screen: HTMLElement): void {
  root.replaceChildren(screen);
  scrollTo(0, 0);
}

function menu(): void {
  const live = game.engine !== null && game.engine.phase !== 'game_over';
  show(
    menuScreen({
      start: () => show(setupScreen(settings.lastConfig, start, menu)),
      resume: live
        ? () => {
            show(table.el);
            game.resume();
          }
        : null,
      stats: () => statsDialog(game.stats),
      settings: openSettings,
      help: helpDialog,
    }),
  );
}

function start(config: GameConfig): void {
  settings.lastConfig = config;
  persist();
  table.reset();
  show(table.el);
  game.newGame(config);
}

function pause(): void {
  if (pauseMenu || result || !atTable()) return;
  game.pause();
  const close = () => {
    pauseMenu?.close();
    pauseMenu = null;
  };
  pauseMenu = pauseDialog({
    resume: () => {
      close();
      game.resume();
    },
    settings: openSettings,
    help: helpDialog,
    menu: () => {
      close();
      table.closeForMenu();
      menu();
    },
  });
}

game.onStatsChanged = () => saveStats(store, game.stats);
game.onRoundOver = () => {
  const close = () => {
    result?.close();
    result = null;
  };
  result = resultDialog(game.engine!, {
    next: () => {
      const over = game.engine!.phase === 'game_over';
      close();
      if (over) start(settings.lastConfig);
      else game.nextRound();
    },
    menu: () => {
      close();
      game.pause(); // 從主選單「繼續牌局」時會再顯示結算
      menu();
    },
  });
};

addEventListener('keydown', (ev) => {
  sound.unlock();
  if (!atTable() || document.querySelector('dialog[open]')) return;
  if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.repeat) return;
  // 用 Tab 移到按鈕上時，Enter / Space 交給按鈕自己處理
  if ((ev.key === 'Enter' || ev.key === ' ') && document.activeElement instanceof HTMLButtonElement) return;
  if (table.handleKey(ev.key)) ev.preventDefault();
});
addEventListener('pointerdown', () => sound.unlock());
// 滑鼠或觸控點過的按鈕不保留焦點，之後的快捷鍵才不會誤觸它
addEventListener('click', (ev) => {
  if (ev.detail > 0 && document.activeElement instanceof HTMLButtonElement && atTable())
    document.activeElement.blur();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pause();
});

// 供自動化試玩使用（?dev）
if (new URLSearchParams(location.search).has('dev')) Object.assign(window, { __game: game });

menu();
