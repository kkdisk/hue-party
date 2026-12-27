/** 音效播放：把合成器算好的取樣交給 WebAudio。瀏覽器規定玩家第一次操作後才能出聲。 */
import type { GameEvent } from '../game/engine';
import { comboRate, render, SOUND_NAMES, type SoundName, seatPan, softClip } from './synth';

interface PlayOptions {
  /** -1 左 ~ 1 右。 */
  pan?: number;
  /** 幾秒後播放。 */
  delay?: number;
  /** 播放速率，會同時改變音高。 */
  rate?: number;
}

/** 這個事件的主要音效；null = 不出聲。 */
export function eventSound(ev: GameEvent, human: number): SoundName | null {
  const mine = ev.player === human;
  switch (ev.kind) {
    case 'play':
    case 'jump_in':
      return 'play';
    case 'draw':
      return 'draw';
    case 'round_start':
    case 'reshuffle':
      return 'shuffle';
    case 'turn':
      return mine ? 'turn' : null;
    case 'skip':
    case 'reverse':
    case 'color':
    case 'stack':
    case 'penalty':
    case 'last_call':
    case 'caught':
      return ev.kind;
    case 'challenge':
      return ev.success ? 'caught' : 'penalty';
    case 'swap':
    case 'rotate':
      return 'swap';
    case 'round_end':
      return mine ? 'win' : 'lose';
    case 'eliminated':
      return 'penalty';
    case 'game_end':
      return mine ? 'victory' : 'defeat';
    case 'pass':
      return null;
  }
}

export interface Cue {
  human: number;
  players: number;
  /** 同一回合連續出牌的張數。 */
  combo: number;
  /** 牌飛到定位要幾秒；0 = 沒有飛牌動畫。 */
  land: number;
  /** 一次抽好幾張時，每張落定的時間差與張數。 */
  burst: { count: number; gap: number };
}

/** 限幅曲線的輸入範圍是 ±CURVE_RANGE，足以容納多個音效重疊。 */
const CURVE_RANGE = 4;

export class Sound {
  private ctx: AudioContext | null = null;
  private volume: GainNode | null = null;
  private readonly buffers = new Map<SoundName, AudioBuffer>();
  private level = 0.65;
  private muted = false;
  /** 已要求啟動、還在等瀏覽器放行。 */
  private waking = false;

  /** 在玩家操作的事件中呼叫。 */
  unlock(): void {
    if (typeof AudioContext === 'undefined') return;
    if (!this.ctx) {
      const ctx = new AudioContext();
      this.ctx = ctx;
      this.volume = ctx.createGain();
      const scale = ctx.createGain();
      scale.gain.value = 1 / CURVE_RANGE;
      const limiter = ctx.createWaveShaper();
      limiter.curve = Float32Array.from({ length: 4097 }, (_, i) => softClip((i / 2048 - 1) * CURVE_RANGE));
      this.volume.connect(scale).connect(limiter).connect(ctx.destination);
      this.apply();
      this.warmUp([...SOUND_NAMES]);
    }
    if (this.ctx.state === 'running') return;
    this.waking = true;
    const done = () => {
      this.waking = false;
    };
    this.ctx.resume().then(done, done);
  }

  configure(level: number, muted: boolean): void {
    this.level = level;
    this.muted = muted;
    this.apply();
  }

  /** 播放牌局事件的整組音效：主要音效加上飛牌、連出、插隊等細節。 */
  playEvent(ev: GameEvent, cue: Cue): void {
    const name = eventSound(ev, cue.human);
    if (!name) return;
    const where = ev.kind === 'penalty' || ev.kind === 'caught' ? (ev.target ?? ev.player) : ev.player;
    const pan = seatPan(where, cue.players);
    const jitter = 0.95 + Math.random() * 0.1; // 紙牌聲每次略有不同才自然
    if (name === 'play') {
      if (cue.land > 0) this.play('flick', { pan, rate: jitter });
      this.play('play', { pan: pan * 0.5, delay: cue.land, rate: jitter }); // 牌落在中央附近
      if (cue.combo >= 2) this.play('combo', { pan, delay: cue.land, rate: comboRate(cue.combo) });
      if (ev.kind === 'jump_in') this.play('jump_in', { pan });
      return;
    }
    if (name !== 'draw') this.play(name, { pan });
    if (ev.kind === 'draw' || ev.kind === 'penalty' || ev.kind === 'caught') {
      for (let i = 0; i < cue.burst.count; i++)
        this.play('draw', { pan, delay: i * cue.burst.gap, rate: jitter + i * 0.015 });
    }
  }

  play(name: SoundName, { pan = 0, delay = 0, rate = 1 }: PlayOptions = {}): void {
    const { ctx, volume } = this;
    if (!ctx || !volume || this.muted || (ctx.state !== 'running' && !this.waking)) return;
    const src = ctx.createBufferSource();
    src.buffer = this.buffer(ctx, name);
    src.playbackRate.value = rate;
    if (pan && ctx.createStereoPanner) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      src.connect(panner).connect(volume);
    } else src.connect(volume);
    src.start(delay ? ctx.currentTime + delay : 0);
  }

  private buffer(ctx: AudioContext, name: SoundName): AudioBuffer {
    let buffer = this.buffers.get(name);
    if (!buffer) {
      const samples = render(name, ctx.sampleRate);
      buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
      buffer.copyToChannel(samples, 0);
      this.buffers.set(name, buffer);
    }
    return buffer;
  }

  /** 趁空檔一次合成一個，避免第一次播放時卡頓。 */
  private warmUp(names: SoundName[]): void {
    const next = names.shift();
    if (!next) return;
    setTimeout(() => {
      this.buffer(this.ctx!, next);
      this.warmUp(names);
    }, 40);
  }

  private apply(): void {
    if (this.volume) this.volume.gain.value = this.muted ? 0 : this.level;
  }
}
