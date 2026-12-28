/**
 * 雲端裁判的房間流程：誰在房間裡、開局、檢查動作、電腦行動和回合倒數。
 * 不直接使用 Cloudflare 的功能；時間、存檔和傳送都由外面提供，所以可以單獨測試。
 */
import { resultFor } from '../app/result';
import { eventMs } from '../app/timing';
import { thinkDelay } from '../game/ai';
import { autoMove, safeMove } from '../game/automove';
import { OPPONENTS } from '../game/characters';
import {
  buildRules,
  type GameConfig,
  rivals,
  type Seat,
  sanitizeConfig,
  seatPlayers,
  turnLimitMs,
} from '../game/config';
import { GameEngine, type GameEvent, IllegalMove, type Player } from '../game/engine';
import type { Rng } from '../game/rng';
import { restoreEngine, type SavedEngine, saveEngine } from '../game/save';
import {
  type Action,
  type ClientMessage,
  MAX_SEATS,
  type Manage,
  PROTO,
  parseClientMessage,
  type ServerMessage,
} from './protocol';
import { eventsFor, seatSeenBy, wireView } from './redact';
import { CLOSE, HOST } from './wire';

/** 多人局一律有回合倒數，才不會因為一個人離開就卡住。 */
export const TURN_MS = 30_000;
const AI_FLOOR_MS = 400;
const AI_COMBO_CAP_MS = 500;
const SAVE_VERSION = 1;

interface Member {
  id: string;
  name: string;
  approved: boolean;
}

interface TableSeat extends Seat {
  /** 坐在這裡的人；null 是電腦。 */
  member: string | null;
}

interface Match {
  config: GameConfig;
  seats: TableSeat[];
  engine: GameEngine;
}

export interface SavedParty {
  v: number;
  members: Member[];
  banned: string[];
  match: { config: GameConfig; seats: TableSeat[]; engine: SavedEngine } | null;
  rev: number;
  readyAt: number;
  deadline: number | null;
  wakeAt: number | null;
}

export interface PartyPort {
  now(): number;
  send(id: string, message: ServerMessage): void;
  /** 中斷某人的連線。 */
  drop(id: string, code: number): void;
}

export class Party {
  private members: Member[] = [];
  private banned: string[] = [];
  private match: Match | null = null;
  private rev = 0;
  /** 大家看完目前演出的時間。 */
  private readyAt = 0;
  /** 輪到真人時，倒數結束的時間。 */
  private deadline: number | null = null;
  /** 下一次需要裁判主動行動的時間（電腦出牌或倒數結束）；null 是不需要。 */
  wakeAt: number | null = null;
  private readonly online: Set<string>;

  constructor(
    private readonly port: PartyPort,
    private readonly rng: Rng,
    online: Iterable<string> = [],
  ) {
    this.online = new Set(online);
  }

  // ---------------------------------------------------------------- 存檔
  save(): SavedParty {
    const { members, banned, rev, readyAt, deadline, wakeAt, match } = this;
    return {
      v: SAVE_VERSION,
      members,
      banned,
      match: match && { config: match.config, seats: match.seats, engine: saveEngine(match.engine) },
      rev,
      readyAt,
      deadline,
      wakeAt,
    };
  }

  /** 讀回自己存的資料；版本不同就回傳 false，當作房間已結束。 */
  load(s: SavedParty): boolean {
    if (s.v !== SAVE_VERSION) return false;
    this.members = s.members;
    this.banned = s.banned;
    this.rev = s.rev;
    this.readyAt = s.readyAt;
    this.deadline = s.deadline;
    this.wakeAt = s.wakeAt;
    if (s.match) {
      const { config, seats } = s.match;
      const engine = new GameEngine(seatPlayers(seats), buildRules(config), this.rng);
      try {
        restoreEngine(s.match.engine, engine);
      } catch {
        return false;
      }
      this.match = { config, seats, engine };
    }
    return true;
  }

  // ---------------------------------------------------------------- 進出
  connect(id: string): void {
    if (this.online.size === 0 && this.match) this.restartTurn(); // 大家都不在時，牌局是停住的
    this.online.add(id);
    if (this.member(id)) this.sendLobby();
  }

  disconnect(id: string): void {
    this.online.delete(id);
    // 還沒入座的人離開就不留紀錄
    this.members = this.members.filter((m) => m.id !== id || m.approved);
    this.sendLobby();
  }

  /** 內容來自玩家的裝置，不能相信。 */
  receive(id: string, raw: unknown): void {
    const message = parseClientMessage(raw);
    if (!message) {
      this.port.drop(id, CLOSE.badRequest);
      return;
    }
    if (message.t === 'hello') this.hello(id, message);
    const member = this.member(id);
    if (!member?.approved) return;
    if (message.t === 'sync') this.sendUpdate(member, [], true);
    else if (message.t === 'act') this.act(member, message.rev, message.action);
    else if (message.t === 'manage' && id === HOST) this.manage(message.manage);
  }

