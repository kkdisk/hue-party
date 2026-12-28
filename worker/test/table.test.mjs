// 牌桌：雲端裁判接上 WebSocket、存檔和鬧鐘之後的行為。規則和流程的細節在 tests/party.test.ts。
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { CLOSE, HOST, peerIdOf, roomIdOf } from '../../src/net/wire.ts';
import { connect, newKey, ORIGIN, startServer } from './helpers.mjs';

const PROTO = 1;
let server;
let short;
before(async () => {
  [server, short] = [await startServer({}), await startServer({ IDLE_SECONDS: 2, STALE_SECONDS: 90 })];
});
after(() => Promise.all([server?.harness.close(), short?.harness.close()]));

/** 一台裝置：記下最新的大廳、盤面和提示。 */
async function sit(room, role, key, { on = server, name = role } = {}) {
  const line = await connect(room, role, key, { server: on, path: 'table' });
  const me = { ...line, key, lobby: null, update: null, hints: [] };
  const say = (message) => line.send({ d: JSON.stringify(message) });
  me.act = (action, rev = me.update.rev) => say({ t: 'act', rev, action });
  me.manage = (manage) => say({ t: 'manage', manage });
  me.say = say;
  /** 收訊息直到條件成立。 */
  me.until = async (done) => {
    while (!done(me)) {
      const frame = await line.next();
      if (frame.t !== 'msg') continue;
      const m = JSON.parse(frame.d);
      if (m.t === 'lobby') me.lobby = m;
      else if (m.t === 'update') me.update = m;
      else me.hints.push(m.text);
    }
    return me;
  };
  say({ t: 'hello', proto: PROTO, name });
  return me;
}

async function openTable(on = server) {
  const key = newKey();
  const room = await roomIdOf(key);
  const host = await sit(room, 'host', key, { on, name: '房主' });
  await host.until((m) => m.lobby);
  const guest = await sit(room, 'guest', newKey(), { on, name: '客人' });
  await guest.until((m) => m.lobby);
  assert.equal(guest.lobby.approved, false);
  host.manage({ op: 'approve', id: await peerIdOf(room, guest.key) });
  await guest.until((m) => m.lobby.approved);
  await host.until((m) => m.lobby.members.every((x) => x.approved) && m.lobby.members.length === 2);
  return { room, host, guest };
}

async function startGame(on, bots = 0) {
  const table = await openTable(on);
  table.host.manage({ op: 'start', config: { mode: 'single' }, bots });
  await Promise.all([table.host.until((m) => m.update), table.guest.until((m) => m.update)]);
  return table;
}
const turnOf = (...players) => players.find((p) => p.update.view.myTurn);

test('兩個人各自收到自己的手牌，抽牌後兩邊同步，對方看不到抽到什麼', async () => {
  const { host, guest } = await startGame();
  assert.deepEqual(
    [host, guest].map((p) => p.update.view.players.map((x) => x.name)),
    [
      ['房主', '客人'],
      ['客人', '房主'],
    ],
  );
  const mine = new Set(host.update.view.hand.map((c) => c.uid));
  assert.ok(guest.update.view.hand.every((c) => !mine.has(c.uid)));

  const me = turnOf(host, guest);
  const other = me === host ? guest : host;
  const { rev } = me.update;
  me.act({ k: 'draw' });
  await Promise.all([me.until((m) => m.update.rev > rev), other.until((m) => m.update.rev > rev)]);
  const drawn = (p) => p.update.events.find((ev) => ev.kind === 'draw').card;
  assert.ok(drawn(me));
  assert.equal(drawn(other), null);
});

test('休眠或重新啟動後，從最後一步接著玩', async () => {
  const { room, host, guest } = await startGame();
  const worker = server.harness.getWorker();
  await worker.evictDurableObject('Table', { name: room, webSockets: 'hibernate' });
  const me = turnOf(host, guest);
  const { rev, view } = me.update;
  me.act({ k: 'draw' });
  await me.until((m) => m.update.rev > rev);
  assert.equal(me.update.view.hand.length, view.hand.length + 1);

  // 更新 Worker 時連線會全部中斷，裝置會自己重連
  await worker.evictDurableObject('Table', { name: room, webSockets: 'close' });
  const back = await sit(room, 'guest', guest.key);
  await back.until((m) => m.update);
  assert.equal(back.update.full, true);
  assert.equal(back.update.view.players[0].name, '客人');
  const hand = me === guest ? me.update.view.hand : guest.update.view.hand;
  assert.deepEqual(back.update.view.hand, hand);
});

