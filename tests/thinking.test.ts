import { expect, test } from 'vitest';
import { cardName } from '../src/game/cards';
import type { Difficulty } from '../src/game/engine';
import { MAX_NUMBER } from '../src/game/numbered';
import { Rng } from '../src/game/rng';
import {
  legalIn,
  makeScene,
  numberedRng,
  numberedScene,
  REASON_TEXT,
  tally,
  think,
} from '../src/game/thinking';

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
    expect(ranked[0].parts.some((p) => p.reason === 'block' || p.reason === 'detour')).toBe(true);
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

test('同一題號的牌、計分和統計都一樣，不同題號會換牌', () => {
  const run = (number: number, threat: boolean) => {
    const scene = numberedScene(number, threat);
    return LEVELS.map((d, i) => [
      scene,
      think(scene, d, numberedRng(number, 'think', i)),
      [...tally(scene, d, 100, numberedRng(number, 'tally', i))],
    ]);
  };
  const seen = new Set<string>();
  for (let n = 1; n <= 999; n++) {
    seen.add(JSON.stringify(numberedScene(n, false)));
    seen.add(JSON.stringify(numberedScene(n, true)));
  }
  expect(seen.size).toBe(1998);
  for (const n of [1, 25, 999])
    for (const threat of [false, true]) expect(run(n, threat)).toEqual(run(n, threat));
});

// 老師可能已經把題號寫進學習單：這裡失敗代表舊題號的牌變了
test('題號 25 的牌固定不變', () => {
  const names = (threat: boolean) => {
    const { top, hand } = numberedScene(25, threat);
    return [top, ...hand].map(cardName);
  };
  expect(names(false)).toMatchInlineSnapshot(`
    [
      "藍7",
      "紅7",
      "綠5",
      "綠7",
      "藍6",
      "藍9",
    ]
  `);
  expect(names(true)).toMatchInlineSnapshot(`
    [
      "綠5",
      "黃6",
      "黃跳過",
      "綠0",
      "綠3",
      "綠+2",
    ]
  `);
});

test('畫面上捨入到兩位小數的各項分數，加起來剛好是顯示的總分', () => {
  const cents = (n: number) => Math.round(n * 100);
  for (let n = 1; n <= MAX_NUMBER; n++) {
    for (const threat of [false, true]) {
      const scene = numberedScene(n, threat);
      LEVELS.forEach((d, i) => {
        for (const w of think(scene, d, numberedRng(n, 'think', i)).ranked)
          expect(w.parts.reduce((sum, p) => sum + cents(p.points), cents(w.luck))).toBe(cents(w.total));
      });
    }
  }
});

test('困難電腦用反轉繞過下一位時，理由和直接攔住不同', () => {
  const reasons = new Map<string, Set<string>>();
  for (let n = 1; n <= MAX_NUMBER; n++) {
    for (const w of think(numberedScene(n, true), 'hard', Rng.seeded(n)).ranked)
      for (const p of w.parts)
        if (p.points >= 40) reasons.set(w.card.rank, (reasons.get(w.card.rank) ?? new Set()).add(p.reason));
  }
  expect([...reasons.get('reverse')!]).toEqual(['detour']);
  for (const rank of ['skip', 'draw2', 'wild4']) expect([...reasons.get(rank)!]).toEqual(['block']);
});
