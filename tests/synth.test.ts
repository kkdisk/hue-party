import { describe, expect, test } from 'vitest';
import {
  CEILING,
  comboRate,
  levelOf,
  loudness,
  render,
  SOUND_NAMES,
  seatPan,
  softClip,
  TARGET_DB,
} from '../src/ui/synth';

const db = (x: number) => 20 * Math.log10(x);
/** 不加權的對照量法：最響 0.2 秒的 RMS。 */
function plainRms(s: Float32Array, rate: number): number {
  const w = Math.round(rate * 0.2);
  let sum = 0;
  let best = 0;
  for (let i = 0; i < s.length; i++) {
    sum += s[i] ** 2 - (i >= w ? s[i - w] ** 2 : 0);
    best = Math.max(best, sum);
  }
  return db(Math.sqrt(best / w));
}

test('響度量測符合 BS.1770 的基準（1 kHz 滿刻度正弦波為 -3.01）', () => {
  for (const rate of [44_100, 48_000]) {
    const sine = Float32Array.from({ length: rate }, (_, i) => Math.sin((2 * Math.PI * 997 * i) / rate));
    expect(loudness(sine, rate)).toBeCloseTo(-3.01, 1);
    expect(
      loudness(
        sine.map((x) => x / 2),
        rate,
      ),
    ).toBeCloseTo(-9.03, 1);
  }
});

describe.each([44_100, 48_000])('取樣率 %i', (rate) => {
  test.each(SOUND_NAMES)('%s 音量一致且沒有爆音', (name) => {
    const s = render(name, rate);
    expect(s.every(Number.isFinite)).toBe(true);
    expect(s.length / rate).toBeLessThan(2);

    // 音量一致：響度落在標準值，換一種量法也不會差太多
    expect(Math.abs(loudness(s, rate) - TARGET_DB - levelOf(name))).toBeLessThan(0.5);
    expect(Math.abs(plainRms(s, rate) - TARGET_DB - levelOf(name))).toBeLessThan(5);

    // 不破音：峰值留有餘裕
    const peak = s.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
    expect(peak).toBeLessThanOrEqual(CEILING + 1e-6);

    // 頭尾從零開始、回到零，沒有直流偏移，播放時才不會有「啪」聲
    expect(Math.abs(s[0])).toBeLessThan(1e-4);
    expect(Math.abs(s.at(-1)!)).toBeLessThan(1e-4);
    const tail = s.subarray(-Math.round(rate * 0.001));
    expect(tail.reduce((m, x) => Math.max(m, Math.abs(x)), 0)).toBeLessThan(0.02);
    expect(Math.abs(s.reduce((a, x) => a + x, 0) / s.length)).toBeLessThan(0.002);
  });
});

test('有音高的音效中間沒有斷點', () => {
  for (const name of ['skip', 'reverse', 'color', 'stack', 'turn', 'combo', 'win', 'lose'] as const) {
    const s = render(name, 48_000);
    let jump = 0;
    for (let i = 1; i < s.length; i++) jump = Math.max(jump, Math.abs(s[i] - s[i - 1]));
    expect(jump, name).toBeLessThan(0.15);
  }
});

test('合成結果固定不變', () => {
  expect(render('shuffle', 44_100)).toEqual(render('shuffle', 44_100));
});

test('同時播放很多音效也不會破音', () => {
  const all = SOUND_NAMES.map((n) => render(n, 48_000));
  const longest = Math.max(...all.map((s) => s.length));
  for (let i = 0; i < longest; i++) {
    const sum = all.reduce((a, s) => a + (s[i] ?? 0), 0);
    if (Math.abs(softClip(sum)) > 1) throw new Error(`第 ${i} 個取樣破音`);
  }
  expect(softClip(0.5)).toBe(0.5);
  expect(softClip(-0.9)).toBeLessThan(-0.8);
});

test('連出音高逐次升高，之後維持最高音', () => {
  const rates = [2, 3, 4, 5, 6, 7, 8].map(comboRate);
  expect(rates[0]).toBe(1);
  for (let i = 1; i < rates.length; i++) expect(rates[i]).toBeGreaterThan(rates[i - 1]);
  expect(comboRate(50)).toBe(comboRate(9));
});

test('左右聲道照座位排列，玩家在中間', () => {
  expect(seatPan(0, 6)).toBe(0);
  expect(seatPan(null, 6)).toBe(0);
  expect(seatPan(1, 2)).toBe(0);
  const pans = [1, 2, 3, 4, 5].map((i) => seatPan(i, 6));
  expect(pans.map((p) => Math.round(p * 100) / 100)).toEqual([-0.7, -0.35, 0, 0.35, 0.7]);
});
