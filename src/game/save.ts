/** 牌局存檔：引擎狀態與純資料互轉。牌只存 uid，還原時檢查整副牌一張不多一張不少。 */
import { buildDeck, type Card, PLAYABLE_COLORS, RANKS } from './cards';
import { buildPlayers, buildRules, type GameConfig, sanitizeConfig } from './config';
import { DECK_SIZE, GameEngine } from './engine';
import type { Rng } from './rng';

/** 整數欄位與最小值；座位與方向另外檢查。 */
const MIN = {
  current: 0,
  direction: -1,
  pendingDraw: 0,
  comboSteps: 1,
  comboCount: 0,
  maxPendingSeen: 0,
  dealer: 0,
  roundNo: 1,
  lastRoundPoints: 0,
} as const;
const NUMBERS = Object.keys(MIN) as (keyof typeof MIN)[];
/** 玩家索引，或 null。 */
const SEATS = ['lastVulnerable', 'wd4Suspect', 'roundWinner', 'pendingElimination'] as const;
/** 其餘純量，照原樣存取。 */
const PLAIN = ['phase', 'currentColor', 'comboRank', 'wd4Bluffed', 'wd4PrevColor'] as const;

const atLeast = (value: unknown, min: number) => Number.isInteger(value) && (value as number) >= min;
const uids = (cards: readonly Card[]) => cards.map((c) => c.uid);

/** 引擎狀態；玩家名單和規則由呼叫的一方另外保存。 */
export function saveEngine(e: GameEngine) {
  const state: Record<string, unknown> = {};
  for (const key of [...NUMBERS, ...SEATS, ...PLAIN]) state[key] = e[key];
  return {
    state,
    // 玩家以開賽時的座位編號表示
    players: e.players.map((p) => ({
      seat: e.roster.indexOf(p),
      hand: uids(p.hand),
      score: p.score,
      saidLast: p.saidLast,
      maxHand: p.maxHandInRound,
    })),
    out: e.eliminated.map((p) => ({ seat: e.roster.indexOf(p), score: p.score })),
    drawPile: uids(e.drawPile),
    discard: uids(e.discard),
    drawn: e.drawnCard?.uid ?? null,
  };
}

export type SavedEngine = ReturnType<typeof saveEngine>;

export const saveGame = (config: GameConfig, e: GameEngine) => ({ config, ...saveEngine(e) });

export type SavedGame = ReturnType<typeof saveGame>;

/** 把存檔填進剛建立、玩家名單和規則都相同的引擎；資料壞掉就丟出例外，這個引擎不能再用。 */
export function restoreEngine(s: SavedEngine, e: GameEngine): void {
  const check = (ok: boolean) => {
    if (!ok) throw new Error('存檔損壞');
  };

  const deck = buildDeck();
  const used = new Set<number>();
  const take = (ids: number[]) =>
    ids.map((id) => {
      check(deck[id] !== undefined && !used.has(id));
      used.add(id);
      return deck[id];
    });
  const seats = new Set<number>();
  const sit = (seat: number) => {
    check(e.roster[seat] !== undefined && !seats.has(seat));
    seats.add(seat);
    return e.roster[seat];
  };
  e.players = s.players.map((p) => {
    const player = sit(p.seat);
    player.hand = take(p.hand);
    check(atLeast(p.score, 0) && atLeast(p.maxHand, 0));
    player.score = p.score;
    player.saidLast = p.saidLast === true;
    player.maxHandInRound = p.maxHand;
    return player;
  });
  e.eliminated = s.out.map((p) => {
    const player = sit(p.seat);
    check(atLeast(p.score, 0));
    player.score = p.score;
    return player;
  });
  check(seats.size === e.roster.length && e.players.length >= 2);
  e.drawPile = take(s.drawPile);
  e.discard = take(s.discard);
  check(used.size === DECK_SIZE && e.discard.length > 0);

  const state = s.state as Record<string, unknown>;
  const seated = (v: unknown) => atLeast(v, 0) && (v as number) < e.players.length;
  const nullOr = (v: unknown, options: readonly unknown[]) => v === null || options.includes(v);
  for (const key of NUMBERS) check(atLeast(state[key], MIN[key]));
  for (const key of SEATS) check(state[key] === null || seated(state[key]));
  const ended = state.phase === 'round_over' || state.phase === 'game_over';
  check(state.phase === 'playing' || (ended && state.roundWinner !== null));
  check(seated(state.current) && seated(state.dealer) && Math.abs(state.direction as number) === 1);
  check((PLAYABLE_COLORS as readonly unknown[]).includes(state.currentColor));
  check(nullOr(state.comboRank, RANKS) && nullOr(state.wd4PrevColor, PLAYABLE_COLORS));
  check(typeof state.wd4Bluffed === 'boolean');
  Object.assign(e, Object.fromEntries([...NUMBERS, ...SEATS, ...PLAIN].map((k) => [k, state[k]])));
  e.drawnCard = s.drawn === null ? null : deck[s.drawn];
  check(e.drawnCard === null || e.currentPlayer.hand.includes(e.drawnCard));
}

/** 還原單人牌局；資料壞掉就回傳 null，當作沒有存檔。 */
export function loadGame(raw: unknown, rng?: Rng): { config: GameConfig; engine: GameEngine } | null {
  try {
    const saved = raw as SavedGame;
    const config = sanitizeConfig(saved.config);
    const engine = new GameEngine(buildPlayers(config), buildRules(config), rng);
    restoreEngine(saved, engine);
    // 打完的牌局沒有東西可以接續
    return engine.players[0].isHuman && engine.phase !== 'game_over' ? { config, engine } : null;
  } catch {
    return null;
  }
}
