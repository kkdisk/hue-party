/** 電腦玩家：三種難度，各有不同的策略、健忘程度與反應力。只使用公開資訊與自己的手牌。 */
import {
  type Card,
  type Color,
  cardPoints,
  isAction,
  isWild,
  PLAYABLE_COLORS,
  type PlayableColor,
} from './cards';
import { DECK_SIZE, type Difficulty, type GameEngine } from './engine';
import type { Rng } from './rng';

export interface AiProfile {
  label: string;
  forgetLast: number;
  catchChance: number;
  jumpInChance: number;
  thinkMs: [number, number];
  /** 決策隨機程度（越大越亂出）。 */
  noise: number;
}

export const PROFILES: Record<Difficulty, AiProfile> = {
  easy: {
    label: '簡單',
    forgetLast: 0.35,
    catchChance: 0.15,
    jumpInChance: 0.15,
    thinkMs: [650, 1100],
    noise: 40,
  },
  normal: {
    label: '普通',
    forgetLast: 0.12,
    catchChance: 0.45,
    jumpInChance: 0.4,
    thinkMs: [750, 1250],
    noise: 6,
  },
  hard: {
    label: '困難',
    forgetLast: 0,
    catchChance: 0.85,
    jumpInChance: 0.75,
    thinkMs: [800, 1350],
    noise: 0.5,
  },
};

export interface AiDecision {
  action: 'play' | 'draw' | 'pass' | 'challenge';
  card?: Card;
  color?: PlayableColor | null;
  target?: number | null;
  callLast?: boolean;
}

export type ScoreReason =
  | 'keepWild'
  | 'bluffRisk'
  | 'color'
  | 'points'
  | 'action'
  | 'saveDraw2'
  | 'block'
  | 'detour'
  | 'finishWild'
  | 'swap';
export interface ScorePart {
  reason: ScoreReason;
  points: number;
}
export interface WeighedCard {
  card: Card;
  parts: ScorePart[];
  luck: number;
  total: number;
}

const profileOf = (e: GameEngine, index: number) => PROFILES[e.players[index].difficulty];

export function thinkDelay(e: GameEngine, index: number, rng: Rng): number {
  return rng.int(...profileOf(e, index).thinkMs);
}

export function wantsToCatch(e: GameEngine, index: number, rng: Rng): boolean {
  if (e.lastVulnerable === null || e.lastVulnerable === index) return false;
  return rng.random() < profileOf(e, index).catchChance;
}

export function wantsToJumpIn(e: GameEngine, index: number, rng: Rng): Card | null {
  const cards = e.jumpInCards(index);
  if (cards.length === 0) return null;
  return rng.random() < profileOf(e, index).jumpInChance ? cards[0] : null;
}

export function swapTargetFor(e: GameEngine, index: number, card: Card, rng: Rng): number | null {
  return e.needsSwapTarget(index, card) ? chooseSwapTarget(e, index, rng) : null;
}

export function decide(e: GameEngine, index: number, rng: Rng): AiDecision {
  const player = e.players[index];
  const prof = profileOf(e, index);
  const legal = e.legalCards(index);

  if (legal.length === 0) {
    if (e.canChallenge(index) && shouldChallenge(e, index, rng)) return { action: 'challenge' };
    return { action: e.drawnCard || e.comboRank !== null ? 'pass' : 'draw' };
  }
  // 困難 AI 會保留第二張 +2 防身，主動結束連出
  if (e.comboRank === 'draw2' && player.difficulty === 'hard' && player.hand.length > 2)
    return { action: 'pass' };

  const card = favourite(weigh(e, index, legal, rng));
  const color = isWild(card) ? chooseColor(e, index, card, rng) : null;
  const target = swapTargetFor(e, index, card, rng);
  const callLast = player.hand.length === 2 && rng.random() >= prof.forgetLast;
  return { action: 'play', card, color, target, callLast };
}

/** 僅依棄牌堆與自身手牌，估算對方持有前一種顏色的機率。 */
export function estimateBluff(e: GameEngine, index: number, suspectCards: number): number {
  const prev = e.wd4PrevColor;
  if (prev === null || suspectCards <= 0) return 0;
  const seen = [...e.discard, ...e.players[index].hand];
  const unknown = Math.max(1, DECK_SIZE - seen.length);
  const left = Math.max(0, Math.min(unknown, 25 - seen.filter((c) => c.color === prev).length));
  if (left === 0) return 0;
  let none = 1;
  for (let k = 0; k < Math.min(suspectCards, unknown); k++) {
    const denom = unknown - k;
    none *= Math.max(0, (denom - left) / denom);
  }
  return 1 - none;
}

