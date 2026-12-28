/** 一局結束的結算資料。畫面只靠這份資料，不需要引擎，多人連線時可以直接傳給玩家。 */
import type { GameEngine, Player } from '../game/engine';

export interface ResultRow {
  name: string;
  isMe: boolean;
  isHuman: boolean;
  /** 贏了這一局的人（不一定是整場冠軍）。 */
  won: boolean;
  /** 這一局剛出局。 */
  leaving: boolean;
  /** 已經出局，包含這一局。 */
  out: boolean;
  score: number;
  cardCount: number;
}

export interface RoundResult {
  /** 整場結束。 */
  over: boolean;
  /** 一局定勝負不計分。 */
  scored: boolean;
  /** 贏家這一局拿到的分數。 */
  points: number;
  /** 依名次排列。 */
  ranking: ResultRow[];
}

/** me 可以是已經出局的玩家。 */
export function resultFor(e: GameEngine, me: Player): RoundResult {
  const winner = e.players[e.roundWinner!];
  const leaving = e.pendingElimination === null ? null : e.players[e.pendingElimination];
  return {
    over: e.phase === 'game_over',
    scored: e.rules.targetScore !== 0,
    points: e.lastRoundPoints,
    ranking: e.placements().map((p) => ({
      name: p.name,
      isMe: p === me,
      isHuman: p.isHuman,
      won: p === winner,
      leaving: p === leaving,
      out: p === leaving || e.eliminated.includes(p),
      score: p.score,
      cardCount: p.hand.length,
    })),
  };
}

/** 贏了這一局，或拿下整場冠軍。 */
export const isVictory = (r: RoundResult): boolean =>
  r.ranking.some((p, place) => p.isMe && (p.won || (r.over && place === 0)));
