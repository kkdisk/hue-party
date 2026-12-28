/**
 * 四色派對的中繼站：把同一個房間的訊息轉給指定的人。
 * 不懂遊戲規則、不解密、不存內容，也不寫紀錄。
 */
import { DurableObject } from 'cloudflare:workers';
import {
  CLOSE,
  type ClientFrame,
  HOST,
  MAX_GUESTS,
  MAX_MESSAGE,
  PING,
  PONG,
  PROTOCOL,
  parseHandshake,
  peerIdOf,
  type RelayFrame,
  roomIdOf,
  TOKEN,
} from '../../src/net/wire';

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  JOIN_LIMIT: RateLimit;
  /** 可以使用中繼站的網站，以空白分隔。 */
  ALLOWED_ORIGINS: string;
  STALE_SECONDS: number;
  IDLE_SECONDS: number;
}

/** 先接受再關閉，瀏覽器才讀得到原因；直接拒絕只會看到「連線失敗」。 */
function refuse(code: number): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  bye(server, code);
  return upgraded(client);
}

function bye(ws: WebSocket, code: number): void {
  try {
    // 只有中繼站主動關閉（4000 以上）才需要說明原因
    if (code >= 4000) ws.send(JSON.stringify({ t: 'bye', code } satisfies RelayFrame));
  } catch {
    // 對方已經斷線，但下面還是要完成關閉程序
  }
  try {
    ws.close(code);
  } catch {
    // 已經關閉
  }
}

const upgraded = (webSocket: WebSocket): Response =>
  new Response(null, { status: 101, webSocket, headers: { 'Sec-WebSocket-Protocol': PROTOCOL } });

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    // 只擋其他網站盜用；自己寫程式的人可以假造 Origin，所以另外有人數、流量和頻率限制
    const origin = request.headers.get('Origin') ?? '';
    if (!env.ALLOWED_ORIGINS.split(' ').includes(origin)) return new Response(null, { status: 403 });
    if (pathname === '/health')
      return new Response('ok', {
        headers: { 'Access-Control-Allow-Origin': origin, 'Cache-Control': 'no-store', Vary: 'Origin' },
      });

    const room = pathname.match(/^\/room\/([^/]+)$/)?.[1] ?? '';
    if (!TOKEN.test(room)) return new Response(null, { status: 404 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response(null, { status: 426 });
    const who = parseHandshake(request.headers.get('Sec-WebSocket-Protocol'));
    if (!who) return new Response(null, { status: 400 });

    if (who.role === 'host' && (await roomIdOf(who.key)) !== room) return refuse(CLOSE.badRequest);
    // 全校可能共用同一個對外 IP，所以上限放得比較寬
    const { success } = await env.JOIN_LIMIT.limit({ key: request.headers.get('CF-Connecting-IP') ?? '' });
    if (!success) return refuse(CLOSE.busy);

    const id = who.role === 'host' ? HOST : await peerIdOf(room, who.key);
    try {
      return await env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(`https://room/?id=${id}`, {
        headers: { Upgrade: 'websocket' },
      });
    } catch {
      return refuse(CLOSE.busy); // 例如當天的免費額度用完
    }
  },
} satisfies ExportedHandler<Env>;

/** 跟著連線保存，房間休眠後醒來仍讀得到。 */
interface Member {
  id: string;
  joined: number;
  lastData: number;
}

const BURST = 60;
const PER_SECOND = 20;

