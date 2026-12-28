import { expect, test } from 'vitest';
import { cardName } from '../src/game/cards';
import { MAX_NUMBER, parseNumber } from '../src/game/numbered';
import { makeRound, numberedRound } from '../src/game/referee';
import { Rng } from '../src/game/rng';
import { rig } from './helpers';

const rounds = Array.from({ length: 300 }, (_, seed) => makeRound(Rng.seeded(seed)));

test('一輪 10 題，由簡單到難，可以和不行各半', () => {
  for (const round of rounds) {
    expect(round.map((q) => q.level)).toEqual([1, 1, 1, 1, 2, 2, 2, 3, 3, 3]);
    expect(round.filter((q) => q.answer)).toHaveLength(5);
  }
});

test('答案和實際出牌的結果一致，講解也不會和答案矛盾', () => {
  for (const q of rounds.flat()) {
    const e = rig({ top: q.top, color: q.color, hands: [[q.card]], rules: { stacking: true } });
    e.pendingDraw = q.pending;
    const wild = q.card.color === 'wild' ? 'red' : null;
    const play = () => e.play(0, q.card, wild);
    if (q.answer) expect(play).not.toThrow();
    else expect(play).toThrow();
    // 桌上只看得到一張攻擊牌，要抽的張數必須和它一致
    if (q.pending > 0) expect(q.pending).toBe(q.top.rank === 'draw2' ? 2 : 4);
    expect(q.checks.some((c) => c.pass)).toBe(q.answer);
    expect(q.checks.slice(0, -1).some((c) => c.pass)).toBe(false);
  }
});

test('同一輪不會出現一模一樣的題目', () => {
  const key = (q: (typeof rounds)[0][0]) =>
    [q.top.color, q.top.rank, q.color, q.pending, q.card.color, q.card.rank].join();
  for (const round of rounds) expect(new Set(round.map(key)).size).toBe(10);
});

test('同一題號的題目都一樣，不同題號會換題', () => {
  const all = new Set<string>();
  for (let n = 1; n <= MAX_NUMBER; n++) all.add(JSON.stringify(numberedRound(n)));
  expect(all.size).toBe(MAX_NUMBER);
  for (const n of [1, 25, MAX_NUMBER]) expect(numberedRound(n)).toEqual(numberedRound(n));
});

// 老師可能已經把題號寫進學習單：這裡失敗代表舊題號的題目變了
test('題號 25 的題目固定不變', () => {
  const lines = numberedRound(25).map(
    (q) =>
      `${cardName(q.top)}（${q.color}，抽 ${q.pending}）← ${cardName(q.card)} ${q.answer ? '可以' : '不行'}`,
  );
  expect(lines).toMatchInlineSnapshot(`
    [
      "綠7（green，抽 0）← 藍7 可以",
      "紅4（red，抽 0）← 紅3 可以",
      "黃4（yellow，抽 0）← 藍6 不行",
      "紅8（red，抽 0）← 藍3 不行",
      "綠2（green，抽 0）← 萬用變色 可以",
      "萬用變色（yellow，抽 0）← 黃4 可以",
      "藍7（blue，抽 0）← 黃反轉 不行",
      "黃+2（yellow，抽 2）← 萬用變色 不行",
      "紅+2（red，抽 2）← 萬用+4 可以",
      "萬用+4（yellow，抽 4）← 黃+2 不行",
    ]
  `);
});

test('題號只接受 1 到 999 的整數', () => {
  expect(['1', ' 25 ', '999', '007'].map(parseNumber)).toEqual([1, 25, 999, 7]);
  for (const bad of ['', '0', '1000', '-3', '2.5', '1e2', 'abc']) expect(parseNumber(bad)).toBeNull();
});
