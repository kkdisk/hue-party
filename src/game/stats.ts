/** 生涯戰績與成就判定（純資料，儲存由 app/storage 負責）。 */
import type { GameEngine, GameEvent } from './engine';
import { XP_ACHIEVEMENT, xpForEvent } from './progression';

export interface Achievement {
  id: string;
  icon: string;
  title: string;
  desc: string;
}

export const ACHIEVEMENTS: readonly Achievement[] = [
  { id: 'first_win', icon: '🏆', title: '首勝入袋', desc: '贏得第一場完整比賽' },
  { id: 'last_hunter', icon: '🕵️', title: '糾察隊長', desc: '累計抓到對手忘記喊「最後一張」達 3 次' },
  { id: 'bluff_buster', icon: '🔍', title: '讀心神探', desc: '成功質疑對手偷出 +4' },
  { id: 'stack_master', icon: '💣', title: '炸彈傳遞者', desc: '見證場上累積抽牌懲罰達到 +8 以上' },
  { id: 'comeback_king', icon: '⚡', title: '極限逆轉', desc: '單局曾持有 12 張以上手牌仍逆轉贏得該局' },
  { id: 'jump_master', icon: '🚀', title: '插隊高手', desc: '累計成功插隊 3 次' },
  { id: 'high_roller', icon: '💯', title: '大贏家', desc: '單局結算一次獲得 150 分以上' },
];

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
  xp: 0,
  unlocked: [],
});

/** 依引擎事件更新統計（直接修改 s），回傳本次新解鎖的成就。 */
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
