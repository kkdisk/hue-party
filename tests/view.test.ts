import { describe, expect, it } from 'vitest';
import { isVictory, resultFor } from '../src/app/result';
import { ME, viewFor } from '../src/app/view';
import { autoMove, safeMove } from '../src/game/automove';
import { buildRules, DEFAULT_CONFIG, type GameConfig, seatPlayers } from '../src/game/config';
import { GameEngine } from '../src/game/engine';
import { Rng } from '../src/game/rng';
import { restoreEngine, saveEngine } from '../src/game/save';
import { C, rig } from './helpers';

/** 兩位真人加兩位電腦，所有村規都開。 */
const table = (mode: GameConfig['mode'], seed: number) => {
  const seats = [
    { name: '小明', ai: null },
    { name: '辣椒', ai: 'hard' as const },
    { name: '小美', ai: null },
    { name: '咕嚕', ai: 'easy' as const },
  ];
  const rules = buildRules({ ...DEFAULT_CONFIG, mode, target: 200, sevenZero: true, jumpIn: true });
  return new GameEngine(seatPlayers(seats), rules, Rng.seeded(seed));
};

/** 全部交給電腦打完一場，每一步都檢查。 */
function playOut(e: GameEngine, seed: number, check: (e: GameEngine) => void): void {
  const rng = Rng.seeded(seed);
  e.newGame();
  for (let i = 0; i < 5000 && e.phase !== 'game_over'; i++) {
    if (e.phase === 'round_over') e.startRound();
    else autoMove(e, () => true, rng);
    check(e);
  }
  expect(e.phase).toBe('game_over');
}

describe('每個座位看到的盤面', () => {
  it.each(['single', 'classic', 'elimination'] as const)('%s：自己都是 0 號，其他人順序不變', (mode) => {
    for (const seed of [1, 2, 3]) {
      playOut(table(mode, seed), seed, (e) => {
        const n = e.players.length;
        e.players.forEach((me, seat) => {
          const v = viewFor(e, seat, { mode });
          const order = [...e.players.slice(seat), ...e.players.slice(0, seat)];
          expect(v.players.map((p) => p.name)).toEqual(order.map((p) => p.name));
          expect(v.players.map((p) => p.index)).toEqual(order.map((_, i) => i));
          expect(v.players.map((p) => p.cardCount)).toEqual(order.map((p) => p.hand.length));
          expect(v.hand).toEqual(me.hand);
          expect(v.myTurn).toBe(e.phase === 'playing' && e.current === seat);
          if (e.phase !== 'playing') return;
          // 照自己看到的方向數下一位，和引擎算的是同一個人
          const now = v.players.findIndex((p) => p.isCurrent);
          expect(v.players[(now + v.direction + n) % n].name).toBe(e.players[e.nextIndex()].name);
          const usable = v.myTurn ? e.legalCards(seat) : e.jumpInCards(seat);
          expect(v.usable).toEqual(new Set(usable.map((c) => c.uid)));
        });
      });
    }
  });

  it('提示文字以自己的角度說話', () => {
    const e = rig({ n: 3, current: 1, hands: [[C('green', '1'), C('green', '2')], [C('red', '7')]] });
    e.lastVulnerable = 2;
    expect(viewFor(e, 0).statusText).toBe('⏳ P1 思考中…');
    expect(viewFor(e, 0).canCatch).toBe(true);
    expect(viewFor(e, 1).statusText).toBe('輪到你了！點發光的牌出牌');
    expect(viewFor(e, 2).statusText).toMatch('你只剩一張卻沒喊');
    expect(viewFor(e, 2).players[ME].vulnerable).toBe(true);
    expect(viewFor(e, 2).canCatch).toBe(false);
  });
});

describe('替座位行動', () => {
  it('不會替真人插隊', () => {
    const top = C('blue', '6');
    const make = () =>
      rig({ n: 3, top, current: 1, rules: { jumpIn: true }, hands: [[C('blue', '6'), C('red', '1')]] });
    let jumped = 0;
    for (let seed = 0; seed < 60; seed++) {
      const human = make();
      autoMove(human, (i) => i !== 0, Rng.seeded(seed));
      expect(human.players[0].hand).toHaveLength(2);
      const auto = make();
      autoMove(auto, () => true, Rng.seeded(seed));
      if (auto.players[0].hand.length === 1) jumped += 1;
    }
    expect(jumped).toBeGreaterThan(0);
  });

  it('時間到的動作一定合法，整局都不會卡住', () => {
    const e = table('single', 5);
    e.newGame();
    for (let i = 0; i < 200 && e.phase === 'playing'; i++) expect(() => safeMove(e)).not.toThrow();
  });
});

describe('多人局的存檔和結算', () => {
  it('多位真人的牌局也能還原，真人不必坐第一位', () => {
    const rules = { targetScore: 0 };
    const seats = [
      { name: '辣椒', ai: 'hard' as const },
      { name: '小明', ai: null },
      { name: '小美', ai: null },
    ];
    const e = new GameEngine(seatPlayers(seats), rules, Rng.seeded(3));
    e.newGame();
    for (let i = 0; i < 6; i++) autoMove(e, () => true, Rng.seeded(i));
    const saved = JSON.parse(JSON.stringify(saveEngine(e)));
    const back = new GameEngine(seatPlayers(seats), rules);
    restoreEngine(saved, back);
    expect(saveEngine(back)).toEqual(saved);
    expect(back.players.map((p) => p.isHuman)).toEqual([false, true, true]);
    saved.drawPile.pop();
    expect(() => restoreEngine(saved, new GameEngine(seatPlayers(seats), rules))).toThrow();
  });

  it('結算從每個人的角度來看，出局的人也看得到', () => {
    const e = table('elimination', 4);
    playOut(e, 4, () => {
      if (e.phase === 'playing') return;
      for (const me of e.roster) {
        const r = JSON.parse(JSON.stringify(resultFor(e, me)));
        expect(r.ranking).toHaveLength(e.roster.length);
        expect(r.ranking.filter((p: { isMe: boolean }) => p.isMe)).toHaveLength(1);
        const champion = r.over && e.placements()[0] === me;
        expect(isVictory(r)).toBe(e.players[e.roundWinner!] === me || champion);
      }
    });
  });
});
