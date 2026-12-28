/** 牌桌畫面：把 TableView 畫出來，並依演出步驟播放飛牌、橫幅與台詞。 */
import type { Beat } from '../app/director';
import type { Settings } from '../app/storage';
import type { TableGame } from '../app/table-game';
import { MAX_BURST } from '../app/timing';
import { ME, type PlayerView, type TableView, type TurnClock } from '../app/view';
import { PROFILES } from '../game/ai';
import {
  type Card,
  COLOR_NAME,
  cardName,
  PLAYABLE_COLORS,
  type PlayableColor,
  sortHand,
} from '../game/cards';
import { pickQuip, quipCue, TUTOR } from '../game/characters';
import type { EventKind } from '../game/engine';
import { Rng } from '../game/rng';
import { pickRuleTip } from '../game/tips';
import type { Absence } from '../net/protocol';
import { avatarEl } from './avatar';
import { cardEl, cardSvg, HEX, MARK } from './card';
import { button, type DialogHandle, h, openDialog, span } from './dom';
import { Fx } from './fx';
import type { Sound } from './sound';

const DANGER = new Set<EventKind>(['penalty', 'stack', 'caught', 'eliminated']);
const LOG_LIMIT = 200;
/** 每張牌至少露出這麼寬（px）才好點；不夠就分成兩排。 */
const MIN_STRIP = 40;
/** 倒數剩幾秒開始滴答；最後三秒音調變高。 */
const TICK_FROM = 5;

interface Seat {
  el: HTMLElement;
  count: HTMLElement;
  score: HTMLElement;
  quip: HTMLElement;
  absent: HTMLElement;
  catchBtn: HTMLButtonElement;
  quipTimer?: number;
}

export class TableScreen {
  readonly el: HTMLElement;
  private readonly rng = new Rng();
  private readonly title = span('round-info');
  private readonly seatsEl = h('div', { class: 'seats' });
  private readonly deck: HTMLElement;
  private readonly deckCount = span('deck-count');
  private readonly discard = h('div', { class: 'discard', 'aria-label': '棄牌堆', role: 'img' });
  private readonly ring = h('div', { class: 'ring', 'aria-hidden': 'true' });
  private readonly colorDot = span('dot');
  private readonly colorText = span('color-text');
  private readonly pending = span('pending');
  private readonly status = h('div', { class: 'status', role: 'status' });
  private readonly statusText = span('status-text');
  private readonly clock = span('clock');
  private readonly hand = h('div', { class: 'hand' });
  private readonly drawBtn: HTMLButtonElement;
  private readonly passBtn: HTMLButtonElement;
  private readonly challengeBtn: HTMLButtonElement;
  private readonly lastBtn: HTMLButtonElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly sortBtn: HTMLButtonElement;
  private readonly banner = h('div', { class: 'banner', role: 'status' });
  private readonly hint = h('div', { class: 'hint', role: 'alert' });
  private readonly log = h('ol', { class: 'log', 'aria-label': '對戰紀錄' });
  private readonly fx = new Fx();
  private readonly center: HTMLElement;
  private readonly flights = h('div', { class: 'flights', 'aria-hidden': 'true' });
  private readonly seats = new Map<string, Seat>();
  private readonly cards = new Map<number, HTMLElement>();
  private view: TableView | null = null;
  /** 多人連線時不在的人，以暱稱對應座位。 */
  private absent = new Map<string, Absence['state']>();
  private choice: DialogHandle | null = null;
  private combo = { player: -1, count: 0 };
  private bannerTimer = 0;
  private hintTimer = 0;
  private clockTimer = 0;
  /** 最近一次滴答時的剩餘秒數。 */
  private lastTick = 0;
  /** 觸控確認模式下，目前選取、等待再點一次的牌。 */
  private armedUid: number | null = null;
  private lastPointerType = '';

