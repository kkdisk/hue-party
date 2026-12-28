/**
 * 遊戲引擎：純規則邏輯，不依賴任何 UI。
 * - 不合法的動作一律丟出 IllegalMove，由呼叫端決定如何提示。
 * - 引擎只產生 GameEvent 串流，畫面自行決定紀錄、音效與動畫。
 */
import {
  buildDeck,
  type Card,
  COLOR_NAME,
  type Color,
  cardName,
  cardPoints,
  drawAmount,
  isWild,
  PLAYABLE_COLORS,
  type PlayableColor,
  type Rank,
  rankName,
} from './cards';
import { Rng } from './rng';

export class IllegalMove extends Error {}

export type Phase = 'waiting' | 'playing' | 'round_over' | 'game_over';

export type EventKind =
  | 'round_start'
  | 'turn'
  | 'play'
  | 'draw'
  | 'pass'
  | 'skip'
  | 'reverse'
  | 'color'
  | 'stack'
  | 'penalty'
  | 'last_call'
  | 'caught'
  | 'swap'
  | 'rotate'
  | 'jump_in'
  | 'challenge'
  | 'reshuffle'
  | 'round_end'
  | 'eliminated'
  | 'game_end';

export interface GameEvent {
  readonly kind: EventKind;
  readonly text: string;
  readonly player: number | null;
  /** 有值時畫面以大字橫幅顯示。 */
  readonly toast: string | null;
  readonly card: Card | null;
  /** 目標玩家（罰抽、換牌對象）。 */
  readonly target: number | null;
  /** 抽牌／罰抽張數。 */
  readonly count: number;
  /** 動作發起者（抓人的玩家、質疑者）。 */
  readonly actor: number | null;
  readonly success: boolean | null;
}

export interface Rules {
  stacking: boolean;
  comboPlay: boolean;
  sevenZero: boolean;
  jumpIn: boolean;
  drawToMatch: boolean;
  challengeDrawFour: boolean;
  maxDrawToMatch: number;
  handSize: number;
  lastCardPenalty: number;
  /** 先達到這個分數獲勝；0 = 一局定勝負。 */
  targetScore: number;
  /** 淘汰賽：每局結束手牌最多的人出局，剩最後一人獲勝（不看目標分數）。 */
  elimination: boolean;
}

export const DEFAULT_RULES: Readonly<Rules> = {
  stacking: true,
  comboPlay: true,
  sevenZero: false,
  jumpIn: false,
  drawToMatch: false,
  challengeDrawFour: false,
  maxDrawToMatch: 5,
  handSize: 7,
  lastCardPenalty: 2,
  targetScore: 500,
  elimination: false,
};

export type Difficulty = 'easy' | 'normal' | 'hard';

export class Player {
  hand: Card[] = [];
  score = 0;
  /** 已經喊過「最後一張」。 */
  saidLast = false;
  maxHandInRound = 0;
  readonly name: string;
  readonly isHuman: boolean;
  readonly difficulty: Difficulty;

  constructor(name: string, isHuman = false, difficulty: Difficulty = 'normal') {
    this.name = name;
    this.isHuman = isHuman;
    this.difficulty = difficulty;
  }

  handPoints(): number {
    return this.hand.reduce((sum, c) => sum + cardPoints(c), 0);
  }
}

type EventExtra = Partial<Omit<GameEvent, 'kind' | 'text' | 'player'>>;

export const DECK_SIZE = 108;

export class GameEngine {
  readonly rules: Rules;
  readonly rng: Rng;
  players: Player[];
  /** 開賽時的全部玩家（淘汰賽會從 players 移除出局者）。 */
  readonly roster: readonly Player[];
  /** 先出局的在前。 */
  eliminated: Player[] = [];
  /** 本局結束要出局的玩家，下一局開始時才移除。 */
  pendingElimination: number | null = null;

