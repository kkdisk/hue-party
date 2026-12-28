/** 遊戲流程：AI 排程、玩家操作、回合倒數與戰績，並把畫面需要的狀態整理成 TableView 快照。不碰 DOM。 */
import * as ai from '../game/ai';
import { type Card, cardName, isWild, type PlayableColor, rankName } from '../game/cards';
import { buildPlayers, buildRules, type GameConfig, turnLimitMs } from '../game/config';
import { type Difficulty, GameEngine, IllegalMove, type Phase } from '../game/engine';
import { Rng } from '../game/rng';
import { type CareerStats, recordCareer } from '../game/stats';
import { TutorialScript } from '../game/tutorial';
import { Director } from './director';

export const HUMAN = 0;
/** AI 思考時間從演出結束才開始算，扣掉這段讓節奏不拖沓。 */
const AI_OVERLAP_MS = 350;
const AI_FLOOR_MS = 200;
const AI_COMBO_CAP_MS = 380;
const ROUND_END_DELAY_MS = 400;

export interface PlayerView {
  index: number;
  name: string;
  difficulty: Difficulty;
  cardCount: number;
  score: number;
  isCurrent: boolean;
  vulnerable: boolean;
  saidLast: boolean;
}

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
  /** 教學進度；一般對戰為 null。 */
  tutorial: { step: number; total: number } | null;
}

export interface PlayRequest {
  card: Card;
  needsColor: boolean;
  needsTarget: boolean;
}

export interface TurnClock {
  leftMs: number;
  totalMs: number;
  running: boolean;
}

export class GameController {
  readonly director = new Director();
  engine: GameEngine | null = null;
  config: GameConfig | null = null;
  /** 教學局劇本；null = 一般對戰。 */
  private script: TutorialScript | null = null;
  onHint: (text: string) => void = () => {};
  onRoundOver: () => void = () => {};
  onClock: (clock: TurnClock | null) => void = () => {};
  /** 倒數歸零，即將替玩家行動（畫面應先關掉選色等詢問）。 */
  onTimeout: () => void = () => {};
  onStatsChanged: () => void = () => {};

  private aiTimer: ReturnType<typeof setTimeout> | undefined;
  private overTimer: ReturnType<typeof setTimeout> | undefined;
  private clockTimer: ReturnType<typeof setTimeout> | undefined;
  private clockEndsAt = 0;
  /** 這個玩家回合剩餘毫秒；null = 不倒數。 */
  private clockLeft: number | null = null;
  private limitMs = 0;
  private held = false;
  private choosing = false;
  readonly stats: CareerStats;
  private readonly rng: Rng;

  constructor(stats: CareerStats, rng: Rng = new Rng()) {
    this.stats = stats;
    this.rng = rng;
    this.director.onIdle = () => this.schedule();
  }

  // ---------------------------------------------------------------- 開局
  newGame(config: GameConfig): void {
    this.config = config;
    this.attach(new GameEngine(buildPlayers(config), buildRules(config), this.rng), turnLimitMs(config));
    this.engine!.newGame();
    this.sync();
  }

  /** 接續存檔的牌局；停在暫停狀態，resume() 後才繼續。 */
  restore(config: GameConfig, engine: GameEngine): void {
    this.config = config;
    this.attach(engine, turnLimitMs(config));
    this.held = true;
    if (this.limitMs > 0 && this.isMyTurn()) this.clockLeft = this.limitMs;
    this.sync();
  }

  /** 開始教學局：固定牌序、照劇本進行，不計戰績與經驗值。 */
  startTutorial(name: string): void {
    const script = new TutorialScript();
    this.attach(script.buildEngine(name));
    this.script = script;
    this.sync();
  }

  /** 換上一個引擎並清掉所有排程（null = 放棄這場）。 */
  attach(engine: GameEngine | null, limitMs = 0): void {
    this.stopAi();
    clearTimeout(this.overTimer);
    this.overTimer = undefined;
    this.stopClock();
    this.director.clear();
    this.held = false;
    this.choosing = false;
    this.limitMs = limitMs;
    this.script = null;
    this.engine = engine;
  }

