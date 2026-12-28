/** 牌桌：把 Party（規則和流程）接上 WebSocket、存檔和鬧鐘。 */
import { Rng } from '../../src/game/rng';
import { Party, type SavedParty } from '../../src/net/party';
import type { ServerMessage } from '../../src/net/protocol';
import { CLOSE, HOST } from '../../src/net/wire';
import { Hub } from './hub';

const PARTY = 'party';
/** 最後一個人離開的時間。 */
const EMPTY_SINCE = 'emptySince';

/** 洗牌用無法預測的亂數。 */
const secureRng = () => new Rng(() => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32);

export class Table extends Hub {
  private party: Party | null = null;
  /** 這一輪要送出的訊息；先存檔再送，玩家看到的一定已經存好了。 */
  private outbox: { id: string; message: ServerMessage }[] = [];

  /** 記憶體裡沒有就從存檔讀回；房間不存在時是 null。 */
  private open(): Party | null {
    if (this.party) return this.party;
    const saved = this.ctx.storage.kv.get<SavedParty>(PARTY);
    if (!saved) return null;
    const party = this.create();
    if (!party.load(saved)) {
      console.error('讀不懂舊的存檔，房間已結束');
      this.ctx.storage.kv.delete(PARTY);
      return null;
    }
    this.party = party;
    return party;
  }

  private create(): Party {
    const port = {
      now: () => Date.now(),
      send: (id: string, message: ServerMessage) => void this.outbox.push({ id, message }),
      drop: (id: string, code: number) => {
        const ws = this.find(id);
        if (ws) this.drop(ws, code);
      },
    };
    return new Party(
      port,
      secureRng(),
      this.members().map((m) => m.id),
    );
  }

  protected admit(id: string): number | null {
    // 只有房主能開新房間；房主的身分在入口已經驗證過
    return this.open() || id === HOST ? null : CLOSE.gone;
  }

  protected joined(id: string): Promise<void> {
    this.send(this.find(id)!, { t: 'welcome', id, peers: [HOST] });
    return this.run((party) => party.connect(id));
  }

  protected left(id: string): void {
    if (this.members().length === 0) this.ctx.storage.kv.put(EMPTY_SINCE, Date.now());
    // 可能是在別的動作途中被中斷（例如移出），這時由外層的 run 一起存檔
    if (this.running) this.party?.disconnect(id);
    else if (this.open()) this.ctx.waitUntil(this.run((party) => party.disconnect(id)));
  }

  protected received(ws: WebSocket, id: string, raw: string): Promise<void> {
    let message: unknown;
    try {
      message = JSON.parse(JSON.parse(raw).d);
    } catch {
      this.drop(ws, CLOSE.badRequest);
      return Promise.resolve();
    }
    return this.run((party) => party.receive(id, message));
  }

  async alarm(): Promise<void> {
    await this.run((party) => {
      this.sweep();
      if (this.members().length > 0) party.tick();
    });
    const since = this.ctx.storage.kv.get<number>(EMPTY_SINCE) ?? Date.now();
    if (this.members().length > 0 || Date.now() - since < this.env.IDLE_SECONDS * 1000) return;
    // 沒有人了：刪除暱稱和牌局，什麼都不留
    this.party = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  private running = false;

  /** 執行一個動作，然後存檔、送出訊息，並排定下一次鬧鐘。 */
  private async run(action: (party: Party) => void): Promise<void> {
    const party = this.open() ?? this.create();
    this.party = party;
    this.running = true;
    try {
      action(party);
    } catch (err) {
      // 程式出錯時狀態可能只改了一半：放棄這一步，下次從上一個存檔接著玩
      console.error('裁判出錯', err);
      this.party = null;
      this.outbox = [];
      return;
    } finally {
      this.running = false;
    }
    this.ctx.storage.kv.put(PARTY, party.save());
    const { outbox } = this;
    this.outbox = [];
    for (const { id, message } of outbox) {
      const ws = this.find(id);
      if (ws) this.send(ws, { t: 'msg', from: HOST, d: JSON.stringify(message) });
    }
    await this.ctx.storage.setAlarm(this.nextAlarm(party));
  }

  private nextAlarm(party: Party): number {
    const now = Date.now();
    // 沒有人在的時候不推進牌局，只等著刪除
    if (this.members().length === 0) return now + this.env.IDLE_SECONDS * 1000;
    return Math.min(now + this.sweepMs, party.wakeAt ?? Number.POSITIVE_INFINITY);
  }
}
