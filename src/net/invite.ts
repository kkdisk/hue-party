/** 房間的金鑰、加入網址，以及訊息加密。 */
import { roomIdOf, TOKEN, toBase64Url } from './wire';

export interface Invite {
  room: string;
  /** 解密用的密碼，只在加入網址裡，中繼站拿不到。 */
  secret: string;
}

export const newToken = (): string => toBase64Url(crypto.getRandomValues(new Uint8Array(16)));

export async function newRoom(): Promise<Invite & { key: string }> {
  const key = newToken();
  return { key, room: await roomIdOf(key), secret: newToken() };
}

/** 放在 # 後面，瀏覽器不會把它傳給網站伺服器。 */
export const inviteLink = (page: string, { room, secret }: Invite): string =>
  `${page}#join=${room}.${secret}`;

export function readInvite(hash: string): Invite | null {
  const [room = '', secret = '', ...rest] = hash.replace(/^#join=/, '').split('.');
  const valid = hash.startsWith('#join=') && rest.length === 0 && TOKEN.test(room) && TOKEN.test(secret);
  return valid ? { room, secret } : null;
}

/** 牌桌的加入網址。裁判在雲端，內容不另外加密，所以不需要密碼。 */
export const tableLink = (page: string, room: string): string => `${page}?party#join=${room}`;

export function readTable(hash: string): string | null {
  const room = hash.replace(/^#join=/, '');
  return hash.startsWith('#join=') && TOKEN.test(room) ? room : null;
}

/** 牌桌只靠 TLS 保護：雲端裁判必須看得懂內容。 */
export const plainSealer: Sealer = {
  seal: async (message) => JSON.stringify(message),
  open: async (data) => JSON.parse(data),
};

export interface Sealer {
  seal(message: unknown): Promise<string>;
  /** 密碼不對或內容被改過就會丟出例外。 */
  open(data: string): Promise<unknown>;
}

const IV_BYTES = 12;

export async function createSealer({ room, secret }: Invite): Promise<Sealer> {
  const encoder = new TextEncoder();
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(`seal:${room}:${secret}`));
  const key = await crypto.subtle.importKey('raw', hash, 'AES-GCM', false, ['encrypt', 'decrypt']);
  return {
    async seal(message) {
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const text = encoder.encode(JSON.stringify(message));
      const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, text));
      const out = new Uint8Array(IV_BYTES + sealed.length);
      out.set(iv);
      out.set(sealed, IV_BYTES);
      return toBase64Url(out);
    },
    async open(data) {
      const binary = atob(data.replaceAll('-', '+').replaceAll('_', '/'));
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      const iv = bytes.subarray(0, IV_BYTES);
      const text = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, bytes.subarray(IV_BYTES));
      return JSON.parse(new TextDecoder().decode(text));
    },
  };
}
