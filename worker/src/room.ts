/** 連線測試用的房間：把訊息轉給指定的人。不解密，也不存內容。 */
import { CLOSE, type ClientFrame, HOST } from '../../src/net/wire';
import { Hub } from './hub';

export class Room extends Hub {
  protected async joined(id: string): Promise<void> {
    const others = this.members().filter((m) => m.id !== id);
    // 玩家只需要知道房主在不在，不會知道還有誰
    const peers = others.map((m) => m.id).filter((peer) => id === HOST || peer === HOST);
    this.send(this.find(id)!, { t: 'welcome', id, peers });
    this.announce(id, true);
    if ((await this.ctx.storage.getAlarm()) === null) await this.scheduleSweep();
  }

  protected left(id: string): void {
    this.announce(id, false);
  }

  protected received(ws: WebSocket, id: string, raw: string): void {
    const frame = parseFrame(raw);
    if (!frame) {
      this.drop(ws, CLOSE.badRequest);
      return;
    }
    if ('kick' in frame) {
      const target = id === HOST && frame.kick !== HOST && this.find(frame.kick);
      if (target) this.drop(target, CLOSE.kicked);
      return;
    }
    // 不管玩家填什麼收件人，都只會送到房主；寄件人由中繼站填，不能假造
    const target = this.find(id === HOST ? (frame.to ?? '') : HOST);
    if (target && target !== ws) this.send(target, { t: 'msg', from: id, d: frame.d });
  }

  async alarm(): Promise<void> {
    this.sweep();
    if (this.members().length > 0) await this.scheduleSweep();
  }

  private scheduleSweep(): Promise<void> {
    return this.ctx.storage.setAlarm(Date.now() + this.sweepMs);
  }

  /** 玩家進出只告訴房主；房主進出告訴所有玩家。 */
  private announce(id: string, on: boolean): void {
    for (const m of this.members())
      if (m.id !== id && (id === HOST || m.id === HOST)) this.send(m.ws, { t: 'peer', id, on });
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
