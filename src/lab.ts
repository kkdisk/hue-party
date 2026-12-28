/** 遊戲實驗室（lab.html）：用遊戲真正的規則程式做的互動教材。和遊戲分開打包，文字用系統字型。 */
import './lab.css';
import { loadSettings, openStore, saveSettings, watchOtherTabs } from './app/storage';
import { type Card, COLOR_NAME, cardName, isWild } from './game/cards';
import { MAX_NUMBER } from './game/numbered';
import { type Level, numberedRound, type Question } from './game/referee';
import { Rng } from './game/rng';
import { readLink, roundLink } from './lab-link';
import { numberForm } from './lab-number';
import { startThinking } from './lab-thinking';
import { cardEl } from './ui/card';
import { button, h } from './ui/dom';

const LEVELS: Record<Level, string> = {
  1: '第 1 關：顏色和數字',
  2: '第 2 關：功能牌和萬用牌',
  3: '第 3 關：反擊 +2 和 +4',
};
const rng = new Rng();
const page = location.origin + location.pathname;
const numberBox = document.querySelector<HTMLElement>('#refereeNumber')!;
const stage = document.querySelector<HTMLElement>('#refereeStage')!;

/** 色盲輔助和遊戲共用同一個設定，在哪邊改都算數。 */
const store = openStore();
const readSettings = () => loadSettings(store, matchMedia('(prefers-reduced-motion: reduce)').matches);
const colorBlindBtn = document.querySelector<HTMLButtonElement>('#colorBlind')!;
function showColorBlind(): void {
  const { colorBlind } = readSettings();
  document.body.classList.toggle('color-blind', colorBlind);
  colorBlindBtn.setAttribute('aria-pressed', String(colorBlind));
}
colorBlindBtn.addEventListener('click', () => {
  const settings = readSettings();
  saveSettings(store, { ...settings, colorBlind: !settings.colorBlind });
  showColorBlind();
});
watchOtherTabs({ settings: showColorBlind });
showColorBlind();

const labelled = (title: string, card: Card, note: string | null = null) =>
  h(
    'figure',
    {},
    h('figcaption', {}, title),
    cardEl(card),
    h('b', {}, cardName(card)),
    note && h('small', {}, note),
  );

function startRound(moveFocus: boolean, number = rng.int(1, MAX_NUMBER)): void {
  const round = numberedRound(number);
  /** 每題判對了沒有。 */
  const marks: boolean[] = [];

  const show = (index: number, moveFocus: boolean): void => {
    const q = round[index];
    const heading = h('h3', { tabindex: '-1' }, `第 ${index + 1} / ${round.length} 題`);
    const dots = progress(marks, round.length);
    const reply = h('div', { class: 'reply', 'aria-live': 'polite' });
    const choices = h(
      'div',
      { class: 'choices' },
      button('⭕ 可以出', 'green', () => judge(true)),
      button('❌ 不行', 'red', () => judge(false)),
    );
    const judge = (guess: boolean): void => {
      const right = guess === q.answer;
      marks.push(right);
      dots.replaceWith(progress(marks, round.length));
      choices.remove();
      const last = index === round.length - 1;
      const next = button(last ? '看成績' : '下一題 →', 'yellow', () =>
        last ? finish() : show(index + 1, true),
      );
      reply.append(verdict(q, right), next);
      next.focus({ preventScroll: true });
      reply.scrollIntoView({ block: 'nearest' });
    };
    stage.replaceChildren(
      h('div', { class: 'head' }, heading, h('span', { class: 'level' }, LEVELS[q.level])),
      dots,
      h(
        'div',
        { class: 'cards' },
        labelled('桌上的牌', q.top, isWild(q.top) ? `指定${COLOR_NAME[q.color]}色` : null),
        labelled('你的牌', q.card),
      ),
      q.pending > 0 ? h('p', { class: 'attack' }, `💥 你被攻擊了！不反擊就要抽 ${q.pending} 張`) : '',
      choices,
      reply,
    );
    if (moveFocus) heading.focus({ preventScroll: true });
  };

  const finish = (): void => {
    const score = marks.filter(Boolean).length;
    const missed = round.flatMap((q, i) => (marks[i] ? [] : [reviewItem(q, i + 1)]));
    const heading = h('h3', { tabindex: '-1' }, `題號 ${number}：你答對 ${score} / ${round.length} 題`);
    const praise =
      score === round.length
        ? '🏆 完美！規則裁判室歡迎你加入！'
        : score >= 7
          ? '🎉 很厲害，已經是合格的裁判了！'
          : '🌱 再練習一次，看看裁判檢查的順序，會越來越準喔！';
    stage.replaceChildren(
      h(
        'div',
        { class: 'finish' },
        heading,
        progress(marks, round.length),
        h('p', {}, praise),
        h(
          'ul',
          { class: 'by-level' },
          ...([1, 2, 3] as const).map((level) => {
            const mine = marks.filter((_, i) => round[i].level === level);
            return h(
              'li',
              {},
              `${LEVELS[level]}`,
              h('b', {}, `${mine.filter(Boolean).length} / ${mine.length}`),
            );
          }),
        ),
      ),
      missed.length ? h('h4', {}, '🔍 看看這幾題為什麼判錯') : '',
      missed.length ? h('ol', { class: 'review' }, ...missed) : '',
      h(
        'div',
        { class: 'actions center' },
        missed.length ? button('同樣的 10 題再試一次', 'green', () => startRound(true, number)) : null,
        button('再玩一輪', 'yellow', () => startRound(true)),
      ),
    );
    heading.focus({ preventScroll: true });
    stage.scrollIntoView({ block: 'start' });
  };

  numberBox.replaceChildren(
    numberForm({
      id: 'roundNumber',
      number,
      note: '全班輸入同一個題號，就會拿到一樣的 10 題。',
      onPick: (n) => startRound(true, n),
      onRandom: () => startRound(true),
      link: () => roundLink(page, number),
    }),
  );
  show(0, moveFocus);
  if (moveFocus) stage.scrollIntoView({ block: 'nearest' });
}

