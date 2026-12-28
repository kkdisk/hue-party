/** 房間共用的連線管理：身分、心跳、流量限制和斷線。轉送房間和牌桌都繼承它。 */
import { DurableObject } from 'cloudflare:workers';
import {
  CLOSE,
  HOST,
  MAX_GUESTS,
  MAX_MESSAGE,
  PING,
  PONG,
  PROTOCOL,
  type RelayFrame,
} from '../../src/net/wire';
import type { RoomCode } from './code';
import type { Room } from './room';
import type { Table } from './table';

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  TABLES: DurableObjectNamespace<Table>;
  CODES: DurableObjectNamespace<RoomCode>;
  JOIN_LIMIT: RateLimit;
  CODE_LIMIT: RateLimit;
  /** 可以使用中繼站的網站，以空白分隔。 */
  ALLOWED_ORIGINS: string;
  STALE_SECONDS: number;
  IDLE_SECONDS: number;
}

/** 先說明原因再關閉：底層連線可能要再等幾秒才會真的斷開。 */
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

/** 先接受再關閉，瀏覽器才讀得到原因；直接拒絕只會看到「連線失敗」。 */
export function refuse(code: number): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  bye(server, code);
  return upgraded(client);
}

/** 跟著連線保存，房間休眠後醒來仍讀得到。 */
interface Member {
  id: string;
  lastData: number;
}

const BURST = 60;
const PER_SECOND = 20;

/** 沒有訊息時會休眠，不計算執行時間。 */
export abstract class Hub extends DurableObject<Env> {
  /** 各連線剩下的訊息額度；休眠後重算沒關係，因為休眠代表很久沒有訊息。 */
  private readonly budget = new Map<WebSocket, { left: number; at: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // 心跳由平台代答，不會喚醒房間
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  /** 回傳拒絕的原因；null 是可以加入。 */
  protected admit(_id: string): number | null {
    return null;
  }
  /** 已經可以傳訊息給這個人了。 */
  protected abstract joined(id: string, room: string): void | Promise<void>;
  protected abstract received(ws: WebSocket, id: string, raw: string): void | Promise<void>;
  /** 這個人已經離開；被自己的新連線取代時不會呼叫。since 是最後一次有消息的時間。 */
  protected abstract left(id: string, since: number): void;

  async fetch(request: Request): Promise<Response> {
    const query = new URL(request.url).searchParams;
    const id = query.get('id')!;
    const old = this.find(id);
    const guests = this.members().filter((m) => m.id !== HOST).length;
    const problem = !old && id !== HOST && guests >= MAX_GUESTS ? CLOSE.full : this.admit(id);
    if (problem !== null) return refuse(problem);
    if (old) this.retire(old, CLOSE.replaced);

    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const now = Date.now();
    server.serializeAttachment({ id, lastData: now } satisfies Member);
    await this.joined(id, query.get('room')!);
    return upgraded(client);
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const me = this.memberOf(ws);
    if (!me) return;
    if (!this.spend(ws)) {
      this.drop(ws, CLOSE.tooFast);
      return;
    }
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE) {
      this.drop(ws, CLOSE.badRequest);
      return;
    }
    ws.serializeAttachment({ ...me, lastData: Date.now() } satisfies Member);
    await this.received(ws, me.id, raw);
  }

  webSocketClose(ws: WebSocket): void {
    this.drop(ws, 1000);
  }

  webSocketError(ws: WebSocket): void {
    this.drop(ws, 1011);
  }

  /** 清掉沒有心跳的連線；大家都太久沒有動作就全部關閉。 */
  protected sweep(): void {
    const now = Date.now();
    const members = this.members();
    const idle = members.every((m) => now - m.lastData > this.env.IDLE_SECONDS * 1000);
    for (const member of members) {
      const heard = this.heardFrom(member);
      if (idle) this.drop(member.ws, CLOSE.idle);
      else if (now - heard > this.env.STALE_SECONDS * 1000) this.drop(member.ws, CLOSE.stale, heard);
    }
  }

  /** 最後一次收到訊息或心跳的時間。 */
  protected heardFrom({ ws, lastData }: Member & { ws: WebSocket }): number {
    return Math.max(lastData, this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0);
  }

  protected get sweepMs(): number {
    return (this.env.STALE_SECONDS * 1000) / 2;
  }

  /** 已經離開的連線不會有附帶資料，即使對方還沒回應關閉。 */
  private memberOf(ws: WebSocket): Member | null {
    return ws.deserializeAttachment() as Member | null;
  }

  protected members(): (Member & { ws: WebSocket })[] {
    return this.ctx.getWebSockets().flatMap((ws) => {
      const member = this.memberOf(ws);
      return member ? [{ ...member, ws }] : [];
    });
  }

  protected find(id: string): WebSocket | undefined {
    return this.members().find((m) => m.id === id)?.ws;
  }

  protected send(ws: WebSocket, frame: RelayFrame): void {
    try {
      ws.send(JSON.stringify(frame));
    } catch {
      // 對方剛好斷線，稍後會收到關閉事件
    }
  }

  /** 關閉連線，不觸發 left。 */
  private retire(ws: WebSocket, code: number): void {
    ws.serializeAttachment(null);
    this.budget.delete(ws);
    bye(ws, code);
  }

  protected drop(ws: WebSocket, code: number, since = Date.now()): void {
    const member = this.memberOf(ws);
    this.retire(ws, code);
    if (member) this.left(member.id, since);
  }

  private spend(ws: WebSocket): boolean {
    const now = Date.now();
    const { left, at } = this.budget.get(ws) ?? { left: BURST, at: now };
    const refilled = Math.min(BURST, left + ((now - at) / 1000) * PER_SECOND);
    this.budget.set(ws, { left: refilled - 1, at: now });
    return refilled >= 1;
  }
}