  nextRound(): void {
    if (this.engine?.phase !== 'round_over') return;
    this.engine.startRound();
    this.sync();
  }

  // ---------------------------------------------------------------- 排程
  sync(): void {
    const e = this.engine;
    if (!e) return;
    const events = e.popEvents();
    const unlocked = this.script ? [] : events.flatMap((ev) => recordCareer(this.stats, ev, e, HUMAN));
    if (events.length) {
      this.stopAi(); // 盤面變了（例如玩家搶先抓人），AI 重新思考
      if (!this.script) this.onStatsChanged();
    }
    // 以 turn 事件判斷新回合：兩人對戰出跳過時會連續輪到玩家，倒數仍要重新開始
    if (!this.isMyTurn()) this.stopClock();
    else if (this.limitMs > 0 && events.some((ev) => ev.kind === 'turn' && ev.player === HUMAN)) {
      this.stopClock();
      this.clockLeft = this.limitMs;
    }
    this.director.enqueue(events, unlocked, this.view()!);
    this.schedule();
  }

  pause(): void {
    this.held = true;
    this.stopAi();
    clearTimeout(this.overTimer);
    this.overTimer = undefined;
    if (this.clockTimer !== undefined) {
      this.clockLeft = Math.max(1, this.clockEndsAt - Date.now());
      clearTimeout(this.clockTimer);
      this.clockTimer = undefined;
      this.onClock({ leftMs: this.clockLeft, totalMs: this.limitMs, running: false });
    }
  }

  resume(): void {
    this.held = false;
    this.schedule();
  }

  private schedule(): void {
    const e = this.engine;
    if (!e || this.director.busy || this.held) return;
    if (e.phase === 'round_over' || e.phase === 'game_over') {
      this.overTimer ??= setTimeout(() => {
        this.overTimer = undefined;
        this.onRoundOver();
      }, ROUND_END_DELAY_MS);
      return;
    }
    if (e.phase !== 'playing') return;
    if (e.current === HUMAN) {
      this.startClock();
    } else if (!this.choosing && this.aiTimer === undefined) {
      const base = ai.thinkDelay(e, e.current, this.rng);
      const delay = Math.max(AI_FLOOR_MS, base - AI_OVERLAP_MS);
      this.aiTimer = setTimeout(
        () => {
          this.aiTimer = undefined;
          this.aiStep();
        },
        e.comboRank !== null ? Math.min(AI_COMBO_CAP_MS, delay) : delay,
      );
    }
  }

  private stopAi(): void {
    clearTimeout(this.aiTimer);
    this.aiTimer = undefined;
  }

  private startClock(): void {
    if (this.clockLeft === null || this.clockTimer !== undefined) return;
    this.clockEndsAt = Date.now() + this.clockLeft;
    this.clockTimer = setTimeout(() => this.timeUp(), this.clockLeft);
    this.onClock({ leftMs: this.clockLeft, totalMs: this.limitMs, running: true });
  }

  private stopClock(): void {
    clearTimeout(this.clockTimer);
    this.clockTimer = undefined;
    if (this.clockLeft !== null) this.onClock(null);
    this.clockLeft = null;
  }

  private timeUp(): void {
    this.stopClock();
    if (!this.isMyTurn()) return;
    this.onTimeout();
    this.choosing = false;
    this.director.fastForward(); // 連出的牌還在飛就先落定
    if (this.view()!.canPass) {
      this.onHint('⏰ 時間到！自動結束回合');
      this.pass();
      return;
    }
    this.onHint('⏰ 時間到！自動抽牌');
    this.draw();
    if (this.isMyTurn() && this.engine!.drawnCard) this.pass(); // 抽到能出的牌也不等了
  }

