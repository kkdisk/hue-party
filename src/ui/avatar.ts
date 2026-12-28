/** 角色頭像（原創設計）：和卡牌一樣用扁平色塊與粗墨線，以 48×48 的 SVG 繪製。 */
import { type CharacterId, characterOf } from '../game/characters';
import { span } from './dom';

const INK = '#1f1a3a';
const line = `stroke="${INK}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"`;
const shape = (d: string, fill: string) => `<path d="${d}" fill="${fill}" ${line}/>`;
const stroke = (d: string) => shape(d, 'none');
const dot = (x: number, y: number, r: number, fill = INK) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
/** 白底黑瞳、帶反光的眼睛。 */
const eye = (x: number, y: number, r: number) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" ${line}/>${dot(x, y, r * 0.55)}${dot(x + r * 0.2, y - r * 0.25, r * 0.2, '#fff')}`;

const FACES: Record<CharacterId | 'human', string> = {
  // 辣椒：皺眉、得意的笑
  pepper:
    shape('M8 21Q8 12 23 12Q39 12 39 23Q39 40 14 45.5Q21 40 17.5 36Q8 31 8 21Z', '#ff4d5e') +
    shape('M21 11Q20 5 27 2.5L30 5.5Q26 7 26.5 11Z', '#2fbf71') +
    shape('M10 15Q13 9 24 9.5Q34 9.5 37 15Q24 19 10 15Z', '#2fbf71') +
    dot(17, 26, 2.4) +
    dot(30, 26, 2.4) +
    stroke('M12.5 20.5L20.5 23.5M34.5 20.5L26.5 23.5') +
    shape('M18.5 31Q25 33.5 31 30Q30 36 25 36.5Q20 36.5 18.5 31Z', '#fff'),
  // 小怪獸：角、大嘴與牙齒
  gulu:
    shape('M12 17L8 5L20 11ZM36 17L40 5L28 11Z', '#ffc83d') +
    shape('M7 48V25Q7 10 24 10Q41 10 41 25V48Z', '#5b8def') +
    eye(17, 21, 4.6) +
    eye(31, 21, 4.6) +
    shape('M12 29H36Q36 43 24 43Q12 43 12 29Z', INK) +
    `<path d="M15 30h6l-3 5zM27 30h6l-3 5z" fill="#fff"/><path d="M17 39.5Q24 34 31 39.5Q28 42 24 42Q20 42 17 39.5Z" fill="#ff8a95"/>`,
  // 兔子：額頭有閃電
  rabbit:
    shape('M15 21Q9 4 15 3Q22 3 22 19ZM33 21Q39 4 33 3Q26 3 26 19Z', '#fff') +
    `<path d="M16.5 17Q13.5 8 16 7Q19 8 19.5 17ZM31.5 17Q34.5 8 32 7Q29 8 28.5 17Z" fill="#ffb3bd"/>` +
    shape('M9 31Q9 17 24 17Q39 17 39 31Q39 45 24 45Q9 45 9 31Z', '#fff') +
    `<path d="M27.5 18.5L18 26H23.5L21 32.5L30.5 24.5H25Z" fill="#ffb800" stroke="${INK}" stroke-width="1.2" stroke-linejoin="round"/>` +
    dot(16, 31, 2.5) +
    dot(32, 31, 2.5) +
    dot(13, 36, 2.2, '#ffb3bd') +
    dot(35, 36, 2.2, '#ffb3bd') +
    shape('M21.5 37V41.5H26.5V37Z', '#fff') +
    stroke('M18 35.5Q21 38.5 24 36Q27 38.5 30 35.5'),
  // 戴斗笠的伯伯：瞇眼笑、白眉白鬍子
  uncle:
    shape('M11 24Q11 44 24 44Q37 44 37 24Z', '#f3b98a') +
    shape('M3 23L24 5L45 23Q24 28 3 23Z', '#ffc83d') +
    stroke('M24 5L17 24M24 5L31 24') +
    stroke('M15 31Q18 28 21 31M27 31Q30 28 33 31') +
    shape('M24 35Q18 33 13 38Q19 41 24 37.5Q29 41 35 38Q30 33 24 35Z', '#fff'),
  // 機器人：螢幕臉
  bot:
    stroke('M24 12V6') +
    `<circle cx="24" cy="5" r="2.8" fill="#ff4d5e" ${line}/>` +
    shape('M4 24H9V33H4ZM39 24H44V33H39Z', '#8f86b8') +
    `<rect x="8" y="12" width="32" height="30" rx="8" fill="#c8c3e0" ${line}/><rect x="12" y="17" width="24" height="18" rx="5" fill="${INK}"/>` +
    `<path d="M16.5 22.5h5v4h-5zM26.5 22.5h5v4h-5z" fill="#6ff0ff"/><path d="M18 29.5h2.5V31.5h7V29.5H30" fill="none" stroke="#6ff0ff" stroke-width="1.8"/>`,
  // 貓頭鷹老師：學士帽
  tutor:
    shape('M9 48V26Q9 13 24 13Q39 13 39 26V48Z', '#b9794a') +
    eye(17, 27, 6) +
    eye(31, 27, 6) +
    shape('M21.5 32H26.5L24 37Z', '#ffc83d') +
    shape('M24 4L42 11L24 18L6 11Z', '#4a4370') +
    stroke('M38 12.5V20'),
  human:
    shape('M9 26Q9 9 24 9Q39 9 39 26Q39 43 24 43Q9 43 9 26Z', '#ffe0bd') +
    shape('M9 24Q8 7 24 7Q40 7 39 24Q33 21 31 15Q24 21 9 24Z', '#5a3a2e') +
    dot(18, 28, 2.4) +
    dot(30, 28, 2.4) +
    stroke('M18 34Q24 39 30 34'),
};

/** 角色頭像；玩家與不認識的名字用一般人像。內容只來自固定樣板，沒有使用者輸入。 */
export function avatarEl(player: { name: string; isHuman: boolean }, cls = ''): HTMLElement {
  // 玩家可能把暱稱取得和電腦角色一樣
  const who = player.isHuman ? undefined : characterOf(player.name);
  const el = span(`avatar ${cls}`);
  el.setAttribute('aria-hidden', 'true');
  el.style.background = who?.color ?? '#fff';
  el.innerHTML = `<svg viewBox="0 0 48 48">${FACES[who?.id ?? 'human']}</svg>`;
  return el;
}