  drawPile: Card[] = [];
  discard: Card[] = [];
  current = 0;
  direction: 1 | -1 = 1;
  currentColor: PlayableColor | null = null;
  pendingDraw = 0;
  /** 本回合抽到且可出的牌。 */
  drawnCard: Card | null = null;
  /** 同回合連出中的符號。 */
  comboRank: Rank | null = null;
  /** 連出期間累積要推進的步數。 */
  comboSteps = 1;
  /** 最近一次出牌是同一回合的第幾張。 */
  comboCount = 0;
  /** 剩一張卻沒喊的玩家。 */
  lastVulnerable: number | null = null;
  /** 剛打出 +4、可被質疑的玩家。 */
  wd4Suspect: number | null = null;
  wd4Bluffed = false;
  /** 打出 +4 前場上的公開顏色。 */
  wd4PrevColor: Color | null = null;
  maxPendingSeen = 0;
  phase: Phase = 'waiting';
  dealer = -1;
  roundNo = 0;
  roundWinner: number | null = null;
  lastRoundPoints = 0;
  private events: GameEvent[] = [];

  constructor(players: Player[], rules: Partial<Rules> = {}, rng: Rng = new Rng()) {
    if (players.length < 2 || players.length > 10) throw new Error('玩家人數需介於 2 到 10 之間');
    this.rules = { ...DEFAULT_RULES, ...rules };
    if (players.length * this.rules.handSize >= DECK_SIZE) throw new Error('發牌總數超過牌庫容量');
    this.players = [...players];
    this.roster = [...players];
    this.rng = rng;
  }

  // ---------------------------------------------------------------- 查詢
  get topCard(): Card | null {
    return this.discard.at(-1) ?? null;
  }

  get currentPlayer(): Player {
    return this.players[this.current];
  }

  nextIndex(steps = 1, from = this.current): number {
    const n = this.players.length;
    return (((from + this.direction * steps) % n) + n) % n;
  }

  canPlay(card: Card): boolean {
    const top = this.topCard;
    if (this.phase !== 'playing' || !top) return false;
    if (this.comboRank !== null) return card.rank === this.comboRank;
    if (this.drawnCard && card.uid !== this.drawnCard.uid) return false;
    if (this.pendingDraw > 0) {
      // 被攻擊中：只有在允許疊加時才能反擊
      if (!this.rules.stacking) return false;
      if (top.rank === 'draw2') return card.rank === 'draw2' || card.rank === 'wild4';
      return card.rank === 'wild4';
    }
    return isWild(card) || card.color === this.currentColor || card.rank === top.rank;
  }

  canJumpIn(index: number, card: Card): boolean {
    const top = this.topCard;
    if (
      this.phase !== 'playing' ||
      !this.rules.jumpIn ||
      this.comboRank !== null ||
      index === this.current ||
      !top ||
      isWild(card)
    )
      return false;
    if (this.pendingDraw > 0 && !(this.rules.stacking && card.rank === 'draw2')) return false;
    return card.color === top.color && card.rank === top.rank;
  }

  jumpInCards(index: number): Card[] {
    return this.players[index].hand.filter((c) => this.canJumpIn(index, c));
  }

  canChallenge(index: number): boolean {
    return (
      this.phase === 'playing' &&
      index === this.current &&
      this.comboRank === null &&
      this.rules.challengeDrawFour &&
      this.wd4Suspect !== null &&
      this.pendingDraw > 0
    );
  }

  legalCards(index: number): Card[] {
    if (this.phase !== 'playing' || index !== this.current) return [];
    return this.players[index].hand.filter((c) => this.canPlay(c));
  }

  needsSwapTarget(index: number, card: Card): boolean {
    return this.rules.sevenZero && card.rank === '7' && this.players[index].hand.length > 1;
  }

  totalCards(): number {
    return this.drawPile.length + this.discard.length + this.players.reduce((n, p) => n + p.hand.length, 0);
  }

  popEvents(): GameEvent[] {
    const events = this.events;
    this.events = [];
    return events;
  }

  // ---------------------------------------------------------------- 流程
  newGame(): void {
    this.players = [...this.roster];
    this.eliminated = [];
    this.pendingElimination = null;
    for (const p of this.players) p.score = 0;
    this.dealer = -1;
    this.roundNo = 0;
    this.maxPendingSeen = 0;
    this.phase = 'waiting';
    this.startRound();
  }

