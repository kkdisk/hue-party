import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSealer, inviteLink, newRoom, newToken, readInvite } from '../src/net/invite';
import { RelayTransport, relayUrl } from '../src/net/relay';
import { deviceKind, emptyReport, parseReport, reportText } from '../src/net/trial';
import { CLOSE, HOST, handshake, parseHandshake, peerIdOf, roomIdOf, TOKEN } from '../src/net/wire';

describe('加入網址', () => {
  it('產生後讀得回來，而且房間代碼由房主金鑰決定', async () => {
    const room = await newRoom();
    expect(room.room).toBe(await roomIdOf(room.key));
    const link = new URL(inviteLink('https://x.example/hue-party/', room));
    expect(readInvite(link.hash)).toEqual({ room: room.room, secret: room.secret });
    expect(link.search).toBe('');
    expect(link.hash).not.toContain(room.key);
  });

  it('不完整或被改過的網址不會被接受', () => {
    const [a, b] = [newToken(), newToken()];
    for (const hash of [
      '',
      '#join=',
      `#join=${a}`,
      `#join=${a}.${b.slice(1)}`,
      `#join=${a}.${b}.x`,
      `#${a}.${b}`,
    ])
      expect(readInvite(hash)).toBeNull();
  });
});

describe('身分', () => {
  it('子協定可以來回轉換，格式不對就拒絕', () => {
    const key = newToken();
    expect(key).toMatch(TOKEN);
    expect(parseHandshake(handshake('guest', key).join(', '))).toEqual({ role: 'guest', key });
    for (const bad of [null, '', 'hue1', `hue1, admin.${key}`, 'hue1, guest.short', `x, guest.${key}`])
      expect(parseHandshake(bad)).toBeNull();
  });

  it('同一把金鑰在不同房間是不同身分', async () => {
    const key = newToken();
    expect(await peerIdOf('a', key)).not.toBe(await peerIdOf('b', key));
  });
});

describe('加密', () => {
  it('同一個密碼才解得開，內容被改過也會發現', async () => {
    const invite = { room: newToken(), secret: newToken() };
    const sealer = await createSealer(invite);
    const message = { name: '小明', hand: ['紅 7'] };
    const sealed = await sealer.seal(message);
    expect(sealed).not.toBe(await sealer.seal(message));
    expect(await (await createSealer(invite)).open(sealed)).toEqual(message);
    await expect((await createSealer({ ...invite, secret: newToken() })).open(sealed)).rejects.toThrow();
    const changed = (sealed[20] === 'A' ? 'B' : 'A') + sealed.slice(21);
    await expect(sealer.open(sealed.slice(0, 20) + changed)).rejects.toThrow();
  });
});

