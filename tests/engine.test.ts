import { describe, expect, test } from 'vitest';
import { decide, estimateBluff } from '../src/game/ai';
import { buildDeck, cardPoints, makeCard, sortHand } from '../src/game/cards';
import { GameEngine, IllegalMove, Player } from '../src/game/engine';
import { Rng } from '../src/game/rng';
import { C, rig } from './helpers';

const kinds = (e: GameEngine) => e.popEvents().map((v) => v.kind);

describe('牌組', () => {
  test('108 張、uid 不重複、總點數正確', () => {
    const deck = buildDeck();
    expect(new Set(deck.map((c) => c.uid)).size).toBe(108);
    expect(deck.reduce((n, c) => n + cardPoints(c), 0)).toBe(360 + 480 + 400);
    expect(deck.filter((c) => c.color === 'wild')).toHaveLength(8);
  });
  test('拒絕不存在的牌', () => {
    expect(() => makeCard('red', 'wild', 1)).toThrow();
    expect(() => makeCard('wild', '5', 1)).toThrow();
  });
  test('手牌可依顏色或點數排序', () => {
    const [a, b, c] = [C('blue', '1'), C('red', '9'), C('yellow', '1')];
    expect(sortHand([a, b, c], 'color')).toEqual([b, c, a]);
    expect(sortHand([a, b, c], 'rank')).toEqual([c, a, b]);
  });
});

describe('基本規則', () => {
  test('同色、同號、萬用牌可出', () => {
    const e = rig();
    expect(e.canPlay(C('red', '1'))).toBe(true);
    expect(e.canPlay(C('blue', '5'))).toBe(true);
    expect(e.canPlay(C('wild', 'wild'))).toBe(true);
    expect(e.canPlay(C('blue', '6'))).toBe(false);
  });
  test('萬用牌需要顏色，之後以指定顏色為準', () => {
    const w = C('wild', 'wild');
    const e = rig({ hands: [[w, C('red', '1'), C('red', '2')]] });
    expect(() => e.play(0, w)).toThrow(IllegalMove);
    e.play(0, w, 'blue');
    expect(e.canPlay(C('blue', '9'))).toBe(true);
    expect(e.canPlay(C('red', '9'))).toBe(false);
  });
  test('不是自己的回合不能出牌', () => {
    const card = C('red', '1');
    const e = rig({ hands: [[], [card, C('red', '2')]] });
    expect(() => e.play(1, card)).toThrow(/還沒輪到你/);
  });
  test('跳過與反轉', () => {
    const skip = C('red', 'skip');
    const a = rig({ hands: [[skip, C('blue', '1')]] });
    a.play(0, skip);
    expect(a.current).toBe(2);
    const rev = C('red', 'reverse');
    const b = rig({ hands: [[rev, C('blue', '1')]] });
    b.play(0, rev);
    expect([b.direction, b.current]).toEqual([-1, 2]);
  });
  test('兩人時反轉等同跳過', () => {
    const rev = C('red', 'reverse');
    const e = rig({ n: 2, hands: [[rev, C('blue', '1')]] });
    e.play(0, rev);
    expect(e.current).toBe(0);
  });
  test('抽到能出的牌保留回合，否則換人', () => {
    const a = rig({ color: 'green' });
    a.draw(0);
    expect(a.current).toBe(0);
    expect(a.legalCards(0)).toEqual([a.drawnCard]);
    a.passTurn(0);
    expect(a.current).toBe(1);
    const b = rig();
    b.draw(0);
    expect(b.current).toBe(1);
  });
  test('沒抽牌不能結束回合', () => {
    expect(() => rig().passTurn(0)).toThrow(IllegalMove);
  });
  test('牌堆用完會重洗棄牌堆', () => {
    const e = rig();
    e.drawPile = [];
    e.discard = [C('blue', '1'), C('blue', '2'), C('red', '5')];
    e.draw(0);
    expect(e.discard).toHaveLength(1);
    expect(kinds(e)).toContain('reshuffle');
  });
});

test('沒有牌可抽時照實說明並換人', () => {
  const e = rig();
  e.drawPile = [];
  expect(e.draw(0)).toEqual([]);
  expect(e.popEvents()[0]).toMatchObject({ kind: 'draw', count: 0, card: null, text: 'P0 沒有牌可以抽' });
  expect(e.current).toBe(1);
});

