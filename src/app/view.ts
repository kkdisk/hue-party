/** 把引擎的狀態整理成一位玩家看到的盤面。單人和多人共用，不碰 DOM。 */
import { type Card, cardName, type PlayableColor, rankName } from '../game/cards';
import type { GameConfig } from '../game/config';
import type { Difficulty, GameEngine, Phase, Player } from '../game/engine';
import type { TutorialScript } from '../game/tutorial';

/** 盤面和演出事件裡，自己永遠是 0 號。 */
export const ME = 0;

export interface PlayerView {
  index: number;
  name: string;
  isHuman: boolean;
  difficulty: Difficulty;
  cardCount: number;
  score: number;
  isCurrent: boolean;
  vulnerable: boolean;
  saidLast: boolean;
}

/** 回合倒數。 */
export interface TurnClock {
  leftMs: number;
  totalMs: number;
  running: boolean;
  /** 別人的倒數：只顯示，不發出滴答聲。 */
  quiet?: boolean;
}

/** 一位玩家看到的盤面：只有自己的手牌和公開資訊。自己固定是 0 號，其他人依座位順序排下去。 */
export interface TableView {
  phase: Phase;
  mode: GameConfig['mode'];
  roundNo: number;
  targetScore: number;
  direction: 1 | -1;
  pendingDraw: number;
  currentColor: PlayableColor | null;
  discard: Card[];
  deckCount: number;
  players: PlayerView[];
  hand: Card[];
  myTurn: boolean;
  inCombo: boolean;
  /** 現在點下去可以出（或插隊）的牌。 */
  usable: Set<number>;
  canDraw: boolean;
  canPass: boolean;
  canChallenge: boolean;
  sevenZero: boolean;
  /** 該喊「最後一張」了。 */
  lastHint: boolean;
  /** 有對手忘記喊，可以抓。 */
  canCatch: boolean;
  statusText: string;
  /** 淘汰賽已經出局，只能看：0 號是自己，但不在場上。 */
  spectating: boolean;
  /** 教學進度；一般對戰為 null。 */
  tutorial: { step: number; total: number } | null;
}

function playerView(e: GameEngine, seat: number, index: number): PlayerView {
  const p = e.players[seat];
  const playing = e.phase === 'playing';
  return {
    index,
    name: p.name,
    isHuman: p.isHuman,
    difficulty: p.difficulty,
    cardCount: p.hand.length,
    score: p.score,
    isCurrent: playing && e.current === seat,
    vulnerable: playing && e.lastVulnerable === seat,
    saidLast: p.saidLast,
  };
}

/** 已經出局的人看到的盤面：只有公開資訊。 */
export function spectatorView(e: GameEngine, me: Player, mode: GameConfig['mode']): TableView {
  return {
    phase: e.phase,
    mode,
    roundNo: e.roundNo,
    targetScore: e.rules.targetScore,
    direction: e.direction,
    pendingDraw: e.pendingDraw,
    currentColor: e.currentColor,
    discard: e.discard.slice(-5),
    deckCount: e.drawPile.length,
    players: [
      {
        index: ME,
        name: me.name,
        isHuman: me.isHuman,
        difficulty: me.difficulty,
        cardCount: 0,
        score: me.score,
        isCurrent: false,
        vulnerable: false,
        saidLast: false,
      },
      ...e.players.map((_, i) => playerView(e, i, i + 1)),
    ],
    hand: [],
    myTurn: false,
    inCombo: false,
    usable: new Set(),
    canDraw: false,
    canPass: false,
    canChallenge: false,
    sevenZero: e.rules.sevenZero,
    lastHint: false,
    canCatch: false,
    statusText: e.phase === 'playing' ? `👀 你出局了，現在輪到 ${e.currentPlayer.name}` : '本局結束！',
    spectating: true,
    tutorial: null,
  };
}

/** seat 是引擎目前的座位編號；已出局的人沒有座位，改用 spectatorView。 */
export function viewFor(
  e: GameEngine,
  seat: number,
  { mode = 'classic', script = null }: { mode?: GameConfig['mode']; script?: TutorialScript | null } = {},
): TableView {
  const count = e.players.length;
  const playing = e.phase === 'playing';
  const myTurn = playing && e.current === seat;
  const inCombo = myTurn && e.comboRank !== null;
  const me = e.players[seat];
  // 教學時只有劇本要出的那張牌會發光
  const legal = e.legalCards(seat).filter((c) => !script || c.uid === script.expected?.uid);
  const jump = e.jumpInCards(seat);
  return {
    phase: e.phase,
    mode,
    roundNo: e.roundNo,
    targetScore: e.rules.targetScore,
    direction: e.direction,
    pendingDraw: e.pendingDraw,
    currentColor: e.currentColor,
    discard: e.discard.slice(-5),
    deckCount: e.drawPile.length,
    players: Array.from({ length: count }, (_, index) => playerView(e, (seat + index) % count, index)),
    hand: [...me.hand],
    myTurn,
    inCombo,
    usable: new Set((myTurn ? legal : jump).map((c) => c.uid)),
    canDraw: myTurn && !e.drawnCard && !inCombo && (!script || script.wantsDraw),
    canPass: myTurn && (e.drawnCard !== null || inCombo),
    canChallenge: e.canChallenge(seat),
    sevenZero: e.rules.sevenZero,
    lastHint:
      (myTurn && me.hand.length === 2 && !me.saidLast && legal.length > 0) ||
      (playing && e.lastVulnerable === seat),
    canCatch: playing && e.lastVulnerable !== null && e.lastVulnerable !== seat,
    statusText: (myTurn && script?.coach(me.saidLast)) || statusText(e, seat, legal, jump),
    spectating: false,
    tutorial: script?.progress ?? null,
  };
}

function statusText(e: GameEngine, seat: number, legal: Card[], jump: Card[]): string {
  if (e.phase !== 'playing') return '本局結束！';
  if (e.lastVulnerable === seat) return '⚡ 你只剩一張卻沒喊！快按「最後一張！」補喊，不然會被抓！';
  if (e.current !== seat) {
    return jump.length
      ? `⚡ 你有相同的 ${cardName(jump[0])}！趁 ${e.currentPlayer.name} 出牌前點它插隊！`
      : `⏳ ${e.currentPlayer.name} 思考中…`;
  }
  if (e.comboRank !== null) return `🔥 可以繼續連出「${rankName(e.comboRank)}」，或按「完成出牌」`;
  if (e.pendingDraw) {
    const n = e.pendingDraw;
    if (e.canChallenge(seat))
      return `你被 +${n} 攻擊！可以質疑${e.rules.stacking ? '、出 +4 疊加' : ''}，或抽 ${n} 張`;
    return legal.length ? `你被 +${n} 攻擊！出發光的牌反擊，或抽 ${n} 張` : `你被 +${n} 攻擊！只能抽 ${n} 張`;
  }
  if (e.drawnCard) return `抽到可以出的 ${cardName(e.drawnCard)}！點它打出，或結束回合`;
  if (!legal.length) return '沒有能出的牌，點牌堆抽一張';
  const me = e.players[seat];
  return me.hand.length === 2 && !me.saidLast
    ? '輪到你了！剩 2 張，記得先按「最後一張！」再出牌'
    : '輪到你了！點發光的牌出牌';
}
