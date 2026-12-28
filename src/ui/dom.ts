/** 小型 DOM 工具。文字一律走 textContent，玩家輸入的名字不會被當成 HTML。 */
type Child = Node | string | null | false;
type Props = Record<string, string | number | boolean | ((ev: Event) => void) | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'class') el.className = String(value);
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  for (const child of children) if (child) el.append(child);
  return el;
}

export type Tone = 'yellow' | 'green' | 'blue' | 'red' | 'white';

export function button(text: string, tone: Tone, onClick: () => void, extra: Props = {}): HTMLButtonElement {
  return h('button', { type: 'button', ...extra, class: `btn ${tone} ${extra.class ?? ''}`, onClick }, text);
}

/** 可自動換行又不會拆開 emoji 的標籤。 */
export const span = (cls: string, text = ''): HTMLSpanElement => h('span', { class: cls }, text);

export interface DialogHandle {
  el: HTMLDialogElement;
  close: () => void;
}

interface DialogOptions {
  title: string;
  class?: string;
  /** 按 Esc 時執行；不給則不能用 Esc 關閉。 */
  onEscape?: () => void;
}

let dialogSeq = 0;

/** 開啟置中的面板；帶 data-key 的按鈕可以用對應按鍵選取。 */
export function openDialog(opts: DialogOptions, ...children: Child[]): DialogHandle {
  const id = `dlg-${++dialogSeq}`;
  const el = h(
    'dialog',
    { class: `panel ${opts.class ?? ''}`, 'aria-labelledby': id },
    h('h2', { id }, opts.title),
    ...children,
  );
  const close = () => {
    el.close();
    el.remove();
  };
  el.addEventListener('cancel', (ev) => {
    ev.preventDefault();
    opts.onEscape?.();
  });
  el.addEventListener('keydown', (ev) => {
    if (ev.repeat || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.key === 'Escape' && !opts.onEscape) ev.preventDefault();
    el.querySelector<HTMLButtonElement>(`button[data-key="${CSS.escape(ev.key)}"]`)?.click();
  });
  document.body.append(el);
  el.showModal();
  el.scrollTop = 0; // 自動對焦底部按鈕時，瀏覽器會把標題捲出畫面
  return { el, close };
}
