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
  type Absence,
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
/** 斷線這麼久就由電腦代打。 */
export const STAND_IN_MS = 15_000;
/** 房主斷線這麼久，就換下一位管理房間。 */
export const HANDOVER_MS = 60_000;
/** 網頁每 10 秒一次心跳；這麼久沒有就是鎖屏或切到別的程式了。 */
const QUIET_MS = 25_000;
const AI_FLOOR_MS = 400;
const AI_COMBO_CAP_MS = 500;
const SAVE_VERSION = 2;

interface Member {
  id: string;
  name: string;
  approved: boolean;
  /** 斷線的時間；null 是連線中。 */
  offlineAt: number | null;
  /** 牌局中由電腦代打，直到本人回來。 */
  away: boolean;
}

interface TableSeat extends Seat {
  /** 坐在這裡的人；null 是電腦，或已經離開、不會回來的人。 */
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
  moveAt: number | null;
  leader: string;
  code: string | null;
}

export interface PartyPort {
  now(): number;
  send(id: string, message: ServerMessage): void;
  /** 中斷某人的連線。 */
  drop(id: string, code: number): void;
  /** 最後一次收到這個人的訊息或心跳的時間。 */
  heardAt(id: string): number;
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
  /** 牌局下一步的時間（電腦出牌或倒數結束）；null 是不需要。 */
  private moveAt: number | null = null;
  /** 管理房間的人：一開始是開房的人，離開後換下一位。 */
  private leader = HOST;
  /** 6 位數房號，由外面申請和收回。 */
  code: string | null = null;
  /** 所有人都按了離開：房間可以馬上刪除。 */
  ended = false;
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
    const { members, banned, rev, readyAt, deadline, moveAt, leader, code, match } = this;
    return {
      v: SAVE_VERSION,
      members,
      banned,
      match: match && { config: match.config, seats: match.seats, engine: saveEngine(match.engine) },
      rev,
      readyAt,
      deadline,
      moveAt,
      leader,
      code,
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
    this.moveAt = s.moveAt;
    this.leader = s.leader;
    this.code = s.code;
    // 重新啟動時連線可能已經全部中斷，卻沒有人通知
    for (const m of this.members)
      m.offlineAt = this.online.has(m.id) ? null : (m.offlineAt ?? this.port.now());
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
    const now = this.port.now();
    // 大家都不在時一切都停住；第一個人回來後，其他人也重新計時
    if (this.online.size === 0) for (const m of this.members) if (m.offlineAt !== null) m.offlineAt = now;
    const paused = this.paused;
    this.online.add(id);
    const member = this.member(id);
    if (!member) return;
    member.offlineAt = null;
    this.welcomeBack(member, paused);
    this.sendLobby();
  }

  /** since 是最後一次有消息的時間，可能比發現斷線早很多。 */
  disconnect(id: string, since = this.port.now()): void {
    this.online.delete(id);
    // 還沒入座的人離開就不留紀錄
    this.members = this.members.filter((m) => m.id !== id || m.approved);
    const member = this.member(id);
    if (member) member.offlineAt ??= since;
    this.sendLobby();
  }

  /** 本人回來：把座位還給他，輪到他就重新倒數。 */
  private welcomeBack(member: Member, paused = this.paused): void {
    const { away } = member;
    member.away = false;
    if (this.match && (paused || (away && this.isTurnOf(member)))) this.restartTurn();
  }

  /** 沒有真人在看：電腦不會自己把牌局打完。 */
  private get paused(): boolean {
    return !this.members.some((m) => m.approved && m.offlineAt === null && !m.away);
  }

  private isTurnOf(member: Member): boolean {
    const e = this.match?.engine;
    return e?.phase === 'playing' && e.players[e.current] === this.playerOf(member);
  }

  /** 不會再回來的人：讓出座位，牌局中由電腦打完。 */
  private release(member: Member): void {
    const turn = this.isTurnOf(member);
    this.members = this.members.filter((m) => m !== member);
    const seats = this.match?.seats ?? [];
    for (const seat of seats) if (seat.member === member.id) seat.member = null;
    if (seats.every((s) => s.member === null)) this.match = null;
    else if (turn) this.schedule(false);
    if (member.id === this.leader) this.passLead();
    if (this.members.some((m) => m.approved)) {
      this.sendLobby();
      return;
    }
    this.ended = true;
    for (const m of [...this.members]) this.port.drop(m.id, CLOSE.gone);
  }