  startRound(): void {
    if (this.phase === 'game_over') throw new IllegalMove('比賽已結束，請開新遊戲');
    if (this.pendingElimination !== null) {
      const out = this.pendingElimination;
      this.pendingElimination = null;
      this.eliminated.push(...this.players.splice(out, 1));
      if (out <= this.dealer) this.dealer -= 1; // 莊家照原本順序輪下去
    }
    const n = this.players.length;
    this.roundNo += 1;
    this.dealer = (this.dealer + 1) % n;
    this.drawPile = buildDeck();
    this.rng.shuffle(this.drawPile);
    this.discard = [];
    for (const p of this.players) {
      p.hand = [];
      p.saidLast = false;
      p.maxHandInRound = this.rules.handSize;
    }
    this.direction = 1;
    this.lastVulnerable = null;
    this.resetTurnState();
    this.roundWinner = null;

    for (let i = 0; i < this.rules.handSize; i++) {
      for (const p of this.players) p.hand.push(this.drawPile.pop()!);
    }

    let first = this.drawPile.pop()!;
    while (first.rank === 'wild4') {
      // 開局不可翻出 +4
      this.drawPile.splice(this.rng.below(this.drawPile.length + 1), 0, first);
      first = this.drawPile.pop()!;
    }
    this.discard.push(first);

    this.phase = 'playing';
    this.current = (this.dealer + 1) % n;
    this.emit(
      'round_start',
      `══ 第 ${this.roundNo} 局開始！莊家：${this.players[this.dealer].name}，翻開 ${cardName(first)} ══`,
      null,
      { toast: `第 ${this.roundNo} 局`, card: first },
    );

    if (isWild(first)) {
      this.currentColor = this.rng.choice(PLAYABLE_COLORS);
      this.emit('color', `開局萬用牌，隨機指定顏色：${COLOR_NAME[this.currentColor]}`);
    } else {
      this.currentColor = first.color as PlayableColor;
    }

    if (first.rank === 'skip') {
      this.emit('skip', `開局跳過！${this.currentPlayer.name} 被跳過`, this.current);
      this.current = this.nextIndex();
    } else if (first.rank === 'reverse') {
      this.direction = -1;
      this.current = this.dealer;
      this.emit('reverse', '開局反轉！改由莊家先出、逆時針進行');
    } else if (first.rank === 'draw2') {
      const victim = this.current;
      this.drawCards(victim, 2);
      this.emit('penalty', `開局 +2！${this.players[victim].name} 抽 2 張並跳過`, victim, {
        target: victim,
        count: 2,
      });
      this.current = this.nextIndex();
    }
    this.emitTurn();
  }

