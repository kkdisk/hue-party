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
  let center: string;
  if (iconic) center = icon(card.rank, 56, 84, 52, hex, 3.4);
  else if (card.rank === 'wild') center = pie(56, 84, 39);
  else {
    const size = label.length > 1 ? 44 : 58;
    center =
      (isWild(card) ? pie(56, 84, 39) : '') +
      `<g transform="translate(3 4)">${text(label, 56, 86, size, INK, 5)}</g>` +
      text(label, 56, 86, size, isWild(card) ? '#fff' : hex, 5);
  }
  const line =
    card.rank === '6' || card.rank === '9' ? '<path d="M14 34h12" stroke="#fff" stroke-width="3"/>' : '';
  const corner =
    (iconic ? icon(card.rank, 20, 22, 19, '#fff', 3) : text(label, 20, 22, 21, '#fff', 4)) +
    line +
    `<g class="mark">${text(MARK[card.color], 20, 44, 14, '#fff', 3)}</g>`;
  return `<rect x="2" y="2" width="108" height="164" rx="16" fill="${hex}" stroke="${INK}" stroke-width="4"/>
<rect x="9" y="9" width="94" height="150" rx="10" fill="none" stroke="#fff" stroke-opacity=".35" stroke-width="2"/>
<circle cx="56" cy="84" r="40.5" fill="#fff" stroke="${INK}" stroke-width="3.5"/>${center}
<g>${corner}</g><g transform="rotate(180 56 84)">${corner}</g>`;
}

const BACK = `<rect x="2" y="2" width="108" height="164" rx="16" fill="#fff" stroke="${INK}" stroke-width="4"/>
<rect x="9" y="9" width="94" height="150" rx="10" fill="#5b4bdb"/>
<g transform="rotate(-32 56 84)">${[HEX.red, HEX.yellow, HEX.green, HEX.blue]
  .map((c, i) => `<rect x="9" y="${64 + i * 10}" width="94" height="10" fill="${c}"/>`)
  .join('')}</g>
<circle cx="56" cy="84" r="26" fill="#fff" stroke="${INK}" stroke-width="3.5"/>${pie(56, 84, 17)}`;

/** 牌面 SVG；card 為 null 時畫牌背。內容只來自固定樣板，沒有使用者輸入。 */
export function cardSvg(card: Card | null): string {
  return `<svg viewBox="0 0 112 168" aria-hidden="true">${card ? face(card) : BACK}</svg>`;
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
