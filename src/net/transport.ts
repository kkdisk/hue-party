/** 遊戲只認得這個介面，不直接接觸中繼站，之後要換連線方式或用假連線測試都不必改遊戲。 */

export type LinkState = 'connecting' | 'online' | 'offline' | 'closed';

export interface TransportEvents {
  /** code 是中繼站關閉連線的原因（CLOSE）；一般斷線沒有。closed 代表不會再自動重連。 */
  onState?(state: LinkState, code?: number): void;
  /** 房主會收到每位玩家的進出；玩家只會收到房主的。 */
  onPeer?(id: string, on: boolean): void;
  /** 內容來自別的裝置，使用前要先檢查。 */
  onMessage?(from: string, message: unknown): void;
  /** 收到無法解密的訊息，通常是加入網址不完整。 */
  onUnreadable?(from: string): void;
}

export interface Transport {
  /** 玩家的 to 固定是 HOST。離線時送出的訊息會直接丟掉，由上層重新同步。 */
  send(to: string, message: unknown): void;
  /** 只有房主能用。 */
  kick(id: string): void;
  close(): void;
}