  // ---------------------------------------------------------------- 動作
  play(
    index: number,
    card: Card,
    color: PlayableColor | null = null,
    swapTarget: number | null = null,
  ): void {
    if (this.phase !== 'playing') throw new IllegalMove('本局尚未開始或已結束');
    const player = this.players[index];
    const at = player.hand.findIndex((c) => c.uid === card.uid);
    if (at < 0) throw new IllegalMove('這張牌不在你的手牌中');

    // 先驗證，所有檢查通過後才改動回合狀態
    const jumpedIn = index !== this.current;
    if (jumpedIn) {
      if (!this.canJumpIn(index, card))
        throw new IllegalMove(`還沒輪到你，現在是 ${this.currentPlayer.name} 的回合`);
    } else if (!this.canPlay(card)) {
      throw new IllegalMove(this.whyNotPlayable(index, card));
    }
    const wild = isWild(card);
    if (wild && !(color && PLAYABLE_COLORS.includes(color))) throw new IllegalMove('萬用牌需要指定顏色');
    if (
      this.needsSwapTarget(index, card) &&
      (swapTarget === null || swapTarget === index || !this.players[swapTarget])
    )
      throw new IllegalMove('出 7 需要指定一位交換手牌的對象');

    if (jumpedIn) {
      this.current = index;
      this.comboRank = null;
      this.comboSteps = 1;
    }
    const inCombo = this.comboRank !== null;
    this.comboCount = inCombo ? this.comboCount + 1 : 1;
    const prevColor = this.currentColor;
    this.lastVulnerable = null;
    player.hand.splice(at, 1);
    this.discard.push(card);
    this.drawnCard = null;
    this.currentColor = wild ? color : (card.color as PlayableColor);

    const label = cardName(card);
    if (jumpedIn) {
      this.emit('jump_in', `⚡ ${player.name} 搶先插隊打出 ${label}！`, index, {
        toast: `⚡ ${player.name} 插隊！`,
        card,
      });
    } else if (inCombo) {
      this.emit('play', `🔥 ${player.name} 連出了 ${label}！`, index, { toast: `連出 ${label}！`, card });
    } else {
      this.emit('play', `${player.name} 出了 ${label}`, index, { card });
    }

    if (wild) {
      const name = COLOR_NAME[this.currentColor!];
      this.emit('color', `${player.name} 指定顏色：${name}`, index, { toast: `換成${name}色！` });
    }

    // 記錄 +4 吹牛狀態（出牌後手上是否其實還有前一種顏色）
    this.clearChallenge();
    if (card.rank === 'wild4' && this.rules.challengeDrawFour) {
      this.wd4Suspect = index;
      this.wd4Bluffed = player.hand.some((c) => c.color === prevColor);
      this.wd4PrevColor = prevColor;
    }

    if (player.hand.length === 1 && !player.saidLast) this.lastVulnerable = index;

    const amount = drawAmount(card.rank);
    if (player.hand.length === 0) {
      if (amount) {
        // 最後一張是 +2/+4：下家仍要抽
        const victim = this.nextIndex(this.comboSteps);
        const total = this.pendingDraw + amount;
        this.pendingDraw = 0;
        this.drawCards(victim, total);
        this.emit('penalty', `${this.players[victim].name} 抽了 ${total} 張`, victim, {
          target: victim,
          count: total,
        });
      }
      this.endRound(index);
      return;
    }

    const n = this.players.length;
    let effectOnly = false; // 效果立即結算，不進入連出
    if (card.rank === 'skip') {
      const victim = this.nextIndex(this.comboSteps);
      const name = this.players[victim].name;
      this.emit('skip', `${name} 被跳過！`, victim, { toast: `跳過 ${name}！`, target: victim });
      this.comboSteps += 1;
      effectOnly = n === 2; // 兩人對戰：直接回到自己的全新回合
    } else if (card.rank === 'reverse') {
      this.direction = this.direction === 1 ? -1 : 1;
      if (n === 2) {
        this.comboSteps += 1;
        this.emit('reverse', '兩人對戰，反轉等同跳過！', index, { toast: '反轉！再來一次' });
        effectOnly = true;
      } else {
        this.emit('reverse', '方向反轉！', index, { toast: '反轉！' });
      }
    } else if (amount) {
      const victim = this.nextIndex(this.comboSteps);
      const name = this.players[victim].name;
      const challengeable = card.rank === 'wild4' && this.rules.challengeDrawFour;
      if (this.rules.stacking || challengeable) {
        this.pendingDraw += amount;
        this.maxPendingSeen = Math.max(this.maxPendingSeen, this.pendingDraw);
        const hint = challengeable ? '可以質疑、疊加或抽牌' : '可以疊加或抽牌';
        this.emit('stack', `懲罰累積到 +${this.pendingDraw}！${name} ${hint}`, victim, {
          toast: `+${this.pendingDraw}！`,
          target: victim,
        });
      } else {
        this.drawCards(victim, amount);
        this.emit('penalty', `${name} 抽 ${amount} 張並跳過`, victim, {
          toast: `${name} +${amount}`,
          target: victim,
          count: amount,
        });
        this.comboSteps += 1;
        effectOnly = true;
      }
    } else if (this.rules.sevenZero && card.rank === '7' && swapTarget !== null) {
      const target = this.players[swapTarget];
      [player.hand, target.hand] = [target.hand, player.hand];
      this.afterHandShuffle();
      this.emit('swap', `${player.name} 與 ${target.name} 交換手牌！`, index, {
        toast: '交換手牌！',
        target: swapTarget,
      });
      effectOnly = true;
    } else if (this.rules.sevenZero && card.rank === '0') {
      const hands = this.players.map((p) => p.hand);
      hands.forEach((hand, i) => {
        this.players[(i + this.direction + n) % n].hand = hand;
      });
      this.afterHandShuffle();
      this.emit('rotate', '所有人依方向傳遞手牌！', index, { toast: '全體傳牌！' });
      effectOnly = true;
    }

    if (this.rules.comboPlay && !wild && !effectOnly && player.hand.some((c) => c.rank === card.rank)) {
      this.comboRank = card.rank;
      return;
    }
    this.advance(this.comboSteps);
  }