  constructor(
    private readonly game: TableGame,
    private readonly settings: Settings,
    private readonly sound: Sound,
    private readonly actions: { pause: () => void; saveSettings: () => void },
  ) {
    this.deck = cardEl(null, 'button');
    this.deck.classList.add('deck');
    this.deck.setAttribute('aria-label', '抽牌');
    this.deck.addEventListener('click', () => game.draw());
    this.drawBtn = button('抽牌', 'green', () => game.draw());
    this.passBtn = button('結束回合', 'blue', () => game.pass());
    this.challengeBtn = button('🤨 質疑 +4', 'yellow', () => game.challenge());
    this.lastBtn = button('最後一張！', 'red', () => game.lastCard(), { class: 'last' });
    this.muteBtn = button('', 'white', () => this.toggleMute(), { class: 'icon' });
    this.sortBtn = button('', 'white', () => this.toggleSort(), { class: 'icon' });
    this.status.append(
      this.clock,
      avatarEl({ name: TUTOR.name, isHuman: false }, 'coach'), // 教學時由小老師說話
      this.statusText,
    );
    const icon = (text: string, label: string, fn: () => void) =>
      button(text, 'white', fn, { class: 'icon', 'aria-label': label, title: label });

    this.center = h(
      'section',
      { class: 'center', 'aria-label': '牌堆' },
      h('div', { class: 'pile' }, this.deck, this.deckCount),
      h('div', { class: 'pile' }, this.ring, this.discard),
      h('div', { class: 'info' }, h('div', { class: 'color' }, this.colorDot, this.colorText), this.pending),
    );

    this.el = h(
      'main',
      { class: 'table' },
      h(
        'header',
        { class: 'topbar' },
        this.title,
        h(
          'div',
          { class: 'tools' },
          this.sortBtn,
          icon('📜', '對戰紀錄 (L)', () => this.toggleLog()),
          this.muteBtn,
          icon('⏸', '暫停 (Esc)', actions.pause),
        ),
      ),
      this.seatsEl,
      this.center,
      this.status,
      this.hand,
      h('div', { class: 'actions' }, this.challengeBtn, this.drawBtn, this.passBtn, this.lastBtn),
      this.log,
      this.flights,
      this.fx.el,
      this.banner,
      this.hint,
    );

    game.director.onCommit = (v) => this.commit(v);
    game.director.onBeat = (b) => this.onBeat(b);
    game.onHint = (t) => this.showHint(t);
    game.onClock = (c) => this.showClock(c);
    game.onTimeout = () => this.closeChoice();
    // 點擊手牌以外的區域時取消觸控預選
    this.el.addEventListener('pointerdown', (ev) => {
      if (this.armedUid !== null && !(ev.target instanceof Element && ev.target.closest('.hand .card')))
        this.disarm();
    });
    new ResizeObserver(() => this.layoutHand()).observe(this.hand);
    this.syncTools();
  }

  /** 開新的一場前清空畫面。 */
  reset(): void {
    this.disarm();
    this.closeChoice();
    this.view = null;
    this.combo = { player: -1, count: 0 };
    this.seats.clear();
    this.cards.clear();
    for (const el of [this.seatsEl, this.hand, this.discard, this.log, this.flights]) el.replaceChildren();
    this.fx.clear();
    this.banner.classList.remove('show');
    clearTimeout(this.hintTimer);
    this.hint.classList.remove('show', 'coach');
    this.showClock(null);
  }

  /** 回主選單前收起選擇視窗；牌局保留。 */
  closeForMenu(): void {
    this.disarm();
    if (!this.choice) return;
    this.closeChoice();
    this.game.cancelPlay();
  }

