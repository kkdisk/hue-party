/** 特效：落地粒子、大字印章與彩帶。全部不擋操作，播完自動移除；是否播放由呼叫端決定。 */
import { HEX } from './card';
import { h, span } from './dom';

const SHAPE = { star: '★', dot: '●' };

export class Fx {
  readonly el = h('div', { class: 'fx', 'aria-hidden': 'true' });

  /** 從元素中心炸開一圈小星星與圓點。 */
  burst(target: Element, color: string, count: number, ms: number, delay: number): void {
    const r = target.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const reach = Math.max(70, r.width);
    for (let i = 0; i < count; i++) {
      const star = i % 3 === 0;
      const bit = span(star ? 'bit star' : 'bit', star ? SHAPE.star : SHAPE.dot);
      bit.style.color = color;
      this.el.append(bit);
      const angle = (i / count) * Math.PI * 2 + Math.random() * 0.5;
      const dist = reach * (0.75 + Math.random() * 0.75);
      const at = (t: number) =>
        `translate(${x + Math.cos(angle) * dist * t}px, ${y + Math.sin(angle) * dist * t + 60 * t * t}px) translate(-50%, -50%) rotate(${220 * t}deg)`;
      bit.animate(
        [
          { transform: at(0.25), opacity: 1 },
          { transform: at(0.7), opacity: 0.9, offset: 0.5 },
          { transform: at(1), opacity: 0 },
        ],
        { duration: ms, delay, easing: 'ease-out' },
      ).onfinish = () => bit.remove();
    }
  }

  /** 在元素中央蓋一個大字印章，例如 COMBO ×3。 */
  stamp(target: Element, text: string, sub: string, color: string, ms: number): void {
    this.el.querySelector('.stamp')?.remove();
    const r = target.getBoundingClientRect();
    const el = h('div', { class: 'stamp' }, text, span('stamp-sub', sub));
    el.style.background = color;
    el.style.left = `${r.left + r.width / 2}px`;
    el.style.top = `${r.top + r.height * 0.42}px`;
    this.el.append(el);
    const at = (scale: number) => `translate(-50%, -50%) rotate(-8deg) scale(${scale})`;
    el.animate(
      [
        { transform: at(2.2), opacity: 0, easing: 'cubic-bezier(.3,1.6,.5,1)' },
        { transform: at(1), opacity: 1, offset: 0.24 },
        { transform: at(1), opacity: 1, offset: 0.78, easing: 'ease-in' },
        { transform: at(1.3), opacity: 0 },
      ],
      { duration: ms },
    ).onfinish = () => el.remove();
  }

  clear(): void {
    this.el.replaceChildren();
  }
}

/** 從上方灑下的彩帶；放進面板裡才會顯示在面板上層。 */
export function confetti(): HTMLElement {
  const layer = h('div', { class: 'fx', 'aria-hidden': 'true' });
  const colors = [HEX.red, HEX.yellow, HEX.green, HEX.blue, '#fff'];
  for (let i = 0; i < 70; i++) {
    const r = Math.random();
    const x = Math.random() * innerWidth;
    const bit = span('ribbon');
    bit.style.background = colors[i % colors.length];
    bit.style.width = `${7 + r * 8}px`;
    bit.style.height = `${18 - r * 6}px`;
    layer.append(bit);
    bit.animate(
      [
        { transform: `translate(${x}px, -40px)`, opacity: 1 },
        {
          transform: `translate(${x + (r - 0.5) * 260}px, ${innerHeight + 40}px) rotate(${(r - 0.5) * 1440}deg)`,
          opacity: 1,
        },
      ],
      { duration: 1800 + r * 1400, delay: Math.random() * 700, easing: 'cubic-bezier(.3,.1,.8,.7)' },
    ).onfinish = () => bit.remove();
  }
  return layer;
}
