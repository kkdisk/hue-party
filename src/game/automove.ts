/** 替一個座位行動一步：單人的電腦對手、多人連線的電腦和代打都用這一份。 */
import * as ai from './ai';
import { type GameEngine, IllegalMove } from './engine';
import type { Rng } from './rng';

/** 一定合法的動作：能結束回合就結束，否則抽牌。 */
export function safeMove(e: GameEngine): void {
  if (e.drawnCard || e.comboRank !== null) e.passTurn(e.current);
  else e.draw(e.current);
}

/** 目前輪到的座位行動一步；isAuto 的其他座位也可能趁機插隊。 */
export function autoMove(e: GameEngine, isAuto: (index: number) => boolean, rng: Rng): void {
  const idx = e.current;
  if (ai.wantsToCatch(e, idx, rng)) e.catchLast(idx);

  if (e.comboRank === null) {
    for (let other = 0; other < e.players.length; other++) {
      const card = other === idx || !isAuto(other) ? null : ai.wantsToJumpIn(e, other, rng);
      if (card) {
        e.play(other, card, null, ai.swapTargetFor(e, other, card, rng));
        return;
      }
    }
  }

  const d = ai.decide(e, idx, rng);
  try {
    if (d.action === 'challenge') e.challenge(idx);
    else if (d.action === 'draw') e.draw(idx);
    else if (d.action === 'pass') e.passTurn(idx);
    else {
      if (d.callLast) e.callLast(idx);
      e.play(idx, d.card!, d.color, d.target);
    }
  } catch (err) {
    if (!(err instanceof IllegalMove)) throw err;
    // 備援：補一個保證合法的動作，避免整局卡住
    console.error('AI 出錯', err);
    safeMove(e);
  }
}
