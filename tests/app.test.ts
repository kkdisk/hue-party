import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { GameController } from '../src/app/controller';
import type { Beat } from '../src/app/director';
import { loadMatch, loadSettings, loadStats, saveMatch, saveSettings, saveStats } from '../src/app/storage';
import type { TurnClock } from '../src/app/table-game';
import {
  DEFAULT_CONFIG,
  type GameConfig,
  isStarter,
  matchingPreset,
  RULE_PRESETS,
  STARTER_CONFIG,
  sanitizeConfig,
} from '../src/game/config';
import { Rng } from '../src/game/rng';
import { saveGame } from '../src/game/save';
import { emptyStats } from '../src/game/stats';
import { pickRuleTip, type RuleTipId } from '../src/game/tips';
import { C, rig } from './helpers';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function make(engine?: ReturnType<typeof rig>, limit = 0) {
  const c = new GameController(emptyStats(), Rng.seeded(7));
  const hints: string[] = [];
  c.onHint = (t) => hints.push(t);
  if (engine) {
    c.attach(engine, limit);
    c.sync();
  }
  return { c, hints };
}

/** 有事做就替玩家做，走完整套選色／選對象流程。 */
function autoPlay(c: GameController): void {
  const v = c.view()!;
  if (!v.myTurn) return;
  if (v.lastHint) c.lastCard();
  const uid = [...v.usable][0];
  if (uid === undefined) {
    if (v.canPass) c.pass();
    else c.draw();
    return;
  }
  const req = c.preparePlay(uid)!;
  c.play(req.card, req.needsColor ? 'red' : null, req.needsTarget ? 1 : null);
}

const modes: Partial<GameConfig>[] = [
  { mode: 'single', aiCount: 3 },
  { ...STARTER_CONFIG },
  { mode: 'classic', target: 200, aiCount: 1 },
  { mode: 'classic', target: 200, aiCount: 3, sevenZero: true, jumpIn: true, drawToMatch: true },
  { mode: 'quick', aiCount: 2 },
  { mode: 'elimination', aiCount: 5, jumpIn: true, sevenZero: true },
];

test.each(modes)('完整打完一場 %o', (over) => {
  const { c } = make();
  let finished = false;
  let rounds = 0;
  c.onRoundOver = () => {
    rounds += 1;
    if (c.engine!.phase === 'game_over') finished = true;
    else c.nextRound();
  };
  c.newGame({ ...DEFAULT_CONFIG, ...over });
  for (let i = 0; i < 60_000 && !finished; i++) {
    vi.advanceTimersByTime(100);
    if (!c.director.busy) autoPlay(c);
  }
  expect(finished).toBe(true);
  expect(c.stats.roundsPlayed).toBe(rounds);
  expect(c.stats.gamesPlayed).toBe(1);
  if (c.config!.mode === 'single') expect(rounds).toBe(1);
});