  private aiStep(): void {
    const e = this.engine;
    if (e?.phase !== 'playing' || e.current === HUMAN) return;
    if (this.script) {
      this.script.tutorMove(e);
      this.sync();
      return;
    }
    const idx = e.current;
    if (ai.wantsToCatch(e, idx, this.rng)) e.catchLast(idx);

    if (e.comboRank === null) {
      for (let other = 1; other < e.players.length; other++) {
        const card = other === idx ? null : ai.wantsToJumpIn(e, other, this.rng);
        if (card) {
          e.play(other, card, null, ai.swapTargetFor(e, other, card, this.rng));
          this.sync();
          return;
        }
      }
    }

    const d = ai.decide(e, idx, this.rng);
    try {
      if (d.action === 'challenge') e.challenge(idx);
      else if (d.action === 'draw') e.draw(idx);
      else if (d.action === 'pass') e.passTurn(idx);
      else {
        if (d.callLast) e.callLast(idx);
        e.play(idx, d.card!, d.color, d.target);
      }
    } catch (err) {
      if (!(err instanceof IllegalMove)) throw err;
      // 備援：補一個保證合法的動作，避免整局卡住
      console.error('AI 出錯', err);
      if (e.drawnCard || e.comboRank !== null) e.passTurn(idx);
      else e.draw(idx);
    }
    this.sync();
  }

  // ---------------------------------------------------------------- 玩家操作
  isMyTurn(): boolean {
    return this.engine?.phase === 'playing' && this.engine.current === HUMAN;
  }

  /** 玩家點牌：回傳出牌前還要詢問的事項；不能出則提示並回傳 null。插隊時會暫停 AI 直到 play / cancelPlay。 */
  preparePlay(uid: number): PlayRequest | null {
    const e = this.engine;
    const card = e?.players[HUMAN].hand.find((c) => c.uid === uid);
    if (e?.phase !== 'playing' || !card || this.refuse(this.checkPlay(card))) return null;
    if (e.current !== HUMAN) {
      if (!e.canJumpIn(HUMAN, card)) {
        this.onHint(e.rules.jumpIn ? '還沒輪到你喔！同色同號的牌才能插隊' : '還沒輪到你喔！');
        return null;
      }
      this.choosing = true;
      this.stopAi();
    } else if (!e.canPlay(card)) {
      this.act(() => e.play(HUMAN, card)); // 一定失敗，借用引擎的說明
      return null;
    }
    return { card, needsColor: isWild(card), needsTarget: e.needsSwapTarget(HUMAN, card) };
  }

  play(card: Card, color: PlayableColor | null = null, target: number | null = null): boolean {
    this.choosing = false;
    if (this.refuse(this.checkPlay(card, color))) return false;
    const ok = this.act((e) => {
      e.play(HUMAN, card, color, target);
      this.script?.advance();
    });
    if (!ok) this.schedule();
    return ok;
  }

  cancelPlay(): void {
    if (!this.choosing) return;
    this.choosing = false;
    this.schedule();
  }

  /** 盤面還沒更新時不抽：玩家可能沒看到剛飛來的 +2 / +4，一按就吃下罰抽。 */
  draw = (): boolean =>
    !this.director.stale &&
    !this.refuse(this.script?.checkDraw()) &&
    this.act((e) => {
      e.draw(HUMAN);
      this.script?.advance();
    });
  pass = (): boolean => this.act((e) => e.passTurn(HUMAN));
  challenge = (): boolean => this.act((e) => e.challenge(HUMAN));

  /** 有對手可以抓就抓，否則喊「最後一張」。 */
  lastCard = (): boolean =>
    this.act((e) => {
      if (e.lastVulnerable !== null && e.lastVulnerable !== HUMAN) e.catchLast(HUMAN);
      else e.callLast(HUMAN);
    });

  private checkPlay(card: Card, color: PlayableColor | null = null): string | null | undefined {
    return this.script?.checkPlay(card, this.engine!.players[HUMAN].saidLast, color);
  }

  /** 教學局不允許這個動作時顯示提示。 */
  private refuse(problem: string | null | undefined): boolean {
    if (problem) this.onHint(problem);
    return Boolean(problem);
  }

