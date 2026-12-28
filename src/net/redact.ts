/** 把引擎的盤面和事件，改成某位玩家可以看的版本。只列出能送的內容，新增欄位時才不會不小心外洩。 */
import { ME, spectatorView, viewFor } from '../app/view';
import type { Mode } from '../game/config';
import type { EventKind, GameEngine, GameEvent, Player } from '../game/engine';
import type { WireView } from './protocol';

/** 這些事件附帶的牌已經攤在桌上，大家都看得到。 */
const PUBLIC_CARD: ReadonlySet<EventKind> = new Set(['round_start', 'play', 'jump_in']);

/** 引擎座位換成 me 眼中的編號：自己是 0；出局的人自己是 0、場上的人從 1 開始。 */
export function seatSeenBy(e: GameEngine, me: Player): (index: number) => number {
  const seat = e.players.indexOf(me);
  const n = e.players.length;
  return seat < 0 ? (i) => i + 1 : (i) => (i - seat + n) % n;
}

export function eventsFor(e: GameEngine, me: Player, events: readonly GameEvent[]): GameEvent[] {
  const seen = seatSeenBy(e, me);
  const seat = (i: number | null) => (i === null ? null : seen(i));
  return events.map((ev) => {
    const visible = PUBLIC_CARD.has(ev.kind) || (ev.kind === 'draw' && seat(ev.player) === ME);
    return {
      kind: ev.kind,
      text: ev.text,
      player: seat(ev.player),
      toast: ev.toast,
      card: visible ? ev.card : null,
      target: seat(ev.target),
      count: ev.count,
      actor: seat(ev.actor),
      success: ev.success,
    };
  });
}

export function wireView(e: GameEngine, me: Player, mode: Mode): WireView {
  const seat = e.players.indexOf(me);
  const view = seat < 0 ? spectatorView(e, me, mode) : viewFor(e, seat, { mode });
  return { ...view, usable: [...view.usable] };
}