test('電腦會自己出牌，不需要有人操作', async () => {
  const { host, guest } = await startGame(server, 1);
  const me = turnOf(host, guest);
  if (me) {
    // 讓真人都抽牌、結束回合，直到輪到電腦
    for (let i = 0; i < 6; i++) {
      const now = turnOf(host, guest);
      if (!now) break;
      const { rev } = now.update;
      now.act({ k: now.update.view.canPass ? 'pass' : 'draw' });
      await Promise.all([host, guest].map((p) => p.until((m) => m.update.rev > rev)));
    }
  }
  assert.equal(turnOf(host, guest), undefined);
  const { rev } = host.update;
  await host.until((m) => m.update.rev > rev);
});

test('不存在的房間不能加入；被移出的人會收到原因', async () => {
  const nobody = await connect(await roomIdOf(newKey()), 'guest', newKey(), { server, path: 'table' });
  assert.equal(await nobody.closed, CLOSE.gone);
  const { room, host, guest } = await openTable();
  host.manage({ op: 'remove', id: await peerIdOf(room, guest.key) });
  assert.equal(await guest.closed, CLOSE.kicked);
  const again = await sit(room, 'guest', guest.key);
  assert.equal(await again.closed, CLOSE.kicked);
  await host.until((m) => m.lobby.members.length === 1);
});

test('網頁版本不同或內容不對會說明原因', async () => {
  const { room } = await openTable();
  const old = await connect(room, 'guest', newKey(), { server, path: 'table' });
  old.send({ d: JSON.stringify({ t: 'hello', proto: 999, name: 'x' }) });
  assert.equal(await old.closed, CLOSE.outdated);
  const bad = await connect(room, 'guest', newKey(), { server, path: 'table' });
  bad.send({ d: '不是 JSON' });
  assert.equal(await bad.closed, CLOSE.badRequest);
});

test('大家都離開一段時間後，房間和資料都刪除', async () => {
  const { room, host, guest } = await startGame(short);
  host.ws.close();
  guest.ws.close();
  await new Promise((ok) => setTimeout(ok, 3500));
  const late = await connect(room, 'guest', guest.key, { server: short, path: 'table' });
  assert.equal(await late.closed, CLOSE.gone);
  const back = await sit(room, 'host', host.key, { on: short, name: '新房主' });
  await back.until((m) => m.lobby);
  assert.deepEqual(
    back.lobby.members.map((x) => x.name),
    ['新房主'],
    '暱稱和牌局都沒有留下來',
  );
  assert.equal(back.lobby.playing, false);
});

test('玩家離線會通知其他人，身分是 HOST 的只有房主', async () => {
  const { host, guest } = await openTable();
  guest.ws.close();
  await host.until((m) => m.lobby.members.some((x) => !x.online));
  assert.equal(host.lobby.members.find((x) => x.isHost).id, HOST);
});

const lookup = (code) => fetch(new URL(`/code/${code}`, server.url), { headers: { origin: ORIGIN } });

test('用房號找得到房間；開局後失效', async () => {
  const { room, host, guest } = await openTable();
  await host.until((m) => m.lobby.code);
  const { code } = host.lobby;
  assert.match(code, /^\d{6}$/);
  const found = await lookup(code);
  assert.equal(await found.text(), room);
  assert.equal(found.headers.get('access-control-allow-origin'), ORIGIN);
  host.manage({ op: 'start', config: { mode: 'single' }, bots: 0 });
  await Promise.all([host.until((m) => m.update), guest.until((m) => m.lobby.playing)]);
  let status = 200;
  for (let i = 0; i < 20 && status !== 404; i++) {
    ({ status } = await lookup(code));
    await new Promise((ok) => setTimeout(ok, 50));
  }
  assert.equal(status, 404);
  const other = await fetch(new URL(`/code/${code}`, server.url), {
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(other.status, 403);
});

test('房主離開就換人；所有人離開後房間和房號馬上消失', async () => {
  const { room, host, guest } = await openTable();
  await host.until((m) => m.lobby.code);
  const { code } = host.lobby;
  host.say({ t: 'leave' });
  await guest.until((m) => m.lobby.isHost);
  guest.say({ t: 'leave' });
  await guest.closed;
  await new Promise((ok) => setTimeout(ok, 300));
  assert.equal((await lookup(code)).status, 404);
  const late = await connect(room, 'guest', newKey(), { server, path: 'table' });
  assert.equal(await late.closed, CLOSE.gone);
});

test('亂猜房號會被擋下', async () => {
  const codes = Array.from({ length: 80 }, (_, i) => String(900000 + i));
  const replies = await Promise.all(codes.map(async (code) => (await lookup(code)).status));
  assert.ok(replies.includes(429), replies.join());
});
