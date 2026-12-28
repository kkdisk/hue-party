import { expect, test } from 'vitest';
import type { Difficulty } from '../src/game/engine';
import { Rng } from '../src/game/rng';
import { legalIn, makeScene, REASON_TEXT, tally, think } from '../src/game/thinking';

const LEVELS: Difficulty[] = ['easy', 'normal', 'hard'];

test('情境有得選，計分加總等於總分，而且選最高分', () => {
  const rng = Rng.seeded(1);
  for (let i = 0; i < 300; i++) {
    const scene = makeScene(i % 2 === 0, rng);
    const legal = legalIn(scene);
    expect(legal.length).toBeGreaterThanOrEqual(3);
    expect(legal.length).toBeLessThan(scene.hand.length);
    for (const level of LEVELS) {
      const { ranked, chosen } = think(scene, level, rng);
      expect(ranked).toHaveLength(legal.length);
      expect(ranked[0].card.uid).toBe(chosen.uid);
      for (const w of ranked) {
        expect(w.parts.reduce((sum, p) => sum + p.points, w.luck)).toBeCloseTo(w.total);
        for (const p of w.parts) expect(REASON_TEXT[p.reason]).toBeTruthy();
      }
    }
  }
});

test('下一位快贏時，困難電腦一定出攔得住的牌', () => {
  const rng = Rng.seeded(2);
  for (let i = 0; i < 200; i++) {
    const { ranked } = think(makeScene(true, rng), 'hard', rng);
    expect(ranked[0].parts.some((p) => p.reason === 'block')).toBe(true);
  }
});

test('簡單電腦的選擇比困難電腦分散', () => {
  const rng = Rng.seeded(3);
  const top = { easy: 0, normal: 0, hard: 0 };
  for (let i = 0; i < 100; i++) {
    const scene = makeScene(false, rng);
    for (const level of LEVELS) {
      const counts = [...tally(scene, level, 100, rng).values()];
      expect(counts.reduce((a, b) => a + b)).toBe(100);
      top[level] += Math.max(...counts) / 100;
    }
  }
  expect(top.easy).toBeLessThan(80);
  expect(top.hard).toBeGreaterThan(90);
});