describe('流程', () => {
  test('盤面在出牌落地後才更新，演出播完 AI 才行動', () => {
    const card = C('red', '1');
    const e = rig({ hands: [[card, C('blue', '2'), C('blue', '3')]] });
    const { c } = make(e);
    const log: string[] = [];
    c.director.onBeat = (b: Beat) => log.push(b.event?.kind ?? '-');
    c.director.onCommit = (v) => log.push(`commit:${v.hand.length}`);
    c.play(card);
    expect(log).toEqual(['play']);
    vi.advanceTimersByTime(450);
    expect(log).toEqual(['play', 'commit:2', 'turn']);
    expect(e.current).toBe(1);
    vi.advanceTimersByTime(3000);
    expect(log.length).toBeGreaterThan(3);
  });
  test('快轉會立即演完但不遺漏盤面', () => {
    const card = C('red', 'skip');
    const { c } = make(rig({ hands: [[card, C('blue', '2'), C('blue', '3')]] }));
    let commits = 0;
    c.director.onCommit = () => commits++;
    c.play(card);
    c.director.fastForward();
    expect([commits, c.director.busy]).toEqual([1, false]);
  });
  test('暫停時 AI 不動，恢復後繼續', () => {
    const e = rig({ current: 1 });
    const { c } = make(e);
    c.pause();
    vi.advanceTimersByTime(60_000);
    expect(e.discard).toHaveLength(1);
    expect(e.current).toBe(1);
    c.resume();
    vi.advanceTimersByTime(5000);
    expect(e.popEvents().length + e.discard.length + Number(e.current !== 1)).toBeGreaterThan(1);
  });
  test('暫停時結算不會跳出，恢復後才跳', () => {
    const last = C('red', '1');
    const { c } = make(rig({ hands: [[last]] }));
    const over = vi.fn();
    c.onRoundOver = over;
    c.play(last);
    c.pause();
    vi.advanceTimersByTime(20_000);
    expect(over).not.toHaveBeenCalled();
    c.resume();
    vi.advanceTimersByTime(1000);
    expect(over).toHaveBeenCalledTimes(1);
  });
  test('插隊選對象期間 AI 等待，取消後繼續', () => {
    const same = C('red', '7');
    const e = rig({
      top: C('red', '7'),
      current: 1,
      hands: [[same, C('blue', '1')]],
      rules: { jumpIn: true, sevenZero: true },
    });
    const { c } = make(e);
    expect(c.preparePlay(same.uid)).toMatchObject({ needsTarget: true, needsColor: false });
    vi.advanceTimersByTime(30_000);
    expect(e.current).toBe(1);
    c.cancelPlay();
    vi.advanceTimersByTime(1500);
    expect(e.current).not.toBe(1);
  });
  test('對手的 +4 還在飛時點牌堆，不會誤吃罰抽', () => {
    const d4 = C('wild', 'wild4');
    const e = rig({
      n: 2,
      current: 1,
      hands: [
        [C('blue', '1'), C('blue', '2')],
        [d4, C('blue', '9')],
      ],
      rules: { challengeDrawFour: true },
    });
    const { c } = make(e);
    c.director.fastForward();
    e.play(1, d4, 'blue');
    c.sync();
    expect(c.draw()).toBe(false);
    expect([e.players[0].hand.length, e.pendingDraw]).toEqual([2, 4]);
    vi.advanceTimersByTime(450); // 落地後看得到 +4，就可以選擇抽牌
    expect(c.draw()).toBe(true);
    expect(e.players[0].hand).toHaveLength(6);
  });
  test('不能出的牌會說明原因', () => {
    const bad = C('blue', '1');
    const { c, hints } = make(rig({ hands: [[bad, C('red', '1')]] }));
    expect(c.preparePlay(bad.uid)).toBeNull();
    expect(hints[0]).toContain('不能接在');
  });
  test('「最後一張」鍵優先抓人', () => {
    const e = rig();
    e.lastVulnerable = 2;
    e.players[2].hand = [C('blue', '1')];
    const { c } = make(e);
    c.lastCard();
    expect(e.players[2].hand).toHaveLength(3);
    expect(c.stats.caughtCount).toBe(1);
  });
});