  /** 下家質疑上家的 +4 是否偷出。回傳 true 代表抓包成功。 */
  challenge(index: number): boolean {
    this.checkTurn(index);
    if (!this.canChallenge(index)) throw new IllegalMove('目前沒有可以質疑的 +4');
    const suspect = this.wd4Suspect!;
    const bluffed = this.wd4Bluffed;
    const amount = this.pendingDraw;
    this.clearChallenge();
    this.pendingDraw = 0;
    this.lastVulnerable = null;

    const me = this.players[index].name;
    const them = this.players[suspect].name;
    if (bluffed) {
      this.drawCards(suspect, amount);
      this.emit(
        'challenge',
        `🕵️ ${me} 質疑成功！${them} 手上有同色牌卻偷出 +4，反罰抽 ${amount} 張！`,
        index,
        { toast: `抓包 ${them} 偷出+4！`, target: suspect, actor: index, success: true, count: amount },
      );
      this.emitTurn();
      return true;
    }
    const penalty = amount + 2;
    this.drawCards(index, penalty);
    this.emit('challenge', `💥 ${me} 質疑失敗！${them} 是清白的，${me} 加罰抽 ${penalty} 張並跳過！`, index, {
      toast: `質疑失敗！抽 ${penalty} 張`,
      target: index,
      actor: index,
      success: false,
      count: penalty,
    });
    this.advance(1);
    return false;
  }

  draw(index: number): Card[] {
    this.checkTurn(index);
    if (this.comboRank !== null) throw new IllegalMove('已經出過牌了，請選擇要連出的同號牌或按「結束回合」');
    if (this.drawnCard) throw new IllegalMove('已經抽過牌了，請出牌或結束回合');
    this.lastVulnerable = null;
    this.clearChallenge();
    const player = this.players[index];

    if (this.pendingDraw > 0) {
      const amount = this.pendingDraw;
      this.pendingDraw = 0;
      const cards = this.drawCards(index, amount);
      this.emit('penalty', `${player.name} 吃下懲罰，抽了 ${cards.length} 張！`, index, {
        toast: `${player.name} 抽 ${cards.length} 張`,
        target: index,
        count: cards.length,
      });
      this.advance(1);
      return cards;
    }

    const cards: Card[] = [];
    const limit = this.rules.drawToMatch ? Math.max(1, this.rules.maxDrawToMatch) : 1;
    while (cards.length < limit) {
      const [card] = this.drawCards(index, 1);
      if (!card) break;
      cards.push(card);
      if (this.canPlay(card)) break;
    }
    const last = cards.at(-1) ?? null;
    const text =
      cards.length === 0 ? '沒有牌可以抽' : cards.length === 1 ? '抽了一張牌' : `連抽了 ${cards.length} 張牌`;
    this.emit('draw', `${player.name} ${text}`, index, { card: last, target: index, count: cards.length });
    if (last && this.canPlay(last))
      this.drawnCard = last; // 保留回合：可直接出這張或結束回合
    else this.advance(1);
    return cards;
  }

  passTurn(index: number): void {
    this.checkTurn(index);
    const name = this.players[index].name;
    if (this.comboRank !== null) {
      this.emit('pass', `${name} 完成出牌，結束回合`, index);
      this.advance(this.comboSteps);
      return;
    }
    if (!this.drawnCard) throw new IllegalMove('必須先抽牌才能結束回合');
    this.emit('pass', `${name} 選擇保留牌並結束回合`, index);
    this.advance(1);
  }