/** 一個房間。沒有訊息時會休眠，不計算執行時間。 */
export class Room extends DurableObject<Env> {
  /** 各連線剩下的訊息額度；休眠後重算沒關係，因為休眠代表很久沒有訊息。 */
  private readonly budget = new Map<WebSocket, { left: number; at: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // 心跳由平台代答，不會喚醒房間
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  async fetch(request: Request): Promise<Response> {
    const id = new URL(request.url).searchParams.get('id')!;
    const old = this.find(id);
    if (!old && id !== HOST && this.members().filter((m) => m.id !== HOST).length >= MAX_GUESTS)
      return refuse(CLOSE.full);
    if (old) this.retire(old, CLOSE.replaced);

    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const now = Date.now();
    server.serializeAttachment({ id, joined: now, lastData: now } satisfies Member);
    const others = this.members().filter((m) => m.id !== id);
    // 玩家只需要知道房主在不在，不會知道還有誰
    const peers = others.map((m) => m.id).filter((peer) => id === HOST || peer === HOST);
    this.send(server, { t: 'welcome', id, peers });
    this.announce(id, true);
    if ((await this.ctx.storage.getAlarm()) === null) await this.scheduleSweep();
    return upgraded(client);
  }

  webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): void {
    const me = this.memberOf(ws);
    if (!me) return;
    if (!this.spend(ws)) {
      this.drop(ws, CLOSE.tooFast);
      return;
    }
    const frame = typeof raw === 'string' && raw.length <= MAX_MESSAGE ? parseFrame(raw) : null;
    if (!frame) {
      this.drop(ws, CLOSE.badRequest);
      return;
    }
    ws.serializeAttachment({ ...me, lastData: Date.now() } satisfies Member);

    if ('kick' in frame) {
      const target = me.id === HOST && frame.kick !== HOST && this.find(frame.kick);
      if (target) this.drop(target, CLOSE.kicked);
      return;
    }
    // 不管玩家填什麼收件人，都只會送到房主；寄件人由中繼站填，不能假造
    const target = this.find(me.id === HOST ? (frame.to ?? '') : HOST);
    if (target && target !== ws) this.send(target, { t: 'msg', from: me.id, d: frame.d });
  }

  webSocketClose(ws: WebSocket): void {
    this.drop(ws, 1000);
  }

  webSocketError(ws: WebSocket): void {
    this.drop(ws, 1011);
  }

  /** 定期清掉沒有心跳的連線，並關閉太久沒人玩的房間。 */
  async alarm(): Promise<void> {
    const now = Date.now();
    const members = this.members();
    const idle = members.every((m) => now - m.lastData > this.env.IDLE_SECONDS * 1000);
    for (const { ws, joined } of members) {
      const heard = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? joined;
      if (idle) this.drop(ws, CLOSE.idle);
      else if (now - heard > this.env.STALE_SECONDS * 1000) this.drop(ws, CLOSE.stale);
    }
    if (this.members().length > 0) await this.scheduleSweep();
  }

  private scheduleSweep(): Promise<void> {
    return this.ctx.storage.setAlarm(Date.now() + (this.env.STALE_SECONDS * 1000) / 2);
  }

  /** 已經離開的連線不會有附帶資料，即使對方還沒回應關閉。 */
  private memberOf(ws: WebSocket): Member | null {
    return ws.deserializeAttachment() as Member | null;
  }

  private members(): (Member & { ws: WebSocket })[] {
    return this.ctx.getWebSockets().flatMap((ws) => {
      const member = this.memberOf(ws);
      return member ? [{ ...member, ws }] : [];
    });
  }

  private find(id: string): WebSocket | undefined {
    return this.members().find((m) => m.id === id)?.ws;
  }

  private send(ws: WebSocket, frame: RelayFrame): void {
    try {
      ws.send(JSON.stringify(frame));
    } catch {
      // 對方剛好斷線，稍後會收到關閉事件
    }
  }

  /** 玩家進出只告訴房主；房主進出告訴所有玩家。 */
  private announce(id: string, on: boolean): void {
    for (const m of this.members())
      if (m.id !== id && (id === HOST || m.id === HOST)) this.send(m.ws, { t: 'peer', id, on });
  }

  /** 關閉連線但不通知其他人。 */
  private retire(ws: WebSocket, code: number): void {
    ws.serializeAttachment(null);
    this.budget.delete(ws);
    bye(ws, code);
  }

  private drop(ws: WebSocket, code: number): void {
    const member = this.memberOf(ws);
    this.retire(ws, code);
    if (member) this.announce(member.id, false);
  }

  private spend(ws: WebSocket): boolean {
    const now = Date.now();
    const { left, at } = this.budget.get(ws) ?? { left: BURST, at: now };
    const refilled = Math.min(BURST, left + ((now - at) / 1000) * PER_SECOND);
    this.budget.set(ws, { left: refilled - 1, at: now });
    return refilled >= 1;
  }
}

function parseFrame(raw: string): ClientFrame | null {
  try {
    const frame = JSON.parse(raw);
    if (typeof frame?.kick === 'string') return { kick: frame.kick };
    if (typeof frame?.d !== 'string') return null;
    return { d: frame.d, to: typeof frame.to === 'string' ? frame.to : undefined };
  } catch {
    return null;
  }
}
