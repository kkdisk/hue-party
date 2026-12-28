/**
 * 把引擎事件排成依序播放的演出步驟（beat），播完才發出 idle，讓 AI 接著思考。
 * 出牌類的盤面在卡牌「落地後」才更新，其他則一開始就更新，讓飛來的牌有落點。
 */
import type { EventKind, GameEvent } from '../game/engine';
import type { Achievement } from '../game/stats';
import type { TableView } from './controller';

const BEAT_MS: Record<EventKind, number> = {
  round_start: 700,
  turn: 0,
  play: 450,
  jump_in: 600,
  draw: 300,
  pass: 200,
  skip: 550,
  reverse: 600,
  color: 450,
  stack: 650,
  penalty: 350,
  last_call: 650,
  caught: 700,
  swap: 800,
  rotate: 900,
  challenge: 900,
  reshuffle: 700,
  round_end: 1200,
  eliminated: 1200,
  game_end: 1500,
};
export const MAX_BURST = 8;
const ACHIEVEMENT_MS = 1200;

export interface Beat {
  event: GameEvent | null;
  achievement: Achievement | null;
  view: TableView | null;
  commitAtEnd: boolean;
  /** 已依速度換算的演出時間。 */
  durationMs: number;
  /** 快轉中：略過動畫，只做必要更新。 */
  instant: boolean;
}

function baseDuration(ev: GameEvent): number {
  const drawing = ev.kind === 'draw' || ev.kind === 'penalty' || ev.kind === 'caught';
  return BEAT_MS[ev.kind] + (drawing ? 80 * (Math.min(Math.max(1, ev.count), MAX_BURST) - 1) : 0);
}

export class Director {
  /** 2 = 兩倍快，0 = 立即完成。 */
  speed = 1;
  onBeat: (beat: Beat) => void = () => {};
  onCommit: (view: TableView) => void = () => {};
  onIdle: () => void = () => {};
  private queue: Beat[] = [];
  private playing: Beat | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private fast = false;

  get busy(): boolean {
    return this.playing !== null || this.queue.length > 0;
  }

  /** 畫面上的盤面還沒跟上引擎（例如牌還在飛）。 */
  get stale(): boolean {
    return Boolean(this.playing?.commitAtEnd && this.playing.view) || this.queue.some((b) => b.view);
  }

  enqueue(events: readonly GameEvent[], achievements: readonly Achievement[], view: TableView): void {
    const make = (ms: number, event: GameEvent | null, achievement: Achievement | null): Beat => ({
      event,
      achievement,
      view: null,
      commitAtEnd: false,
      durationMs: ms,
      instant: false,
    });
    const beats = [
      ...events.map((ev) => make(baseDuration(ev), ev, null)),
      ...achievements.map((a) => make(ACHIEVEMENT_MS, null, a)),
    ];
    if (beats.length === 0) beats.push(make(0, null, null));
    // 喊「最後一張」後接著出牌時，盤面跟著出牌那一步更新，避免牌提早消失
    const main = beats.find((b) => b.event?.kind === 'play' || b.event?.kind === 'jump_in');
    const carrier = main ?? beats[0];
    carrier.view = view;
    carrier.commitAtEnd = main !== undefined;
    this.queue.push(...beats);
    if (!this.playing) this.advance();
  }

  fastForward(): void {
    if (!this.busy) return;
    this.fast = true;
    clearTimeout(this.timer);
    this.endCurrent();
    this.fast = false;
  }

  /** 丟棄所有演出（開新局時使用），不發出 idle。 */
  clear(): void {
    clearTimeout(this.timer);
    this.queue = [];
    this.playing = null;
  }

  private advance(): void {
    for (let beat = this.queue.shift(); beat; beat = this.queue.shift()) {
      beat.instant = this.fast || this.speed <= 0;
      beat.durationMs = beat.instant ? 0 : Math.round(beat.durationMs / this.speed);
      this.playing = beat;
      if (beat.view && !beat.commitAtEnd) this.onCommit(beat.view);
      this.onBeat(beat);
      if (this.playing !== beat) return; // 處理途中被 clear()
      if (beat.durationMs > 0) {
        this.timer = setTimeout(() => this.endCurrent(), beat.durationMs);
        return;
      }
      this.complete(beat);
    }
    this.onIdle();
  }

  private endCurrent(): void {
    if (!this.playing) return;
    this.complete(this.playing);
    this.advance();
  }

  private complete(beat: Beat): void {
    this.playing = null;
    if (beat.view && beat.commitAtEnd) this.onCommit(beat.view);
  }
}
