/** 設定與戰績的 localStorage 存取。同一網域還有其他遊戲，所以 key 一律加前綴。 */
import type { SortMode } from '../game/cards';
import { DEFAULT_CONFIG, type GameConfig, sanitizeConfig } from '../game/config';
import type { Progress } from '../game/progression';
import { loadGame, type SavedGame } from '../game/save';
import { ACHIEVEMENTS, type CareerStats, emptyStats } from '../game/stats';
import { RULE_TIP_IDS, type RuleTipId } from '../game/tips';

const SETTINGS_KEY = 'hue-party:settings:v1';
const GAME_KEY = 'hue-party:game:v1';
const STATS_KEY = 'hue-party:stats:v1';
export const ANIM_SPEEDS = [0.75, 1, 1.6, 2.5] as const;

export interface Settings {
  volume: number;
  muted: boolean;
  animSpeed: number;
  colorBlind: boolean;
  reducedMotion: boolean;
  sortMode: SortMode;
  /** 牌背與牌桌主題；是否已解鎖由 progression.equipped 判斷。 */
  cardBack: string;
  tableTheme: string;
  tutorialSeen: boolean;
  /** 第一場用了基本規則，下次開局要介紹進階玩法。 */
  introRules: boolean;
  /** 給容易點錯的人用，預設關閉：觸控時點一下先選取，再點一次才出牌。 */
  touchConfirm: boolean;
  /** 已看過的進階規則短提示。 */
  seenTips: RuleTipId[];
  lastConfig: GameConfig;
}

export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>;

/** 隱私模式等情況下 localStorage 可能無法使用，改存在記憶體。 */
export function openStore(): KeyValueStore {
  try {
    const probe = 'hue-party:probe';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return localStorage;
  } catch {
    const memory = new Map<string, string>();
    return { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, v) };
  }
}

/** 其他分頁改了存檔時通知；自己寫入的不算。 */
export function watchOtherTabs(on: { settings: () => void; progress?: () => void }): void {
  addEventListener('storage', ({ key }) => {
    if (key === SETTINGS_KEY) on.settings();
    else if (key === GAME_KEY || key === STATS_KEY || key === null) on.progress?.(); // null = 全部清除
  });
}

function read(store: KeyValueStore, key: string): Record<string, unknown> {
  try {
    const raw: unknown = JSON.parse(store.getItem(key) ?? '{}');
    return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function write(store: KeyValueStore, key: string, value: unknown): void {
  try {
    store.setItem(key, JSON.stringify(value));
  } catch {
    // 空間不足或被封鎖：不影響遊戲進行
  }
}

export function loadSettings(store: KeyValueStore, prefersReducedMotion = false): Settings {
  const raw = read(store, SETTINGS_KEY);
  const bool = (key: string, fallback: boolean) => (typeof raw[key] === 'boolean' ? raw[key] : fallback);
  const volume = typeof raw.volume === 'number' && Number.isFinite(raw.volume) ? raw.volume : 0.65;
  const text = (key: string) => (typeof raw[key] === 'string' ? raw[key] : '');
  return {
    volume: Math.min(1, Math.max(0, volume)),
    muted: bool('muted', false),
    animSpeed: (ANIM_SPEEDS as readonly unknown[]).includes(raw.animSpeed) ? (raw.animSpeed as number) : 1,
    colorBlind: bool('colorBlind', false),
    reducedMotion: bool('reducedMotion', prefersReducedMotion),
    sortMode: raw.sortMode === 'rank' ? 'rank' : 'color',
    cardBack: text('cardBack'),
    tableTheme: text('tableTheme'),
    tutorialSeen: bool('tutorialSeen', false),
    introRules: bool('introRules', false),
    touchConfirm: bool('touchConfirm', false),
    seenTips: Array.isArray(raw.seenTips)
      ? RULE_TIP_IDS.filter((id) => (raw.seenTips as unknown[]).includes(id))
      : [],
    lastConfig: raw.lastConfig ? sanitizeConfig(raw.lastConfig) : { ...DEFAULT_CONFIG },
  };
}

export const saveSettings = (store: KeyValueStore, s: Settings): void => write(store, SETTINGS_KEY, s);

export function loadStats(store: KeyValueStore): CareerStats {
  const raw = read(store, STATS_KEY);
  const stats = emptyStats();
  for (const key of Object.keys(stats) as (keyof CareerStats)[]) {
    const value = raw[key];
    if (key === 'unlocked') {
      if (Array.isArray(value))
        stats.unlocked = ACHIEVEMENTS.map((a) => a.id).filter((id) => value.includes(id));
    } else if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      stats[key] = Math.floor(value);
    }
  }
  stats.bestStreak = Math.max(stats.bestStreak, stats.winStreak);
  return stats;
}

export const saveStats = (store: KeyValueStore, s: CareerStats): void => write(store, STATS_KEY, s);

/** 進行中的牌局與這一局開始時的進度；null = 沒有牌局。 */
export const saveMatch = (store: KeyValueStore, match: { game: SavedGame; mark: Progress } | null): void =>
  write(store, GAME_KEY, match);

export function loadMatch(store: KeyValueStore) {
  const raw = read(store, GAME_KEY);
  const loaded = loadGame(raw.game);
  if (!loaded) return null;
  const mark = raw.mark as Partial<Progress> | undefined;
  const valid = Number.isInteger(mark?.xp) && Array.isArray(mark?.unlocked);
  return { ...loaded, mark: valid ? (mark as Progress) : null };
}
