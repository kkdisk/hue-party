/** 開局設定與由設定建立玩家／規則。 */
import { OPPONENTS } from './characters';
import { type Difficulty, Player, type Rules } from './engine';

export const TARGETS = [200, 350, 500, 750] as const;
export const MODES = ['single', 'classic', 'quick', 'elimination'] as const;
export const DIFFICULTIES = ['mixed', 'easy', 'normal', 'hard'] as const;
export const RULE_KEYS = [
  'comboPlay',
  'stacking',
  'challengeDrawFour',
  'sevenZero',
  'jumpIn',
  'drawToMatch',
] as const;
export type RuleKey = (typeof RULE_KEYS)[number];
export type RuleFlags = Record<RuleKey, boolean>;
export type Mode = (typeof MODES)[number];
export const QUICK_TURN_MS = 12_000;
const CYCLE: Difficulty[] = ['easy', 'normal', 'hard'];

export interface GameConfig {
  name: string;
  aiCount: number;
  difficulty: (typeof DIFFICULTIES)[number];
  comboPlay: boolean;
  stacking: boolean;
  challengeDrawFour: boolean;
  sevenZero: boolean;
  jumpIn: boolean;
  drawToMatch: boolean;
  target: number;
  mode: Mode;
}

export const DEFAULT_CONFIG: Readonly<GameConfig> = {
  name: '你',
  aiCount: 3,
  difficulty: 'mixed',
  comboPlay: true,
  stacking: true,
  challengeDrawFour: true,
  sevenZero: false,
  jumpIn: false,
  drawToMatch: false,
  target: 500,
  mode: 'single',
};

/** 第一場：對手少又簡單，只用教學教過的基本規則。 */
export const STARTER_CONFIG: Readonly<GameConfig> = {
  ...DEFAULT_CONFIG,
  aiCount: 2,
  difficulty: 'easy',
  comboPlay: false,
  stacking: false,
  challengeDrawFour: false,
};

/** 除了暱稱以外都沒改過的第一場設定。 */
export const isStarter = (cfg: GameConfig): boolean =>
  (Object.keys(STARTER_CONFIG) as (keyof GameConfig)[]).every(
    (key) => key === 'name' || cfg[key] === STARTER_CONFIG[key],
  );

export interface RulePreset {
  readonly id: 'basic' | 'party' | 'chaos';
  readonly label: string;
  readonly rules: Readonly<RuleFlags>;
}

export const RULE_PRESETS: readonly RulePreset[] = [
  {
    id: 'basic',
    label: '🌱 基本',
    rules: {
      comboPlay: false,
      stacking: false,
      challengeDrawFour: false,
      sevenZero: false,
      jumpIn: false,
      drawToMatch: false,
    },
  },
  {
    id: 'party',
    label: '🔥 派對',
    rules: {
      comboPlay: true,
      stacking: true,
      challengeDrawFour: true,
      sevenZero: false,
      jumpIn: false,
      drawToMatch: false,
    },
  },
  {
    id: 'chaos',
    label: '🤯 混亂全開',
    rules: {
      comboPlay: true,
      stacking: true,
      challengeDrawFour: true,
      sevenZero: true,
      jumpIn: true,
      drawToMatch: true,
    },
  },
];

export type RulePresetId = (typeof RULE_PRESETS)[number]['id'];

/** 判斷目前規則是否完全符合某組預設包；不符合回傳 null（自選）。 */
export function matchingPreset(cfg: Pick<GameConfig, RuleKey>): RulePresetId | null {
  const hit = RULE_PRESETS.find((p) => RULE_KEYS.every((k) => cfg[k] === p.rules[k]));
  return hit?.id ?? null;
}

export interface Seat {
  name: string;
  /** 電腦的難度；null 是真人。 */
  ai: Difficulty | null;
}

/** 依座位表建立玩家，可以有多位真人。 */
export const seatPlayers = (seats: readonly Seat[]): Player[] =>
  seats.map(({ name, ai }) => new Player(name, ai === null, ai ?? undefined));

export const rivals = (count: number, difficulty: GameConfig['difficulty']): Seat[] =>
  OPPONENTS.slice(0, count).map(({ name }, i) => ({
    name,
    ai: difficulty === 'mixed' ? CYCLE[i % 3] : difficulty,
  }));

export const buildPlayers = (cfg: GameConfig): Player[] =>
  seatPlayers([{ name: cfg.name, ai: null }, ...rivals(cfg.aiCount, cfg.difficulty)]);

export function buildRules(cfg: GameConfig): Partial<Rules> {
  const quick = cfg.mode === 'quick';
  return {
    comboPlay: cfg.comboPlay,
    stacking: cfg.stacking,
    challengeDrawFour: cfg.challengeDrawFour,
    sevenZero: cfg.sevenZero,
    jumpIn: cfg.jumpIn,
    drawToMatch: cfg.drawToMatch,
    targetScore: { single: 0, quick: 150, classic: cfg.target, elimination: cfg.target }[cfg.mode],
    handSize: quick ? 5 : 7,
    elimination: cfg.mode === 'elimination',
  };
}

export const turnLimitMs = (cfg: GameConfig): number => (cfg.mode === 'quick' ? QUICK_TURN_MS : 0);

const oneOf = <T>(value: unknown, options: readonly T[], fallback: T): T =>
  options.includes(value as T) ? (value as T) : fallback;

/** 還原外部資料（存檔、表單），壞掉或超出範圍的欄位用預設值。 */
export function sanitizeConfig(raw: unknown): GameConfig {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const cfg: GameConfig = { ...DEFAULT_CONFIG };
  for (const key of RULE_KEYS) {
    if (typeof src[key] === 'boolean') cfg[key] = src[key];
  }
  if (typeof src.name === 'string')
    cfg.name = [...src.name.trim()].slice(0, 12).join('') || DEFAULT_CONFIG.name;
  cfg.aiCount = oneOf(src.aiCount, [1, 2, 3, 4, 5], DEFAULT_CONFIG.aiCount);
  cfg.difficulty = oneOf(src.difficulty, DIFFICULTIES, DEFAULT_CONFIG.difficulty);
  cfg.target = oneOf<number>(src.target, TARGETS, DEFAULT_CONFIG.target);
  cfg.mode = oneOf(src.mode, MODES, DEFAULT_CONFIG.mode);
  return cfg;
}
