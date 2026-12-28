/** 一個 6 位數房號對應到哪個房間。每個房號各自一份，不會重複發給兩個房間。 */
import { DurableObject } from 'cloudflare:workers';
import type { Env } from './hub';

/** 房間沒有收回房號時（例如出錯），最多保留這麼久。 */
const KEEP_MS = 3 * 60 * 60 * 1000;

export class RoomCode extends DurableObject<Env> {
  lookup(): string | null {
    return this.ctx.storage.kv.get<string>('room') ?? null;
  }

  /** 已經有人用就回傳 false。 */
  async claim(room: string): Promise<boolean> {
    const owner = this.lookup();
    if (owner !== null && owner !== room) return false;
    this.ctx.storage.kv.put('room', room);
    await this.ctx.storage.setAlarm(Date.now() + KEEP_MS);
    return true;
  }

  async release(room: string): Promise<void> {
    if (this.lookup() === room) await this.clear();
  }

  alarm(): Promise<void> {
    return this.clear();
  }

  private async clear(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
}