  private hello(id: string, { proto, name }: Extract<ClientMessage, { t: 'hello' }>): void {
    if (proto !== PROTO) {
      this.port.drop(id, CLOSE.outdated);
      return;
    }
    if (this.banned.includes(id)) {
      this.port.drop(id, CLOSE.kicked);
      return;
    }
    const known = this.member(id);
    if (!known) this.members.push({ id, name: this.freeName(name), approved: id === HOST });
    this.sendLobby();
    if (known?.approved) this.sendUpdate(known, [], true);
  }

  private member(id: string): Member | undefined {
    return this.members.find((m) => m.id === id);
  }

  /** 牌桌用暱稱分辨座位，所以不能重複，也不能和電腦角色同名。 */
  private freeName(raw: string): string {
    // 控制字元和看不見的字元會讓人分不出是誰
    const clean = raw.replace(/[\p{C}\p{Z}]+/gu, ' ').trim();
    const base = [...clean].slice(0, 12).join('').trim();
    const name = !base || base === '你' ? '玩家' : base;
    const taken = new Set([...this.members, ...OPPONENTS].map((x) => x.name));
    if (!taken.has(name)) return name;
    for (let n = 2; ; n++) {
      const next = `${[...name].slice(0, 10).join('')}${n}`;
      if (!taken.has(next)) return next;
    }
  }

  private sendLobby(): void {
    for (const to of this.members) {
      const isHost = to.id === HOST;
      this.port.send(to.id, {
        t: 'lobby',
        approved: to.approved,
        isHost,
        playing: this.match !== null && this.match.engine.phase !== 'game_over',
        // 還沒核准的人看不到房間裡有誰
        members: (to.approved ? this.members : [to]).map((m) => ({
          name: m.name,
          isMe: m === to,
          isHost: m.id === HOST,
          approved: m.approved,
          online: this.online.has(m.id),
          id: isHost ? m.id : null,
        })),
      });
    }
  }

  // ---------------------------------------------------------------- 房主
  private manage(m: Manage): void {
    if (m.op === 'approve') {
      const full = this.members.filter((x) => x.approved).length >= MAX_SEATS;
      const guest = this.member(m.id);
      if (!guest || guest.approved) return;
      if (full) {
        this.hint(HOST, `最多 ${MAX_SEATS} 個人一起玩`);
        return;
      }
      guest.approved = true;
      this.sendLobby();
    } else if (m.op === 'remove') {
      if (m.id === HOST || !this.member(m.id)) return;
      this.banned.push(m.id);
      this.members = this.members.filter((x) => x.id !== m.id);
      this.port.drop(m.id, CLOSE.kicked);
      this.sendLobby();
    } else if (m.op === 'start') this.start(m.config, m.bots);
    else if (this.match?.engine.phase === 'round_over') {
      this.match.engine.startRound();
      this.commit();
    }
  }

  private start(config: GameConfig, bots: number): void {
    if (this.match && this.match.engine.phase !== 'game_over') return;
    const humans = this.members.filter((m) => m.approved && this.online.has(m.id));
    if (humans.length < 2) {
      this.hint(HOST, '至少要 2 個人才能開始');
      return;
    }
    if (humans.length + bots > MAX_SEATS) {
      this.hint(HOST, `連電腦在內，最多 ${MAX_SEATS} 個座位`);
      return;
    }
    const seats: TableSeat[] = [
      ...humans.map((m) => ({ name: m.name, ai: null, member: m.id })),
      ...rivals(bots, config.difficulty).map((seat) => ({ ...seat, member: null })),
    ];
    const clean = sanitizeConfig(config);
    const engine = new GameEngine(seatPlayers(seats), buildRules(clean), this.rng);
    this.match = { config: clean, seats, engine };
    this.readyAt = this.port.now();
    this.deadline = null;
    engine.newGame();
    this.sendLobby();
    this.commit(true);
  }

  // ---------------------------------------------------------------- 牌局
  private playerOf(member: Member): Player | null {
    const at = this.match?.seats.findIndex((s) => s.member === member.id) ?? -1;
    return at < 0 ? null : this.match!.engine.roster[at];
  }

  private isAuto = (index: number): boolean => {
    const { engine, seats } = this.match!;
    return seats[engine.roster.indexOf(engine.players[index])].member === null;
  };