  /** 喊「最後一張！」 */
  callLast(index: number): void {
    if (this.phase !== 'playing') throw new IllegalMove('目前不能喊「最後一張」');
    const player = this.players[index];
    const n = player.hand.length;
    if (n === 1 && player.saidLast) return;
    const myTurn = index === this.current;
    const comboing = myTurn && this.comboRank !== null && player.hand.some((c) => c.rank === this.comboRank);
    if (!(n === 1 || (myTurn && n === 2) || comboing))
      throw new IllegalMove('只有在剩 2 張（輪到你時）或剩 1 張時才能喊「最後一張」');
    // 出完後及時補喊，逃過一劫
    if (n === 1 && this.lastVulnerable === index) this.lastVulnerable = null;
    if (!player.saidLast) {
      player.saidLast = true;
      this.emit('last_call', `${player.name}：「最後一張！」`, index, {
        toast: `${player.name}：最後一張！`,
      });
    }
  }

  /** 抓忘記喊「最後一張」的人，回傳被抓的玩家。 */
  catchLast(catcher: number): number {
    if (this.phase !== 'playing') throw new IllegalMove('目前不能抓');
    const victim = this.lastVulnerable;
    if (victim === null || victim === catcher) throw new IllegalMove('現在沒有人忘記喊「最後一張」');
    this.lastVulnerable = null;
    const penalty = this.rules.lastCardPenalty;
    this.drawCards(victim, penalty);
    const name = this.players[victim].name;
    this.emit(
      'caught',
      `${this.players[catcher].name} 抓到 ${name} 沒喊「最後一張」！罰抽 ${penalty} 張`,
      victim,
      { toast: `抓到 ${name}！`, target: victim, count: penalty, actor: catcher },
    );
    return victim;
  }

  // ---------------------------------------------------------------- 內部
  private whyNotPlayable(index: number, card: Card): string {
    if (this.comboRank !== null) return `連出中只能繼續打出「${rankName(this.comboRank)}」，或按「結束回合」`;
    if (this.pendingDraw > 0) {
      const n = this.pendingDraw;
      const { stacking } = this.rules;
      if (this.canChallenge(index))
        return `你被 +4 攻擊，請選擇「質疑 +4」${stacking ? '、出 +4 疊加' : ''}或抽 ${n} 張`;
      if (!stacking) return `你正被攻擊，只能抽 ${n} 張`;
      // +4 只能用 +4 反擊
      const counter = this.topCard!.rank === 'draw2' ? '+2/+4' : '+4';
      return `你正被疊加攻擊，只能出 ${counter} 反擊或抽 ${n} 張`;
    }
    if (this.drawnCard) return '抽牌後只能出剛抽到的那張，或結束回合';
    return `${cardName(card)} 不能接在 ${cardName(this.topCard!)}（${COLOR_NAME[this.currentColor!]}）後面`;
  }

  private checkTurn(index: number): void {
    if (this.phase !== 'playing') throw new IllegalMove('本局尚未開始或已結束');
    if (index !== this.current) throw new IllegalMove(`還沒輪到你，現在是 ${this.currentPlayer.name} 的回合`);
  }

  private emit(kind: EventKind, text: string, player: number | null = null, extra: EventExtra = {}): void {
    this.events.push({
      kind,
      text,
      player,
      toast: null,
      card: null,
      target: null,
      count: 1,
      actor: null,
      success: null,
      ...extra,
    });
  }

  private emitTurn(): void {
    this.emit('turn', `→ 輪到 ${this.currentPlayer.name}`, this.current);
  }

  private advance(steps: number): void {
    // 連出時先喊，卻沒打到剩一張：這次喊的不算，下次要重新喊
    if (this.currentPlayer.hand.length > 1) this.currentPlayer.saidLast = false;
    this.current = this.nextIndex(steps);
    this.drawnCard = null;
    this.comboRank = null;
    this.comboSteps = 1;
    this.emitTurn();
  }

  private clearChallenge(): void {
    this.wd4Suspect = null;
    this.wd4Bluffed = false;
    this.wd4PrevColor = null;
  }

  private resetTurnState(): void {
    this.pendingDraw = 0;
    this.drawnCard = null;
    this.comboRank = null;
    this.comboSteps = 1;
    this.clearChallenge();
  }

  private reshuffle(): void {
    if (this.discard.length <= 1) return;
    const top = this.discard.pop()!;
    this.drawPile = this.discard;
    this.discard = [top];
    this.rng.shuffle(this.drawPile);
    this.emit('reshuffle', `牌堆用完，棄牌堆重新洗入 ${this.drawPile.length} 張`);
  }

