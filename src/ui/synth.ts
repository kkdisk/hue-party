/**
 * 音效合成器：純運算，把音色配方算成取樣，不碰 WebAudio，可在 Node 直接測試。
 * 每個音效都正規化到相同響度（K 加權，近似人耳感受），並保證峰值不超過 CEILING。
 */
import { Rng } from '../game/rng';

/** 泛音：[頻率倍數, 音量, 相對衰減速度] */
type Partial = readonly [ratio: number, gain: number, decay: number];
const TIMBRES = {
  sine: [[1, 1, 1]],
  soft: [
    [1, 1, 1],
    [2, 0.16, 1.5],
    [3, 0.1, 2],
  ],
  mallet: [
    [1, 1, 1],
    [3.93, 0.26, 3.2],
    [9.2, 0.07, 7],
  ],
  bell: [
    [1, 1, 1],
    [2, 0.32, 1.5],
    [3.01, 0.17, 2.2],
    [5.4, 0.05, 4],
  ],
  brass: [
    [1, 1, 1],
    [2, 0.5, 1.2],
    [3, 0.33, 1.5],
    [4, 0.17, 2],
    [5, 0.09, 2.5],
  ],
} as const satisfies Record<string, readonly Partial[]>;

interface Voice {
  timbre: keyof typeof TIMBRES | 'noise';
  /** 固定頻率，或 [起, 迄] 滑音；noise 則是帶通濾波的中心頻率。 */
  freq: number | readonly [from: number, to: number];
  /** 開始時間與長度（秒）。 */
  at?: number;
  sec: number;
  gain: number;
  attack?: number;
  /** 整段長度內衰減幾個時間常數。 */
  decay?: number;
  /** 帶通濾波的 Q 值（只用於 noise）。 */
  q?: number;
}

interface Patch {
  voices: readonly Voice[];
  /** 相對標準響度的 dB；提示性的小聲音才調低。 */
  level?: number;
  /** 空間感：早期反射的比例。 */
  room?: number;
}

/** 等距排開的旋律。 */
const melody = (
  timbre: Voice['timbre'],
  gap: number,
  notes: readonly number[],
  tail: number,
  extra: globalThis.Partial<Voice> = {},
): Voice[] =>
  notes.map((freq, i) => ({
    timbre,
    freq,
    at: i * gap,
    sec: i === notes.length - 1 ? tail : Math.min(tail, gap * 2.6),
    gain: 0.5,
    decay: 4.5,
    ...extra,
  }));

/** 紙牌拍上桌面：紙張脆響、桌面悶響與一點摩擦。 */
const slap = (at: number, gain = 1): Voice[] => [
  { timbre: 'noise', freq: [4200, 1900], q: 0.7, at, sec: 0.045, gain: 1.1 * gain, attack: 0.001, decay: 6 },
  { timbre: 'noise', freq: 950, q: 1.1, at, sec: 0.09, gain: 0.9 * gain, attack: 0.002, decay: 6 },
  { timbre: 'sine', freq: [210, 95], at, sec: 0.12, gain: 0.75 * gain, attack: 0.002, decay: 5 },
];

/** 洗牌：兩疊牌交錯落下，越來越密，最後收攏成一疊。 */
const riffle = (): Voice[] => {
  const voices: Voice[] = [];
  let at = 0;
  for (let i = 0; i < 22; i++) {
    const freq = 2300 + ((i * 7) % 5) * 330;
    voices.push({
      timbre: 'noise',
      freq,
      q: 1.4,
      at,
      sec: 0.03,
      gain: 0.45 + i * 0.018,
      attack: 0.001,
      decay: 5,
    });
    at += 0.03 - i * 0.0008;
  }
  voices.push({
    timbre: 'noise',
    freq: [900, 3200],
    q: 0.8,
    at,
    sec: 0.16,
    gain: 0.5,
    attack: 0.07,
    decay: 2,
  });
  return [...voices, ...slap(at + 0.15, 0.7)];
};