describe('罰抽與質疑', () => {
  test('不疊加時下家直接抽兩張並跳過', () => {
    const d = C('red', 'draw2');
    const e = rig({ hands: [[d, C('blue', '1')]], rules: { stacking: false } });
    e.play(0, d);
    expect(e.players[1].hand).toHaveLength(5);
    expect(e.current).toBe(2);
  });
  test('+2 與 +4 連續疊加後由沒牌的人吃下', () => {
    const [a, b, c] = [C('red', 'draw2'), C('blue', 'draw2'), C('wild', 'wild4')];
    const pad = () => [C('yellow', '1'), C('yellow', '2')];
    const e = rig({
      n: 4,
      hands: [
        [a, ...pad()],
        [b, ...pad()],
        [c, ...pad()],
      ],
    });
    e.play(0, a);
    e.play(1, b);
    e.play(2, c, 'green');
    expect(e.pendingDraw).toBe(8);
    expect(e.canPlay(C('green', 'draw2'))).toBe(false);
    e.draw(3);
    expect(e.players[3].hand).toHaveLength(11);
    expect(e.current).toBe(0);
  });
  test('質疑成功：對方反罰且保留自己的回合；失敗：加罰兩張並跳過', () => {
    for (const bluff of [true, false]) {
      const d4 = C('wild', 'wild4');
      const e = rig({
        n: 2,
        current: 1,
        hands: [
          [C('yellow', '1'), C('yellow', '2')],
          [d4, C(bluff ? 'red' : 'blue', '9')],
        ],
        rules: { challengeDrawFour: true },
      });
      e.play(1, d4, 'blue');
      expect(e.challenge(0)).toBe(bluff);
      expect(e.players.map((p) => p.hand.length)).toEqual(bluff ? [2, 5] : [8, 1]);
      expect(e.current).toBe(bluff ? 0 : 1);
    }
  });
  test('最後一張是 +2 時下家仍要抽', () => {
    const d = C('red', 'draw2');
    const e = rig({ hands: [[d]] });
    e.play(0, d);
    expect(e.players[1].hand).toHaveLength(5);
    expect(e.phase).toBe('round_over');
  });
  test('AI 估算偷出機率只看公開資訊', () => {
    const e = rig({ n: 2, rules: { challengeDrawFour: true } });
    e.wd4PrevColor = 'red';
    const before = estimateBluff(e, 0, 5);
    e.players[1].hand = [C('red', '1'), C('red', '2')];
    e.wd4Bluffed = true;
    expect(estimateBluff(e, 0, 5)).toBe(before);
  });
});

describe('最後一張', () => {
  const setup = () => {
    const card = C('red', '1');
    return { card, e: rig({ hands: [[card, C('blue', '2')]] }) };
  };
  test('忘記喊會被抓，罰抽兩張', () => {
    const { card, e } = setup();
    e.play(0, card);
    expect(e.catchLast(1)).toBe(0);
    expect(e.players[0].hand).toHaveLength(3);
  });
  test('先喊或及時補喊都安全', () => {
    const a = setup();
    a.e.callLast(0);
    a.e.play(0, a.card);
    expect(() => a.e.catchLast(1)).toThrow(IllegalMove);
    const b = setup();
    b.e.play(0, b.card);
    b.e.callLast(0);
    expect(() => b.e.catchLast(1)).toThrow(IllegalMove);
  });
  test('下一位行動後就不能再抓', () => {
    const { card, e } = setup();
    e.play(0, card);
    e.draw(1);
    expect(() => e.catchLast(2)).toThrow(IllegalMove);
  });
});