describe('教學局', () => {
  const start = () => {
    const made = make();
    made.c.startTutorial('小明');
    return { ...made, e: made.c.engine! };
  };
  /** 等小老師照劇本走完、輪到玩家，或整局結束。 */
  const settle = (c: GameController) => {
    for (let i = 0; i < 400 && (c.director.busy || !(c.isMyTurn() || c.engine!.phase === 'game_over')); i++)
      vi.advanceTimersByTime(50);
    return c.view()!;
  };

  test('照提示走完全程就會獲勝，而且不計戰績與經驗值', () => {
    const { c, hints, e } = start();
    const saved = vi.fn();
    const over = vi.fn();
    c.onStatsChanged = saved;
    c.onRoundOver = over;
    const steps: number[] = [];
    for (let v = settle(c); e.phase === 'playing'; v = settle(c)) {
      steps.push(v.tutorial!.step);
      expect(v.statusText.length).toBeLessThanOrEqual(45); // 手機狀態列放得下
      expect(v.canPass).toBe(false);
      if (v.canDraw) {
        expect(v.usable.size).toBe(0);
        expect(c.draw()).toBe(true);
        continue;
      }
      expect(v.usable.size).toBe(1); // 只有該出的牌會發光
      const [uid] = v.usable;
      if (v.lastHint) {
        expect(c.preparePlay(uid)).toBeNull();
        expect(hints.at(-1)).toContain('最後一張');
        c.lastCard();
        expect(settle(c).statusText).toContain('喊好了');
      }
      const req = c.preparePlay(uid)!;
      if (req.needsColor) {
        expect(c.play(req.card, 'red')).toBe(false);
        expect(hints.at(-1)).toContain('黃');
      }
      expect(c.play(req.card, req.needsColor ? 'yellow' : null)).toBe(true);
    }
    expect(steps).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(e.players[e.roundWinner!].name).toBe('小明');
    vi.advanceTimersByTime(10_000);
    expect(over).toHaveBeenCalledTimes(1);
    expect(c.stats).toEqual(emptyStats());
    expect(saved).not.toHaveBeenCalled();
  });
  test('走錯步會提示，盤面不變', () => {
    const { c, hints, e } = start();
    const v = settle(c);
    const wrong = v.hand.find((card) => !v.usable.has(card.uid))!;
    expect(c.preparePlay(wrong.uid)).toBeNull();
    expect(hints.at(-1)).toContain('發光');
    expect(c.draw()).toBe(false);
    expect(c.pass()).toBe(false);
    expect([e.discard.length, e.players[0].hand.length]).toEqual([1, 5]);
  });
  test('開新的一場就離開教學', () => {
    const { c } = start();
    c.newGame({ ...DEFAULT_CONFIG, aiCount: 1 });
    expect(c.view()!.tutorial).toBeNull();
  });
});

describe('快速局倒數', () => {
  const start = () => {
    const { c } = make();
    const clocks: (TurnClock | null)[] = [];
    c.onClock = (v) => clocks.push(v);
    c.newGame({ ...DEFAULT_CONFIG, mode: 'quick', aiCount: 1 });
    for (let i = 0; i < 400 && !clocks.at(-1)?.running; i++) vi.advanceTimersByTime(50);
    expect(clocks.at(-1)?.running).toBe(true);
    return { c, clocks };
  };
  test('時間到自動抽牌', () => {
    const { c } = start();
    const before = c.engine!.players[0].hand.length;
    vi.advanceTimersByTime(12_001);
    expect(c.engine!.players[0].hand.length).toBeGreaterThan(before);
    expect(c.isMyTurn() && c.engine!.drawnCard !== null).toBe(false);
  });
  test('暫停時凍結', () => {
    const { c, clocks } = start();
    const before = c.engine!.players[0].hand.length;
    vi.advanceTimersByTime(4000);
    c.pause();
    vi.advanceTimersByTime(60_000);
    expect(c.engine!.players[0].hand.length).toBe(before);
    expect(clocks.at(-1)!.running).toBe(false);
    expect(clocks.at(-1)!.leftMs).toBeLessThan(8100);
  });
});

