/** 卡牌與牌堆定義（純邏輯，不依賴任何 UI）。 */
export const PLAYABLE_COLORS = ['red', 'yellow', 'green', 'blue'] as const;
export type PlayableColor = (typeof PLAYABLE_COLORS)[number];
/** wild 是萬用牌本身的顏色。 */
export type Color = PlayableColor | 'wild';

export const RANKS = [
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  'skip',
  'reverse',
  'draw2',
  'wild',
  'wild4',
] as const;
export type Rank = (typeof RANKS)[number];

export const COLOR_NAME: Record<Color, string> = {
  red: '紅',
  yellow: '黃',
  green: '綠',
  blue: '藍',
  wild: '黑',
};

const ACTION_NAME: Partial<Record<Rank, string>> = {
  skip: '跳過',
  reverse: '反轉',
  draw2: '+2',
  wild: '變色',
  wild4: '+4',
};

export function rankName(rank: Rank): string {
  return ACTION_NAME[rank] ?? rank;
}

/** 一張牌。uid 讓兩張「紅 5」也能被區分。 */
export interface Card {
  readonly color: Color;
  readonly rank: Rank;
  readonly uid: number;
}

export const isWildRank = (rank: Rank): boolean => rank === 'wild' || rank === 'wild4';
export const isWild = (card: Card): boolean => isWildRank(card.rank);
export const isAction = (rank: Rank): boolean => rank === 'skip' || rank === 'reverse' || rank === 'draw2';
export const drawAmount = (rank: Rank): number => (rank === 'draw2' ? 2 : rank === 'wild4' ? 4 : 0);

export function cardPoints(card: Card): number {
  if (isWild(card)) return 50;
  return isAction(card.rank) ? 20 : Number(card.rank);
}

export function cardName(card: Card): string {
  return isWild(card) ? `萬用${rankName(card.rank)}` : `${COLOR_NAME[card.color]}${rankName(card.rank)}`;
}

export function makeCard(color: Color, rank: Rank, uid: number): Card {
  if (isWildRank(rank) !== (color === 'wild')) throw new Error(`非法卡牌組合：${color} ${rank}`);
  return { color, rank, uid };
}

/** 建立一副 108 張牌（未洗牌）。 */
export function buildDeck(): Card[] {
  const cards: Card[] = [];
  const add = (color: Color, rank: Rank) => cards.push(makeCard(color, rank, cards.length));
  for (const color of PLAYABLE_COLORS) {
    add(color, '0');
    for (const rank of RANKS) {
      if (rank === '0' || isWildRank(rank)) continue;
      add(color, rank);
      add(color, rank);
    }
  }
  for (let i = 0; i < 4; i++) {
    add('wild', 'wild');
    add('wild', 'wild4');
  }
  return cards;
}

const colorOrder: readonly Color[] = [...PLAYABLE_COLORS, 'wild'];
export type SortMode = 'color' | 'rank';

export function sortHand(cards: readonly Card[], mode: SortMode = 'color'): Card[] {
  const c = (x: Card) => colorOrder.indexOf(x.color);
  const r = (x: Card) => RANKS.indexOf(x.rank);
  return [...cards].sort((a, b) =>
    mode === 'color'
      ? c(a) - c(b) || r(a) - r(b) || a.uid - b.uid
      : r(a) - r(b) || c(a) - c(b) || a.uid - b.uid,
  );
}