  private act(fn: (e: GameEngine) => void): boolean {
    if (!this.engine) return false;
    try {
      fn(this.engine);
    } catch (err) {
      if (!(err instanceof IllegalMove)) throw err;
      this.onHint(err.message);
      return false;
    }
    this.sync();
    return true;
  }

  // ---------------------------------------------------------------- 畫面快照
  view(): TableView | null {
    const e = this.engine;
    if (!e) return null;
    const playing = e.phase === 'playing';
    const myTurn = this.isMyTurn();
    const inCombo = myTurn && e.comboRank !== null;
    const me = e.players[HUMAN];
    const script = this.script;
    // 教學時只有劇本要出的那張牌會發光
    const legal = e.legalCards(HUMAN).filter((c) => !script || c.uid === script.expected?.uid);
    const jump = e.jumpInCards(HUMAN);
    return {
      phase: e.phase,
      mode: this.config?.mode ?? 'classic',
      roundNo: e.roundNo,
      targetScore: e.rules.targetScore,
      direction: e.direction,
      pendingDraw: e.pendingDraw,
      currentColor: e.currentColor,
      discard: e.discard.slice(-5),
      deckCount: e.drawPile.length,
      players: e.players.map((p, i) => ({
        index: i,
        name: p.name,
        difficulty: p.difficulty,
        cardCount: p.hand.length,
        score: p.score,
        isCurrent: playing && e.current === i,
        vulnerable: playing && e.lastVulnerable === i,
        saidLast: p.saidLast,
      })),
      hand: [...me.hand],
      myTurn,
      inCombo,
      usable: new Set((myTurn ? legal : jump).map((c) => c.uid)),
      canDraw: myTurn && !e.drawnCard && !inCombo && (!script || script.wantsDraw),
      canPass: myTurn && (e.drawnCard !== null || inCombo),
      canChallenge: e.canChallenge(HUMAN),
      sevenZero: e.rules.sevenZero,
      lastHint:
        (myTurn && me.hand.length === 2 && !me.saidLast && legal.length > 0) ||
        (playing && e.lastVulnerable === HUMAN),
      canCatch: playing && e.lastVulnerable !== null && e.lastVulnerable !== HUMAN,
      statusText: (myTurn && script?.coach(me.saidLast)) || this.statusText(e, legal, jump),
      tutorial: script?.progress ?? null,
    };
  }

  private statusText(e: GameEngine, legal: Card[], jump: Card[]): string {
    if (e.phase !== 'playing') return '本局結束！';
    if (e.lastVulnerable === HUMAN) return '⚡ 你只剩一張卻沒喊！快按「最後一張！」補喊，不然會被抓！';
    if (e.current !== HUMAN) {
      return jump.length
        ? `⚡ 你有相同的 ${cardName(jump[0])}！趁 ${e.currentPlayer.name} 出牌前點它插隊！`
        : `⏳ ${e.currentPlayer.name} 思考中…`;
    }
    if (e.comboRank !== null) return `🔥 可以繼續連出「${rankName(e.comboRank)}」，或按「完成出牌」`;
    if (e.pendingDraw) {
      const n = e.pendingDraw;
      if (e.canChallenge(HUMAN))
        return `你被 +${n} 攻擊！可以質疑${e.rules.stacking ? '、出 +4 疊加' : ''}，或抽 ${n} 張`;
      return legal.length
        ? `你被 +${n} 攻擊！出發光的牌反擊，或抽 ${n} 張`
        : `你被 +${n} 攻擊！只能抽 ${n} 張`;
    }
    if (e.drawnCard) return `抽到可以出的 ${cardName(e.drawnCard)}！點它打出，或結束回合`;
    if (!legal.length) return '沒有能出的牌，點牌堆抽一張';
    const me = e.players[HUMAN];
    return me.hand.length === 2 && !me.saidLast
      ? '輪到你了！剩 2 張，記得先按「最後一張！」再出牌'
      : '輪到你了！點發光的牌出牌';
  }
}
