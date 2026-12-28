import { expect, test } from 'vitest';
import { makeRound } from '../src/game/referee';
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
    expect(q.checks.some((c) => c.pass)).toBe(q.answer);
    expect(q.checks.slice(0, -1).some((c) => c.pass)).toBe(false);
  }
});

test('同一輪不會出現一模一樣的題目', () => {
  const key = (q: (typeof rounds)[0][0]) =>
    [q.top.color, q.top.rank, q.color, q.pending, q.card.color, q.card.rank].join();
  for (const round of rounds) expect(new Set(round.map(key)).size).toBe(10);
});