  /** 接手的人：依加入順序，連線中的優先。 */
  private heir(onlineOnly: boolean): Member | undefined {
    const others = this.members.filter((m) => m.approved && m.id !== this.leader);
    return others.find((m) => m.offlineAt === null && !m.away) ?? (onlineOnly ? undefined : others[0]);
  }

  private passLead(onlineOnly = false): void {
    const next = this.heir(onlineOnly);
    if (!next) return;
    this.leader = next.id;
    this.hint(next.id, '👑 房主離開了，現在由你當房主');
  }

  setCode(code: string | null): void {
    this.code = code;
    this.sendLobby();
  }

  /** 只有等候室需要房號。 */
  get wantsCode(): boolean {
    return !this.ended && this.members.length > 0 && !this.playing;
  }

  private get playing(): boolean {
    return this.match !== null && this.match.engine.phase !== 'game_over';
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
    if (message.t === 'leave') {
      if (member) this.release(member);
      this.port.drop(id, CLOSE.kicked);
      return;
    }
    if (!member?.approved) return;
    if (member.away) {
      this.welcomeBack(member);
      this.sendLobby();
    }
    if (message.t === 'sync') this.sendUpdate(member, [], true);
    else if (message.t === 'act') this.act(member, message.rev, message.action);
    else if (message.t === 'manage' && id === this.leader) this.manage(message.manage);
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
    if (!known) {
      const approved = id === this.leader;
      this.members.push({ id, name: this.freeName(name), approved, offlineAt: null, away: false });
    }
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
    const absent = this.absences();
    for (const to of this.members) {
      const isHost = to.id === this.leader;
      this.port.send(to.id, {
        t: 'lobby',
        approved: to.approved,
        isHost,
        playing: this.playing,
        seated: this.playerOf(to) !== null,
        away: to.away,
        code: to.approved && !this.playing ? this.code : null,
        absent: to.approved ? absent : [],
        // 還沒核准的人看不到房間裡有誰
        members: (to.approved ? this.members : [to]).map((m) => ({
          name: m.name,
          isMe: m === to,
          isHost: m.id === this.leader,
          approved: m.approved,
          online: m.offlineAt === null,
          id: isHost ? m.id : null,
        })),
      });
    }
  }

  private absences(): Absence[] {
    if (!this.playing) return [];
    return this.match!.seats.flatMap(({ name, ai, member }): Absence[] => {
      if (ai !== null) return [];
      const m = member === null ? undefined : this.member(member);
      if (!m || m.away) return [{ name, state: 'auto' }];
      return m.offlineAt === null ? [] : [{ name, state: 'offline' }];
    });
  }

  // ---------------------------------------------------------------- 房主
  private manage(m: Manage): void {
    if (m.op === 'approve') {
      const full = this.members.filter((x) => x.approved).length >= MAX_SEATS;
      const guest = this.member(m.id);
      if (!guest || guest.approved) return;
      if (full) {
        this.hint(this.leader, `最多 ${MAX_SEATS} 個人一起玩`);
        return;
      }
      guest.approved = true;
      this.sendLobby();
    } else if (m.op === 'remove') {
      const target = this.member(m.id);
      if (!target || m.id === this.leader) return;
      this.banned.push(m.id);
      this.release(target);
      this.port.drop(m.id, CLOSE.kicked);
    } else if (m.op === 'start') this.start(m.config, m.bots);
    else if (this.match?.engine.phase === 'round_over') {
      this.match.engine.startRound();
      this.commit();
    }
  }

