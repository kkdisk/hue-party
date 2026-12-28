/** 遊戲實驗室共用的題號輸入框。 */
import { MAX_NUMBER, parseNumber } from './game/numbered';
import { button, h } from './ui/dom';

interface NumberFormOptions {
  id: string;
  number: number;
  note: string;
  onPick: (number: number) => void;
  onRandom: () => void;
  /** 這一題的網址。 */
  link: () => string;
}

export function numberForm({ id, number, note, onPick, onRandom, link }: NumberFormOptions): HTMLFormElement {
  const input = h('input', {
    id,
    type: 'text',
    inputmode: 'numeric',
    maxlength: 3,
    autocomplete: 'off',
    value: number,
    'aria-describedby': `${id}Note`,
    onFocus: () => input.select(),
  });
  const hint = h('small', { id: `${id}Note`, role: 'status' }, note);
  const copy = async () => {
    const url = link();
    hint.className = '';
    try {
      await navigator.clipboard.writeText(url);
      hint.textContent = '✅ 已複製連結！貼給全班，打開就是這一題。';
    } catch {
      hint.textContent = `請自己複製這個連結：${url}`; // 瀏覽器不允許寫入剪貼簿
    }
  };
  const submit = (ev: Event) => {
    ev.preventDefault();
    const wanted = parseNumber(input.value);
    if (wanted !== null) {
      onPick(wanted);
      return;
    }
    hint.textContent = `題號請輸入 1 到 ${MAX_NUMBER} 的數字。`;
    hint.className = 'minus';
    input.setAttribute('aria-invalid', 'true');
    input.focus();
  };
  return h(
    'form',
    { class: 'number', novalidate: true, onSubmit: submit },
    h('label', { for: id }, '題號'),
    input,
    h('button', { type: 'submit', class: 'btn white', 'data-id': 'go' }, '出這題'),
    button('🎲 隨機', 'white', onRandom, { 'data-id': 'random' }),
    button('🔗 複製連結', 'white', () => void copy()),
    hint,
  );
}