/** 10 顆進度點：✓ 判對、✗ 判錯、空心是還沒做。 */
function progress(marks: readonly boolean[], total: number): HTMLElement {
  const right = marks.filter(Boolean).length;
  return h(
    'div',
    { class: 'dots', role: 'img', 'aria-label': `判對 ${right} 題，判錯 ${marks.length - right} 題` },
    ...Array.from({ length: total }, (_, i) => {
      const state = i >= marks.length ? (i === marks.length ? 'now' : '') : marks[i] ? 'right' : 'wrong';
      return h('span', { class: state }, i >= marks.length ? '' : marks[i] ? '✓' : '✗');
    }),
  );
}

/** 結算時回顧判錯的一題。 */
function reviewItem(q: Question, no: number): HTMLElement {
  const top = cardName(q.top) + (isWild(q.top) ? `（指定${COLOR_NAME[q.color]}色）` : '');
  return h(
    'li',
    {},
    h('div', { class: 'pair', 'aria-hidden': 'true' }, cardEl(q.top), cardEl(q.card)),
    h(
      'div',
      {},
      h('b', {}, `第 ${no} 題：桌上是${top}，你的牌是${cardName(q.card)}`),
      h('p', {}, `正確答案是「${q.answer ? '可以出' : '不行'}」。${q.reason}`),
    ),
  );
}

/** 公布答案，並列出裁判一步一步檢查了什麼。 */
function verdict(q: Question, right: boolean): HTMLElement {
  return h(
    'div',
    { class: `verdict ${right ? 'right' : 'wrong'}` },
    h(
      'p',
      {},
      h('b', {}, `${right ? '✅ 判得好！' : '🤔 判錯了。'}答案是「${q.answer ? '可以出' : '不行'}」`),
    ),
    h('p', {}, q.reason),
    h('p', { class: 'how' }, '裁判是這樣檢查的：'),
    h(
      'ol',
      {},
      ...q.checks.map((c) =>
        h(
          'li',
          {},
          `${c.ask} ${c.pass ? '✓ 是 → 可以出' : q.checks.length === 1 ? '✗ 不是 → 不行' : '✗ 不是'}`,
        ),
      ),
      !q.answer && q.checks.length > 1 && h('li', {}, '都不是 → 不行'),
    ),
  );
}

const linked = readLink(location.search);
startRound(false, linked.round ?? undefined);
startThinking(document.querySelector<HTMLElement>('#thinkingStage')!, rng, page, linked.hand);
// 內容是程式畫的，畫好後再捲到連結指定的活動
if (linked.hand && !linked.round) document.querySelector('#thinking')!.scrollIntoView();
