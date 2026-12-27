import { type Card, type Color, makeCard, type PlayableColor, type Rank } from '../src/game/cards';
import { GameEngine, Player, type Rules } from '../src/game/engine';
import { Rng } from '../src/game/rng';

let uid = 10_000;
/** C('red', '5') 產生一張 uid 不重複的牌。 */
export const C = (color: Color, rank: Rank): Card => makeCard(color, rank, uid++);

interface Rig {
  n?: number;
  top?: Card;
  color?: PlayableColor;
  hands?: Card[][];
  current?: number;
  rules?: Partial<Rules>;
}

/** 建立指定牌面的引擎；牌堆全是綠 9，沒指定手牌的人拿三張黃牌。 */
export function rig({
  n = 3,
  top = C('red', '5'),
  color,
  hands = [],
  current = 0,
  rules,
}: Rig = {}): GameEngine {
  const players = Array.from({ length: n }, (_, i) => new Player(`P${i}`, i === 0));
  const e = new GameEngine(players, rules, Rng.seeded(1));
  e.phase = 'playing';
  e.discard = [top];
  e.currentColor = color ?? (top.color as PlayableColor);
  e.drawPile = Array.from({ length: 30 }, () => C('green', '9'));
  players.forEach((p, i) => {
    p.hand = hands[i] ?? [C('yellow', '1'), C('yellow', '2'), C('yellow', '3')];
  });
  e.current = current;
  return e;
}