const PATCHES = {
  // ---- 紙牌
  flick: {
    voices: [{ timbre: 'noise', freq: [1500, 4200], q: 0.9, sec: 0.11, gain: 0.6, attack: 0.035, decay: 3 }],
    level: -8,
  },
  play: { voices: slap(0), room: 0.35 },
  draw: {
    voices: [
      { timbre: 'noise', freq: [1300, 3600], q: 1, sec: 0.13, gain: 0.8, attack: 0.03, decay: 3 },
      { timbre: 'noise', freq: 2600, q: 0.8, at: 0.095, sec: 0.04, gain: 0.8, attack: 0.001, decay: 5 },
      { timbre: 'sine', freq: [170, 120], at: 0.095, sec: 0.06, gain: 0.3, decay: 4 },
    ],
    level: -2,
    room: 0.25,
  },
  shuffle: { voices: riffle(), room: 0.3 },
  // ---- 牌效
  skip: { voices: melody('mallet', 0.09, [784, 523.25], 0.24), room: 0.5 },
  reverse: {
    voices: [
      { timbre: 'soft', freq: [392, 880], sec: 0.17, gain: 0.5, attack: 0.02, decay: 1 },
      { timbre: 'soft', freq: [880, 440], at: 0.15, sec: 0.24, gain: 0.5, attack: 0.02, decay: 3 },
    ],
    room: 0.5,
  },
  color: { voices: melody('bell', 0.075, [587.33, 739.99, 880], 0.34), room: 0.6 },
  stack: { voices: melody('brass', 0.085, [220, 277.18, 329.63], 0.3, { attack: 0.012 }), room: 0.4 },
  penalty: {
    voices: [
      ...melody('brass', 0.13, [311.13, 233.08], 0.32, { attack: 0.012 }),
      { timbre: 'sine', freq: [150, 70], at: 0.13, sec: 0.25, gain: 0.5 },
    ],
    room: 0.4,
  },
  last_call: { voices: melody('bell', 0.08, [523.25, 659.25, 783.99, 1046.5], 0.4), room: 0.6 },
  caught: {
    voices: melody('brass', 0.1, [880, 622.25, 880, 622.25], 0.2, { attack: 0.008, decay: 3 }),
    room: 0.3,
  },
  jump_in: {
    voices: [
      { timbre: 'noise', freq: [700, 5200], q: 1.2, sec: 0.2, gain: 0.7, attack: 0.09, decay: 1.5 },
      { timbre: 'soft', freq: [330, 1320], sec: 0.17, gain: 0.35, attack: 0.02, decay: 1 },
      { timbre: 'bell', freq: 1318.5, at: 0.16, sec: 0.28, gain: 0.45 },
    ],
    room: 0.5,
  },
  swap: { voices: melody('bell', 0.065, [523.25, 659.25, 783.99, 987.77, 1174.66], 0.36), room: 0.6 },
  /** 連出的音階，由播放端逐次升高（見 comboRate）。 */
  combo: {
    voices: [
      { timbre: 'mallet', freq: 523.25, sec: 0.34, gain: 0.6, attack: 0.003 },
      { timbre: 'bell', freq: 1046.5, sec: 0.26, gain: 0.2, attack: 0.003 },
    ],
    room: 0.5,
  },
  // ---- 提示
  turn: { voices: melody('mallet', 0.1, [659.25, 987.77], 0.34), level: -2, room: 0.5 },
  tick: {
    voices: [{ timbre: 'mallet', freq: 880, sec: 0.09, gain: 0.5, attack: 0.002, decay: 5 }],
    level: -4,
  },
  button: {
    voices: [
      { timbre: 'mallet', freq: [620, 540], sec: 0.06, gain: 0.5, attack: 0.002, decay: 5 },
      { timbre: 'noise', freq: 2400, q: 1, sec: 0.015, gain: 0.25, attack: 0.001, decay: 4 },
    ],
    level: -8,
  },
  deny: { voices: melody('soft', 0.085, [246.94, 207.65], 0.13, { attack: 0.006 }), level: -4 },
  achievement: {
    voices: melody('bell', 0.08, [783.99, 987.77, 1174.66, 1567.98], 0.5),
    room: 0.7,
  },
  // ---- 輸贏
  win: {
    voices: [
      ...melody('bell', 0.1, [523.25, 659.25, 783.99, 1046.5], 0.6),
      { timbre: 'soft', freq: 261.63, at: 0.3, sec: 0.6, gain: 0.35 },
    ],
    room: 0.7,
  },
  lose: { voices: melody('mallet', 0.16, [440, 392, 329.63, 261.63], 0.5), room: 0.6 },
  victory: {
    voices: [
      ...melody('brass', 0.12, [523.25, 523.25, 523.25, 698.46, 783.99], 0.2, { gain: 0.35, attack: 0.012 }),
      ...[523.25, 659.25, 783.99, 1046.5].map(
        (freq): Voice => ({ timbre: 'bell', freq, at: 0.6, sec: 1, gain: 0.3 }),
      ),
    ],
    room: 0.7,
  },
  defeat: {
    voices: [
      ...melody('soft', 0.2, [392, 349.23, 311.13], 0.4, { attack: 0.015 }),
      ...[196, 233.08, 293.66].map(
        (freq): Voice => ({ timbre: 'soft', freq, at: 0.6, sec: 0.8, gain: 0.3, attack: 0.02 }),
      ),
    ],
    room: 0.6,
  },
} satisfies Record<string, Patch>;

