/** 「當一次裁判」的出題與講解：對錯一律由 GameEngine 決定，這裡只負責挑牌和說明原因。 */
import {
  type Card,
  COLOR_NAME,
  type Color,
  cardName,
  isWild,
  makeCard,
  PLAYABLE_COLORS,
  type PlayableColor,
  type Rank,
} from './cards';
import { GameEngine, Player } from './engine';
import { Rng } from './rng';

export type Level = 1 | 2 | 3;

/** 裁判依序檢查的條件；第一個成立的就決定可以出。 */
export interface Check {
  ask: string;
  pass: boolean;
}

export interface Question {
  level: Level;
  top: Card;
  /** 場上的顏色；最上面是萬用牌時，就是指定的顏色。 */
  color: PlayableColor;
  /** 被 +2 / +4 攻擊時要抽的張數；0 = 沒有被攻擊。 */
  pending: number;
  card: Card;
  answer: boolean;
  checks: Check[];
  reason: string;
}

const NUMBERS: readonly Rank[] = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const SYMBOLS: readonly Rank[] = ['skip', 'reverse'];

type Face = [Color, Rank];
interface Setup {
  top: Face;
  color: PlayableColor;
  card: Face;
  pending?: number;
}
/** 兩個不同的顏色 a、b，和兩個不同的數字 m、n。 */
interface Parts {
  a: PlayableColor;
  b: PlayableColor;
  m: Rank;
  n: Rank;
  symbol: Rank;
}
type Template = (p: Parts) => Setup;

/** 每一關「可以」和「不行」的題型。 */
const TEMPLATES: Record<Level, { yes: Template[]; no: Template[] }> = {
  1: {
    yes: [
      ({ a, m, n }) => ({ top: [a, m], color: a, card: [a, n] }),
      ({ a, b, m }) => ({ top: [a, m], color: a, card: [b, m] }),
    ],
    no: [({ a, b, m, n }) => ({ top: [a, m], color: a, card: [b, n] })],
  },
  2: {
    yes: [
      ({ a, b, symbol }) => ({ top: [a, symbol], color: a, card: [b, symbol] }),
      ({ a, m }) => ({ top: [a, m], color: a, card: ['wild', 'wild'] }),
      ({ a, n }) => ({ top: ['wild', 'wild'], color: a, card: [a, n] }),
    ],
    no: [
      ({ a, b, m, symbol }) => ({ top: [a, m], color: a, card: [b, symbol] }),
      ({ a, b, n }) => ({ top: ['wild', 'wild'], color: a, card: [b, n] }),
    ],
  },
  3: {
    yes: [
      ({ a, b }) => ({ top: [a, 'draw2'], color: a, card: [b, 'draw2'], pending: 2 }),
      ({ a }) => ({ top: [a, 'draw2'], color: a, card: ['wild', 'wild4'], pending: 2 }),
      ({ a }) => ({ top: ['wild', 'wild4'], color: a, card: ['wild', 'wild4'], pending: 4 }),
    ],
    no: [
      ({ a, n }) => ({ top: [a, 'draw2'], color: a, card: [a, n], pending: 2 }),
      ({ a }) => ({ top: [a, 'draw2'], color: a, card: ['wild', 'wild'], pending: 2 }),
      ({ a }) => ({ top: ['wild', 'wild4'], color: a, card: [a, 'draw2'], pending: 4 }),
    ],
  },
};

function parts(rng: Rng): Parts {
  const colors = [...PLAYABLE_COLORS];
  const numbers = [...NUMBERS];
  rng.shuffle(colors);
  rng.shuffle(numbers);
  return { a: colors[0], b: colors[1], m: numbers[0], n: numbers[1], symbol: rng.choice(SYMBOLS) };
}

/** 請真正的規則引擎判斷。 */
function askEngine(top: Card, color: PlayableColor, pending: number, card: Card): boolean {
  const e = new GameEngine([new Player('你', true), new Player('電腦')], { stacking: true });
  e.phase = 'playing';
  e.discard = [top];
  e.currentColor = color;
  e.pendingDraw = pending;
  e.players[0].hand = [card];
  return e.canPlay(card);
}

function explain(top: Card, color: PlayableColor, pending: number, card: Card) {
  const name = cardName(card);
  if (pending > 0) {
    const onlyFour = top.rank === 'wild4';
    const pass = card.rank === 'wild4' || (!onlyFour && card.rank === 'draw2');
    const need = onlyFour ? '+4' : '+2 或 +4';
    return {
      checks: [{ ask: `被攻擊了！這張是 ${need} 嗎？`, pass }],
      reason: pass
        ? `${name}可以反擊，換下一位要抽更多張！`
        : `被${onlyFour ? ' +4' : ' +2'} 攻擊時，只能用 ${need} 反擊，不然就要抽 ${pending} 張。`,
    };
  }
  const all: (Check & { reason: string })[] = [
    { ask: '是萬用牌嗎？', pass: isWild(card), reason: '萬用牌接在什麼牌後面都可以。' },
    {
      ask: `和場上的顏色（${COLOR_NAME[color]}色）一樣嗎？`,
      pass: card.color === color,
      reason: `都是${COLOR_NAME[color]}色，所以可以出。`,
    },
    {
      ask: '數字或符號一樣嗎？',
      pass: card.rank === top.rank,
      reason: '顏色不同，但是數字或符號一樣，所以可以出。',
    },
  ];
  const hit = all.findIndex((c) => c.pass);
  return {
    checks: (hit < 0 ? all : all.slice(0, hit + 1)).map(({ ask, pass }) => ({ ask, pass })),
    reason:
      hit < 0
        ? isWild(top)
          ? `萬用牌指定了${COLOR_NAME[color]}色，${name}的顏色不對。`
          : '不是萬用牌，顏色不一樣，數字或符號也不一樣。'
        : all[hit].reason,
  };
}

function build(level: Level, template: Template, rng: Rng): Question {
  const setup = template(parts(rng));
  const { color, pending = 0 } = setup;
  const top = makeCard(...setup.top, 0);
  const card = makeCard(...setup.card, 1);
  const answer = askEngine(top, color, pending, card);
  return { level, top, color, pending, card, answer, ...explain(top, color, pending, card) };
}

function pick(level: Level, yes: number, no: number, rng: Rng): Question[] {
  const draw = (templates: Template[], count: number) => {
    const pool = [...templates];
    rng.shuffle(pool);
    return Array.from({ length: count }, (_, i) => pool[i % pool.length]);
  };
  const chosen = [...draw(TEMPLATES[level].yes, yes), ...draw(TEMPLATES[level].no, no)];
  rng.shuffle(chosen);
  return chosen.map((t) => build(level, t, rng));
}

/** 一輪 10 題，由簡單到難；「可以」和「不行」各 5 題。 */
export function makeRound(rng: Rng): Question[] {
  const extra = rng.below(2); // 第 2、3 關哪一關多一題「可以」
  return [
    ...pick(1, 2, 2, rng),
    ...pick(2, 1 + extra, 2 - extra, rng),
    ...pick(3, 2 - extra, 1 + extra, rng),
  ];
}

/** 題號對應的一輪題目，在每台裝置上都一樣。 */
export const numberedRound = (number: number): Question[] => makeRound(Rng.seeded(number));