  private act(member: Member, rev: number, action: Action): void {
    const e = this.match?.engine;
    const me = this.playerOf(member);
    const seat = e && me ? e.players.indexOf(me) : -1;
    if (!e || !me || seat < 0) return;
    // 玩家可能還沒看到剛飛來的 +4，以為只是普通抽牌
    const needsLatest = action.k === 'draw' || action.k === 'pass' || action.k === 'challenge';
    if (needsLatest && rev !== this.rev) {
      this.hint(member.id, '桌上剛剛有變化，看清楚再按一次');
      return;
    }
    try {
      this.perform(e, seat, me, action);
    } catch (err) {
      if (!(err instanceof IllegalMove)) throw err;
      this.hint(member.id, err.message);
      return;
    }
    this.commit();
  }

  private perform(e: GameEngine, seat: number, me: Player, action: Action): void {
    if (action.k === 'draw') e.draw(seat);
    else if (action.k === 'pass') e.passTurn(seat);
    else if (action.k === 'challenge') e.challenge(seat);
    else if (action.k === 'call') e.callLast(seat);
    else if (action.k === 'catch') e.catchLast(seat);
    else {
      const card = me.hand.find((c) => c.uid === action.uid);
      if (!card) throw new IllegalMove('這張牌不在你的手牌中');
      if (action.k === 'why') {
        if (seat !== e.current) throw new IllegalMove('還沒輪到你喔！');
        if (!e.canPlay(card)) e.play(seat, card); // 一定失敗，借用引擎的說明
        return;
      }
      // 對象是玩家眼中的編號，換回引擎的座位
      const seen = seatSeenBy(e, me);
      const target = action.target === null ? -1 : e.players.findIndex((_, i) => seen(i) === action.target);
      e.play(seat, card, action.color, target < 0 ? null : target);
    }
  }

  /** 到了 wakeAt 才呼叫：電腦行動，或倒數結束時替玩家行動。 */
  tick(): void {
    const e = this.match?.engine;
    if (e?.phase !== 'playing' || this.wakeAt === null || this.port.now() < this.wakeAt) return;
    const seat = e.current;
    if (this.isAuto(seat)) autoMove(e, this.isAuto, this.rng);
    else {
      const ending = e.drawnCard !== null || e.comboRank !== null;
      const { member } = this.match!.seats[e.roster.indexOf(e.players[seat])];
      this.hint(member!, ending ? '⏰ 時間到！自動結束回合' : '⏰ 時間到！自動抽牌', true);
      safeMove(e);
      if (!ending && e.current === seat && e.drawnCard) e.passTurn(seat); // 抽到能出的牌也不等了
    }
    this.commit();
  }

  /** 盤面改變後：排定下一步，並把各自的盤面送給每個人。 */
  private commit(full = false): void {
    const e = this.match!.engine;
    const events = e.popEvents();
    if (events.length === 0) return;
    this.rev += 1;
    this.readyAt = events.reduce((at, ev) => at + eventMs(ev), Math.max(this.readyAt, this.port.now()));
    this.schedule(events.some((ev) => ev.kind === 'turn'));
    for (const member of this.members) this.sendUpdate(member, events, full);
    if (e.phase === 'game_over') this.sendLobby();
  }

  private get limitMs(): number {
    return turnLimitMs(this.match!.config) || TURN_MS;
  }

  private schedule(newTurn: boolean): void {
    const e = this.match!.engine;
    if (e.phase !== 'playing') {
      this.deadline = null;
      this.wakeAt = null;
    } else if (this.isAuto(e.current)) {
      const delay = Math.max(AI_FLOOR_MS, thinkDelay(e, e.current, this.rng));
      this.deadline = null;
      this.wakeAt = this.readyAt + (e.comboRank === null ? delay : Math.min(AI_COMBO_CAP_MS, delay));
    } else {
      // 同一回合連出或有人補喊，倒數不重來
      if (newTurn || this.deadline === null) this.deadline = this.readyAt + this.limitMs;
      this.wakeAt = this.deadline;
    }
  }

  private restartTurn(): void {
    this.readyAt = this.port.now();
    this.schedule(true);
  }

  private sendUpdate(member: Member, events: readonly GameEvent[], full: boolean): void {
    const me = this.playerOf(member);
    if (!this.match || !me) return;
    const { engine: e, config } = this.match;
    const mine = this.deadline !== null && e.players[e.current] === me;
    this.port.send(member.id, {
      t: 'update',
      rev: this.rev,
      full,
      events: eventsFor(e, me, events),
      view: wireView(e, me, config.mode),
      clock: mine ? { leftMs: Math.max(0, this.deadline! - this.port.now()), totalMs: this.limitMs } : null,
      result: e.phase === 'playing' ? null : resultFor(e, me),
    });
  }

  private hint(id: string, text: string, timeout = false): void {
    this.port.send(id, { t: 'hint', text, timeout });
  }
}
