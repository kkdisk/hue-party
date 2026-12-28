/** 進階規則情境短提示（純邏輯，不碰 DOM）。 */
import type { Card } from './cards';
import type { Phase } from './engine';

export const RULE_TIP_IDS = ['combo', 'stack', 'challenge', 'sevenZero', 'jumpIn'] as const;
export type RuleTipId = (typeof RULE_TIP_IDS)[number];

export interface RuleTip {
  readonly id: RuleTipId;
  readonly text: string;
}

const TEXT: Record<RuleTipId, string> = {
  combo: '💡 同號連出：可以接著出相同數字或符號的牌，也能直接按「完成出牌」',
  challenge: '💡 質疑 +4：懷疑對手手上還有同色牌就按質疑，抓包換他抽，錯了多抽兩張',
  stack: '💡 疊加反擊：出發光的 +2 或 +4 可以把罰抽加上去，轉給下一家',
  jumpIn: '💡 插隊搶出：手上有完全相同的牌，趁對手出牌前點它就能直接搶出',
  sevenZero: '💡 7-0 換手牌：出 7 可選一人交換手牌，出 0 大家一起傳手牌',
};

export interface TipContext {
  phase: Phase;
  tutorial: unknown;
  myTurn: boolean;
  inCombo: boolean;
  pendingDraw: number;
  canChallenge: boolean;
  sevenZero: boolean;
  hand: readonly Card[];
  usable: ReadonlySet<number>;
}

/** 依目前盤面挑出第一個還沒看過的進階規則短提示；教學局或無符合情境回傳 null。 */
export function pickRuleTip(v: TipContext, seen: readonly RuleTipId[]): RuleTip | null {
  if (v.phase !== 'playing' || v.tutorial !== null) return null;
  const checks: readonly [RuleTipId, boolean][] = [
    ['challenge', v.canChallenge],
    ['stack', v.myTurn && v.pendingDraw > 0 && v.usable.size > 0],
    ['combo', v.inCombo],
    ['jumpIn', !v.myTurn && v.usable.size > 0],
    [
      'sevenZero',
      v.myTurn &&
        v.sevenZero &&
        !v.inCombo &&
        v.pendingDraw === 0 &&
        v.hand.some((c) => v.usable.has(c.uid) && (c.rank === '7' || c.rank === '0')),
    ],
  ];
  for (const [id, active] of checks) {
    if (active && !seen.includes(id)) return { id, text: TEXT[id] };
  }
  return null;
}
