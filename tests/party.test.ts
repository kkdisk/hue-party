import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoundResult } from '../src/app/result';
import { DEFAULT_CONFIG, type GameConfig } from '../src/game/config';
import { Rng } from '../src/game/rng';
import { HANDOVER_MS, Party, STAND_IN_MS, TURN_MS } from '../src/net/party';
import { type ClientMessage, PROTO, parseClientMessage, type ServerMessage } from '../src/net/protocol';
import { RemoteGame } from '../src/net/remote';
import { CLOSE, HOST } from '../src/net/wire';

type Lobby = Extract<ServerMessage, { t: 'lobby' }>;

/** 一台玩家裝置，經過和真實連線一樣的 JSON 轉換。 */
class Device {
  readonly game = new RemoteGame((m) => this.send(m));
  readonly hints: string[] = [];
  lobby: Lobby | null = null;
  result: RoundResult | null = null;
  closed: number | null = null;

  constructor(
    private readonly room: Room,
    readonly id: string,
  ) {
    this.game.onHint = (text) => this.hints.push(text);
    this.game.onResult = (r) => {
      this.result = r;
    };
  }
  send(m: ClientMessage | Record<string, unknown>): void {
    this.room.party.receive(this.id, JSON.parse(JSON.stringify(m)));
  }
  join(name = this.id): this {
    this.closed = null;
    this.room.party.connect(this.id);
    this.send({ t: 'hello', proto: PROTO, name });
    return this;
  }
  receive(m: ServerMessage): void {
    if (m.t === 'lobby') this.lobby = m;
    else this.game.receive(m);
  }
}

class Room {
  readonly devices = new Map<string, Device>();
  party: Party;
  onSend: (id: string, m: ServerMessage) => void = () => {};
  /** 鎖屏的裝置：連線還在，但從這個時間起沒有心跳。 */
  readonly quietSince = new Map<string, number>();

  constructor(readonly seed = 1) {
    this.party = this.create();
  }
  private create(online: string[] = []): Party {
    const port = {
      now: () => Date.now(),
      send: (id: string, m: ServerMessage) => {
        this.onSend(id, m);
        this.devices.get(id)?.receive(JSON.parse(JSON.stringify(m)));
      },
      drop: (id: string, code: number) => {
        this.devices.get(id)!.closed = code;
        this.party.disconnect(id);
      },
      heardAt: (id: string) => this.quietSince.get(id) ?? Date.now(),
    };
    return new Party(port, Rng.seeded(this.seed), online);
  }
  /** 模擬房間休眠後醒來：只剩存檔。 */
  sleep(online: string[]): void {
    const saved = JSON.parse(JSON.stringify(this.party.save()));
    this.party = this.create(online);
    expect(this.party.load(saved)).toBe(true);
  }
  add(id: string): Device {
    const device = new Device(this, id);
    this.devices.set(id, device);
    return device;
  }
  run(ms: number): void {
    for (let i = 0; i < ms; i += 50) {
      vi.advanceTimersByTime(50);
      if (this.party.wakeAt !== null && Date.now() >= this.party.wakeAt) this.party.tick();
    }
  }
}

const manage = (device: Device, m: Record<string, unknown>) => device.send({ t: 'manage', manage: m });

/** 開好一間房並開局；第一位是房主。 */
function start(ids: string[], over: Partial<GameConfig> = {}, bots = 0, seed = 1) {
  const room = new Room(seed);
  const devices = [HOST, ...ids].map((id) => room.add(id).join());
  for (const id of ids) manage(devices[0], { op: 'approve', id });
  manage(devices[0], { op: 'start', config: { ...DEFAULT_CONFIG, ...over }, bots });
  return { room, devices, host: devices[0], guest: devices[1] };
}