  private start(config: GameConfig, bots: number): void {
    if (this.playing) return;
    const humans = this.members.filter((m) => m.approved && m.offlineAt === null);
    if (humans.length < 2) {
      this.hint(this.leader, '至少要 2 個人才能開始');
      return;
    }
    if (humans.length + bots > MAX_SEATS) {
      this.hint(this.leader, `連電腦在內，最多 ${MAX_SEATS} 個座位`);
      return;
    }
    const seats: TableSeat[] = [
      ...humans.map((m) => ({ name: m.name, ai: null, member: m.id })),
      ...rivals(bots, config.difficulty).map((seat) => ({ ...seat, member: null })),
    ];
    const clean = sanitizeConfig(config);
    const engine = new GameEngine(seatPlayers(seats), buildRules(clean), this.rng);
    this.match = { config: clean, seats, engine };
    for (const m of humans) m.away = false;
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
    const { member } = seats[engine.roster.indexOf(engine.players[index])];
    return member === null || (this.member(member)?.away ?? true);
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

  /** 下一次需要呼叫 tick 的時間；null 是不需要。 */
  get wakeAt(): number | null {
    const times: number[] = [];
    if (!this.paused && this.match?.engine.phase === 'playing') {
      if (this.moveAt !== null) times.push(this.moveAt);
      for (const m of this.members)
        if (m.offlineAt !== null && !m.away && this.playerOf(m)) times.push(m.offlineAt + STAND_IN_MS);
    }
    const lead = this.member(this.leader)?.offlineAt ?? null;
    if (lead !== null && this.heir(true)) times.push(lead + HANDOVER_MS);
    const deserted = this.desertedAt;
    if (deserted !== null) times.push(deserted);
    return times.length > 0 ? Math.min(...times) : null;
  }

  /** 打牌的人都斷線了，只剩等下一場的人：到這個時間就結束牌局。 */
  private get desertedAt(): number | null {
    if (!this.playing || this.paused) return null;
    const players = this.members.filter((m) => this.playerOf(m));
    if (players.some((m) => m.offlineAt === null)) return null;
    return Math.max(...players.map((m) => m.offlineAt!)) + HANDOVER_MS;
  }

  /** 到了 wakeAt 就呼叫；早一點或多呼叫幾次沒有關係。 */
  tick(): void {
    this.checkPresence();
    const e = this.match?.engine;
    if (e?.phase !== 'playing' || this.paused || this.moveAt === null || this.port.now() < this.moveAt)
      return;
    const seat = e.current;
    const { member } = this.match!.seats[e.roster.indexOf(e.players[seat])];
    const person = member === null ? undefined : this.member(member);
    // 連線看起來還在，但早就沒有心跳：手機鎖屏了
    if (person && !person.away && this.port.now() - this.port.heardAt(person.id) > QUIET_MS) {
      person.away = true;
      this.sendLobby();
      if (this.paused) return;
    }
    if (this.isAuto(seat)) autoMove(e, this.isAuto, this.rng);
    else {
      const ending = e.drawnCard !== null || e.comboRank !== null;
      this.hint(member!, ending ? '⏰ 時間到！自動結束回合' : '⏰ 時間到！自動抽牌', true);
      safeMove(e);
      if (!ending && e.current === seat && e.drawnCard) e.passTurn(seat); // 抽到能出的牌也不等了
    }
    this.commit();
  }

  /** 斷線太久的人由電腦代打，房主則換人。 */
  private checkPresence(): void {
    const now = this.port.now();
    let changed = false;
    for (const m of this.members) {
      if (m.offlineAt === null || m.away || now < m.offlineAt + STAND_IN_MS) continue;
      if (this.match?.engine.phase !== 'playing' || !this.playerOf(m)) continue;
      m.away = true;
      changed = true;
      if (this.isTurnOf(m)) this.schedule(false);
    }
    const lead = this.member(this.leader)?.offlineAt ?? null;
    if (lead !== null && now >= lead + HANDOVER_MS && this.heir(true)) {
      this.passLead(true);
      changed = true;
    }
    if (this.desertedAt !== null && now >= this.desertedAt) {
      this.match = null;
      changed = true;
    }
    if (changed) this.sendLobby();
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
      this.moveAt = null;
    } else if (this.isAuto(e.current)) {
      const delay = Math.max(AI_FLOOR_MS, thinkDelay(e, e.current, this.rng));
      this.deadline = null;
      const from = Math.max(this.readyAt, this.port.now());
      this.moveAt = from + (e.comboRank === null ? delay : Math.min(AI_COMBO_CAP_MS, delay));
    } else {
      // 同一回合連出或有人補喊，倒數不重來
      if (newTurn || this.deadline === null) this.deadline = this.readyAt + this.limitMs;
      this.moveAt = this.deadline;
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
    this.port.send(member.id, {
      t: 'update',
      rev: this.rev,
      full,
      events: eventsFor(e, me, events),
      view: wireView(e, me, config.mode),
      clock:
        this.deadline === null
          ? null
          : { leftMs: Math.max(0, this.deadline - this.port.now()), totalMs: this.limitMs },
      result: e.phase === 'playing' ? null : resultFor(e, me),
    });
  }

  private hint(id: string, text: string, timeout = false): void {
    this.port.send(id, { t: 'hint', text, timeout });
  }
}
