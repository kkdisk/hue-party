import { expect, test } from 'vitest';
import {
  COSMETICS,
  equipped,
  gainsBetween,
  isUnlocked,
  levelFor,
  xpForEvent,
  xpToNext,
} from '../src/game/progression';
import { ACHIEVEMENTS, emptyStats, recordEvent } from '../src/game/stats';
import { C, rig } from './helpers';

test('等級門檻逐級增加 50', () => {
  expect([1, 2, 3].map(xpToNext)).toEqual([100, 150, 200]);
  expect(levelFor(0)).toEqual({ level: 1, into: 0, needed: 100 });
  expect(levelFor(99).level).toBe(1);
  expect(levelFor(100)).toEqual({ level: 2, into: 0, needed: 150 });
  expect(levelFor(260)).toEqual({ level: 3, into: 10, needed: 200 });
});

test('只有玩家自己的動作給經驗值，打完一局人人有份', () => {
  const last = C('red', '1');
  const e = rig({ hands: [[last]] });
  e.players[0].saidLast = true;
  e.play(0, last);
  const events = e.popEvents();
  const sum = (who: number) => events.reduce((n, ev) => n + xpForEvent(ev, who), 0);
  expect(sum(0)).toBe(2 + 20 + 50);
  expect(sum(1)).toBe(20);
});

test('成就另外加 100 經驗值', () => {
  const e = rig();
  e.maxPendingSeen = 8;
  const stats = emptyStats();
  e.draw(0);
  for (const ev of e.popEvents()) recordEvent(stats, ev, e);
  expect(stats).toMatchObject({ xp: 100, unlocked: ['stack_master'] });
});

test('外觀依等級或成就解鎖，每種都有預設可用', () => {
  const fresh = { xp: 0, unlocked: [] };
  expect(COSMETICS.filter((c) => isUnlocked(c, fresh)).map((c) => c.id)).toEqual(['rainbow', 'purple']);
  const all = { xp: 100_000, unlocked: ACHIEVEMENTS.map((a) => a.id) };
  expect(COSMETICS.every((c) => isUnlocked(c, all))).toBe(true);
  // 存檔被改成沒解鎖或不存在的外觀時，退回預設
  expect(equipped('back', 'gold', fresh)).toBe('rainbow');
  expect(equipped('back', 'gold', all)).toBe('gold');
  expect(equipped('table', 'gold', all)).toBe('purple');
});

test('結算列出進帳、升級與新外觀', () => {
  const g = gainsBetween({ xp: 90, unlocked: [] }, { xp: 260, unlocked: ['first_win'] });
  expect([g.xp, g.before.level, g.after.level]).toEqual([170, 1, 3]);
  expect(g.unlocks.map((c) => c.id)).toEqual(['midnight', 'gold', 'ocean']);
});
