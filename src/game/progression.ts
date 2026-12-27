/** 成長系統：經驗值、等級與可解鎖外觀（牌背、牌桌主題）。純邏輯，不碰 DOM。 */

import type { GameEvent } from './engine';

const XP_PLAY_CARD = 2;
const XP_ROUND_PLAYED = 20;
const XP_ROUND_WON = 50;
const XP_GAME_WON = 150;
const XP_CAUGHT = 15;
const XP_CHALLENGE_WON = 25;
const XP_JUMP_IN = 10;
export const XP_ACHIEVEMENT = 100;

/** 這個引擎事件讓玩家獲得多少經驗值。 */
export function xpForEvent(ev: GameEvent, human = 0): number {
  switch (ev.kind) {
    case 'play':
      return ev.player === human ? XP_PLAY_CARD : 0;
    case 'jump_in':
      return ev.player === human ? XP_JUMP_IN + XP_PLAY_CARD : 0;
    case 'caught':
      return ev.actor === human ? XP_CAUGHT : 0;
    case 'challenge':
      return ev.actor === human && ev.success ? XP_CHALLENGE_WON : 0;
    case 'round_end':
      return XP_ROUND_PLAYED + (ev.player === human ? XP_ROUND_WON : 0);
    case 'game_end':
      return ev.player === human ? XP_GAME_WON : 0;
    default:
      return 0;
  }
}

/** 從 level 升到下一級需要的經驗值（逐級增加）。 */
export const xpToNext = (level: number): number => 100 + 50 * (level - 1);

export interface LevelInfo {
  level: number;
  /** 目前等級已累積的經驗值。 */
  into: number;
  /** 升到下一級總共需要的經驗值。 */
  needed: number;
}

export function levelFor(xp: number): LevelInfo {
  let level = 1;
  let into = Math.max(0, xp);
  while (into >= xpToNext(level)) {
    into -= xpToNext(level);
    level += 1;
  }
  return { level, into, needed: xpToNext(level) };
}

export type CosmeticKind = 'back' | 'table';

export interface Cosmetic {
  id: string;
  kind: CosmeticKind;
  name: string;
  /** 達到此等級解鎖。 */
  level?: number;
  /** 或取得此成就解鎖。 */
  achievement?: string;
}

/** 每種外觀的第一個是預設值，一定可用。 */
export const COSMETICS: readonly Cosmetic[] = [
  { id: 'rainbow', kind: 'back', name: '彩虹圓環' },
  { id: 'midnight', kind: 'back', name: '午夜星空', level: 3 },
  { id: 'flame', kind: 'back', name: '烈焰', level: 6 },
  { id: 'mint', kind: 'back', name: '薄荷葉', level: 10 },
  { id: 'gold', kind: 'back', name: '黃金皇冠', achievement: 'first_win' },
  { id: 'purple', kind: 'table', name: '派對紫' },
  { id: 'ocean', kind: 'table', name: '海洋藍', level: 2 },
  { id: 'forest', kind: 'table', name: '森林綠', level: 5 },
  { id: 'sunset', kind: 'table', name: '夕陽橘', level: 8 },
  { id: 'night', kind: 'table', name: '深夜', achievement: 'stack_master' },
];

/** 判斷解鎖所需的進度；CareerStats 即符合。 */
export interface Progress {
  xp: number;
  unlocked: readonly string[];
}

export const isUnlocked = (c: Cosmetic, p: Progress): boolean =>
  c.achievement ? p.unlocked.includes(c.achievement) : levelFor(p.xp).level >= (c.level ?? 1);

/** 實際套用的外觀：存檔指定的若不存在或還沒解鎖，就用預設。 */
export function equipped(kind: CosmeticKind, id: string, p: Progress): string {
  const all = COSMETICS.filter((c) => c.kind === kind);
  return (all.find((c) => c.id === id && isUnlocked(c, p)) ?? all[0]).id;
}

export interface Gains {
  xp: number;
  before: LevelInfo;
  after: LevelInfo;
  unlocks: Cosmetic[];
}

/** 兩個時間點之間的進帳與新解鎖的外觀（結算畫面用）。 */
export const gainsBetween = (from: Progress, to: Progress): Gains => ({
  xp: to.xp - from.xp,
  before: levelFor(from.xp),
  after: levelFor(to.xp),
  unlocks: COSMETICS.filter((c) => isUnlocked(c, to) && !isUnlocked(c, from)),
});
