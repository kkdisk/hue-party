import './style.css';
import { GameController } from './app/controller';
import { loadSettings, loadStats, openStore, saveSettings, saveStats } from './app/storage';
import type { GameConfig } from './game/config';
import { equipped, gainsBetween, type Progress } from './game/progression';
import { emptyStats } from './game/stats';
import { setCardBack } from './ui/card';
import type { DialogHandle } from './ui/dom';
import { confetti } from './ui/fx';
import {
  helpDialog,
  looksDialog,
  menuScreen,
  pauseDialog,
  resultDialog,
  settingsDialog,
  setupScreen,
  statsDialog,
  tutorialDoneDialog,
} from './ui/screens';
import { Sound } from './ui/sound';
import { TableScreen } from './ui/table';

interface Session {
  game: GameController;
  table: TableScreen;
}

const root = document.querySelector<HTMLElement>('#app')!;
const store = openStore();
const settings = loadSettings(store, matchMedia('(prefers-reduced-motion: reduce)').matches);
const sound = new Sound();
const persist = () => saveSettings(store, settings);

const open = (game: GameController): Session => ({
  game,
  table: new TableScreen(game, settings, sound, { pause, saveSettings: persist }),
});
/** 一般對戰。教學用另一組控制器與牌桌，進行中的牌局和戰績都不受影響。 */
const career = open(new GameController(loadStats(store)));
const { stats } = career.game;
/** 目前在牌桌上的那一組。 */
let active = career;

let pauseMenu: DialogHandle | null = null;
let result: DialogHandle | null = null;
/** 這一局開始時的進度，結算時算出進帳。 */
let mark: Progress;
const markProgress = () => {
  mark = { xp: stats.xp, unlocked: [...stats.unlocked] };
};
markProgress();

const atTable = () => active.table.el.isConnected;

function applyLooks(): void {
  setCardBack(equipped('back', settings.cardBack, stats));
  document.documentElement.dataset.table = equipped('table', settings.tableTheme, stats);
  const felt = getComputedStyle(document.documentElement).getPropertyValue('--felt');
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content = felt.trim();
  active.table.syncTools();
}

const openSettings = () =>
  settingsDialog(settings, () => {
    active.table.syncTools();
    persist();
  });

function show(screen: HTMLElement): void {
  root.replaceChildren(screen);
  scrollTo(0, 0);
}

function menu(): void {
  const { engine } = career.game;
  const live = engine !== null && engine.phase !== 'game_over';
  show(
    menuScreen({
      start: setup,
      resume: live
        ? () => {
            show(career.table.el);
            career.game.resume();
          }
        : null,
      tutorial: startTutorial,
      newcomer: !settings.tutorialSeen && stats.roundsPlayed === 0 && !live,
      xp: stats.xp,
      looks: () =>
        looksDialog(settings, stats, () => {
          applyLooks();
          persist();
        }),
      stats: () => statsDialog(stats),
      settings: openSettings,
      help: helpDialog,
    }),
  );
}

function setup(): void {
  show(setupScreen(settings.lastConfig, start, menu));
}

function start(config: GameConfig): void {
  settings.lastConfig = config;
  persist();
  markProgress();
  career.table.reset();
  show(career.table.el);
  career.game.newGame(config);
}

function startTutorial(): void {
  active = open(new GameController(emptyStats()));
  const { game, table } = active;
  game.onRoundOver = () => {
    const leave = (next: () => void) => () => {
      result?.close();
      result = null;
      leaveTutorial();
      next();
    };
    result = tutorialDoneDialog({ play: leave(setup), menu: leave(menu) });
    if (!settings.reducedMotion) result.el.append(confetti());
  };
  table.reset();
  show(table.el);
  game.startTutorial(settings.lastConfig.name);
}

function leaveTutorial(): void {
  settings.tutorialSeen = true;
  persist();
  active.game.attach(null);
  active = career;
  active.table.syncTools();
}

function pause(): void {
  if (pauseMenu || result || !atTable()) return;
  const { game, table } = active;
  const tutorial = active !== career;
  game.pause();
  const close = () => {
    pauseMenu?.close();
    pauseMenu = null;
  };
  pauseMenu = pauseDialog({
    tutorial,
    resume: () => {
      close();
      game.resume();
    },
    settings: openSettings,
    help: helpDialog,
    menu: () => {
      close();
      table.closeForMenu();
      if (tutorial) leaveTutorial();
      menu();
    },
  });
}

career.game.onStatsChanged = () => saveStats(store, stats);
career.game.onRoundOver = () => {
  const engine = career.game.engine!;
  const over = engine.phase === 'game_over';
  const close = () => {
    result?.close();
    result = null;
  };
  result = resultDialog(engine, gainsBetween(mark, stats), {
    next: () => {
      close();
      if (over) start(settings.lastConfig);
      else {
        markProgress();
        career.game.nextRound();
      }
    },
    menu: () => {
      close();
      career.game.pause(); // 從主選單「繼續牌局」時會再顯示結算
      menu();
    },
  });
  const won = engine.players[engine.roundWinner!].isHuman || (over && engine.placements()[0].isHuman);
  if (won && !settings.reducedMotion) result.el.append(confetti());
};

addEventListener('keydown', (ev) => {
  sound.unlock();
  if (!atTable() || document.querySelector('dialog[open]')) return;
  if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.repeat) return;
  // 用 Tab 移到按鈕上時，Enter / Space 交給按鈕自己處理
  if ((ev.key === 'Enter' || ev.key === ' ') && document.activeElement instanceof HTMLButtonElement) return;
  if (active.table.handleKey(ev.key)) ev.preventDefault();
});
addEventListener('pointerdown', () => sound.unlock());
addEventListener('click', (ev) => {
  sound.unlock(); // 觸控螢幕要到放開手指才算操作
  if (ev.target instanceof Element && ev.target.closest('.btn')) sound.play('button');
  // 滑鼠或觸控點過的按鈕不保留焦點，之後的快捷鍵才不會誤觸它
  if (ev.detail > 0 && document.activeElement instanceof HTMLButtonElement && atTable())
    document.activeElement.blur();
});
// 開關、選項與音量滑桿
addEventListener('change', () => sound.play('button'));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pause();
});

// 供自動化試玩使用（?dev）
if (new URLSearchParams(location.search).has('dev'))
  Object.defineProperty(window, '__game', { get: () => active.game });

applyLooks();
menu();
