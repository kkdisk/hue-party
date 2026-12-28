/** 生涯戰績與成就判定（純資料，儲存由 app/storage 負責）。 */
import type { GameEngine, GameEvent } from './engine';
import { XP_ACHIEVEMENT, xpForEvent } from './progression';

export interface Achievement {
  id: string;
  icon: string;
  title: string;
  desc: string;
  /** 累計型成就：哪一項統計要達到多少。 */
  goal?: readonly [key: Exclude<keyof CareerStats, 'unlocked'>, count: number];
}

/** 桌面版原有的成就，由 recordEvent 判定。 */
const CORE: readonly Achievement[] = [
  { id: 'first_win', icon: '🏆', title: '首勝入袋', desc: '贏得第一場完整比賽' },
  {
    id: 'last_hunter',
    icon: '🕵️',
    title: '糾察隊長',
    desc: '累計抓到對手忘記喊「最後一張」達 3 次',
    goal: ['caughtCount', 3],
  },
  { id: 'bluff_buster', icon: '🔍', title: '讀心神探', desc: '成功質疑對手偷出 +4' },
  { id: 'stack_master', icon: '🌋', title: '加牌接力王', desc: '見證場上累積抽牌懲罰達到 +8 以上' },
  { id: 'comeback_king', icon: '⚡', title: '極限逆轉', desc: '單局曾持有 12 張以上手牌仍逆轉贏得該局' },
  { id: 'jump_master', icon: '🚀', title: '插隊高手', desc: '累計成功插隊 3 次', goal: ['jumpIns', 3] },
  { id: 'high_roller', icon: '💯', title: '高分達人', desc: '單局結算一次獲得 150 分以上' },
];

/** 網頁版新增的成就：全部是累計型，由 recordCareer 判定。 */
const EXTRA = [
  { id: 'warm_up', icon: '👟', title: '暖身完成', desc: '打完 5 局，輸贏都算', goal: ['roundsPlayed', 5] },
  { id: 'regular', icon: '🎒', title: '派對常客', desc: '打完 30 局，輸贏都算', goal: ['roundsPlayed', 30] },
  { id: 'first_combo', icon: '🔥', title: '連出初體驗', desc: '同一回合連出 2 張牌', goal: ['bestCombo', 2] },
  { id: 'combo_four', icon: '🎆', title: '四連發', desc: '同一回合連出 4 張牌', goal: ['bestCombo', 4] },
  {
    id: 'giant_slayer',
    icon: '🧠',
    title: '高手剋星',
    desc: '贏得比賽，累計擊敗 3 個「困難」電腦',
    goal: ['hardBeaten', 3],
  },
] as const satisfies readonly Achievement[];

export const ACHIEVEMENTS: readonly Achievement[] = [...CORE, ...EXTRA];

export interface CareerStats {
  gamesPlayed: number;
  gamesWon: number;
  roundsPlayed: number;
  roundsWon: number;
  highestRoundScore: number;
  maxStackSeen: number;
  caughtCount: number;
  successfulChallenges: number;
  jumpIns: number;
  /** 同一回合連出的最多張數。 */
  bestCombo: number;
  /** 贏得比賽時，場上「困難」電腦的累計人數。 */
  hardBeaten: number;
  /** 目前連續贏了幾場；輸一場歸零，沒打完的不算。 */
  winStreak: number;
  bestStreak: number;
  xp: number;
  unlocked: string[];
}

export const emptyStats = (): CareerStats => ({
  gamesPlayed: 0,
  gamesWon: 0,
  roundsPlayed: 0,
  roundsWon: 0,
  highestRoundScore: 0,
  maxStackSeen: 0,
  caughtCount: 0,
  successfulChallenges: 0,
  jumpIns: 0,
  bestCombo: 0,
  hardBeaten: 0,
  winStreak: 0,
  bestStreak: 0,
  xp: 0,
  unlocked: [],
});

/** 桌面版的統計規則，與 replays.json 逐步比對；依引擎事件更新（直接修改 s），回傳本次新解鎖的成就。 */
export function recordEvent(s: CareerStats, ev: GameEvent, e: GameEngine, human = 0): Achievement[] {
  const fresh: Achievement[] = [];
  const unlock = (id: string) => {
    const ach = ACHIEVEMENTS.find((a) => a.id === id);
    if (ach && !s.unlocked.includes(id)) {
      s.unlocked.push(id);
      fresh.push(ach);
    }
  };

  s.xp += xpForEvent(ev, human);
  s.maxStackSeen = Math.max(s.maxStackSeen, e.maxPendingSeen);
  if (s.maxStackSeen >= 8) unlock('stack_master');

  if (ev.kind === 'jump_in' && ev.player === human) {
    s.jumpIns += 1;
    if (s.jumpIns >= 3) unlock('jump_master');
  } else if (ev.kind === 'caught' && ev.actor === human) {
    s.caughtCount += 1;
    if (s.caughtCount >= 3) unlock('last_hunter');
  } else if (ev.kind === 'challenge' && ev.actor === human && ev.success) {
    s.successfulChallenges += 1;
    unlock('bluff_buster');
  } else if (ev.kind === 'round_end') {
    s.roundsPlayed += 1;
    if (ev.player === human) {
      s.roundsWon += 1;
      s.highestRoundScore = Math.max(s.highestRoundScore, e.lastRoundPoints);
      if (e.lastRoundPoints >= 150) unlock('high_roller');
      if (e.players[human].maxHandInRound >= 12) unlock('comeback_king');
    }
  } else if (ev.kind === 'game_end') {
    s.gamesPlayed += 1;
    if (ev.player === human) {
      s.gamesWon += 1;
      unlock('first_win');
    }
  }
  s.xp += XP_ACHIEVEMENT * fresh.length;
  return fresh;
}

/** 完整的戰績記錄：桌面版規則加上網頁版新增的成就。回傳本次新解鎖的成就。 */
export function recordCareer(s: CareerStats, ev: GameEvent, e: GameEngine, human = 0): Achievement[] {
  const fresh = recordEvent(s, ev, e, human);
  if (ev.kind === 'game_end') {
    s.winStreak = ev.player === human ? s.winStreak + 1 : 0;
    s.bestStreak = Math.max(s.bestStreak, s.winStreak);
  }
  if (ev.player === human) {
    if (ev.kind === 'play' || ev.kind === 'jump_in') s.bestCombo = Math.max(s.bestCombo, e.comboCount);
    if (ev.kind === 'game_end')
      s.hardBeaten += e.roster.filter((p) => !p.isHuman && p.difficulty === 'hard').length;
  }
  for (const a of EXTRA) {
    if (s[a.goal[0]] < a.goal[1] || s.unlocked.includes(a.id)) continue;
    s.unlocked.push(a.id);
    s.xp += XP_ACHIEVEMENT;
    fresh.push(a);
  }
  return fresh;
}
