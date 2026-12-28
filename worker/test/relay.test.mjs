// 用 Cloudflare 的本機模擬環境測試中繼站，不會連到 Cloudflare，也不需要登入。
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestHarness } from 'wrangler';
import { CLOSE, HOST, handshake, MAX_GUESTS, MAX_MESSAGE, peerIdOf, roomIdOf } from '../../src/net/wire.ts';

const ORIGIN = 'https://game.example';
const start = async (vars) => {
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
let relay;
let sweeper;
before(async () => {
  relay = await start({});
  sweeper = await start({ STALE_SECONDS: 1, IDLE_SECONDS: 3 });
});
after(() => Promise.all([relay?.harness.close(), sweeper?.harness.close()]));

const newKey = () => randomBytes(16).toString('base64url');

/** 開一條連線，依序記下收到的訊息；next() 取下一則。 */
async function connect(room, role, key, { origin = ORIGIN, protocols, server = relay } = {}) {
  const target = new URL(`/room/${room}`, server.url);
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

async function openRoom(server = relay) {
  const key = newKey();
  const room = await roomIdOf(key);
  const host = await connect(room, 'host', key, { server });
  assert.deepEqual(await host.next(), { t: 'welcome', id: HOST, peers: [] });
  const join = async (guestKey = newKey()) => {
    const id = await peerIdOf(room, guestKey);
    const guest = await connect(room, 'guest', guestKey, { server });
    assert.deepEqual(await guest.next(), { t: 'welcome', id, peers: [HOST] });
    assert.deepEqual(await host.next(), { t: 'peer', id, on: true });
    return { ...guest, id, key: guestKey };
  };
  return { key, room, host, join };
}

test('房主指定收件人，其他玩家收不到；玩家的訊息只會送到房主', async () => {
  const { host, join } = await openRoom();
  const a = await join();
  const b = await join();
  host.send({ to: a.id, d: 'A 的手牌' });
  assert.deepEqual(await a.next(), { t: 'msg', from: HOST, d: 'A 的手牌' });
  a.send({ to: b.id, d: '偷傳給 B', from: b.id });
  assert.deepEqual(await host.next(), { t: 'msg', from: a.id, d: '偷傳給 B' }, '寄件人不能假造');
  host.send({ to: b.id, d: '最後一則' });
  assert.deepEqual(await b.next(), { t: 'msg', from: HOST, d: '最後一則' }, 'B 沒有收到前面兩則');
});

test('不知道房主金鑰就不能冒充房主', async () => {
  const { room, host } = await openRoom();
  const fake = await connect(room, 'host', newKey());
  assert.equal(await fake.closed, CLOSE.badRequest);
  assert.equal(host.ws.readyState, WebSocket.OPEN);
});

test('同一個身分重新連線時取代舊連線，不會先被當成離開', async () => {
  const { room, host, join } = await openRoom();
  const old = await join();
  const again = await connect(room, 'guest', old.key);
  assert.equal(await old.closed, CLOSE.replaced);
  assert.equal((await again.next()).t, 'welcome');
  assert.deepEqual(await host.next(), { t: 'peer', id: old.id, on: true });
  again.send({ d: '我回來了' });
  assert.deepEqual(await host.next(), { t: 'msg', from: old.id, d: '我回來了' });
});

test('房主離開和回來都會通知玩家', async () => {
  const { room, key, host, join } = await openRoom();
  const guest = await join();
  host.ws.close();
  assert.deepEqual(await guest.next(), { t: 'peer', id: HOST, on: false });
  const back = await connect(room, 'host', key);
  assert.deepEqual(await back.next(), { t: 'welcome', id: HOST, peers: [guest.id] });
  assert.deepEqual(await guest.next(), { t: 'peer', id: HOST, on: true });
});

test('玩家離開會通知房主；房主可以移出玩家，玩家不能移出別人', async () => {
  const { host, join } = await openRoom();
  const a = await join();
  const b = await join();
  a.send({ kick: b.id });
  a.send({ d: '還在' });
  assert.deepEqual(await host.next(), { t: 'msg', from: a.id, d: '還在' });
  host.send({ kick: b.id });
  assert.equal(await b.closed, CLOSE.kicked);
  assert.deepEqual(await host.next(), { t: 'peer', id: b.id, on: false });
  a.ws.close();
  assert.deepEqual(await host.next(), { t: 'peer', id: a.id, on: false });
});

test('玩家自己離開時，中繼站會完成關閉程序', async () => {
  const { join } = await openRoom();
  const guest = await join();
  const start = Date.now();
  guest.ws.close(1000);
  assert.equal(await guest.closed, 1000);
  assert.ok(Date.now() - start < 2000, `等了 ${Date.now() - start} 毫秒`);
});

test('房間滿了就不能再加入，但房主仍可重連', async () => {
  const { room, key, join } = await openRoom();
  for (let i = 0; i < MAX_GUESTS; i++) await join();
  const extra = await connect(room, 'guest', newKey());
  assert.equal(await extra.closed, CLOSE.full);
  const host = await connect(room, 'host', key);
  assert.equal((await host.next()).peers.length, MAX_GUESTS);
});

test('訊息太大、格式不對或送得太快就中斷', async () => {
  const { join } = await openRoom();
  const [big, bad, fast] = [await join(), await join(), await join()];
  big.send({ d: 'x'.repeat(MAX_MESSAGE) });
  assert.equal(await big.closed, CLOSE.badRequest);
  bad.send('不是 JSON');
  assert.equal(await bad.closed, CLOSE.badRequest);
  for (let i = 0; i < 200; i++) fast.send({ d: 'x' });
  assert.equal(await fast.closed, CLOSE.tooFast);
});

test('只接受指定的網站和正確的請求', async () => {
  const { room } = await openRoom();
  const get = (path, headers = { origin: ORIGIN }) => fetch(new URL(path, relay.url), { headers });
  assert.equal((await connect(room, 'guest', newKey(), { origin: 'https://evil.example' })).opened, false);
  assert.equal((await connect(room, 'guest', newKey(), { protocols: ['hue1'] })).opened, false);
  assert.equal((await connect('short', 'guest', newKey())).opened, false);
  assert.equal((await get('/health', {})).status, 403);
  assert.equal((await get(`/room/${room}`)).status, 426);
  const health = await get('/health');
  assert.equal(await health.text(), 'ok');
  assert.equal(health.headers.get('access-control-allow-origin'), ORIGIN);
});

test('房間休眠後醒來，連線和身分都還在', async () => {
  const { room, host, join } = await openRoom();
  const guest = await join();
  await relay.harness.getWorker().evictDurableObject('Room', { name: room, webSockets: 'hibernate' });
  guest.send('ping');
  assert.equal(await guest.next(), 'pong');
  guest.send({ d: '醒了嗎' });
  assert.deepEqual(await host.next(), { t: 'msg', from: guest.id, d: '醒了嗎' });
});

test('沒有心跳的連線會被清掉；都沒人玩的房間會關閉', async () => {
  const { host, join } = await openRoom(sweeper);
  const silent = await join();
  const beat = setInterval(() => host.send('ping'), 200);
  try {
    assert.equal(await silent.closed, CLOSE.stale);
    assert.equal(await host.closed, CLOSE.idle);
  } finally {
    clearInterval(beat);
  }
});
