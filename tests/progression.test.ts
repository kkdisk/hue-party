import { describe, expect, test } from 'vitest';
import { OPPONENTS, quipCue } from '../src/game/characters';
import {
  COSMETICS,
  equipped,
  gainsBetween,
  isUnlocked,
  levelFor,
  xpForEvent,
  xpToNext,
} from '../src/game/progression';
import { ACHIEVEMENTS, emptyStats, recordCareer, recordEvent } from '../src/game/stats';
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
  expect(COSMETICS.filter((c) => isUnlocked(c, fresh)).map((c) => c.id)).toEqual([
    'rainbow',
    'purple',
    'night',
  ]);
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

test('網頁版新成就：連出、局數與擊敗困難電腦', () => {
  const four = (['red', 'blue', 'green', 'yellow'] as const).map((c) => C(c, '4'));
  const e = rig({ hands: [[...four]], rules: { targetScore: 0 } });
  const stats = { ...emptyStats(), roundsPlayed: 4, hardBeaten: 1 };
  Object.assign(e.players[1], { difficulty: 'hard' });
  Object.assign(e.players[2], { difficulty: 'hard' });
  const got: string[][] = [];
  for (const card of four) {
    if (e.players[0].hand.length === 2) e.callLast(0);
    e.play(0, card);
    got.push(e.popEvents().flatMap((ev) => recordCareer(stats, ev, e).map((a) => a.id)));
  }
  expect(got[0]).toEqual([]);
  expect(got[1]).toEqual(['first_combo']);
  expect(got[3]).toEqual(['combo_four', 'warm_up', 'first_win', 'giant_slayer']);
  expect(stats).toMatchObject({ bestCombo: 4, hardBeaten: 3, roundsPlayed: 5 });
});

test('一局定勝負：贏家 0 分也算獲勝，其餘依手牌點數排名', () => {
  const last = C('red', '1');
  const zero = () => C('blue', '0');
  const e = rig({ current: 1, hands: [[zero(), zero()], [last], [zero()]], rules: { targetScore: 0 } });
  e.players[1].saidLast = true;
  e.play(1, last);
  expect(e.phase).toBe('game_over');
  expect(e.lastRoundPoints).toBe(0);
  expect(e.placements()[0].name).toBe('P1');
});

test('連勝：贏了累加、輸了歸零，最佳紀錄保留', () => {
  const stats = emptyStats();
  const seen: number[][] = [];
  for (const winner of [0, 0, 1, 0]) {
    const last = C('red', '1');
    const hands = winner === 0 ? [[last]] : [[C('blue', '1')], [last]];
    const e = rig({ current: winner, hands, rules: { targetScore: 0 } });
    e.play(winner, last);
    for (const ev of e.popEvents()) recordCareer(stats, ev, e);
    seen.push([stats.winStreak, stats.bestStreak]);
  }
  expect(seen).toEqual([
    [1, 1],
    [2, 2],
    [0, 2],
    [1, 2],
  ]);
});

test('淘汰賽出局：連勝歸零，出局的電腦有台詞', () => {
  const out = (loser: number) => {
    const last = C('red', '1');
    const hands = [0, 1, 2].map((i) => Array.from({ length: i === loser ? 5 : 2 }, () => C('blue', '1')));
    const winner = loser === 0 ? 1 : 0;
    hands[winner] = [last];
    const e = rig({ current: winner, hands, rules: { elimination: true } });
    e.play(winner, last);
    return { e, events: e.popEvents() };
  };
  const stats = { ...emptyStats(), winStreak: 3, bestStreak: 3 };
  const lost = out(0);
  for (const ev of lost.events) recordCareer(stats, ev, lost.e);
  expect([lost.e.phase, stats.winStreak, stats.bestStreak]).toEqual(['game_over', 0, 3]);
  const cue = out(2)
    .events.map(quipCue)
    .find((c) => c?.kind === 'eliminated');
  expect(cue).toEqual({ speaker: 2, kind: 'eliminated' });
});

describe('角色台詞', () => {
  test('每位對手在每種時機都有自己的話，而且不和別人重複', () => {
    const kinds = Object.keys(OPPONENTS[0].lines).sort();
    const all: string[] = [];
    for (const c of OPPONENTS) {
      expect(Object.keys(c.lines).sort()).toEqual(kinds);
      const lines = Object.values(c.lines).flat();
      // 半形字算半個；超過 10 個字氣泡會折行
      for (const text of lines) expect(text.replace(/[ -~]{2}/g, 'x').length, text).toBeLessThanOrEqual(10);
      all.push(...lines);
    }
    expect(new Set(all).size).toBe(all.length);
  });
  test('被跳過的人說被跳過的話；質疑失敗不會說抓到了', () => {
    const skip = C('red', 'skip');
    const a = rig({ hands: [[skip, C('blue', '1')]] });
    a.play(0, skip);
    expect(a.popEvents().map(quipCue).filter(Boolean)).toEqual([{ speaker: 1, kind: 'skip' }]);
    for (const bluff of [true, false]) {
      const d4 = C('wild', 'wild4');
      const hands = [[d4, C(bluff ? 'red' : 'blue', '9')]];
      const e = rig({ n: 2, hands, rules: { challengeDrawFour: true } });
      e.play(0, d4, 'blue');
      e.popEvents();
      e.challenge(1);
      expect(quipCue(e.popEvents()[0])).toEqual({ speaker: 1, kind: bluff ? 'challenge' : 'challenge_fail' });
    }
  });
});