  // ---------------------------------------------------------------- 盤面
  private commit(v: TableView): void {
    this.view = v;
    const me = v.players[ME];
    this.el.classList.toggle('tutorial', v.tutorial !== null);
    this.title.textContent = v.tutorial
      ? `📖 教學 ${v.tutorial.step} / ${v.tutorial.total}`
      : v.mode === 'single'
        ? '🎯 一局定勝負'
        : v.mode === 'elimination'
          ? `💥 淘汰賽・第 ${v.roundNo} 局・剩 ${v.players.length - (v.spectating ? 1 : 0)} 人`
          : `${v.mode === 'quick' ? '⚡ ' : ''}第 ${v.roundNo} 局・你 ${me.score} / ${v.targetScore} 分`;
    this.el.classList.toggle('my-turn', v.myTurn);
    this.el.classList.toggle('danger', v.pendingDraw > 0);

    this.renderSeats(v.players.slice(1), v.mode !== 'single' && !v.tutorial);
    this.deckCount.textContent = `剩 ${v.deckCount} 張`;
    this.deck.classList.toggle('glow', v.canDraw);
    this.discard.replaceChildren(
      ...v.discard.map((c) => {
        const el = cardEl(c);
        el.style.rotate = `${((c.uid * 47) % 29) - 14}deg`;
        return el;
      }),
    );
    const color = v.currentColor;
    if (color) {
      this.el.style.setProperty('--current', HEX[color]);
      this.colorDot.textContent = this.settings.colorBlind ? MARK[color] : '';
      this.colorText.textContent = `${COLOR_NAME[color]}色`;
      this.discard.setAttribute('aria-label', `棄牌堆，目前顏色${COLOR_NAME[color]}`);
    }
    this.ring.classList.toggle('reverse', v.direction < 0);
    this.pending.textContent = v.pendingDraw ? `+${v.pendingDraw}` : '';

    this.drawBtn.disabled = !v.canDraw;
    this.drawBtn.textContent = v.myTurn && v.pendingDraw ? `抽 ${v.pendingDraw} 張` : '抽牌';
    this.passBtn.disabled = !v.canPass;
    this.passBtn.textContent = v.inCombo ? '完成出牌' : '結束回合';
    this.challengeBtn.hidden = !v.canChallenge;
    this.lastBtn.textContent = v.canCatch ? '抓！沒喊' : '最後一張！';
    this.lastBtn.classList.toggle('pulse', v.lastHint || v.canCatch);
    if (this.armedUid !== null && (v.phase !== 'playing' || !v.usable.has(this.armedUid))) this.disarm();
    this.renderStatus();
    this.renderHand();
    this.showRuleTip();
  }

  private renderStatus(): void {
    const armed = this.view?.hand.find((c) => c.uid === this.armedUid);
    this.statusText.textContent = armed ? `再點一次，出${cardName(armed)}` : (this.view?.statusText ?? '');
  }

  private renderSeats(players: PlayerView[], scored: boolean): void {
    const names = new Set(players.map((p) => p.name));
    for (const [name, seat] of this.seats) {
      if (!names.has(name)) {
        seat.el.remove();
        this.seats.delete(name);
      }
    }
    players.forEach((p, i) => {
      let seat = this.seats.get(p.name);
      if (!seat) {
        const catchBtn = button('抓！', 'red', () => this.game.lastCard(), { class: 'catch' });
        seat = {
          el: h('div'),
          count: span('count'),
          score: span('score'),
          quip: span('quip'),
          absent: span('absent'),
          catchBtn,
        };
        const level = span(`level ${p.difficulty}`, PROFILES[p.difficulty].label);
        seat.el.append(
          h('div', { class: 'face' }, avatarEl(p), seat.count),
          h(
            'div',
            { class: 'who' },
            span('name', p.name),
            h('div', { class: 'meta' }, !p.isHuman && level, seat.score),
          ),
          catchBtn,
          seat.absent,
          seat.quip,
        );
        this.seats.set(p.name, seat);
        this.seatsEl.append(seat.el);
      }
      seat.el.className = `seat${p.isCurrent ? ' current' : ''}${p.cardCount === 1 ? ' one' : ''}`;
      const offset = i - (players.length - 1) / 2;
      seat.el.style.setProperty('--arc', String(offset * offset));
      seat.count.textContent = String(p.cardCount);
      seat.count.setAttribute('aria-label', `${p.cardCount} 張牌`);
      seat.score.textContent = `${p.score} 分`;
      seat.score.hidden = !scored; // 一局定勝負與教學不計分
      seat.catchBtn.hidden = !p.vulnerable;
    });
    this.renderAbsent();
  }

  setAbsent(list: readonly Absence[]): void {
    this.absent = new Map(list.map(({ name, state }) => [name, state]));
    this.renderAbsent();
  }

  private renderAbsent(): void {
    for (const [name, seat] of this.seats) {
      const state = this.absent.get(name);
      seat.absent.hidden = !state;
      seat.absent.textContent = state === 'auto' ? '🤖 代打' : state ? '📵 斷線' : '';
    }
  }

