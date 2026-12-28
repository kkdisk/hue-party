/** 遊戲實驗室：看電腦怎麼想。先猜電腦會出哪張，再公布每張牌的計分。 */
import { PROFILES } from './game/ai';
import { type Card, cardName } from './game/cards';
import type { Difficulty } from './game/engine';
import { MAX_NUMBER } from './game/numbered';
import type { Rng } from './game/rng';
import {
  legalIn,
  numberedRng,
  numberedScene,
  REASON_TEXT,
  type Scene,
  type Thought,
  tally,
  think,
} from './game/thinking';
import { type HandLink, handLink } from './lab-link';
import { numberForm } from './lab-number';
import { cardEl } from './ui/card';
import { button, h } from './ui/dom';

const DIFFICULTIES: readonly Difficulty[] = ['easy', 'normal', 'hard'];
const TIMES = 100;

/** 分數最多兩位小數，這樣各項加起來剛好等於總分。 */
const plain = (n: number) => String(Math.round(n * 100) / 100).replace('-', '−');
const signed = (n: number) =>
  h('span', { class: n < 0 ? 'minus' : 'plus' }, n < 0 ? `−${plain(-n)}` : `+${plain(n)}`);

export function startThinking(stage: HTMLElement, rng: Rng, page: string, linked: HandLink | null): void {
  let { number, threat, difficulty }: HandLink = linked ?? {
    number: rng.int(1, MAX_NUMBER),
    threat: false,
    difficulty: 'easy',
  };
  let scene: Scene;
  let guess: Card | null = null;
  let thought: Thought | null = null;
  let counts: Map<number, number>[] | null = null;

  const deal = () => {
    scene = numberedScene(number, threat);
    guess = null;
    thought = null;
    counts = null;
  };

  const shuffle = () => {
    number = rng.int(1, MAX_NUMBER);
    deal();
  };
  const consider = (d: Difficulty) => think(scene, d, numberedRng(number, 'think', DIFFICULTIES.indexOf(d)));

  /** 重畫後把焦點放回同名的按鈕，鍵盤操作才不會中斷。 */
  const update = (change: () => void, focus: string) => () => {
    change();
    render();
    stage.querySelector<HTMLElement>(`[data-id="${focus}"]`)?.focus({ preventScroll: true });
  };

  const option = (id: string, label: string, on: boolean, change: () => void) =>
    button(label, 'white', update(change, id), { 'data-id': id, 'aria-pressed': String(on) });

  function pickers(): HTMLElement {
    const situation = (id: string, label: string, value: boolean) =>
      option(id, label, threat === value, () => {
        if (threat === value) return;
        threat = value;
        deal();
      });
    return h(
      'div',
      { class: 'pickers' },
      numberForm({
        id: 'handNumber',
        number,
        note: '全班輸入同一個題號、選同一種情況，就會看到同一手牌。',
        onPick: (n) =>
          update(() => {
            number = n;
            deal();
          }, 'go')(), // 焦點不留在輸入框，手機鍵盤才會收起來
        onRandom: update(shuffle, 'random'),
        link: () => handLink(page, { number, threat, difficulty }),
      }),
      h(
        'fieldset',
        {},
        h('legend', {}, '情況'),
        situation('usual', '一般情況', false),
        situation('threat', '下一位只剩 2 張', true),
      ),
      h(
        'fieldset',
        {},
        h('legend', {}, '難度'),
        ...DIFFICULTIES.map((d) =>
          option(d, PROFILES[d].label, difficulty === d, () => {
            difficulty = d;
            if (thought) thought = consider(d); // 同一手牌換個腦袋再想一次
          }),
        ),
      ),
    );
  }

  function hand(): HTMLElement {
    const legal = new Set(legalIn(scene).map((c) => c.uid));
    return h(
      'div',
      { class: 'cpu-hand' },
      ...scene.hand.map((card) => {
        const ok = legal.has(card.uid);
        const chosen = thought?.chosen.uid === card.uid;
        const guessed = guess?.uid === card.uid;
        const choose = update(() => {
          guess = card;
          thought = consider(difficulty);
        }, 'result');
        return h(
          'button',
          {
            type: 'button',
            class: `${ok ? '' : 'illegal'} ${chosen ? 'chosen' : ''} ${guessed ? 'guessed' : ''}`,
            disabled: !ok || thought !== null,
            onClick: choose,
          },
          cardEl(card),
          cardName(card),
          !ok && h('small', {}, '不能出'),
          (chosen || guessed) &&
            h('small', { class: 'tag' }, chosen && guessed ? '猜對了！' : chosen ? '電腦選的' : '你猜的'),
        );
      }),
    );
  }

  function scores({ ranked, chosen }: Thought): HTMLElement {
    const legal = new Set(ranked.map((w) => w.card.uid));
    return h(
      'ul',
      { class: 'scores' },
      ...ranked.map((w) =>
        h(
          'li',
          { class: w.card.uid === chosen.uid && 'chosen' },
          h(
            'div',
            { class: 'total' },
            h('span', {}, cardName(w.card)),
            h('span', {}, `${plain(w.total)} 分`),
          ),
          h(
            'ul',
            {},
            ...w.parts.map((p) => h('li', {}, REASON_TEXT[p.reason], signed(p.points))),
            h('li', {}, '🎲 隨機加分', signed(w.luck)),
          ),
        ),
      ),
      ...scene.hand
        .filter((c) => !legal.has(c.uid))
        .map((c) =>
          h('li', {}, h('div', { class: 'total' }, h('span', {}, cardName(c)), '不能出，不用打分數')),
        ),
    );
  }

  function results(): HTMLElement | null {
    if (!counts) return null;
    const columns = counts;
    const best = columns.map((c) => Math.max(...c.values()));
    return h(
      'div',
      {},
      h(
        'table',
        { class: 'tally' },
        h('caption', {}, `同一手牌各想 ${TIMES} 次，每張牌被選中幾次？`),
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            h('th', {}, '牌'),
            ...DIFFICULTIES.map((d) => h('th', { scope: 'col' }, PROFILES[d].label)),
          ),
        ),
        h(
          'tbody',
          {},
          ...legalIn(scene).map((card) =>
            h(
              'tr',
              {},
              h('th', { scope: 'row' }, cardName(card)),
              ...columns.map((c, i) => {
                const n = c.get(card.uid)!;
                const bar = h('span', { class: 'bar' });
                bar.style.setProperty('--share', `${(n * 100) / TIMES}%`);
                return h('td', { class: n === best[i] && 'top' }, String(n), bar);
              }),
            ),
          ),
        ),
      ),
      h(
        'p',
        {},
        '簡單的電腦隨機加分最多可以到 40 分，所以選擇比較分散；困難的最多只加 0.5 分，通常都選同一張。',
      ),
    );
  }

  function render(): void {
    const right = guess?.uid === thought?.chosen.uid;
    stage.replaceChildren(
      pickers(),
      h(
        'div',
        { class: 'scene' },
        h('figure', {}, h('figcaption', {}, '桌上的牌'), cardEl(scene.top), h('b', {}, cardName(scene.top))),
        h(
          'p',
          { class: `next-player ${threat ? 'danger' : ''}` },
          threat ? '⚠️ 3 人對戰，下一位只剩 2 張，快要贏了！' : `3 人對戰，下一位還有 ${scene.nextCards} 張牌`,
        ),
      ),
      h('h3', {}, thought ? '電腦的手牌' : '這是電腦的手牌，猜猜它會出哪一張？'),
      hand(),
      thought
        ? h(
            'div',
            {},
            h(
              'h3',
              { tabindex: '-1', 'data-id': 'result' },
              `電腦出了「${cardName(thought.chosen)}」${right ? '，你猜對了！🎉' : `，你猜的是「${cardName(guess!)}」`}`,
            ),
            scores(thought),
            h(
              'div',
              { class: 'actions' },
              button(
                `讓它想 ${TIMES} 次`,
                'green',
                update(() => {
                  counts = DIFFICULTIES.map((d, i) =>
                    tally(scene, d, TIMES, numberedRng(number, 'tally', i)),
                  );
                }, 'many'),
                { 'data-id': 'many' },
              ),
              button('換一手牌', 'yellow', update(shuffle, 'random')),
            ),
            results(),
          )
        : '',
    );
  }

  deal();
  render();
}
