/** 多人連線時的玩家端：收下裁判送來的盤面交給牌桌演出，並把玩家的動作送出去。不碰 DOM。 */
import { Director } from '../app/director';
import type { RoundResult } from '../app/result';
import type { PlayRequest, TableGame } from '../app/table-game';
import type { TableView, TurnClock } from '../app/view';
import { type Card, isWild, type PlayableColor } from '../game/cards';
import type { Action, ClientMessage, ServerMessage } from './protocol';

const ROUND_END_DELAY_MS = 400;
/** 送出動作後這麼久沒有回應，就讓玩家再試一次。 */
const REPLY_MS = 3000;

type Update = Extract<ServerMessage, { t: 'update' }>;

export class RemoteGame implements TableGame {
  readonly director = new Director();
  onHint: (text: string) => void = () => {};
  onClock: (clock: TurnClock | null) => void = () => {};
  onTimeout: () => void = () => {};
  /** 一局結束；null 是新的一局開始，該收起結算。 */
  onResult: (result: RoundResult | null) => void = () => {};

  private latest: TableView | null = null;
  private rev = -1;
  private clock: { endsAt: number; totalMs: number } | null = null;
  private result: RoundResult | null = null;
  private resultTimer: ReturnType<typeof setTimeout> | undefined;
  /** 正在等裁判回應的動作，避免連點兩下做了兩次。 */
  private waitingUntil = 0;

  constructor(private readonly send: (message: ClientMessage) => void) {
    this.director.onIdle = () => this.settle();
  }

  receive(message: Extract<ServerMessage, { t: 'update' | 'hint' }>): void {
    this.waitingUntil = 0;
    if (message.t === 'update') this.update(message);
    else {
      if (message.timeout) this.onTimeout();
      this.onHint(message.text);
    }
  }

  private update({ rev, full, events, view, clock, result }: Update): void {
    if (!full && rev !== this.rev + 1) {
      if (rev > this.rev) this.send({ t: 'sync' }); // 中間漏了一段
      return;
    }
    // 上一步的牌還在飛就先落定，畫面才不會越落越後面
    if (full) this.director.clear();
    else if (this.director.stale) this.director.fastForward();
    clearTimeout(this.resultTimer);
    this.rev = rev;
    this.latest = { ...view, usable: new Set(view.usable) };
    this.clock = clock && { endsAt: Date.now() + clock.leftMs, totalMs: clock.totalMs };
    this.result = result;
    if (!clock) this.onClock(null);
    if (!result) this.onResult(null);
    this.director.enqueue(events, [], this.latest);
  }

  /** 演出都播完了：開始顯示倒數或結算。 */
  private settle(): void {
    const { clock, result } = this;
    if (clock) {
      const leftMs = Math.min(clock.totalMs, Math.max(0, clock.endsAt - Date.now()));
      this.onClock({ leftMs, totalMs: clock.totalMs, running: true, quiet: !this.latest?.myTurn });
    }
    clearTimeout(this.resultTimer);
    if (result) this.resultTimer = setTimeout(() => this.onResult(result), ROUND_END_DELAY_MS);
  }

  /** 離開房間：停止所有演出和計時。 */
  stop(): void {
    this.director.clear();
    clearTimeout(this.resultTimer);
    this.onClock(null);
  }

  view(): TableView | null {
    return this.latest;
  }

  private act(action: Action): void {
    if (!this.latest || Date.now() < this.waitingUntil) return;
    this.waitingUntil = Date.now() + REPLY_MS;
    this.send({ t: 'act', rev: this.rev, action });
  }

  preparePlay(uid: number): PlayRequest | null {
    const v = this.latest;
    const card = v?.hand.find((c) => c.uid === uid);
    if (!v || !card || v.phase !== 'playing') return null;
    if (!v.usable.has(uid)) {
      this.act({ k: 'why', uid });
      return null;
    }
    return {
      card,
      needsColor: isWild(card),
      needsTarget: v.sevenZero && card.rank === '7' && v.hand.length > 1,
    };
  }

  play(card: Card, color: PlayableColor | null = null, target: number | null = null): void {
    this.act({ k: 'play', uid: card.uid, color, target });
  }

  cancelPlay(): void {}

  /** 盤面還沒更新時不抽：玩家可能沒看到剛飛來的 +2 / +4。 */
  draw(): void {
    if (this.latest?.canDraw && !this.director.stale) this.act({ k: 'draw' });
  }

  pass(): void {
    if (this.latest?.canPass) this.act({ k: 'pass' });
  }

  challenge(): void {
    if (this.latest?.canChallenge && !this.director.stale) this.act({ k: 'challenge' });
  }

  lastCard(): void {
    this.act({ k: this.latest?.canCatch ? 'catch' : 'call' });
  }
}
