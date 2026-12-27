/** 牌局存檔：引擎狀態與純資料互轉。牌只存 uid，還原時檢查整副牌一張不多一張不少。 */
import { buildDeck, type Card } from './cards';
import { buildPlayers, buildRules, type GameConfig, sanitizeConfig } from './config';
import { DECK_SIZE, GameEngine } from './engine';
import type { Rng } from './rng';

const NUMBERS = [
  'current',
  'direction',
  'pendingDraw',
  'comboSteps',
  'comboCount',
  'maxPendingSeen',
  'dealer',
  'roundNo',
  'lastRoundPoints',
] as const;
/** 玩家索引，或 null。 */
const SEATS = ['lastVulnerable', 'wd4Suspect', 'roundWinner', 'pendingElimination'] as const;
/** 其餘純量，照原樣存取。 */
const PLAIN = ['phase', 'currentColor', 'comboRank', 'wd4Bluffed', 'wd4PrevColor'] as const;

const uids = (cards: readonly Card[]) => cards.map((c) => c.uid);

export function saveGame(config: GameConfig, e: GameEngine) {
  const state: Record<string, unknown> = {};
  for (const key of [...NUMBERS, ...SEATS, ...PLAIN]) state[key] = e[key];
  return {
    config,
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

export type SavedGame = ReturnType<typeof saveGame>;

/** 還原牌局；資料壞掉就回傳 null，當作沒有存檔。 */
export function loadGame(raw: unknown, rng?: Rng): { config: GameConfig; engine: GameEngine } | null {
  try {
    const s = raw as SavedGame;
    const config = sanitizeConfig(s.config);
    const e = new GameEngine(buildPlayers(config), buildRules(config), rng);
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
      check(Number.isInteger(p.score) && Number.isInteger(p.maxHand));
      player.score = p.score;
      player.saidLast = p.saidLast === true;
      player.maxHandInRound = p.maxHand;
      return player;
    });
    e.eliminated = s.out.map((p) => {
      const player = sit(p.seat);
      check(Number.isInteger(p.score));
      player.score = p.score;
      return player;
    });
    check(seats.size === e.roster.length && e.players.length >= 2 && e.players[0].isHuman);
    e.drawPile = take(s.drawPile);
    e.discard = take(s.discard);
    check(used.size === DECK_SIZE && e.discard.length > 0);

    const state = s.state as Record<string, unknown>;
    for (const key of NUMBERS) check(Number.isInteger(state[key]));
    for (const key of SEATS) check(state[key] === null || e.players[state[key] as number] !== undefined);
    check(state.phase === 'playing' || (state.phase === 'round_over' && state.roundWinner !== null));
    check(e.players[state.current as number] !== undefined && Math.abs(state.direction as number) === 1);
    check(['red', 'yellow', 'green', 'blue'].includes(state.currentColor as string));
    Object.assign(e, Object.fromEntries([...NUMBERS, ...SEATS, ...PLAIN].map((k) => [k, state[k]])));
    e.drawnCard = s.drawn === null ? null : deck[s.drawn];
    check(e.drawnCard === null || e.currentPlayer.hand.includes(e.drawnCard));
    return { config, engine: e };
  } catch {
    return null;
  }
}