/** 像真人一樣用牌桌的操作玩一步；沒輪到就看能不能插隊或抓人。 */
function playStep({ game }: Device, pick: Rng): void {
  const v = game.view();
  if (v?.phase !== 'playing' || game.director.busy) return;
  if (v.canCatch && pick.random() < 0.5) game.lastCard();
  const uid = pick.random() < 0.5 ? [...v.usable][0] : [...v.usable].at(-1);
  if (v.lastHint) game.lastCard();
  if (v.canChallenge && pick.random() < 0.5) game.challenge();
  else if (uid !== undefined) {
    const req = game.preparePlay(uid);
    if (req) game.play(req.card, req.needsColor ? 'blue' : null, req.needsTarget ? 1 : null);
  } else if (v.canPass) game.pass();
  else game.draw();
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('整場牌局', () => {
  const wild = { sevenZero: true, jumpIn: true, drawToMatch: true, target: 200 };
  const cases: [string, number, number, Partial<GameConfig>][] = [
    ['兩位真人', 1, 0, {}],
    ['快速局加電腦', 1, 2, { mode: 'quick' }],
    ['所有村規', 2, 1, { mode: 'classic', ...wild }],
    ['淘汰賽', 3, 2, { mode: 'elimination', ...wild }],
  ];

  it.each(cases)('%s：能打完，而且沒有人收到別人的牌', (_, guests, bots, over) => {
    for (const seed of [1, 2, 3]) {
      const ids = Array.from({ length: guests }, (_, i) => `玩家${i}`);
      const { room, devices, host } = start([], over, bots, seed);
      for (const id of ids) {
        devices.push(room.add(id).join());
        manage(host, { op: 'approve', id });
      }
      let updates = 0;
      let before = new Map<string, Set<number>>();
      const hands = () => {
        const saved = room.party.save().match!;
        const at = new Map(saved.engine.players.map((p) => [saved.seats[p.seat].member, new Set(p.hand)]));
        return { at, open: new Set(saved.engine.discard) };
      };
      room.onSend = (id, m) => {
        if (m.t !== 'update') return;
        updates += 1;
        const { at, open } = hands();
        const own = at.get(id) ?? new Set();
        const text = JSON.stringify(m);
        // 訊息裡出現的每張牌，都必須是自己的（這一步之前或之後），或已經攤在桌上
        for (const [, uid] of text.matchAll(/"uid":(\d+)/g)) {
          const known = own.has(+uid) || open.has(+uid) || before.get(id)?.has(+uid);
          if (!known) throw new Error(`${id} 收到不該看到的牌 ${uid}`);
        }
        expect(m.view.usable.every((uid) => own.has(uid))).toBe(true);
        expect(text).not.toMatch(/bluff|drawPile|seed/i);
      };
      manage(host, { op: 'start', config: { ...DEFAULT_CONFIG, ...over }, bots });
      const pick = Rng.seeded(seed + 100);
      let over_ = false;
      for (let i = 0; i < 20_000 && !over_; i++) {
        before = hands().at as Map<string, Set<number>>;
        room.run(50);
        for (const d of devices) {
          before = hands().at as Map<string, Set<number>>;
          if (pick.random() < 0.3) playStep(d, pick);
        }
        if (i % 40 === 0) room.sleep(devices.map((d) => d.id));
        const { result } = host;
        if (result?.over) over_ = true;
        else if (result) manage(host, { op: 'next' });
      }
      expect(over_).toBe(true);
      room.run(3000);
      expect(updates).toBeGreaterThan(20);
      // 每個人看到的名次相同，只有「自己」不同
      const names = devices.map((d) => d.result!.ranking.map((r) => r.name));
      for (const list of names) expect(list).toEqual(names[0]);
      expect(devices.map((d) => d.result!.ranking.find((r) => r.isMe)!.name)).toEqual(
        devices.map((d) => d.lobby!.members.find((m) => m.isMe)!.name),
      );
    }
  });

  it('大家都看到同一張桌子，自己在 0 號', () => {
    const { room, devices } = start(['甲', '乙'], {}, 1);
    room.run(5000);
    const views = devices.map((d) => d.game.view()!);
    expect(new Set(views.map((v) => v.discard.at(-1)!.uid)).size).toBe(1);
    expect(new Set(views.map((v) => v.players.find((p) => p.isCurrent)!.name)).size).toBe(1);
    expect(views.map((v) => v.players[0].name)).toEqual(['host', '甲', '乙']);
    expect(views.every((v) => v.players.length === 4 && v.hand.length > 0)).toBe(true);
  });
});

describe('動作檢查', () => {
  const current = (devices: Device[]) => devices.find((d) => d.game.view()!.myTurn)!;

  it('沒輪到的人不能抽牌，也不能出別人的牌', () => {
    const { room, devices } = start(['甲']);
    room.run(3000);
    const me = current(devices);
    const other = devices.find((d) => d !== me)!;
    const rev = room.party.save().rev;
    other.send({ t: 'act', rev, action: { k: 'draw' } });
    expect(other.hints.at(-1)).toMatch('還沒輪到你');
    const stolen = me.game.view()!.hand[0].uid;
    other.send({ t: 'act', rev, action: { k: 'play', uid: stolen, color: null, target: null } });
    expect(other.hints.at(-1)).toMatch('不在你的手牌');
    expect(room.party.save().rev).toBe(rev);
  });

  it('用舊的盤面抽牌會被擋下，連按兩下只抽一次', () => {
    const { room, devices } = start(['甲']);
    room.run(3000);
    const me = current(devices);
    const { rev } = room.party.save();
    const count = me.game.view()!.hand.length;
    me.send({ t: 'act', rev: rev - 1, action: { k: 'draw' } });
    expect(me.hints.at(-1)).toMatch('剛剛有變化');
    expect(room.party.save().rev).toBe(rev);
    me.send({ t: 'act', rev, action: { k: 'draw' } });
    me.send({ t: 'act', rev, action: { k: 'draw' } });
    expect(me.game.view()!.hand.length).toBe(count + 1);
  });

  it('點不能出的牌會說明原因，但不會出牌', () => {
    for (let seed = 1; seed < 20; seed++) {
      const { room, devices } = start(['甲'], {}, 0, seed);
      room.run(3000);
      const me = current(devices);
      const v = me.game.view()!;
      const bad = v.hand.find((c) => !v.usable.has(c.uid));
      if (!bad) continue;
      expect(me.game.preparePlay(bad.uid)).toBeNull();
      expect(me.hints.at(-1)).toMatch('不能接在');
      expect(me.game.view()!.hand).toHaveLength(v.hand.length);
      return;
    }
    throw new Error('找不到有不能出的牌的開局');
  });

  it('時間到就自動抽牌，並先通知本人', () => {
    const { room, devices } = start(['甲']);
    room.run(3000);
    const me = current(devices);
    const timeout = vi.fn();
    me.game.onTimeout = timeout;
    room.run(TURN_MS);
    expect(timeout).toHaveBeenCalledOnce();
    expect(me.hints.at(-1)).toMatch('時間到');
    expect(current(devices)).not.toBe(me);
  });

  it('倒數全桌都看得到，演出結束後才開始；別人的倒數不出聲', () => {
    const { room, devices } = start(['甲']);
    const clocks = devices.map((d) => {
      const seen: unknown[] = [];
      d.game.onClock = (c) => c && seen.push(c);
      return seen;
    });
    room.run(3000);
    const turn = devices.indexOf(current(devices));
    expect(clocks[turn]).toHaveLength(1);
    expect(clocks[turn][0]).toMatchObject({ totalMs: TURN_MS, running: true });
    expect(clocks[turn][0]).toMatchObject({ quiet: false });
    expect(clocks[1 - turn][0]).toMatchObject({ totalMs: TURN_MS, quiet: true });
  });

  it('漏掉更新時會自動重新同步', () => {
    const { room, devices } = start(['甲']);
    room.run(3000);
    const me = current(devices);
    const other = devices.find((d) => d !== me)!;
    room.devices.delete(other.id); // 這段時間收不到
    me.game.draw();
    room.devices.set(other.id, other);
    room.run(TURN_MS + 5000);
    expect(other.game.view()).toMatchObject({ deckCount: me.game.view()!.deckCount });
  });
});

describe('斷線、代打和換房主', () => {
  const current = (devices: Device[]) => devices.find((d) => d.game.view()!.myTurn)!;
  const absent = (d: Device) => d.lobby!.absent;

  it('斷線 15 秒後由電腦代打，回來就交還並重新倒數', () => {
    const { room, devices } = start(['甲']);
    room.run(3000);
    const gone = current(devices);
    const stay = devices.find((d) => d !== gone)!;
    const { rev } = room.party.save();
    room.party.disconnect(gone.id);
    room.devices.delete(gone.id);
    expect(absent(stay)).toMatchObject([{ state: 'offline' }]);
    room.run(STAND_IN_MS - 500);
    expect(room.party.save().rev).toBe(rev);
    room.run(8000);
    expect(absent(stay)).toMatchObject([{ state: 'auto' }]);
    expect(room.party.save().rev).toBeGreaterThan(rev);
    const back = room.add(gone.id).join();
    expect(absent(stay)).toEqual([]);
    expect(back.game.view()!.players[0].name).toBe(gone.id);
    room.run(2000);
    if (back.game.view()!.myTurn) expect(room.party.save().deadline).not.toBeNull();
  });

  it('不到 15 秒就回來，不會代打，倒數也不會重來', () => {
    const { room, devices } = start(['甲']);
    room.run(3000);
    const me = current(devices);
    const { deadline, rev } = room.party.save();
    room.party.disconnect(me.id);
    room.run(5000);
    me.join();
    room.run(5000);
    expect(room.party.save()).toMatchObject({ deadline, rev });
  });

  it('手機鎖屏、連線沒斷：倒數結束後由電腦代打，直到本人送出訊息', () => {
    const { room, devices } = start(['甲']);
    room.run(3000);
    const me = current(devices);
    const other = devices.find((d) => d !== me)!;
    room.quietSince.set(me.id, Date.now());
    room.run(TURN_MS + 2000);
    expect(absent(other)).toMatchObject([{ state: 'auto' }]);
    expect(me.lobby!.away).toBe(true);
    room.quietSince.clear();
    me.send({ t: 'sync' });
    expect(absent(other)).toEqual([]);
    expect(me.lobby!.away).toBe(false);
  });

  it('全部的人都鎖屏時停住，電腦不會自己打完', () => {
    const { room, devices } = start(['甲'], {}, 1);
    room.run(3000);
    for (const d of devices) room.quietSince.set(d.id, Date.now());
    room.run(10 * 60_000);
    const { rev } = room.party.save();
    room.run(60_000);
    expect(room.party.save().rev).toBe(rev);
    room.quietSince.clear();
    devices[1].send({ t: 'sync' });
    room.run(TURN_MS + 5000);
    expect(room.party.save().rev).toBeGreaterThan(rev);
  });

  it('房主斷線 1 分鐘後換人，原房主回來也不會搶回去', () => {
    const { room, host, guest } = start(['甲', '乙']);
    room.party.disconnect(HOST);
    room.run(HANDOVER_MS - 1000);
    expect(guest.lobby!.isHost).toBe(false);
    room.run(1500);
    expect(guest.lobby!.isHost).toBe(true);
    expect(guest.hints.at(-1)).toMatch('由你當房主');
    host.join();
    expect(host.lobby!.isHost).toBe(false);
    expect(host.lobby!.members.every((m) => m.id === null)).toBe(true);
    const late = room.add('丙').join();
    manage(host, { op: 'approve', id: '丙' });
    expect(late.lobby!.approved).toBe(false);
    manage(guest, { op: 'approve', id: '丙' });
    expect(late.lobby!.approved).toBe(true);
    manage(guest, { op: 'remove', id: HOST });
    expect(host.closed).toBe(CLOSE.kicked);
  });

  it('房主按離開就馬上換人，座位由電腦打完', () => {
    const { room, host, guest } = start(['甲']);
    room.run(3000);
    host.send({ t: 'leave' });
    expect(guest.lobby).toMatchObject({ isHost: true, absent: [{ name: HOST, state: 'auto' }] });
    const pick = Rng.seeded(3);
    for (let i = 0; i < 20_000 && !guest.result; i++) {
      room.run(50);
      if (pick.random() < 0.3) playStep(guest, pick);
    }
    expect(guest.result!.over).toBe(true);
  });

  it('所有人都按離開：房間結束，還在等的人也收到通知', () => {
    const { room, host, guest } = start(['甲']);
    const waiting = room.add('乙').join();
    guest.send({ t: 'leave' });
    expect(room.party.ended).toBe(false);
    host.send({ t: 'leave' });
    expect(room.party.ended).toBe(true);
    expect(waiting.closed).toBe(CLOSE.gone);
    expect(room.party.save().match).toBeNull();
  });

  it('打牌的人都斷線，只剩等下一場的人：牌局結束，換他管理', () => {
    const { room, host, devices } = start(['甲']);
    const waiting = room.add('乙').join();
    manage(host, { op: 'approve', id: '乙' });
    for (const d of devices) room.party.disconnect(d.id);
    room.run(HANDOVER_MS + 500);
    expect(waiting.lobby).toMatchObject({ playing: false, seated: false, isHost: true });
  });

  it('休眠時才斷線的人，醒來後一樣會被代打', () => {
    const { room, host } = start(['甲']);
    room.run(3000);
    room.sleep([HOST]);
    room.run(STAND_IN_MS + 500);
    expect(absent(host)).toEqual([{ name: '甲', state: 'auto' }]);
  });

  it('房號只在等候室有效，核准前看不到', () => {
    const room = new Room();
    const host = room.add(HOST).join();
    expect(room.party.wantsCode).toBe(true);
    room.party.setCode('012345');
    expect(host.lobby!.code).toBe('012345');
    expect(room.add('甲').join().lobby!.code).toBeNull();
    manage(host, { op: 'approve', id: '甲' });
    manage(host, { op: 'start', config: DEFAULT_CONFIG, bots: 0 });
    expect(room.party.wantsCode).toBe(false);
    expect(host.lobby!.code).toBeNull();
  });
});

describe('進出房間', () => {
  it('核准前收不到牌局，也看不到房間裡有誰', () => {
    const { room, host } = start(['甲']);
    const stranger = room.add('路人').join('路人');
    room.run(3000);
    expect(stranger.game.view()).toBeNull();
    expect(stranger.lobby).toMatchObject({ approved: false, isHost: false });
    expect(stranger.lobby!.members.map((m) => m.name)).toEqual(['路人']);
    expect(host.lobby!.members.map((m) => m.name)).toContain('路人');
    stranger.send({ t: 'act', rev: 1, action: { k: 'draw' } });
    stranger.send({ t: 'sync' });
    expect(stranger.game.view()).toBeNull();
  });

  it('只有房主能管理；被移出的人不能再加入', () => {
    const { room, host, guest } = start(['甲']);
    manage(guest, { op: 'remove', id: HOST });
    room.add('乙').join();
    manage(guest, { op: 'approve', id: '乙' });
    expect(host.lobby!.members.find((m) => m.name === '乙')!.approved).toBe(false);
    expect(guest.lobby!.members.every((m) => m.id === null)).toBe(true);
    manage(host, { op: 'remove', id: '甲' });
    expect(guest.closed).toBe(CLOSE.kicked);
    guest.join();
    expect(guest.closed).toBe(CLOSE.kicked);
    expect(host.lobby!.members.map((m) => m.name)).not.toContain('甲');
  });

  it('重新整理後回到原座位，手牌不變', () => {
    const { room, guest } = start(['甲'], {}, 1);
    room.run(4000);
    const before = guest.game.view()!;
    room.party.disconnect('甲');
    const again = room.add('甲').join('換個名字');
    expect(again.game.view()!.hand).toEqual(before.hand);
    expect(again.game.view()!.players[0].name).toBe('甲');
  });

  it('大家都離開時牌局停住，回來後重新倒數', () => {
    const { room, devices } = start(['甲']);
    room.run(3000);
    for (const d of devices) room.party.disconnect(d.id);
    vi.advanceTimersByTime(10 * 60_000);
    for (const d of devices) d.join();
    expect(room.party.wakeAt! - Date.now()).toBe(TURN_MS);
  });

  it('暱稱不重複、不冒用電腦角色，也不接受看不見的字', () => {
    const room = new Room();
    const host = room.add(HOST).join('  小明\u200b ');
    ['小明', '小辣椒', '你', '\u200b\u202e', '一二三四五六七八九十甲乙丙丁'].forEach((name, i) => {
      room.add(`g${i}`).join(name);
    });
    expect(host.lobby!.members.map((m) => m.name)).toEqual([
      '小明',
      '小明2',
      '小辣椒2',
      '玩家',
      '玩家2',
      '一二三四五六七八九十甲乙',
    ]);
  });

  it('人數不對就不能開始', () => {
    const room = new Room();
    const host = room.add(HOST).join();
    manage(host, { op: 'start', config: DEFAULT_CONFIG, bots: 3 });
    expect(host.hints.at(-1)).toMatch('至少要 2 個人');
    room.add('甲').join();
    manage(host, { op: 'approve', id: '甲' });
    manage(host, { op: 'start', config: DEFAULT_CONFIG, bots: 5 });
    expect(host.hints.at(-1)).toMatch('最多 6 個座位');
    expect(host.lobby!.playing).toBe(false);
  });

  it('版本不同或內容不對就中斷', () => {
    const room = new Room();
    room.add(HOST).join();
    const old = room.add('舊');
    room.party.connect('舊');
    old.send({ t: 'hello', proto: PROTO + 1, name: 'x' });
    expect(old.closed).toBe(CLOSE.outdated);
    const bad = room.add('壞').join();
    bad.send({ t: 'act', rev: 0, action: { k: 'play', uid: 'x' } });
    expect(bad.closed).toBe(CLOSE.badRequest);
  });

  it('只接受格式正確的動作', () => {
    const act = (action: unknown) => parseClientMessage({ t: 'act', rev: 1, action });
    const play = { k: 'play', uid: 3, color: 'red', target: null };
    expect(act({ ...play, extra: 1 })).toEqual({ t: 'act', rev: 1, action: play });
    for (const bad of [
      null,
      1,
      {},
      { k: 'win' },
      { ...play, color: 'wild' },
      { ...play, target: -1 },
      { ...play, uid: 1.5 },
    ])
      expect(act(bad)).toBeNull();
    expect(parseClientMessage({ t: 'manage', manage: { op: 'start', bots: 9, config: {} } })).toBeNull();
  });
});
