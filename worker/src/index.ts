/** 四色派對的 Cloudflare Worker 入口：檢查來源、連線次數和身分，再交給房間。 */
import { CLOSE, HOST, parseHandshake, peerIdOf, roomIdOf, TOKEN } from '../../src/net/wire';
import { type Env, refuse } from './hub';

export { RoomCode } from './code';
export { Room } from './room';
export { Table } from './table';

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    // 只擋其他網站盜用；自己寫程式的人可以假造 Origin，所以另外有人數、流量和頻率限制
    const origin = request.headers.get('Origin') ?? '';
    if (!env.ALLOWED_ORIGINS.split(' ').includes(origin)) return new Response(null, { status: 403 });
    const headers = { 'Access-Control-Allow-Origin': origin, 'Cache-Control': 'no-store', Vary: 'Origin' };
    const ip = request.headers.get('CF-Connecting-IP') ?? '';
    if (pathname === '/health') return new Response('ok', { headers });

    const [, code] = pathname.match(/^\/code\/(\d{6})$/) ?? [];
    if (code) {
      // 限制次數，避免有人一個一個試
      const { success } = await env.CODE_LIMIT.limit({ key: ip });
      if (!success) return new Response(null, { status: 429, headers });
      const room = await env.CODES.get(env.CODES.idFromName(code)).lookup();
      return room ? new Response(room, { headers }) : new Response(null, { status: 404, headers });
    }

    const [, kind, room = ''] = pathname.match(/^\/(room|table)\/([^/]+)$/) ?? [];
    if (!TOKEN.test(room)) return new Response(null, { status: 404 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response(null, { status: 426 });
    const who = parseHandshake(request.headers.get('Sec-WebSocket-Protocol'));
    if (!who) return new Response(null, { status: 400 });

    if (who.role === 'host' && (await roomIdOf(who.key)) !== room) return refuse(CLOSE.badRequest);
    // 全校可能共用同一個對外 IP，所以上限放得比較寬
    const { success } = await env.JOIN_LIMIT.limit({ key: ip });
    if (!success) return refuse(CLOSE.busy);

    const id = who.role === 'host' ? HOST : await peerIdOf(room, who.key);
    const stub =
      kind === 'table'
        ? env.TABLES.get(env.TABLES.idFromName(room))
        : env.ROOMS.get(env.ROOMS.idFromName(room));
    try {
      return await stub.fetch(`https://room/?id=${id}&room=${room}`, { headers: { Upgrade: 'websocket' } });
    } catch {
      return refuse(CLOSE.busy); // 例如當天的免費額度用完
    }
  },
} satisfies ExportedHandler<Env>;