  private renderHand(): void {
    const v = this.view;
    if (!v) return;
    const sorted = sortHand(v.hand, this.settings.sortMode);
    const alive = new Set(sorted.map((c) => c.uid));
    for (const [uid, el] of this.cards) {
      if (!alive.has(uid)) {
        el.remove();
        this.cards.delete(uid);
      }
    }
    let shortcut = 0;
    for (const card of sorted) {
      let el = this.cards.get(card.uid);
      if (!el) {
        el = cardEl(card, 'button');
        el.append(span('key'));
        el.addEventListener('pointerdown', (ev) => {
          this.lastPointerType = ev.pointerType;
        });
        el.addEventListener('click', () => this.onCardClick(card.uid));
        this.cards.set(card.uid, el);
      }
      const usable = v.usable.has(card.uid);
      if (usable) shortcut += 1;
      el.classList.toggle('usable', usable);
      el.classList.toggle('dim', v.myTurn && !usable);
      el.dataset.uid = String(card.uid);
      el.querySelector('.key')!.textContent = usable && shortcut <= 9 ? String(shortcut) : '';
      if (usable && shortcut <= 9) el.dataset.shortcut = String(shortcut);
      else delete el.dataset.shortcut;
    }
    // 只在順序改變時搬動節點，保留鍵盤焦點
    sorted.forEach((card, i) => {
      const el = this.cards.get(card.uid)!;
      if (this.hand.children[i] !== el) this.hand.insertBefore(el, this.hand.children[i] ?? null);
    });
    this.layoutHand();
  }

  /** 扇形排列；窄螢幕牌太多時分成兩排，讓每張都點得到。 */
  private layoutHand(): void {
    const els = [...this.hand.children] as HTMLElement[];
    if (!els.length) return;
    const width = this.hand.clientWidth;
    const cardW = els[0].offsetWidth;
    const cardH = els[0].offsetHeight;
    const tiltOf = (n: number) => Math.min(3.2, 16 / n) * (width < 600 ? 0.6 : 1);
    const step = (n: number) => {
      if (n <= 1) return 0;
      // 最外側的牌會向外傾斜，兩邊預留空間
      const lean = Math.sin((((n - 1) / 2) * tiltOf(n) * Math.PI) / 180) * cardH;
      return Math.min(cardW * 0.82, (width - cardW - 2 * lean) / (n - 1));
    };
    const rows = this.hand.clientHeight > cardH * 1.5 && step(els.length) < MIN_STRIP ? 2 : 1;
    const perRow = Math.ceil(els.length / rows);
    els.forEach((el, i) => {
      const row = Math.floor(i / perRow);
      const n = Math.min(perRow, els.length - row * perRow);
      const offset = (i % perRow) - (n - 1) / 2;
      const angle = rows > 1 ? 0 : offset * tiltOf(n);
      const x = width / 2 + offset * step(n) - cardW / 2;
      const y = angle ** 2 * 0.12 - (rows - 1 - row) * cardH * 0.52;
      el.style.transform = `translate(${x}px, ${y}px) rotate(${angle}deg)`;
      el.style.zIndex = String(i);
    });
  }

  // ---------------------------------------------------------------- 演出
  private get motion(): boolean {
    return !this.settings.reducedMotion;
  }

