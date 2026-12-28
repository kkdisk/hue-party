/** 卡牌外觀（原創設計）：扁平色塊、粗墨線與中央圓形徽章，全部以 SVG 向量繪製。 */
import { type Card, type Color, cardName, isWild, type Rank } from '../game/cards';

const INK = '#1f1a3a';
export const HEX: Record<Color, string> = {
  red: '#ff4d5e',
  yellow: '#ffc83d',
  green: '#2fbf71',
  blue: '#2f80ed',
  wild: INK,
};
/** 色盲模式的形狀記號。 */
export const MARK: Record<Color, string> = { red: '▲', yellow: '■', green: '◆', blue: '●', wild: '★' };

const pie = (cx: number, cy: number, r: number) =>
  [
    [HEX.red, `M${cx} ${cy}H${cx - r}A${r} ${r} 0 0 1 ${cx} ${cy - r}Z`],
    [HEX.yellow, `M${cx} ${cy}V${cy - r}A${r} ${r} 0 0 1 ${cx + r} ${cy}Z`],
    [HEX.green, `M${cx} ${cy}H${cx + r}A${r} ${r} 0 0 1 ${cx} ${cy + r}Z`],
    [HEX.blue, `M${cx} ${cy}V${cy + r}A${r} ${r} 0 0 1 ${cx - r} ${cy}Z`],
  ]
    .map(([fill, d]) => `<path d="${d}" fill="${fill}" stroke="${INK}" stroke-width="2"/>`)
    .join('');

/** 以 24×24 為基準的圖示路徑：跳過、反轉。 */
const ICON: Partial<Record<Rank, string>> = {
  skip: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M5.7 18.3L18.3 5.7',
  reverse: 'M8 20V5M3.5 9.5L8 5l4.5 4.5M16 4v15M11.5 14.5L16 19l4.5-4.5',
};

function icon(rank: Rank, cx: number, cy: number, size: number, color: string, w: number): string {
  const d = ICON[rank];
  const line = (stroke: string, width: number) =>
    `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
  return `<g transform="translate(${cx - size / 2} ${cy - size / 2}) scale(${size / 24})">${line(INK, w * 1.75)}${line(color, w)}</g>`;
}

function text(label: string, x: number, y: number, size: number, fill: string, stroke: number): string {
  return `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" stroke="${INK}" stroke-width="${stroke}" paint-order="stroke" stroke-linejoin="round" text-anchor="middle" dominant-baseline="central">${label}</text>`;
}

const LABEL: Partial<Record<Rank, string>> = { draw2: '+2', wild4: '+4', wild: '★' };

function face(card: Card): string {
  const hex = HEX[card.color];
  const label = LABEL[card.rank] ?? card.rank;
  const iconic = ICON[card.rank] !== undefined;
  const underlined = card.rank === '6' || card.rank === '9';
  let center: string;
  if (iconic) center = icon(card.rank, 56, 84, 52, hex, 3.4);
  else if (card.rank === 'wild') center = pie(56, 84, 39);
  else {
    const size = label.length > 1 ? 44 : 58;
    // 棄牌堆的牌會旋轉，6 和 9 要靠底線分辨
    const bar = (color: string, width: number) =>
      `<path d="M46 113h20" stroke="${color}" stroke-width="${width}" stroke-linecap="round"/>`;
    center =
      (isWild(card) ? pie(56, 84, 39) : '') +
      `<g transform="translate(3 4)">${text(label, 56, 86, size, INK, 5)}</g>` +
      text(label, 56, 86, size, isWild(card) ? '#fff' : hex, 5) +
      (underlined ? bar(INK, 9) + bar(hex, 4) : '');
  }
  const line = underlined ? '<path d="M14 34h12" stroke="#fff" stroke-width="3"/>' : '';
  const corner =
    (iconic ? icon(card.rank, 20, 22, 19, '#fff', 3) : text(label, 20, 22, 21, '#fff', 4)) +
    line +
    `<g class="mark">${text(MARK[card.color], 20, 44, 14, '#fff', 3)}</g>`;
  return `<rect x="2" y="2" width="108" height="164" rx="16" fill="${hex}" stroke="${INK}" stroke-width="4"/>
<rect x="9" y="9" width="94" height="150" rx="10" fill="none" stroke="#fff" stroke-opacity=".35" stroke-width="2"/>
<circle cx="56" cy="84" r="40.5" fill="#fff" stroke="${INK}" stroke-width="3.5"/>${center}
<g>${corner}</g><g transform="rotate(180 56 84)">${corner}</g>`;
}

