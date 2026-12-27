/**
 * 逐步重播：replays.json 是由原本的 Python 桌面版錄下的完整 AI 對戰（每一步盤面、事件與累積經驗值的雜湊值）。
 * 同一個種子在這裡必須走出完全相同的每一步，確保移植後規則與 AI 決策一致。
 */
import { expect, test } from 'vitest';
import * as ai from '../src/game/ai';
import type { Card } from '../src/game/cards';
import { type Difficulty, GameEngine, type GameEvent, Player, type Rules } from '../src/game/engine';
import { Rng } from '../src/game/rng';
import { type CareerStats, emptyStats, recordEvent } from '../src/game/stats';
import replays from './fixtures/replays.json';

const o = (v: unknown) => (v === null || v === undefined ? '-' : String(v));
const uids = (cards: Card[]) => cards.map((c) => c.uid).join(',');

function snapshot(e: GameEngine, events: GameEvent[], xp: number): string {
  const head = [
    e.phase,
    e.roundNo,
    e.dealer,
    e.current,
    e.direction,
    e.currentColor,
    e.pendingDraw,
    o(e.drawnCard?.uid),
    o(e.comboRank),
    e.comboSteps,
    o(e.lastVulnerable),
    o(e.wd4Suspect),
    Number(e.wd4Bluffed),
    e.maxPendingSeen,
    o(e.roundWinner),
    e.lastRoundPoints,
    o(e.pendingElimination),
  ];
  const players = e.players.map(
    (p) => `${p.name}:${p.score}:${Number(p.saidLast)}:${p.maxHandInRound}:${uids(p.hand)}`,
  );
  const evs = events.map((v) =>
    [
      v.kind,
      v.text,
      o(v.player),
      o(v.toast),
      o(v.card?.uid),
      o(v.target),
      o(v.actor),
      v.success === null ? '-' : Number(v.success),
    ].join(':'),
  );
  return [
    head.join('|'),
    players.join('/'),
    uids(e.drawPile),
    uids(e.discard),
    evs.join('/'),
    e
      .placements()
      .map((p) => p.name)
      .join('>'),
    xp,
  ].join('#');
}

function fnv(text: string): string {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0;
  return h.toString(16).padStart(8, '0');
}

function step(e: GameEngine, rng: Rng): void {
  if (e.phase === 'round_over') {
    e.startRound();
    return;
  }
  const i = e.current;
  if (ai.wantsToCatch(e, i, rng)) e.catchLast(i);
  if (e.comboRank === null) {
    for (let k = 0; k < e.players.length; k++) {
      const card = k === i ? null : ai.wantsToJumpIn(e, k, rng);
      if (card) {
        e.play(k, card, null, ai.swapTargetFor(e, k, card, rng));
        return;
      }
    }
  }
  const d = ai.decide(e, i, rng);
  if (d.action === 'challenge') e.challenge(i);
  else if (d.action === 'draw') e.draw(i);
  else if (d.action === 'pass') e.passTurn(i);
  else {
    if (d.callLast) e.callLast(i);
    e.play(i, d.card!, d.color, d.target);
  }
}

test.each(replays.map((g) => [g.seed, g] as const))('對戰 #%i 與桌面版逐步一致', (seed, game) => {
  const players = game.difficulties.map(
    (d, i) => new Player(`P${i}`, game.human && i === 0, d as Difficulty),
  );
  const e = new GameEngine(players, game.rules as Partial<Rules>, Rng.seeded(seed + 1));
  const rng = Rng.seeded(seed + 1001);
  const stats: CareerStats = emptyStats();
  e.newGame();
  const expected = game.steps.split(' ');
  for (const [n, hash] of expected.entries()) {
    if (n > 0) step(e, rng);
    const events = e.popEvents();
    for (const ev of events) recordEvent(stats, ev, e);
    const text = snapshot(e, events, stats.xp);
    if (fnv(text) !== hash) throw new Error(`第 ${n} 步開始不一致：${text}`);
    expect(e.totalCards()).toBe(108);
  }
  expect(e.phase).toBe('game_over');
  expect(stats).toEqual({ ...emptyStats(), ...game.stats });
});