describe('村規', () => {
  test('連出時先喊，結束回合還剩兩張以上就不算數', () => {
    const [a, b] = [C('red', '7'), C('blue', '7')];
    const e = rig({ hands: [[a, b, C('green', '1'), C('green', '2')]] });
    e.play(0, a);
    e.callLast(0);
    e.passTurn(0);
    expect(e.players[0].saidLast).toBe(false);
  });
  test('連出時先喊，連到剩一張仍然有效', () => {
    const [a, b] = [C('red', '7'), C('blue', '7')];
    const e = rig({ hands: [[a, b, C('green', '1')]] });
    e.play(0, a);
    e.callLast(0);
    e.play(0, b);
    expect([e.players[0].saidLast, e.lastVulnerable]).toEqual([true, null]);
  });
  test('同號連出後可繼續或結束', () => {
    const [a, b] = [C('red', '7'), C('blue', '7')];
    const e = rig({ hands: [[a, b, C('green', '1')]] });
    e.play(0, a);
    expect([e.current, e.comboRank]).toEqual([0, '7']);
    e.play(0, b);
    expect(e.current).toBe(1);
  });
  test('連出兩張跳過會跳過兩人', () => {
    const [a, b] = [C('red', 'skip'), C('blue', 'skip')];
    const e = rig({ n: 4, hands: [[a, b, C('green', '1')]] });
    e.play(0, a);
    e.play(0, b);
    expect(e.current).toBe(3);
  });
  test('出 7 交換、出 0 傳牌', () => {
    const seven = C('red', '7');
    const a = rig({ hands: [[seven, C('blue', '1')]], rules: { sevenZero: true } });
    expect(() => a.play(0, seven)).toThrow(/交換/);
    a.play(0, seven, null, 2);
    expect(a.players.map((p) => p.hand.length)).toEqual([3, 3, 1]);
    const zero = C('red', '0');
    const b = rig({ hands: [[zero, C('blue', '1')]], rules: { sevenZero: true } });
    b.play(0, zero);
    expect(b.players.map((p) => p.hand.length)).toEqual([3, 1, 3]);
  });
  test('插隊：同色同號可搶出，失敗時不改狀態', () => {
    const same = C('red', '7');
    const e = rig({
      top: C('red', '7'),
      hands: [[], [], [same, C('blue', '1'), C('blue', '2')]],
      rules: { jumpIn: true, sevenZero: true },
    });
    expect(() => e.play(2, same)).toThrow(/交換/);
    expect(e.current).toBe(0);
    e.play(2, same, null, 0);
    expect(e.current).toBe(0);
    expect(kinds(e)).toContain('jump_in');
  });
  test('連出期間不能插隊', () => {
    const e = rig({ top: C('red', '7'), rules: { jumpIn: true } });
    e.comboRank = '7';
    expect(e.canJumpIn(1, C('red', '7'))).toBe(false);
  });
  test('抽到能出為止最多五張', () => {
    const e = rig({ rules: { drawToMatch: true } });
    e.draw(0);
    expect(e.players[0].hand).toHaveLength(8);
  });
});

describe('計分與淘汰賽', () => {
  test('贏家拿到其他人的點數，達標結束比賽', () => {
    const last = C('red', '1');
    const e = rig({
      n: 2,
      hands: [[last], [C('wild', 'wild'), C('red', 'skip')]],
      rules: { targetScore: 70 },
    });
    e.play(0, last);
    expect(e.players[0].score).toBe(70);
    expect(e.phase).toBe('game_over');
    expect(() => e.startRound()).toThrow(IllegalMove);
  });
  test('手牌最多的人下一局開始時出局，開新場恢復全員', () => {
    const last = C('red', '1');
    const e = rig({ n: 4, hands: [[last], [C('blue', '1')]], rules: { elimination: true } });
    e.players[3].hand.push(C('blue', '5'));
    e.play(0, last);
    expect(e.pendingElimination).toBe(3);
    e.startRound();
    expect(e.players.map((p) => p.name)).toEqual(['P0', 'P1', 'P2']);
    e.newGame();
    expect(e.players).toHaveLength(4);
  });
  test('玩家出局就結束比賽並有名次', () => {
    const last = C('red', '1');
    const e = rig({
      n: 4,
      current: 1,
      hands: [[...'1234'].map((r) => C('blue', r as '1')), [last]],
      rules: { elimination: true },
    });
    e.play(1, last);
    expect(e.phase).toBe('game_over');
    expect(e.placements().at(-1)!.name).toBe('P0');
  });
  test('人數與牌量檢查', () => {
    expect(() => new GameEngine([new Player('a')])).toThrow();
    const many = Array.from({ length: 10 }, () => new Player('a'));
    expect(() => new GameEngine(many, { handSize: 11 })).toThrow();
  });
});

test('困難 AI 會攻擊快獲勝的下家', () => {
  const skip = C('red', 'skip');
  const e = rig({ hands: [[], [C('red', '9'), skip, C('red', '8')], [C('blue', '1')]], current: 1 });
  e.players[1] = Object.assign(new Player('AI', false, 'hard'), { hand: e.players[1].hand });
  expect(decide(e, 1, Rng.seeded(1)).card).toBe(skip);
});

test.each([
  ['+2 可以用 +2 或 +4 反擊', C('red', 'draw2'), {}, /只能出 \+2\/\+4 反擊或抽 4 張/],
  ['+4 只能用 +4 反擊', C('wild', 'wild4'), {}, /只能出 \+4 反擊或抽 4 張/],
  ['沒開疊加時不提反擊', C('red', 'draw2'), { stacking: false }, /你正被攻擊，只能抽 4 張/],
  [
    '可以質疑但沒開疊加時，不提疊加',
    C('wild', 'wild4'),
    { stacking: false, challengeDrawFour: true },
    /「質疑 \+4」或抽 4 張/,
  ],
])('被攻擊時的提示：%s', (_, top, rules, message) => {
  const card = C('red', '5');
  const e = rig({ top, color: 'red', hands: [[card, C('blue', '1')]], rules });
  e.pendingDraw = 4;
  e.wd4Suspect = 1;
  expect(() => e.play(0, card)).toThrow(message);
});
