/** 每種事件的演出時間。畫面照它播放，雲端裁判也靠它判斷大家什麼時候看完。 */
import type { EventKind, GameEvent } from '../game/engine';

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

/** 一般速度下的毫秒數。 */
export function eventMs(ev: GameEvent): number {
  const drawing = ev.kind === 'draw' || ev.kind === 'penalty' || ev.kind === 'caught';
  return BEAT_MS[ev.kind] + (drawing ? 80 * (Math.min(Math.max(1, ev.count), MAX_BURST) - 1) : 0);
}