export type SoundName = keyof typeof PATCHES;
export const SOUND_NAMES = Object.keys(PATCHES) as SoundName[];

/** 標準響度（dB，K 加權、最響的 0.2 秒）與單一音效的峰值上限。 */
export const TARGET_DB = -18;
export const CEILING = 0.7;
export const levelOf = (name: SoundName): number => (PATCHES[name] as Patch).level ?? 0;

const TAU = 2 * Math.PI;

function addVoice(out: Float64Array, v: Voice, rate: number, noise: Rng): void {
  const start = Math.round((v.at ?? 0) * rate);
  const n = Math.round(v.sec * rate);
  const attack = Math.max(1, (v.attack ?? 0.004) * rate);
  const release = Math.min(0.012 * rate, n * 0.4);
  const decay = v.decay ?? 4.5;
  const [from, to] = typeof v.freq === 'number' ? [v.freq, v.freq] : v.freq;
  // 滑音與衰減都是等比變化，逐點相乘即可，不必每點算指數
  const partials = (v.timbre === 'noise' ? [[1, 1, 1] as const] : TIMBRES[v.timbre]).map(
    ([ratio, gain, speed]) => ({ ratio, amp: gain, fall: Math.exp((-decay * speed) / n) }),
  );
  const glide = (to / from) ** (1 / n);
  let freq = from;
  let phase = 0;
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    let sample = 0;
    if (v.timbre === 'noise') {
      // 狀態變數濾波器的帶通輸出，中心頻率可以平順滑動
      const g = Math.tan((Math.PI * freq) / rate);
      const k = 1 / (v.q ?? 1);
      const hp = (noise.uniform(-1, 1) - (k + g) * s1 - s2) / (1 + g * (g + k));
      const bp = g * hp + s1;
      s1 = g * hp + bp;
      s2 += 2 * g * bp;
      sample = k * bp * partials[0].amp;
      partials[0].amp *= partials[0].fall;
    } else {
      for (const p of partials) {
        // 超過可聽範圍的泛音不產生，避免混疊雜音
        if (freq * p.ratio < rate * 0.42) sample += p.amp * Math.sin(phase * p.ratio);
        p.amp *= p.fall;
      }
      phase += (TAU * freq) / rate;
    }
    freq *= glide;
    const fadeOut = Math.min(1, (n - 1 - i) / release);
    out[start + i] += sample * v.gain * Math.min(1, i / attack) * fadeOut;
  }
}

/** 直接型雙二階濾波。 */
function biquad(x: Float64Array, b: readonly number[], a: readonly number[]): Float64Array {
  const y = new Float64Array(x.length);
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  for (let i = 0; i < x.length; i++) {
    y[i] = b[0] * x[i] + b[1] * x1 + b[2] * x2 - a[0] * y1 - a[1] * y2;
    [x2, x1, y2, y1] = [x1, x[i], y1, y[i]];
  }
  return y;
}

