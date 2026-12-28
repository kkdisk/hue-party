import './style.css';
import { GameController } from './app/controller';
import { isVictory, resultFor } from './app/result';
import {
  loadMatch,
  loadSettings,
  loadStats,
  openStore,
  saveMatch,
  saveSettings,
  saveStats,
  watchOtherTabs,
} from './app/storage';
import { DEFAULT_CONFIG, type GameConfig, isStarter, STARTER_CONFIG } from './game/config';
import { type Cosmetic, equipped, gainsBetween, type Progress } from './game/progression';
import { saveGame } from './game/save';
import { emptyStats } from './game/stats';
import { setCardBack } from './ui/card';
import { button, type DialogHandle, h, openDialog } from './ui/dom';
import { confetti } from './ui/fx';
import {
  helpDialog,
  looksDialog,
  menuScreen,
  otherTabDialog,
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
const readSettings = () => loadSettings(store, matchMedia('(prefers-reduced-motion: reduce)').matches);
const settings = readSettings();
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
/** 多人連線的牌桌；沒有連線時是 null。 */
let partyTable: TableScreen | null = null;
const currentTable = () => partyTable ?? active.table;

let pauseMenu: DialogHandle | null = null;
let result: DialogHandle | null = null;
/** 這一局開始時的進度，結算時算出進帳。 */
let mark: Progress;
const markProgress = () => {
  mark = { xp: stats.xp, unlocked: [...stats.unlocked] };
};
markProgress();

const atTable = () => currentTable().el.isConnected;

const lookKey = (c: Cosmetic) => (c.kind === 'back' ? 'cardBack' : 'tableTheme');

function applyLooks(): void {
  setCardBack(equipped('back', settings.cardBack, stats));
  document.documentElement.dataset.table = equipped('table', settings.tableTheme, stats);
  const felt = getComputedStyle(document.documentElement).getPropertyValue('--felt');
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content = felt.trim();
  active.table.syncTools();
}

const openSettings = () =>
  settingsDialog(settings, () => {
    currentTable().syncTools();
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
            career.table.showRuleTip();
            career.game.resume();
          }
        : null,
      tutorial: startTutorial,
      party: () => {
        history.replaceState(null, '', '?party'); // 重新整理後還能回到房間
        openParty();
      },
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

/** 多人連線的程式另外打包，單人玩家不會下載。 */
function openParty(): void {
  void import('./ui/party').then(
    ({ openParty }) =>
      openParty({
        settings,
        sound,
        persist,
        show,
        openSettings,
        setTable: (table) => {
          partyTable = table;
        },
      }),
    // 沒有網路，或網站剛更新、舊檔案已經不在了
    () => {
      const dialog = openDialog(
        { title: '📡 連不上' },
        h('p', {}, '請檢查網路，再重新整理一次。'),
        button('知道了', 'yellow', () => dialog.close(), { class: 'big', autofocus: true }),
      );
    },
  );
}

/** 一局都沒打完過。 */
const firstMatch = () => stats.roundsPlayed === 0;

function setup(): void {
  const { lastConfig } = settings;
  if (firstMatch())
    show(
      setupScreen(
        { ...STARTER_CONFIG, name: lastConfig.name },
        start,
        menu,
        '🌱 第一場先用基本規則，配 2 個簡單的對手。想挑戰的話，下面都可以改！',
      ),
    );
  // 用基本規則打完第一場：介紹接下來多了哪些玩法
  else if (settings.introRules)
    show(
      setupScreen(
        lastConfig,
        start,
        menu,
        '🎉 第一場完成！接下來加入連出、+2 / +4 疊加和質疑 +4，對手也會變強。覺得太難可以先關掉。',
      ),
    );
  else show(setupScreen(lastConfig, start, menu));
}

function start(config: GameConfig): void {
  // 第一場的簡化設定只用一次，之後回到標準玩法
  settings.introRules = firstMatch() && isStarter(config);
  settings.lastConfig = settings.introRules ? { ...DEFAULT_CONFIG, name: config.name } : config;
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
  if (pauseMenu || result || partyTable || !atTable()) return;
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

career.game.onStatsChanged = () => {
  const { engine, config } = career.game;
  saveStats(store, stats);
  saveMatch(store, engine!.phase === 'game_over' ? null : { game: saveGame(config!, engine!), mark });
};
career.game.onRoundOver = () => {
  const engine = career.game.engine!;
  const summary = resultFor(engine, engine.roster[0]);
  const { over } = summary;
  const close = () => {
    result?.close();
    result = null;
  };
  result = resultDialog(summary, gainsBetween(mark, stats), stats.winStreak, {
    next: () => {
      close();
      if (over && settings.introRules) setup();
      else if (over) start(settings.lastConfig);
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
    equip: (c) => {
      settings[lookKey(c)] = c.id;
      applyLooks();
      persist();
    },
    worn: (c) => equipped(c.kind, settings[lookKey(c)], stats) === c.id,
  });
  if (isVictory(summary) && !settings.reducedMotion) result.el.append(confetti());
};

addEventListener('keydown', (ev) => {
  sound.unlock();
  if (!atTable() || document.querySelector('dialog[open]')) return;
  if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.repeat) return;
  // 用 Tab 移到按鈕上時，Enter / Space 交給按鈕自己處理
  if ((ev.key === 'Enter' || ev.key === ' ') && document.activeElement instanceof HTMLButtonElement) return;
  if (currentTable().handleKey(ev.key)) ev.preventDefault();
});
addEventListener('pointerdown', () => sound.unlock());
addEventListener('click', (ev) => {
  sound.unlock(); // 觸控螢幕要到放開手指才算操作
  if (ev.target instanceof Element && ev.target.closest('.btn')) sound.play('button');
  // 滑鼠或觸控點過的按鈕不保留焦點，之後的快捷鍵才不會誤觸它
  if (ev.detail > 0 && document.activeElement instanceof HTMLButtonElement && atTable())
    document.activeElement.blur();
});
// 開關、選項與音量滑桿（暱稱欄不算）
addEventListener('change', (ev) => {
  if (!(ev.target instanceof HTMLInputElement && ev.target.type === 'text')) sound.play('button');
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pause();
});

let outdated = false;
watchOtherTabs({
  settings: () => {
    Object.assign(settings, readSettings());
    applyLooks();
  },
  progress: () => {
    if (outdated) return;
    outdated = true;
    career.game.pause();
    active.game.pause();
    otherTabDialog(() => location.reload());
  },
});

// 供自動化試玩使用（?dev）
if (new URLSearchParams(location.search).has('dev'))
  Object.defineProperty(window, '__game', { get: () => active.game });

const saved = loadMatch(store);
if (saved) {
  if (saved.mark) mark = saved.mark;
  career.table.reset();
  career.game.restore(saved.config, saved.engine);
}
applyLooks();
menu();

if (new URLSearchParams(location.search).has('party')) openParty();
