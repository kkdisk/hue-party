/** 中繼站和網頁共用的通訊格式。中繼站只看得到收件人和加密後的內容，看不到牌局。 */

export const PROTOCOL = 'hue1';
export const HOST = 'host';
/** 房間代碼、金鑰和身分都是 22 個字元（128 位元，base64url）。 */
export const TOKEN = /^[\w-]{22}$/;
export const PING = 'ping';
export const PONG = 'pong';
export const MAX_GUESTS = 11;
/** 一則訊息的上限。6 人局一次盤面更新約 2 KB，加密後約 3 KB。 */
export const MAX_MESSAGE = 16_384;

export type Role = 'host' | 'guest';

/** 中繼站主動關閉連線的原因。 */
export const CLOSE = {
  badRequest: 4000,
  /** 同一個身分從別處連進來，例如重新整理或開了第二個分頁。 */
  replaced: 4001,
  full: 4002,
  kicked: 4003,
  idle: 4004,
  tooFast: 4005,
  /** 中繼站暫時無法服務，可以稍後再試。 */
  busy: 4006,
  /** 太久沒有回應，可以重連。 */
  stale: 4007,
  /** 房間不存在，或已經結束。 */
  gone: 4008,
  /** 網頁版本太舊。 */
  outdated: 4009,
} as const;

/** 網頁 → 中繼站。玩家的訊息一律送給房主；房主必須指定收件人。 */
export type ClientFrame = { to?: string; d: string } | { kick: string };

/** 中繼站 → 網頁。 */
export type RelayFrame =
  | { t: 'welcome'; id: string; peers: string[] }
  | { t: 'peer'; id: string; on: boolean }
  | { t: 'msg'; from: string; d: string }
  /** 關閉前先說明原因：底層連線可能要再等幾秒才會真的斷開。 */
  | { t: 'bye'; code: number };

const encoder = new TextEncoder();

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

async function digest(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return toBase64Url(new Uint8Array(hash).subarray(0, 16));
}

/** 房間代碼由房主金鑰算出來，所以中繼站不必存任何資料，就能確認誰是房主。 */
export const roomIdOf = (hostKey: string): Promise<string> => digest(`room:${hostKey}`);

/** 玩家身分由自己的金鑰算出來，別人知道身分也無法冒充。 */
export const peerIdOf = (room: string, key: string): Promise<string> => digest(`peer:${room}:${key}`);

/** 身分放在 WebSocket 的子協定，不放網址，避免留在伺服器紀錄。 */
export const handshake = (role: Role, key: string): string[] => [PROTOCOL, `${role}.${key}`];

export function parseHandshake(header: string | null): { role: Role; key: string } | null {
  const [protocol, credential = '', ...rest] = (header ?? '').split(',').map((s) => s.trim());
  const [role, key = '', ...extra] = credential.split('.');
  if (protocol !== PROTOCOL || rest.length > 0 || extra.length > 0 || !TOKEN.test(key)) return null;
  return role === 'host' || role === 'guest' ? { role, key } : null;
}
