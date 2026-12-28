/** 「看電腦怎麼想」的情境與計分表：評分直接用電腦玩家的 weigh()，這裡只負責發牌和說明。 */
import { favourite, type ScoreReason, type WeighedCard, weigh } from './ai';
import { buildDeck, type Card, isWild, type PlayableColor, sortHand } from './cards';
import { type Difficulty, GameEngine, Player } from './engine';
import { Rng } from './rng';

export const REASON_TEXT: Record<ScoreReason, string> = {
  keepWild: '萬用牌想留到關鍵時刻',
  bluffRisk: '怕被對手質疑',
  color: '手上還有同色的牌，之後好接',
  points: '點數大的牌先丟掉',
  action: '功能牌有特殊效果',
  saveDraw2: '+2 先留著，被攻擊時可以反擊',
  block: '快攔住下一位！',
  finishWild: '快出完了，用萬用牌衝刺',
  swap: '可以換到比較少的手牌',
};

export interface Scene {
  top: Card;
  hand: Card[];
  /** 下一位剩幾張牌。 */
  nextCards: number;
}

export interface Thought {
  /** 能出的牌，依分數由高到低。 */
  ranked: WeighedCard[];
  chosen: Card;
}

export const HAND_SIZE = 5;
export const MAX_NUMBER = 999;
const BLOCKERS = ['skip', 'draw2', 'wild4'];

function engineFor(scene: Scene, difficulty: Difficulty): GameEngine {
  const e = new GameEngine([
    new Player('電腦', false, difficulty),
    new Player('下一位'),
    new Player('再下一位'),
  ]);
  const rest = buildDeck().filter((c) => c.uid !== scene.top.uid && !scene.hand.some((h) => h.uid === c.uid));
  e.phase = 'playing';
  e.discard = [scene.top];
  e.currentColor = scene.top.color as PlayableColor;
  e.players[0].hand = [...scene.hand];
  e.players[1].hand = rest.splice(0, scene.nextCards);
  e.players[2].hand = rest.splice(0, HAND_SIZE);
  e.drawPile = rest;
  return e;
}

export const legalIn = (scene: Scene): Card[] => engineFor(scene, 'normal').legalCards(0);

/** 發一手值得想的牌：至少三張能出、至少一張不能出；下一位快贏時，手上一定有攔得住的牌。 */
export function makeScene(threat: boolean, rng: Rng): Scene {
  for (;;) {
    const deck = buildDeck();
    rng.shuffle(deck);
    const [top, ...cards] = deck;
    if (isWild(top) || top.rank === 'draw2') continue;
    const scene = { top, hand: sortHand(cards.slice(0, HAND_SIZE)), nextCards: threat ? 2 : HAND_SIZE };
    const faces = new Set(scene.hand.map((c) => c.color + c.rank));
    const legal = legalIn(scene);
    if (faces.size < HAND_SIZE || legal.length < 3 || legal.length === HAND_SIZE) continue;
    if (threat && !legal.some((c) => BLOCKERS.includes(c.rank))) continue;
    return scene;
  }
}

/** 由題號決定的亂數：同一題號的發牌、計分和統計，在每台裝置上都一樣。 */
export function numberedRng(number: number, use: 'deal' | 'think' | 'tally', variant: number): Rng {
  return Rng.seeded(number * 100 + { deal: 0, think: 10, tally: 20 }[use] + variant);
}

export const numberedScene = (number: number, threat: boolean): Scene =>
  makeScene(threat, numberedRng(number, 'deal', Number(threat)));

/** 看得懂的題號就回傳整數，否則 null。 */
export function parseNumber(text: string): number | null {
  const n = /^\d+$/.test(text.trim()) ? Number(text) : 0;
  return n >= 1 && n <= MAX_NUMBER ? n : null;
}

export function think(scene: Scene, difficulty: Difficulty, rng: Rng): Thought {
  const e = engineFor(scene, difficulty);
  const weighed = weigh(e, 0, e.legalCards(0), rng);
  return { chosen: favourite(weighed), ranked: weighed.sort((a, b) => b.total - a.total) };
}

/** 同一手牌想很多次，數每張牌被選中幾次（以 uid 為鍵）。 */
export function tally(scene: Scene, difficulty: Difficulty, times: number, rng: Rng): Map<number, number> {
  const e = engineFor(scene, difficulty);
  const legal = e.legalCards(0);
  const counts = new Map(legal.map((c) => [c.uid, 0]));
  for (let i = 0; i < times; i++) {
    const { uid } = favourite(weigh(e, 0, legal, rng));
    counts.set(uid, counts.get(uid)! + 1);
  }
  return counts;
}
