// 測試共用：啟動本機模擬的 Worker，並用真正的 WebSocket 連線。
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createTestHarness } from 'wrangler';
import { handshake } from '../../src/net/wire.ts';

export const ORIGIN = 'https://game.example';
export const startServer = async (vars) => {
  const harness = createTestHarness({
    workers: [
      {
        configPath: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)),
        vars: { ALLOWED_ORIGINS: `http://127.0.0.1:5173 ${ORIGIN}`, ...vars },
      },
    ],
  });
  return { harness, url: (await harness.listen()).url };
};
export const newKey = () => randomBytes(16).toString('base64url');

/** 開一條連線，依序記下收到的訊息；next() 取下一則。 */
export async function connect(room, role, key, { origin = ORIGIN, protocols, server, path = 'room' }) {
  const target = new URL(`/${path}/${room}`, server.url);
  target.protocol = 'ws:';
  const ws = new WebSocket(target, {
    protocols: protocols ?? handshake(role, key),
    headers: { origin },
  });
  const inbox = [];
  const waiting = [];
  let left;
  const closed = new Promise((ok) => {
    left = ok;
  });
  ws.addEventListener('close', (ev) => left(ev.code));
  ws.addEventListener('message', (ev) => {
    const frame = ev.data === 'pong' ? 'pong' : JSON.parse(ev.data);
    if (frame.t === 'bye') return left(frame.code);
    const take = waiting.shift();
    if (take) take(frame);
    else inbox.push(frame);
  });
  const opened = await new Promise((ok) => {
    ws.addEventListener('open', () => ok(true));
    ws.addEventListener('error', () => ok(false));
  });
  const next = () =>
    inbox.length > 0
      ? Promise.resolve(inbox.shift())
      : new Promise((ok, fail) => {
          const timer = setTimeout(() => fail(new Error('等不到訊息')), 4000);
          waiting.push((frame) => {
            clearTimeout(timer);
            ok(frame);
          });
        });
  return {
    ws,
    opened,
    closed,
    next,
    inbox,
    send: (frame) => ws.send(typeof frame === 'string' ? frame : JSON.stringify(frame)),
  };
}
