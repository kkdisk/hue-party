/** 牌桌的訊息格式：玩家只送出想做的動作，雲端裁判送回每個人自己的盤面。 */
import type { RoundResult } from '../app/result';
import type { TableView, TurnClock } from '../app/view';
import { PLAYABLE_COLORS, type PlayableColor } from '../game/cards';
import { type GameConfig, sanitizeConfig } from '../game/config';
import type { GameEvent } from '../game/engine';

/** 格式不相容時加 1；舊網頁會被請求重新整理。 */
export const PROTO = 1;
export const MAX_SEATS = 6;

export type Action =
  | { k: 'play'; uid: number; color: PlayableColor | null; target: number | null }
  /** 點了不能出的牌：只問原因，不會出牌。 */
  | { k: 'why'; uid: number }
  | { k: 'draw' }
  | { k: 'pass' }
  | { k: 'challenge' }
  | { k: 'call' }
  | { k: 'catch' };

/** 只有房主能用。 */
export type Manage =
  | { op: 'approve' | 'remove'; id: string }
  | { op: 'start'; config: GameConfig; bots: number }
  | { op: 'next' };

export type ClientMessage =
  | { t: 'hello'; proto: number; name: string }
  /** rev 是玩家看到的盤面版本。 */
  | { t: 'act'; rev: number; action: Action }
  | { t: 'sync' }
  /** 自己按了離開：不會再回來，座位馬上交給電腦。 */
  | { t: 'leave' }
  | { t: 'manage'; manage: Manage };

export interface LobbyMember {
  name: string;
  isMe: boolean;
  isHost: boolean;
  approved: boolean;
  online: boolean;
  /** 只有房主收得到，用來核准或移出。 */
  id: string | null;
}

/** 牌局中不在的真人。offline 是剛斷線；auto 是已經由電腦代打。 */
export interface Absence {
  name: string;
  state: 'offline' | 'auto';
}

/** 可以直接轉成 JSON 的盤面。 */
export type WireView = Omit<TableView, 'usable'> & { usable: number[] };

export type ServerMessage =
  | {
      t: 'lobby';
      approved: boolean;
      isHost: boolean;
      playing: boolean;
      /** 自己在目前（或剛結束）的牌局裡有座位。 */
      seated: boolean;
      /** 裁判以為自己不在，正在代打；人在的話就送 sync。 */
      away: boolean;
      /** 6 位數房號；開局後失效，所以是 null。 */
      code: string | null;
      absent: Absence[];
      members: LobbyMember[];
    }
  | {
      t: 'update';
      rev: number;
      /** 完整盤面：不接續先前的演出。 */
      full: boolean;
      events: GameEvent[];
      view: WireView;
      /** 輪到真人時的倒數，全桌都看得到。 */
      clock: Pick<TurnClock, 'leftMs' | 'totalMs'> | null;
      /** 一局結束時的結算。 */
      result: RoundResult | null;
    }
  /** timeout：時間到，裁判已經替你行動。 */
  | { t: 'hint'; text: string; timeout: boolean };

const isIndex = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

function parseAction(v: unknown): Action | null {
  if (!isRecord(v)) return null;
  const { k, uid, color, target } = v;
  if (k === 'draw' || k === 'pass' || k === 'challenge' || k === 'call' || k === 'catch') return { k };
  if (!isIndex(uid)) return null;
  if (k === 'why') return { k, uid };
  if (k !== 'play' || !(target === null || isIndex(target))) return null;
  const picked = PLAYABLE_COLORS.find((c) => c === color) ?? null;
  return picked === color ? { k, uid, color: picked, target } : null;
}

function parseManage(v: unknown): Manage | null {
  if (!isRecord(v)) return null;
  if (v.op === 'next') return { op: 'next' };
  if (v.op === 'approve' || v.op === 'remove')
    return typeof v.id === 'string' ? { op: v.op, id: v.id } : null;
  if (v.op !== 'start' || !isIndex(v.bots) || v.bots >= MAX_SEATS) return null;
  return { op: 'start', bots: v.bots, config: sanitizeConfig(v.config) };
}

/** 檢查玩家送來的內容，格式不對就回傳 null。 */
export function parseClientMessage(v: unknown): ClientMessage | null {
  if (!isRecord(v)) return null;
  if (v.t === 'sync' || v.t === 'leave') return { t: v.t };
  if (v.t === 'hello')
    return isIndex(v.proto) && typeof v.name === 'string' && v.name.length <= 100
      ? { t: 'hello', proto: v.proto, name: v.name }
      : null;
  if (v.t === 'act') {
    const action = parseAction(v.action);
    return action && isIndex(v.rev) ? { t: 'act', rev: v.rev, action } : null;
  }
  const manage = v.t === 'manage' ? parseManage(v.manage) : null;
  return manage && { t: 'manage', manage };
}
