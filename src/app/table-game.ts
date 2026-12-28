/** 牌桌畫面需要的操作。單人由 GameController 提供；多人連線時由另一個類別提供，畫面不必知道差別。 */
import type { Card, PlayableColor } from '../game/cards';
import type { Director } from './director';
import type { TableView } from './view';

export interface PlayRequest {
  card: Card;
  needsColor: boolean;
  needsTarget: boolean;
}

export interface TurnClock {
  leftMs: number;
  totalMs: number;
  running: boolean;
}

export interface TableGame {
  readonly director: Director;
  onHint: (text: string) => void;
  onClock: (clock: TurnClock | null) => void;
  /** 倒數歸零，即將替玩家行動（畫面應先關掉選色等詢問）。 */
  onTimeout: () => void;
  /** 目前最新的盤面，可能比畫面上的新。 */
  view(): TableView | null;
  /** 玩家點牌：回傳出牌前還要詢問的事項；不能出則提示並回傳 null。 */
  preparePlay(uid: number): PlayRequest | null;
  play(card: Card, color?: PlayableColor | null, target?: number | null): void;
  /** 取消 preparePlay 之後的詢問。 */
  cancelPlay(): void;
  draw(): void;
  pass(): void;
  challenge(): void;
  /** 有對手可以抓就抓，否則喊「最後一張」。 */
  lastCard(): void;
}
