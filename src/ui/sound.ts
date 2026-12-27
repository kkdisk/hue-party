/** 程序化音效：用 WebAudio 即時合成，不需要任何音檔。瀏覽器規定玩家第一次操作後才能出聲。 */
import type { EventKind } from '../game/engine';

type Wave = 'sine' | 'triangle' | 'square' | 'noise';
type Freq = number | ((t: number) => number);
/** [頻率, 秒數, 音量, 波形, 衰減, 起音] */
type Tone = [Freq, number, number, Wave, number, number?];

const slide = (from: number, by: number, sec: number) => (t: number) => from + by * (t / sec);
/** 每個音效是依序播放的段落，每段可疊加多個音。 */
const SOUNDS: Record<string, Tone[][]> = {
  play: [
    [
      [slide(280, -160, 0.07), 0.07, 0.55, 'triangle', 4.5],
      [800, 0.04, 0.2, 'noise', 6],
    ],
  ],
  draw: [
    [
      [400, 0.09, 0.22, 'noise', 3, 0.015],
      [slide(320, 220, 0.09), 0.09, 0.25, 'sine', 3.5],
    ],
  ],
  skip: [[[784, 0.08, 0.45, 'triangle', 2.5]], [[523.25, 0.14, 0.45, 'triangle', 3]]],
  reverse: [[[(t) => 440 + 340 * Math.sin((Math.PI * t) / 0.22), 0.22, 0.45, 'triangle', 2]]],
  color: [[[587.33, 0.07, 0.38, 'sine', 2.2]], [[880, 0.12, 0.42, 'sine', 2.5]]],
  stack: [
    [[220, 0.08, 0.35, 'square', 2.2]],
    [[330, 0.08, 0.35, 'square', 2.2]],
    [[440, 0.14, 0.4, 'square', 2.5]],
  ],
  penalty: [[[311.13, 0.11, 0.48, 'triangle', 2]], [[233.08, 0.18, 0.52, 'triangle', 2.5]]],
  last_call: [
    [[523.25, 0.07, 0.5, 'triangle', 1.8]],
    [[659.25, 0.07, 0.5, 'triangle', 1.8]],
    [[783.99, 0.18, 0.58, 'triangle', 2.2]],
  ],
  caught: [
    [[880, 0.08, 0.32, 'square', 2]],
    [[440, 0.08, 0.32, 'square', 2]],
    [[880, 0.12, 0.35, 'square', 2.5]],
  ],
  jump_in: [[[slide(440, 880, 0.15), 0.15, 0.5, 'triangle', 2.2]]],
  swap: [523.25, 659.25, 783.99, 987.77].map(
    (f, i) => [[f, i === 3 ? 0.12 : 0.06, 0.4, 'sine', 2]] as Tone[],
  ),
  win: [523.25, 659.25, 783.99, 1046.5].map(
    (f, i) => [[f, i === 3 ? 0.28 : 0.09, 0.5, 'triangle', 1.7]] as Tone[],
  ),
};

const EVENT_SOUND: Partial<Record<EventKind, string>> = {
  play: 'play',
  draw: 'draw',
  reshuffle: 'draw',
  skip: 'skip',
  reverse: 'reverse',
  color: 'color',
  stack: 'stack',
  penalty: 'penalty',
  last_call: 'last_call',
  caught: 'caught',
  challenge: 'caught',
  jump_in: 'jump_in',
  swap: 'swap',
  rotate: 'swap',
  round_end: 'win',
  eliminated: 'penalty',
  game_end: 'win',
};

function wave(type: Wave, phase: number): number {
  if (type === 'noise') return Math.random() * 2 - 1;
  const s = Math.sin(phase);
  if (type === 'triangle') return (2 / Math.PI) * Math.asin(s);
  return type === 'square' ? Math.sign(s) : s;
}

function render(ctx: AudioContext, parts: Tone[][]): AudioBuffer {
  const rate = ctx.sampleRate;
  const lengths = parts.map((p) => Math.floor(rate * Math.max(...p.map((tone) => tone[1]))));
  const buffer = ctx.createBuffer(
    1,
    lengths.reduce((a, b) => a + b, 0),
    rate,
  );
  const out = buffer.getChannelData(0);
  let offset = 0;
  parts.forEach((part, k) => {
    for (const [freq, sec, vol, type, decay, attack = 0.008] of part) {
      let phase = 0;
      for (let i = 0; i < Math.floor(rate * sec); i++) {
        const t = i / rate;
        phase += (2 * Math.PI * (typeof freq === 'function' ? freq(t) : freq)) / rate;
        out[offset + i] += wave(type, phase) * vol * Math.min(1, t / attack) * Math.exp((-decay * t) / sec);
      }
    }
    offset += lengths[k];
  });
  return buffer;
}

export class Sound {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private readonly buffers = new Map<string, AudioBuffer>();
  private volume = 0.65;
  private muted = false;

  /** 在玩家操作的事件中呼叫。 */
  unlock(): void {
    if (!this.ctx) {
      if (typeof AudioContext === 'undefined') return;
      this.ctx = new AudioContext();
      this.gain = this.ctx.createGain();
      this.gain.connect(this.ctx.destination);
      this.apply();
    }
    if (this.ctx.state !== 'running') void this.ctx.resume().catch(() => {});
  }

  configure(volume: number, muted: boolean): void {
    this.volume = volume;
    this.muted = muted;
    this.apply();
  }

  playEvent(kind: EventKind): void {
    const name = EVENT_SOUND[kind];
    if (name) this.play(name);
  }

  play(name: string): void {
    if (!this.ctx || !this.gain || this.muted || this.ctx.state !== 'running') return;
    let buffer = this.buffers.get(name);
    if (!buffer) {
      buffer = render(this.ctx, SOUNDS[name]);
      this.buffers.set(name, buffer);
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.gain);
    src.start();
  }

  private apply(): void {
    if (this.gain) this.gain.gain.value = this.muted ? 0 : this.volume;
  }
}