  private drawCards(index: number, count: number): Card[] {
    const player = this.players[index];
    const drawn: Card[] = [];
    for (let i = 0; i < count; i++) {
      if (this.drawPile.length === 0) this.reshuffle();
      const card = this.drawPile.pop();
      if (!card) break; // 所有牌都在玩家手上：就此停止抽牌
      player.hand.push(card);
      drawn.push(card);
    }
    player.maxHandInRound = Math.max(player.maxHandInRound, player.hand.length);
    if (player.hand.length > 1) {
      player.saidLast = false;
      if (this.lastVulnerable === index) this.lastVulnerable = null;
    }
    return drawn;
  }

  /** 換手牌後，剩一張的人視為已安全，其餘人重置。 */
  private afterHandShuffle(): void {
    this.lastVulnerable = null;
    for (const p of this.players) {
      p.maxHandInRound = Math.max(p.maxHandInRound, p.hand.length);
      p.saidLast = p.hand.length === 1;
    }
  }

  private endRound(winner: number): void {
    const w = this.players[winner];
    const points = this.players.reduce((sum, p, i) => sum + (i === winner ? 0 : p.handPoints()), 0);
    w.score += points;
    this.roundWinner = winner;
    this.lastRoundPoints = points;
    this.lastVulnerable = null;
    this.resetTurnState();
    this.emit('round_end', `🏆 ${w.name} 出完手牌，贏得 ${points} 分！`, winner, {
      toast: `${w.name} 贏了這局！`,
    });
    if (this.rules.elimination) {
      this.eliminateAfterRound(winner);
    } else if (w.score >= this.rules.targetScore) {
      this.phase = 'game_over';
      this.emit('game_end', `🎉 ${w.name} 以 ${w.score} 分贏得整場比賽！`, winner);
    } else {
      this.phase = 'round_over';
    }
  }

  /** 本局出局者：手牌最多，同張數比點數，再相同則離贏家最遠的人。 */
  eliminationLoser(winner: number): number {
    const n = this.players.length;
    const key = (i: number) => {
      const p = this.players[i];
      return [p.hand.length, p.handPoints(), ((((i - winner) * this.direction) % n) + n) % n];
    };
    let best = -1;
    for (let i = 0; i < n; i++) {
      if (i === winner) continue;
      if (best < 0) {
        best = i;
        continue;
      }
      const a = key(i);
      const b = key(best);
      const diff = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
      if (diff > 0) best = i;
    }
    return best;
  }

  private eliminateAfterRound(winner: number): void {
    const loser = this.eliminationLoser(winner);
    const out = this.players[loser];
    const remaining = this.players.filter((p) => p !== out);
    this.pendingElimination = loser;
    this.emit(
      'eliminated',
      `💥 ${out.name} 手牌 ${out.hand.length} 張最多，被淘汰！（剩 ${remaining.length} 人）`,
      loser,
      { toast: `${out.name} 出局！`, count: out.hand.length },
    );
    if (remaining.length === 1) {
      this.phase = 'game_over';
      this.emit(
        'game_end',
        `🎉 ${remaining[0].name} 撐到最後，贏得淘汰賽！`,
        this.players.indexOf(remaining[0]),
      );
    } else if (this.roster.some((p) => p.isHuman) && !remaining.some((p) => p.isHuman)) {
      this.phase = 'game_over';
      this.emit('game_end', `💥 ${out.name} 被淘汰，比賽結束（第 ${remaining.length + 1} 名）`);
    } else {
      this.phase = 'round_over';
    }
  }

  /** 目前名次（第一名在前）。淘汰賽：場上的人依分數，之後是越晚出局越前面。 */
  placements(): Player[] {
    const alive = this.players.filter((_, i) => i !== this.pendingElimination);
    // 一局定勝負：出完牌的人第一，其餘依手牌點數由少到多
    const left = (p: Player) => (p.hand.length ? p.handPoints() + 1 : 0);
    alive.sort((a, b) => (this.rules.targetScore === 0 ? left(a) - left(b) : b.score - a.score));
    if (!this.rules.elimination) return alive;
    const out = [...this.eliminated].reverse();
    if (this.pendingElimination !== null) out.unshift(this.players[this.pendingElimination]);
    return [...alive, ...out];
  }
}
