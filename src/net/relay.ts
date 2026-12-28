/** 經由 Cloudflare Worker 轉送的連線：加密、心跳和自動重連。程式在 worker/。 */
import type { Sealer } from './invite';
import type { Transport, TransportEvents } from './transport';
import { CLOSE, type ClientFrame, handshake, PING, PONG, type RelayFrame, type Role, TOKEN } from './wire';

/** 在自己的電腦開發時，改連 worker/ 的本機測試版。 */
export const relayUrl = (hostname = location.hostname): string =>
  hostname === '127.0.0.1' || hostname === 'localhost'
    ? 'ws://127.0.0.1:8787'
    : 'wss://relay.hue-party-room.workers.dev';

const BEAT_MS = 10_000;
/** 心跳送出後這麼久沒有任何回應，就當作斷線。 */
const SILENCE_MS = 5000;
/** 連線一直沒有結果，就放棄這次、重新再試。 */
const OPEN_MS = 10_000;
const RETRY_MS = [300, 1000, 2000, 4000, 8000];
/** 這些原因可以重連；其他由中繼站關閉的都不再重試，例如被移出或在別的分頁開啟。 */
const RETRYABLE: readonly number[] = [CLOSE.busy, CLOSE.stale];

export interface RelayOptions extends TransportEvents {
  url: string;
  /** room 是連線測試用的轉送房間；table 是由雲端裁判主持的牌桌。 */
  path: 'room' | 'table';
  room: string;
  role: Role;
  key: string;
  sealer: Sealer;
}

export class RelayTransport implements Transport {
  private ws: WebSocket | null = null;
  private online = false;
  private closed = false;
  private attempts = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private openTimer?: ReturnType<typeof setTimeout>;
  private beatTimer?: ReturnType<typeof setInterval>;
  private silenceTimer?: ReturnType<typeof setTimeout>;
  /** 加密和解密是非同步的，排隊處理才能維持順序。 */
  private outbox: Promise<void> = Promise.resolve();
  private inbox: Promise<void> = Promise.resolve();

  constructor(private readonly opts: RelayOptions) {
    this.connect();
  }

  send(to: string, message: unknown): void {
    const { ws } = this;
    if (!ws || !this.online) return;
    this.outbox = this.outbox.then(async () => {
      const d = await this.opts.sealer.seal(message);
      this.transmit(ws, this.opts.role === 'host' ? { to, d } : { d });
    });
  }

  kick(id: string): void {
    if (this.ws && this.online) this.transmit(this.ws, { kick: id });
  }

  close(): void {
    this.finish();
  }

  /** 網頁回到前景或恢復網路時呼叫：手機鎖屏後連線常常已經斷了，卻收不到通知。 */
  wake(): void {
    if (this.closed) return;
    if (this.online) this.beat();
    else {
      this.attempts = 0;
      this.connect();
    }
  }

  private connect(): void {
    this.discard();
    this.opts.onState?.('connecting');
    const { url, path, room, role, key } = this.opts;
    const ws = new WebSocket(`${url}/${path}/${room}`, handshake(role, key));
    this.ws = ws;
    this.openTimer = setTimeout(() => this.lost(), OPEN_MS);
    ws.onmessage = (ev) => {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = undefined;
      const frame = ev.data === PONG ? null : parseFrame(ev.data);
      if (frame) this.receive(ws, frame);
    };
    ws.onclose = (ev) => this.lost(ev.code);
  }

  private receive(ws: WebSocket, frame: RelayFrame): void {
    if (frame.t === 'bye') {
      this.lost(frame.code);
      return;
    }
    if (frame.t === 'welcome') {
      clearTimeout(this.openTimer);
      this.online = true;
      this.attempts = 0;
      this.beatTimer = setInterval(() => this.beat(), BEAT_MS);
      this.opts.onState?.('online');
      for (const id of frame.peers) this.opts.onPeer?.(id, true);
      return;
    }
    // 進出通知也要排隊，否則會搶在還沒解密完的訊息前面
    this.inbox = this.inbox.then(async () => {
      if (frame.t === 'peer') {
        if (this.ws === ws) this.opts.onPeer?.(frame.id, frame.on);
        return;
      }
      let message: unknown;
      try {
        message = await this.opts.sealer.open(frame.d);
      } catch {
        if (this.ws === ws) this.opts.onUnreadable?.(frame.from);
        return;
      }
      if (this.ws === ws) this.opts.onMessage?.(frame.from, message);
    });
  }

  private transmit(ws: WebSocket, frame: ClientFrame): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
  }

  private beat(): void {
    if (this.ws?.readyState !== WebSocket.OPEN) {
      this.lost();
      return;
    }
    this.ws.send(PING);
    this.silenceTimer ??= setTimeout(() => this.lost(), SILENCE_MS);
  }

  private lost(code?: number): void {
    // 4000 以上是中繼站說的原因，其他都是一般斷線
    const reason = code !== undefined && code >= 4000 ? code : undefined;
    if (reason !== undefined && !RETRYABLE.includes(reason)) {
      this.finish(reason);
      return;
    }
    this.discard();
    const wait = RETRY_MS[Math.min(this.attempts++, RETRY_MS.length - 1)];
    // 加上隨機時間，避免全班在同一刻一起重連
    this.retryTimer = setTimeout(() => this.connect(), wait * (0.7 + Math.random() * 0.6));
    this.opts.onState?.('offline', reason);
  }

  private finish(code?: number): void {
    if (this.closed) return;
    this.closed = true;
    this.discard();
    this.opts.onState?.('closed', code);
  }

  /** 丟掉目前的連線和所有計時器。 */
  private discard(): void {
    clearTimeout(this.retryTimer);
    clearTimeout(this.openTimer);
    clearTimeout(this.silenceTimer);
    clearInterval(this.beatTimer);
    this.silenceTimer = undefined;
    this.online = false;
    const { ws } = this;
    this.ws = null;
    if (!ws) return;
    ws.onmessage = null;
    ws.onclose = null;
    ws.close();
  }
}

/** 中途的代理伺服器可能塞進別的內容，看不懂就略過。 */
function parseFrame(data: unknown): RelayFrame | null {
  try {
    const frame = JSON.parse(String(data));
    return typeof frame?.t === 'string' ? frame : null;
  } catch {
    return null;
  }
}

/** 用 6 位數房號查房間代碼。 */
export async function findRoom(url: string, code: string): Promise<string | 'unknown' | 'busy' | 'offline'> {
  try {
    const signal = AbortSignal.timeout(8000);
    const res = await fetch(`${url.replace(/^ws/, 'http')}/code/${code}`, { signal, cache: 'no-store' });
    if (res.status === 404) return 'unknown';
    const room = res.ok ? await res.text() : '';
    return TOKEN.test(room) ? room : 'busy';
  } catch {
    return 'offline';
  }
}

/** 分不清是哪一段連不上時用來判斷：一般網頁連線通不通。 */
export async function relayReachable(url: string): Promise<boolean> {
  try {
    const signal = AbortSignal.timeout(6000);
    return (await fetch(`${url.replace(/^ws/, 'http')}/health`, { signal, cache: 'no-store' })).ok;
  } catch {
    return false;
  }
}