interface BackStyle {
  panel: string;
  dots?: string;
  stripes: string[];
  /** 中央徽章：24×24 的圖示路徑與顏色；不給就畫四色圓環。 */
  badge?: [path: string, color: string];
}
/** 牌背樣式（解鎖條件見 game/progression.ts）。 */
const BACKS: Record<string, BackStyle> = {
  rainbow: { panel: '#5b4bdb', stripes: [HEX.red, HEX.yellow, HEX.green, HEX.blue] },
  midnight: {
    panel: '#1b1f4b',
    dots: '#4a50a0',
    stripes: ['#7fb2f5', '#b9a8ff'],
    badge: ['M14 3a9 9 0 1 0 7 13A8 8 0 0 1 14 3Z', '#ffdd85'],
  },
  flame: {
    panel: '#c2275a',
    dots: '#e0567f',
    stripes: [HEX.red, '#ff9f43', HEX.yellow],
    badge: ['M12 2c1 4 6 6 6 12a6 6 0 0 1-12 0c0-2 1-4 2.5-5 0 2 .5 3 1.5 3.5C9.5 9 10 5 12 2Z', '#ff6b3d'],
  },
  mint: {
    panel: '#1e8a63',
    dots: '#5fd4a6',
    stripes: ['#fff', '#7edda9', '#fff'],
    badge: ['M20 4C10 4 4 8 4 15c0 3 2 5 5 5 7 0 11-6 11-16ZM5 20l8-9', HEX.green],
  },
  gold: {
    panel: '#b8860b',
    dots: '#dcb23c',
    stripes: ['#fff3c4', HEX.yellow, '#fff3c4'],
    badge: ['M4 18.5h16l2-11-6 4.5-4-7.5-4 7.5-6-4.5Z', HEX.yellow],
  },
};

function back(id: string): string {
  const { panel, dots, stripes, badge } = BACKS[id] ?? BACKS.rainbow;
  const spots = dots
    ? Array.from(
        { length: 40 },
        (_, i) => `<circle cx="${20 + (i % 5) * 18}" cy="${21 + Math.floor(i / 5) * 18}" r="2.5"/>`,
      ).join('')
    : '';
  const top = 84 - stripes.length * 5;
  const center = badge
    ? `<path transform="translate(37 65) scale(1.6)" d="${badge[0]}" fill="${badge[1]}" stroke="${INK}" stroke-width="1.6" stroke-linejoin="round"/>`
    : pie(56, 84, 17);
  return `<rect x="2" y="2" width="108" height="164" rx="16" fill="#fff" stroke="${INK}" stroke-width="4"/>
<rect x="9" y="9" width="94" height="150" rx="10" fill="${panel}"/><g fill="${dots}">${spots}</g>
<g transform="rotate(-32 56 84)">${stripes
    .map((c, i) => `<rect x="9" y="${top + i * 10}" width="94" height="10" fill="${c}"/>`)
    .join('')}</g>
<circle cx="56" cy="84" r="26" fill="#fff" stroke="${INK}" stroke-width="3.5"/>${center}`;
}

let currentBack = 'rainbow';
/** 換牌背；之後畫的牌背都用這個樣式。 */
export function setCardBack(id: string): void {
  currentBack = id;
}

/** 牌面 SVG；card 為 null 時畫牌背（預設是目前套用的樣式）。內容只來自固定樣板，沒有使用者輸入。 */
export function cardSvg(card: Card | null, backId = currentBack): string {
  return `<svg viewBox="0 0 112 168" aria-hidden="true">${card ? face(card) : back(backId)}</svg>`;
}

export function cardEl(card: Card | null, tag: 'div' | 'button' = 'div'): HTMLElement {
  const el = document.createElement(tag);
  el.className = 'card';
  el.innerHTML = cardSvg(card);
  if (el instanceof HTMLButtonElement) {
    el.type = 'button';
    if (card) el.setAttribute('aria-label', cardName(card));
  }
  return el;
}