describe('存檔', () => {
  const memory = (init: Record<string, string> = {}) => {
    const m = new Map(Object.entries(init));
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      m,
    };
  };
  test('設定與戰績可還原，且 key 有專屬前綴', () => {
    const store = memory();
    const s = loadSettings(store);
    s.volume = 0.3;
    s.sortMode = 'rank';
    s.lastConfig = { ...s.lastConfig, aiCount: 5, mode: 'quick' };
    s.cardBack = 'gold';
    s.tutorialSeen = true;
    s.introRules = true;
    s.touchConfirm = true;
    s.seenTips = ['combo', 'challenge'];
    saveSettings(store, s);
    saveStats(store, { ...emptyStats(), xp: 321, gamesWon: 2, unlocked: ['first_win'] });
    expect(loadSettings(store)).toEqual(s);
    expect(loadStats(store)).toMatchObject({ xp: 321, gamesWon: 2, unlocked: ['first_win'] });
    expect([...store.m.keys()].every((k) => k.startsWith('hue-party:'))).toBe(true);
  });
  test.each(modes)('每一步存檔再還原都完全相同 %o', (config) => {
    const store = memory();
    let { c } = make();
    const watch = () => {
      c.onRoundOver = () => c.engine!.phase === 'round_over' && c.nextRound();
    };
    watch();
    c.newGame({ ...DEFAULT_CONFIG, ...config });
    let restored = 0;
    const over = () => c.engine!.phase === 'game_over';
    for (let i = 0; i < 60_000 && !over(); i++) {
      vi.advanceTimersByTime(100);
      if (!c.director.busy) autoPlay(c);
      if (i % 25 || over()) continue;
      const game = saveGame(c.config!, c.engine!);
      const mark = { xp: 5, unlocked: ['first_win'] };
      saveMatch(store, { game, mark });
      const back = loadMatch(store)!;
      expect(back.mark).toEqual(mark);
      expect(saveGame(back.config, back.engine)).toEqual(game);
      // 改用還原的牌局繼續玩到完
      const view = c.view()!;
      c.attach(null);
      c = make().c;
      watch();
      c.restore(back.config, back.engine);
      expect({ ...c.view()!, statusText: '' }).toEqual({ ...view, statusText: '' });
      c.resume();
      restored += 1;
    }
    expect(c.engine!.phase).toBe('game_over');
    expect(restored).toBeGreaterThan(3);
  });
  test('第一場設定改過任何規則就不算', () => {
    expect(isStarter({ ...STARTER_CONFIG, name: '小明' })).toBe(true);
    expect(isStarter({ ...STARTER_CONFIG, stacking: true })).toBe(false);
  });
  test('壞掉的牌局存檔會被忽略', () => {
    const { c } = make();
    c.newGame({ ...DEFAULT_CONFIG });
    const good = JSON.stringify({ game: saveGame(c.config!, c.engine!), mark: null });
    const load = (text: string) => loadMatch(memory({ 'hue-party:game:v1': text }));
    expect(load(good)).not.toBeNull();
    const broken = (edit: (g: ReturnType<typeof saveGame>) => void) => {
      const data = JSON.parse(good);
      edit(data.game);
      return JSON.stringify(data);
    };
    for (const text of [
      '{oops',
      'null',
      '{}',
      broken((g) => g.drawPile.pop()),
      broken((g) => void (g.drawPile[0] = g.drawPile[1])),
      broken((g) => void (g.state.current = 9)),
      broken((g) => void (g.state.phase = 'x')),
      broken((g) => g.players.pop()),
      broken((g) => void (g.players[0].score = -1)),
      broken((g) => void (g.state.pendingDraw = -2)),
      broken((g) => void (g.state.comboSteps = 0)),
      broken((g) => void (g.state.dealer = 9)),
      broken((g) => void (g.state.roundNo = 0)),
      broken((g) => void (g.state.lastVulnerable = 'length')),
      broken((g) => void (g.state.comboRank = 'x')),
      broken((g) => void (g.state.wd4PrevColor = 'pink')),
      broken((g) => void (g.state.wd4Bluffed = 'yes')),
    ])
      expect(load(text)).toBeNull();
  });
  test('壞掉的資料改用預設值', () => {
    const store = memory({
      'hue-party:settings:v1': '{oops',
      'hue-party:stats:v1': '{"gamesWon":-1,"unlocked":["x"]}',
    });
    expect(loadSettings(store).volume).toBe(0.65);
    expect(loadStats(store)).toEqual(emptyStats());
    expect(sanitizeConfig({ aiCount: 99, target: '500', mode: 'x', name: '  ' })).toEqual(DEFAULT_CONFIG);
  });
  test('最佳連勝不會比目前連勝少', () => {
    const store = memory({ 'hue-party:stats:v1': '{"winStreak":4,"bestStreak":1}' });
    expect(loadStats(store)).toMatchObject({ winStreak: 4, bestStreak: 4 });
  });
  test('觸控確認預設關閉，已看提示會去重並過濾非法值', () => {
    const store = memory({
      'hue-party:settings:v1': '{"seenTips":["combo","combo","unknown","jumpIn"]}',
    });
    const s = loadSettings(store);
    expect(s.touchConfirm).toBe(false);
    expect(s.seenTips).toEqual(['combo', 'jumpIn']);
  });
});