  private onBeat(b: Beat): void {
    const ev = b.event;
    if (b.achievement) {
      const a = b.achievement;
      this.addLog(`🏅 解鎖成就：${a.icon} ${a.title} — ${a.desc}`, 'round_end');
      if (!b.instant) {
        this.showBanner(`🏅 成就解鎖：${a.title}！`);
        this.sound.play('achievement');
      }
    }
    if (!ev) return;
    this.addLog(ev.text, ev.kind);
    const comboCount = this.trackCombo(ev.kind, ev.player);
    if (b.instant) return;
    const flightMs = b.durationMs * 0.75;
    const burst = Math.min(ev.count, MAX_BURST); // 沒牌可抽時是 0
    const each = burst > 1 ? flightMs * 0.6 : flightMs;
    const gap = burst > 1 ? (flightMs - each) / (burst - 1) : 0;
    this.sound.playEvent(ev, {
      human: ME,
      players: this.view?.players.length ?? 2,
      combo: comboCount,
      land: this.motion ? flightMs / 1000 : 0,
      burst: { count: burst, gap: gap / 1000 },
    });
    const name = this.view?.players[ev.player ?? -1]?.name ?? '';
    if (comboCount >= 2) this.stamp(`COMBO ×${comboCount}`, name, comboCount >= 3 ? HEX.red : HEX.yellow);
    else if (ev.kind === 'jump_in') this.stamp('插隊！', name, HEX.blue);
    else if (ev.toast) this.showBanner(ev.toast, DANGER.has(ev.kind));

    const cue = quipCue(ev);
    if (cue && cue.speaker !== ME) {
      const quip = pickQuip(this.view?.players[cue.speaker]?.name ?? '', cue.kind, this.rng);
      if (quip) this.say(cue.speaker, quip);
    }

    if ((ev.kind === 'play' || ev.kind === 'jump_in') && ev.card) {
      const mine = ev.player === ME ? this.cards.get(ev.card.uid) : undefined;
      const from = mine ?? this.anchor(ev.player);
      this.fly(ev.card, from, this.discard, flightMs, 0, true);
      if (this.motion) {
        const wild = ev.card.color === 'wild';
        const color = wild ? '#fff' : HEX[ev.card.color];
        this.fx.burst(this.discard, color, wild ? 20 : 12, 650 / this.settings.animSpeed, flightMs);
      }
      if (mine) {
        mine.style.visibility = 'hidden'; // 落地後盤面更新時整張移除
        delete mine.dataset.shortcut;
      }
    } else if (ev.kind === 'draw' || ev.kind === 'penalty' || ev.kind === 'caught') {
      const who = ev.target ?? ev.player;
      const mine = who === ME && ev.card ? this.cards.get(ev.card.uid) : undefined;
      for (let i = 0; i < burst; i++) {
        const last = i === burst - 1;
        this.fly(last && mine ? ev.card : null, this.deck, mine ?? this.anchor(who), each, i * gap);
      }
      if (mine && this.motion) {
        mine.style.visibility = 'hidden';
        window.setTimeout(() => {
          mine.style.visibility = '';
        }, flightMs);
      }
    }
    if (ev.kind === 'eliminated' || ev.kind === 'caught' || (ev.kind === 'penalty' && ev.count >= 4))
      this.shake();
  }

  private trackCombo(kind: EventKind, player: number | null): number {
    if (kind === 'play' || kind === 'jump_in') {
      this.combo =
        kind === 'play' && this.combo.player === player
          ? { player: player!, count: this.combo.count + 1 }
          : { player: player ?? -1, count: 1 };
      return this.combo.count;
    }
    if (kind === 'turn' || kind === 'round_start') this.combo = { player: -1, count: 0 };
    return 0;
  }

  private seatOf(index: number): Seat | undefined {
    const p = this.view?.players[index];
    return p && this.seats.get(p.name);
  }

  private anchor(index: number | null): Element {
    if (index === null || index === ME) return this.hand;
    return this.seatOf(index)?.el ?? this.seatsEl;
  }

  private fly(card: Card | null, from: Element, to: Element, ms: number, delay: number, spin = false): void {
    if (!this.motion || ms < 30) return;
    const el = cardEl(card);
    this.flights.append(el);
    const w = el.offsetWidth;
    const at = (target: Element) => {
      const r = target.getBoundingClientRect();
      return [r.left + r.width / 2 - w / 2, r.top + r.height / 2 - w * 0.75];
    };
    const [x0, y0] = at(from);
    const [x1, y1] = at(to);
    const turn = spin ? (((card?.uid ?? 0) * 47) % 29) - 14 : 0;
    el.animate(
      [
        { transform: `translate(${x0}px, ${y0}px)`, opacity: 1 },
        {
          transform: `translate(${(x0 + x1) / 2}px, ${(y0 + y1) / 2 - 46}px) scale(1.14) rotate(${turn / 2}deg)`,
          opacity: 1,
        },
        { transform: `translate(${x1}px, ${y1}px) rotate(${turn}deg)`, opacity: 1 },
      ],
      { duration: ms, delay, easing: 'cubic-bezier(.3,.6,.4,1)' },
    ).onfinish = () => el.remove();
  }

  /** 大字印章；減少動態效果時改用一般橫幅。 */
  private stamp(text: string, name: string, color: string): void {
    if (this.motion) this.fx.stamp(this.center, text, name, color, 1000 / this.settings.animSpeed);
    else this.showBanner(`${text} ${name}`);
  }