function shouldChallenge(e: GameEngine, index: number, rng: Rng): boolean {
  const { difficulty } = e.players[index];
  if (difficulty === 'easy' || e.wd4Suspect === null) return false;
  const cards = e.players[e.wd4Suspect].hand.length;
  if (difficulty === 'hard')
    return rng.random() < Math.min(0.85, Math.max(0.05, estimateBluff(e, index, cards) * 0.85));
  return rng.random() < Math.min(0.75, 0.12 * cards);
}

function countColors(hand: readonly Card[], except: Card): Map<Color, number> {
  const counts = new Map<Color, number>();
  for (const c of hand) {
    if (!isWild(c) && c.uid !== except.uid) counts.set(c.color, (counts.get(c.color) ?? 0) + 1);
  }
  return counts;
}

/** 逐項列出一張牌加減分的理由；總和就是電腦對這張牌的評分。 */
function scoreParts(e: GameEngine, index: number, card: Card): ScorePart[] {
  const player = e.players[index];
  const { hand } = player;
  const threat = e.players[e.nextIndex(1, index)].hand.length <= 2;
  const parts: ScorePart[] = [];
  const add = (reason: ScoreReason, points: number) => {
    if (points !== 0) parts.push({ reason, points });
  };

  if (isWild(card)) {
    add('keepWild', card.rank === 'wild' ? -25 : -38); // 萬用牌留到關鍵時刻
    if (
      e.rules.challengeDrawFour &&
      card.rank === 'wild4' &&
      hand.some((c) => c.uid !== card.uid && c.color === e.currentColor)
    )
      add('bluffRisk', -18); // 避免被質疑反噬
  } else {
    add('color', (countColors(hand, card).get(card.color) ?? 0) * 3); // 出自己最多的顏色
    add('points', cardPoints(card) / 4); // 高分牌先丟
  }
  if (isAction(card.rank)) {
    add('action', 6);
    if (e.rules.stacking && card.rank === 'draw2' && !threat && hand.length > 3) add('saveDraw2', -8);
  }
  if (player.difficulty === 'hard') {
    if (threat && (card.rank === 'draw2' || card.rank === 'wild4' || card.rank === 'skip')) add('block', 80);
    else if (threat && card.rank === 'reverse' && e.players.length > 2) add('detour', 40);
    if (hand.length <= 2 && isWild(card)) add('finishWild', 40);
  }
  if (e.rules.sevenZero && card.rank === '7' && player.difficulty !== 'easy') {
    const fewest = Math.min(...e.players.filter((_, i) => i !== index).map((p) => p.hand.length));
    if (fewest < hand.length - 1) add('swap', 25); // 換到別人的少量手牌
  }
  return parts;
}

/** 替每張牌評分；luck 是依難度加上的隨機分數。 */
export function weigh(e: GameEngine, index: number, cards: readonly Card[], rng: Rng): WeighedCard[] {
  const { noise } = profileOf(e, index);
  return cards.map((card) => {
    const parts = scoreParts(e, index, card);
    const luck = rng.uniform(0, noise);
    return { card, parts, luck, total: parts.reduce((sum, p) => sum + p.points, 0) + luck };
  });
}

/** 分數最高的牌；同分取前面那張。 */
export const favourite = (weighed: readonly WeighedCard[]): Card =>
  weighed.reduce((best, w) => (w.total > best.total ? w : best)).card;

function chooseColor(e: GameEngine, index: number, card: Card, rng: Rng): PlayableColor {
  const player = e.players[index];
  if (player.difficulty === 'easy' && rng.random() < 0.5) return rng.choice(PLAYABLE_COLORS);
  const counts = countColors(player.hand, card);
  if (counts.size === 0) return rng.choice(PLAYABLE_COLORS);
  const most = Math.max(...counts.values());
  return rng.choice([...counts].filter(([, n]) => n === most).map(([c]) => c as PlayableColor));
}

function chooseSwapTarget(e: GameEngine, index: number, rng: Rng): number {
  const others = e.players.map((_, i) => i).filter((i) => i !== index);
  if (e.players[index].difficulty === 'easy') return rng.choice(others);
  const fewest = Math.min(...others.map((i) => e.players[i].hand.length));
  return rng.choice(others.filter((i) => e.players[i].hand.length === fewest));
}