describe('規則預設包', () => {
  test('可辨識基本、派對、混亂全開與自選', () => {
    for (const preset of RULE_PRESETS) {
      expect(matchingPreset({ ...DEFAULT_CONFIG, ...preset.rules })).toBe(preset.id);
    }
    expect(matchingPreset(DEFAULT_CONFIG)).toBe('party');
    expect(matchingPreset({ ...DEFAULT_CONFIG, jumpIn: true })).toBeNull();
    expect(matchingPreset({ ...DEFAULT_CONFIG, comboPlay: false })).toBeNull();
  });
});

describe('進階規則短提示', () => {
  const base = () => ({
    phase: 'playing' as const,
    tutorial: null,
    myTurn: true,
    inCombo: false,
    pendingDraw: 0,
    canChallenge: false,
    sevenZero: false,
    hand: [C('red', '7'), C('blue', '1')],
    usable: new Set<number>(),
  });

  test('教學局與非進行中不觸發', () => {
    expect(pickRuleTip({ ...base(), tutorial: { step: 1, total: 7 }, inCombo: true }, [])).toBeNull();
    expect(pickRuleTip({ ...base(), phase: 'round_over', inCombo: true }, [])).toBeNull();
  });

  test('五種規則情境各只提示一次', () => {
    const seven = C('red', '7');
    const scenarios: [RuleTipId, ReturnType<typeof base>][] = [
      ['challenge', { ...base(), canChallenge: true }],
      ['stack', { ...base(), pendingDraw: 2, usable: new Set([1]) }],
      ['combo', { ...base(), inCombo: true }],
      ['jumpIn', { ...base(), myTurn: false, usable: new Set([1]) }],
      ['sevenZero', { ...base(), sevenZero: true, hand: [seven], usable: new Set([seven.uid]) }],
    ];
    for (const [id, ctx] of scenarios) {
      expect(pickRuleTip(ctx, [])?.id).toBe(id);
      expect(pickRuleTip(ctx, [id])).toBeNull();
    }
  });

  test('同時可質疑 +4 與疊加時先提示質疑，再提示疊加', () => {
    const ctx = { ...base(), canChallenge: true, pendingDraw: 4, usable: new Set([1]) };
    expect(pickRuleTip(ctx, [])?.id).toBe('challenge');
    expect(pickRuleTip(ctx, ['challenge'])?.id).toBe('stack');
  });

  test('7-0 僅在規則開啟且非連出／罰抽中觸發', () => {
    const zero = C('green', '0');
    const ctx = { ...base(), sevenZero: true, hand: [zero], usable: new Set([zero.uid]) };
    const seenOthers: RuleTipId[] = ['combo', 'stack'];
    expect(pickRuleTip({ ...ctx, sevenZero: false }, seenOthers)).toBeNull();
    expect(pickRuleTip({ ...ctx, inCombo: true }, seenOthers)).toBeNull();
    expect(pickRuleTip({ ...ctx, pendingDraw: 2 }, seenOthers)).toBeNull();
    expect(pickRuleTip(ctx, seenOthers)?.id).toBe('sevenZero');
  });
});