/** 最響 0.2 秒的響度（dB）：ITU-R BS.1770 的 K 加權，視窗縮短以配合短音效。 */
export function loudness(samples: ArrayLike<number>, rate: number): number {
  const window = Math.round(rate * 0.2);
  const x = new Float64Array(samples.length + window); // 補上濾波器尾音，也讓短音效有完整視窗
  x.set(samples);
  let k = Math.tan((Math.PI * 1681.974450955533) / rate);
  let q = 0.7071752369554196;
  const vh = 10 ** (3.999843853973347 / 20);
  const vb = vh ** 0.4996667741545416;
  let a0 = 1 + k / q + k * k;
  const shelf = biquad(
    x,
    [(vh + (vb * k) / q + k * k) / a0, (2 * (k * k - vh)) / a0, (vh - (vb * k) / q + k * k) / a0],
    [(2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0],
  );
  k = Math.tan((Math.PI * 38.13547087602444) / rate);
  q = 0.5003270373238773;
  a0 = 1 + k / q + k * k;
  const y = biquad(shelf, [1, -2, 1], [(2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0]);
  let sum = 0;
  let best = 0;
  for (let i = 0; i < y.length; i++) {
    sum += y[i] ** 2 - (i >= window ? y[i - window] ** 2 : 0);
    best = Math.max(best, sum);
  }
  return 10 * Math.log10(best / window) - 0.691;
}

/** 早期反射的 [延遲秒數, 音量]。 */
const REFLECTIONS = [
  [0.019, 0.5],
  [0.037, 0.34],
  [0.061, 0.22],
  [0.089, 0.13],
] as const;

/** 算出一個音效的單聲道取樣；同樣的參數永遠得到同樣的結果。 */
export function render(name: SoundName, rate: number): Float32Array<ArrayBuffer> {
  const { voices, level = 0, room = 0 }: Patch = PATCHES[name];
  const dry = Math.max(...voices.map((v) => (v.at ?? 0) + v.sec));
  const length = Math.ceil((dry + (room ? 0.1 : 0.005)) * rate);
  const mix = new Float64Array(length);
  const noise = Rng.seeded(42);
  for (const v of voices) addVoice(mix, v, rate, noise);

  const wet = Float64Array.from(mix);
  for (const [sec, gain] of room ? REFLECTIONS : []) {
    const delay = Math.round(sec * rate);
    for (let i = delay; i < length; i++) wet[i] += mix[i - delay] * gain * room;
  }
  // 高通去除直流成分
  const a = Math.exp((-TAU * 30) / rate);
  let prevIn = 0;
  let prevOut = 0;
  const fade = 0.004 * rate;
  for (let i = 0; i < length; i++) {
    const x = wet[i];
    prevOut = a * (prevOut + x - prevIn);
    prevIn = x;
    wet[i] = prevOut * Math.min(1, (length - 1 - i) / fade);
  }
  // 紙牌聲的瞬間峰值很高：柔性壓住峰值並補回響度，反覆幾次就會收斂
  const limited = (gain: number) => Float32Array.from(wet, (x) => softClip((x * gain) / CEILING) * CEILING);
  let gain = 1;
  let out = limited(gain);
  for (let pass = 0; pass < 6; pass++) {
    const error = TARGET_DB + level - loudness(out, rate);
    if (Math.abs(error) < 0.1) break;
    gain *= 10 ** (error / 20);
    out = limited(gain);
  }
  return out;
}

/** 大調五聲音階：連出第 2、3、4… 張時逐次升高的播放速率。 */
const PENTATONIC = [0, 2, 4, 7, 9, 12, 14, 16];
export const comboRate = (count: number): number =>
  2 ** (PENTATONIC[Math.min(Math.max(0, count - 2), PENTATONIC.length - 1)] / 12);

/** 依座位決定左右聲道（-1 左 ~ 1 右）：玩家在中間，對手照畫面由左到右排。 */
export function seatPan(index: number | null, players: number): number {
  const others = players - 1;
  if (!index || others < 2) return 0;
  return ((index - 1) / (others - 1)) * 1.4 - 0.7;
}

/** 多個音效重疊時的柔性限幅：0.75 以下原樣通過，再大也不會超過 1。 */
export function softClip(x: number): number {
  const knee = 0.75;
  const size = Math.abs(x);
  if (size <= knee) return x;
  return Math.sign(x) * (knee + (1 - knee) * Math.tanh((size - knee) / (1 - knee)));
}