describe('中繼連線', () => {
  /** 假的 WebSocket：由測試決定什麼時候連上、收到什麼。 */
  class FakeSocket {
    static readonly OPEN = 1;
    static all: FakeSocket[] = [];
    static get last(): FakeSocket {
      return FakeSocket.all.at(-1)!;
    }
    readyState = 1;
    sent: string[] = [];
    onmessage: ((ev: { data: string }) => void) | null = null;
    onclose: ((ev: { code: number }) => void) | null = null;
    constructor() {
      FakeSocket.all.push(this);
    }
    send(data: string): void {
      this.sent.push(data);
    }
    close(): void {
      this.readyState = 3;
    }
    receive(frame: unknown): void {
      this.onmessage?.({ data: typeof frame === 'string' ? frame : JSON.stringify(frame) });
    }
    welcome(peers = [HOST]): void {
      this.receive({ t: 'welcome', id: 'me', peers });
    }
  }
  /** 讓假加密先送的反而比較慢，檢查順序有沒有被打亂。 */
  let delay = 50;
  const slow = async <T>(value: T): Promise<T> => {
    await new Promise((ok) => setTimeout(ok, (delay = Math.max(0, delay - 20))));
    return value;
  };
  const sealer = {
    seal: (m: unknown) => slow(JSON.stringify(m)),
    open: (d: string) => slow(JSON.parse(d)),
  };
  const log: unknown[] = [];
  const start = () =>
    new RelayTransport({
      url: 'ws://x',
      path: 'room',
      room: 'r',
      role: 'guest',
      key: 'k',
      sealer,
      onState: (state, code) => log.push(code === undefined ? state : [state, code]),
      onPeer: (id, on) => log.push([id, on]),
      onMessage: (_, message) => log.push(message),
      onUnreadable: () => log.push('unreadable'),
    });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    FakeSocket.all = [];
    log.length = 0;
    delay = 50;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('收發都維持順序，壞掉的訊息不影響後面的', async () => {
    const link = start();
    FakeSocket.last.welcome();
    for (const n of [1, 2, 3]) link.send(HOST, n);
    await vi.advanceTimersByTimeAsync(200);
    expect(FakeSocket.last.sent.map((s) => JSON.parse(s).d)).toEqual(['1', '2', '3']);
    log.length = 0;
    delay = 50;
    for (const d of ['1', '{壞掉', '2']) FakeSocket.last.receive({ t: 'msg', from: HOST, d });
    FakeSocket.last.receive({ t: 'peer', id: HOST, on: false });
    await vi.advanceTimersByTimeAsync(200);
    expect(log).toEqual([1, 'unreadable', 2, [HOST, false]]);
  });

  it('看不懂的內容直接略過，不影響連線', async () => {
    const link = start();
    FakeSocket.last.welcome();
    for (const junk of ['<html>', '', 'null', '42'])
      expect(() => FakeSocket.last.receive(junk)).not.toThrow();
    FakeSocket.last.receive({ t: 'msg', from: HOST, d: '1' });
    await vi.advanceTimersByTimeAsync(200);
    expect(log).toEqual(['connecting', 'online', [HOST, true], 1]);
    link.close();
  });

  it('斷線後自動重連，等待時間逐漸拉長', async () => {
    start();
    FakeSocket.last.welcome();
    FakeSocket.last.onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(400);
    expect(FakeSocket.all).toHaveLength(2);
    expect(log).toEqual(['connecting', 'online', [HOST, true], 'offline', 'connecting']);
    FakeSocket.last.onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(400);
    expect(FakeSocket.all).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSocket.all).toHaveLength(3);
  });

  it('被移出或在別處開啟就不再重連，忙碌時會再試', async () => {
    for (const code of [CLOSE.kicked, CLOSE.replaced, CLOSE.full]) {
      FakeSocket.all = [];
      log.length = 0;
      const link = start();
      FakeSocket.last.receive({ t: 'bye', code });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(FakeSocket.all).toHaveLength(1);
      expect(log).toEqual(['connecting', ['closed', code]]);
      link.wake();
      expect(FakeSocket.all).toHaveLength(1);
    }
    start();
    FakeSocket.last.receive({ t: 'bye', code: CLOSE.busy });
    await vi.advanceTimersByTimeAsync(500);
    expect(FakeSocket.all).toHaveLength(3);
  });

  it('沒有心跳回應就當作斷線；有回應就保持連線', async () => {
    start();
    const first = FakeSocket.last;
    first.welcome();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(first.sent).toEqual(['ping']);
    first.receive('pong');
    await vi.advanceTimersByTimeAsync(9000);
    expect(FakeSocket.all).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(6500);
    expect(FakeSocket.all).toHaveLength(2);
    expect(first.readyState).toBe(3);
  });

  it('回到前景時立刻確認連線，離線中就馬上重連', async () => {
    const link = start();
    FakeSocket.last.welcome();
    link.wake();
    expect(FakeSocket.last.sent).toEqual(['ping']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(log.at(-1)).toBe('offline');
    link.wake();
    expect(FakeSocket.all).toHaveLength(2);
    link.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('開發時連本機，其他都連正式的中繼站', () => {
    expect(relayUrl('127.0.0.1')).toBe('ws://127.0.0.1:8787');
    expect(relayUrl('kkdisk.github.io')).toBe('wss://relay.hue-party-room.workers.dev');
  });
});

describe('測試結果', () => {
  const report = {
    ...emptyReport('iPhone'),
    rtt: 42.4,
    drops: 1,
    longest: 905_000,
    trials: [800, null, 1200, 600],
    resumes: [2000],
  };

  it('整理成看得懂的文字', () => {
    expect(reportText('學校 Wi-Fi', '今天', [{ name: '裝置 1', report }])).toBe(
      [
        '四色派對連線測試｜學校 Wi-Fi｜今天',
        '',
        '【裝置 1】iPhone',
        '- 連續加入：成功 3／4 次，通常 0.8 秒，最慢 1.2 秒',
        '- 維持連線：最長 15 分 5 秒，中斷 1 次',
        '- 離開後接回：成功 1／1 次，通常 2.0 秒',
        '- 來回一趟：42 毫秒',
      ].join('\n'),
    );
  });

  it('只接受格式正確的結果', () => {
    expect(parseReport({ ...report, extra: 1 })).toEqual(report);
    for (const bad of [
      null,
      'x',
      {},
      { ...report, trials: ['x'] },
      { ...report, drops: -1 },
      { ...report, device: 'x'.repeat(21) },
    ])
      expect(parseReport(bad)).toBeNull();
  });

  it('分得出裝置種類，iPad 會自稱是 Mac', () => {
    expect(deviceKind('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('iPad');
    expect(deviceKind('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe('Mac');
    expect(deviceKind('Mozilla/5.0 (Linux; Android 15)', 5)).toBe('Android');
  });
});