  private shake(): void {
    if (!this.motion) return;
    const x = (n: number) => ({ transform: `translateX(${n}px)` });
    this.el.animate([x(0), x(10), x(-8), x(5), x(-3), x(0)], { duration: 300 });
  }

  private say(index: number, text: string): void {
    const seat = this.seatOf(index);
    if (!seat) return;
    seat.quip.textContent = text;
    seat.quip.classList.add('show');
    clearTimeout(seat.quipTimer);
    seat.quipTimer = window.setTimeout(() => seat.quip.classList.remove('show'), 1900);
  }

  private showBanner(text: string, danger = false): void {
    this.banner.textContent = text;
    this.banner.classList.toggle('danger', danger);
    this.banner.classList.remove('show');
    void this.banner.offsetWidth; // 重新觸發進場動畫
    this.banner.classList.add('show');
    clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => this.banner.classList.remove('show'), 1100);
  }

  showHint(text: string): void {
    this.sound.play('deny');
    this.hint.textContent = text;
    this.hint.classList.remove('coach');
    this.hint.classList.add('show');
    clearTimeout(this.hintTimer);
    this.hintTimer = window.setTimeout(() => this.hint.classList.remove('show'), 2200);
  }

  /** 第一次遇到進階規則時提示一次；牌桌不在畫面上（例如在主選單還原存檔）就先不提示。 */
  showRuleTip(): void {
    const tip = this.view && this.el.isConnected && pickRuleTip(this.view, this.settings.seenTips);
    if (!tip) return;
    this.settings.seenTips.push(tip.id);
    this.actions.saveSettings();
    this.showCoachTip(tip.text);
  }

  showCoachTip(text: string): void {
    this.hint.textContent = text;
    this.hint.classList.add('coach', 'show');
    clearTimeout(this.hintTimer);
    this.hintTimer = window.setTimeout(() => this.hint.classList.remove('show', 'coach'), 4800);
  }

  private showClock(c: TurnClock | null): void {
    clearInterval(this.clockTimer);
    this.clock.hidden = c === null;
    if (!c) {
      this.lastTick = 0;
      return;
    }
    const end = Date.now() + c.leftMs;
    const tick = () => {
      const left = c.running ? Math.max(0, end - Date.now()) : c.leftMs;
      const seconds = Math.ceil(left / 1000);
      if (c.running && !c.quiet && seconds !== this.lastTick && seconds > 0) {
        this.lastTick = seconds;
        if (seconds <= TICK_FROM) this.sound.play('tick', { rate: seconds <= 3 ? 1.5 : 1 });
      }
      this.clock.textContent = String(seconds);
      this.clock.style.setProperty('--left', `${(left / c.totalMs) * 360}deg`);
      this.clock.classList.toggle('urgent', !c.quiet && left <= 3000);
    };
    tick();
    if (c.running) this.clockTimer = window.setInterval(tick, 100);
  }

  private addLog(text: string, kind: EventKind): void {
    this.log.append(h('li', { class: kind }, text));
    while (this.log.children.length > LOG_LIMIT) this.log.firstElementChild!.remove();
    this.log.scrollTop = this.log.scrollHeight;
  }

  // ---------------------------------------------------------------- 操作
  private onCardClick(uid: number): void {
    const touch = this.lastPointerType === 'touch';
    this.lastPointerType = '';
    if (this.choice) return;
    // 用最新狀態判斷：牌還在飛時畫面是舊的。插隊要搶快，維持點一下就出
    const now = this.game.view();
    if (this.settings.touchConfirm && touch && now?.myTurn && now.usable.has(uid)) {
      if (this.armedUid === uid) {
        this.disarm();
        this.playCard(uid);
      } else {
        this.arm(uid);
      }
      return;
    }
    this.disarm();
    this.playCard(uid);
  }

  private arm(uid: number): void {
    this.armedUid = uid;
    for (const [id, el] of this.cards) {
      const selected = id === uid;
      el.classList.toggle('armed', selected);
      if (selected) el.setAttribute('aria-pressed', 'true');
      else el.removeAttribute('aria-pressed');
    }
    this.renderStatus();
    this.sound.play('button');
  }

  private disarm(): void {
    if (this.armedUid === null) return;
    const prev = this.cards.get(this.armedUid);
    this.armedUid = null;
    if (prev) {
      prev.classList.remove('armed');
      prev.removeAttribute('aria-pressed');
    }
    this.renderStatus();
  }

  private playCard(uid: number): void {
    if (this.choice) return;
    const req = this.game.preparePlay(uid);
    if (!req) return;
    const pickTarget = (color: PlayableColor | null) => {
      if (!req.needsTarget) {
        this.game.play(req.card, color);
        return;
      }
      const others = this.game.view()!.players.slice(1);
      this.ask(
        '🔄 和誰交換手牌？',
        others.map((p) => ({
          label: `${p.name}（${p.cardCount} 張）`,
          tone: 'white' as const,
          value: p.index,
        })),
        (target) => this.game.play(req.card, color, target),
      );
    };
    if (!req.needsColor) {
      pickTarget(null);
      return;
    }
    this.ask(
      '🎨 選一個顏色',
      PLAYABLE_COLORS.map((c) => ({ label: `${MARK[c]} ${COLOR_NAME[c]}`, tone: c, value: c })),
      pickTarget,
      'colors',
    );
  }

  private ask<T>(
    title: string,
    options: { label: string; tone: 'red' | 'yellow' | 'green' | 'blue' | 'white'; value: T }[],
    done: (value: T) => void,
    cls = '',
  ): void {
    const cancel = () => {
      this.closeChoice();
      this.game.cancelPlay();
    };
    const buttons = options.map((o, i) =>
      button(
        o.label,
        o.tone,
        () => {
          this.closeChoice();
          done(o.value);
        },
        { 'data-key': i + 1 },
      ),
    );
    this.choice = openDialog(
      { title, class: `choice ${cls}`, onEscape: cancel },
      h('div', { class: 'options' }, ...buttons),
      button('取消', 'white', cancel),
    );
  }

  private closeChoice(): void {
    this.disarm();
    this.choice?.close();
    this.choice = null;
  }

  syncTools(): void {
    const { muted, sortMode, colorBlind } = this.settings;
    if (!this.settings.touchConfirm) this.disarm();
    this.deck.innerHTML = cardSvg(null); // 牌背可能換過
    this.muteBtn.textContent = muted ? '🔇' : '🔊';
    this.muteBtn.setAttribute('aria-label', muted ? '開啟音效 (M)' : '靜音 (M)');
    this.sortBtn.textContent = sortMode === 'color' ? '🎨' : '🔢';
    const label = `手牌排序：${sortMode === 'color' ? '依顏色' : '依數字'} (S)`;
    this.sortBtn.setAttribute('aria-label', label);
    this.sortBtn.title = label;
    document.body.classList.toggle('color-blind', colorBlind);
    document.body.classList.toggle('reduced-motion', !this.motion);
    this.game.director.speed = this.settings.animSpeed;
    this.sound.configure(this.settings.volume, muted);
  }

  private toggleMute(): void {
    this.settings.muted = !this.settings.muted;
    this.syncTools();
    this.actions.saveSettings();
  }

  private toggleSort(): void {
    this.disarm();
    this.settings.sortMode = this.settings.sortMode === 'color' ? 'rank' : 'color';
    this.syncTools();
    this.actions.saveSettings();
    this.renderHand();
  }

  private toggleLog(): void {
    this.log.classList.toggle('open');
    this.log.scrollTop = this.log.scrollHeight;
  }

  /** 牌桌快捷鍵；回傳是否處理了這個按鍵。 */
  handleKey(key: string): boolean {
    const v = this.view;
    if (!v) return false;
    this.disarm();
    if (/^[1-9]$/.test(key)) {
      this.hand.querySelector<HTMLElement>(`[data-shortcut="${key}"]`)?.click();
      return true;
    }
    const action: Record<string, () => void> = {
      ' ': () => void (v.canDraw ? this.game.draw() : v.canPass && this.game.pass()),
      enter: () => void (v.canPass && this.game.pass()),
      u: () => void this.game.lastCard(),
      c: () => void (v.canChallenge && this.game.challenge()),
      f: () => this.game.director.fastForward(),
      l: () => this.toggleLog(),
      m: () => this.toggleMute(),
      s: () => this.toggleSort(),
      escape: this.actions.pause,
    };
    const run = action[key.toLowerCase()];
    run?.();
    return run !== undefined;
  }
}
