/** 連線測試頁（nettest.html）：在家裡或教室確認中繼站連不連得上。不含遊戲，也不放進主選單。 */
import './lab.css';
import './nettest.css';
import qrcode from 'qrcode-generator';
import {
  createSealer,
  type Invite,
  inviteLink,
  newRoom,
  newToken,
  readInvite,
  type Sealer,
} from './net/invite';
import { RelayTransport, relayReachable, relayUrl } from './net/relay';
import type { LinkState } from './net/transport';
import {
  deviceKind,
  emptyReport,
  LIMIT_MS,
  parseReport,
  type Report,
  reportLines,
  reportText,
  TRIALS,
} from './net/trial';
import { CLOSE, HOST, MAX_GUESTS } from './net/wire';
import { button, h } from './ui/dom';

/** 重新整理後可以接回；關掉分頁就消失。 */
interface Session extends Invite {
  role: 'host' | 'guest';
  key: string;
  /** 房主：依加入順序替裝置編號。 */
  guests: string[];
  report: Report;
}

const SESSION_KEY = 'hue-party:nettest:v1';
const VENUES = ['家用 Wi-Fi', '學校 Wi-Fi', '手機熱點', '不同網路（Wi-Fi 和 4G／5G）'];
const ECHO_MS = 5000;
/** 離開畫面太短不算鎖屏測試。 */
const AWAY_MS = 5000;

const CLOSED_TEXT: Record<number, string> = {
  [CLOSE.badRequest]: '中繼站看不懂這個請求，請重新整理。',
  [CLOSE.replaced]: '這個測試已經在另一個分頁開啟。',
  [CLOSE.full]: `房間滿了，最多 ${MAX_GUESTS} 台裝置加入。`,
  [CLOSE.kicked]: '房主把這台裝置移出房間了。',
  [CLOSE.idle]: '太久沒有動作，房間關閉了。',
  [CLOSE.tooFast]: '訊息送得太快，被中繼站中斷了。',
};

const stage = document.querySelector<HTMLElement>('#stage')!;
const page = location.origin + location.pathname;
const relay = relayUrl();

function loadSession(): Session | null {
  try {
    return JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? 'null');
  } catch {
    return null;
  }
}
const save = (session: Session) => sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));

const newSession = (role: Session['role'], invite: Invite, key: string): Session => ({
  role,
  room: invite.room,
  secret: invite.secret,
  key,
  guests: [],
  report: emptyReport(deviceKind(navigator.userAgent, navigator.maxTouchPoints)),
});

/** 找出連不上的可能原因。 */
async function diagnose(code?: number): Promise<string> {
  if (!navigator.onLine) return '這台裝置沒有網路。';
  if (code === CLOSE.busy) return '中繼站正在忙，或今天的免費用量用完了。會自動再試。';
  return (await relayReachable(relay))
    ? '中繼站的網頁打得開，但即時連線（WebSocket）接不通，可能被這個網路擋住了。會自動再試。'
    : '連不到中繼站，這個網路可能擋住了 workers.dev。會自動再試。';
}

function statusLine() {
  const el = h('p', { class: 'link-state', role: 'status' });
  /** 診斷要花幾秒，期間若狀態又變了就不要蓋掉新的。 */
  let turn = 0;
  const set = (text: string, tone: '' | 'good' | 'bad' = '') => {
    turn += 1;
    if (el.textContent !== text) el.textContent = text;
    el.className = `link-state ${tone}`;
  };
  const link = (state: LinkState, code?: number) => {
    if (state === 'closed') set(`⛔ ${CLOSED_TEXT[code ?? 0] ?? '已離開。'}`, 'bad');
    else if (state === 'connecting' && !el.textContent) set('⏳ 連線中…');
    else if (state === 'offline') {
      set('⚠️ 連線中斷，正在找原因並重連…', 'bad');
      const mine = turn;
      void diagnose(code).then((why) => mine === turn && set(`⚠️ ${why}`, 'bad'));
    }
  };
  return { el, set, link };
}

function resultTools(devices: () => { name: string; report: Report }[]) {
  const venue = h('select', { id: 'venue' }, ...VENUES.map((name) => h('option', {}, name)));
  const reply = h('div', { 'aria-live': 'polite' });
  const copy = button('📋 複製測試結果', 'yellow', async () => {
    const text = reportText(venue.value, new Date().toLocaleString('zh-TW'), devices());
    try {
      await navigator.clipboard.writeText(text);
      reply.replaceChildren('✅ 複製好了。');
    } catch {
      const box = h('textarea', { readonly: true, 'aria-label': '測試結果' });
      box.value = text;
      reply.replaceChildren('不能自動複製，請自己選取下面的文字：', box);
      box.select();
    }
  });
  return [
    h('label', { for: 'venue' }, '現在用的是哪一種網路？'),
    venue,
    h('div', { class: 'row' }, copy),
    reply,
  ];
}

const leave = () => {
  sessionStorage.removeItem(SESSION_KEY);
  location.replace(page);
};

const reportList = (report: Report) => h('ul', {}, ...reportLines(report).map((line) => h('li', {}, line)));

function qrImage(text: string): SVGSVGElement {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  let path = '';
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) if (qr.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
  const make = (tag: string, props: Record<string, string>) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(props)) el.setAttribute(key, value);
    return el;
  };
  // 四周留白是 QR code 規格的一部分，沒有就可能掃不到
  const box = `-4 -4 ${size + 8} ${size + 8}`;
  const svg = make('svg', { class: 'qr', viewBox: box, role: 'img', 'aria-label': '加入測試的 QR code' });
  svg.append(
    make('rect', { x: '-4', y: '-4', width: `${size + 8}`, height: `${size + 8}`, fill: '#fff' }),
    make('path', { d: path, fill: '#000', 'shape-rendering': 'crispEdges' }),
  );
  return svg as SVGSVGElement;
}

/** 房主的螢幕暗掉會讓全部的人斷線。 */
function keepAwake(): void {
  const lock = () => {
    if (document.visibilityState === 'visible') void navigator.wakeLock?.request('screen').catch(() => {});
  };
  document.addEventListener('visibilitychange', lock);
  lock();
}

function onWake(run: () => void): void {
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && run());
  addEventListener('online', run);
}

function hostPage(session: Session, sealer: Sealer): void {
  const devices = new Map<string, { online: boolean; report: Report | null; note: string }>();
  const nameOf = (id: string) => `裝置 ${session.guests.indexOf(id) + 1}`;
  const status = statusLine();
  const list = h('div', { id: 'devices' });
  const link = inviteLink(page, session);
  const copied = h('span', { 'aria-live': 'polite' });
  const copyLink = button('🔗 複製連結', 'white', () => {
    navigator.clipboard.writeText(link).then(
      () => copied.replaceChildren('✅ 複製好了。'),
      () => copied.replaceChildren(h('a', { href: link }, '長按這裡複製連結')),
    );
  });

  const draw = () => {
    const online = [...devices.values()].filter((d) => d.online).length;
    status.set(`✅ 房間開好了，現在有 ${online} 台裝置連著。`, 'good');
    list.replaceChildren(
      ...[...devices].map(([id, { online, report, note }]) =>
        h(
          'div',
          { class: 'device' },
          h('b', {}, `${online ? '🟢 連線中' : '⚪ 已離線'}　${nameOf(id)}`, report && `・${report.device}`),
          note && h('p', {}, note),
          report && reportList(report),
        ),
      ),
    );
    if (devices.size === 0) list.replaceChildren(h('p', {}, '還沒有裝置加入。'));
  };

  const transport = new RelayTransport({
    url: relay,
    room: session.room,
    role: 'host',
    key: session.key,
    sealer,
    onState: (state, code) => {
      status.link(state, code);
      if (state === 'online') {
        // 重新連上時，中繼站會再說一次誰還在
        for (const device of devices.values()) device.online = false;
        draw();
      }
    },
    onPeer: (id, on) => {
      if (!session.guests.includes(id)) {
        session.guests.push(id);
        save(session);
      }
      devices.set(id, { report: null, note: '', ...devices.get(id), online: on });
      if (on) transport.send(id, { t: 'hello', name: nameOf(id) });
      draw();
    },
    onMessage: (from, message) => {
      const { t, n, report } = (message ?? {}) as Record<string, unknown>;
      if (t === 'echo' && typeof n === 'number') transport.send(from, { t: 'echo', n });
      const device = devices.get(from);
      const parsed = t === 'report' ? parseReport(report) : null;
      if (!device || !parsed) return;
      device.report = parsed;
      draw();
    },
    onUnreadable: (from) => {
      const device = devices.get(from);
      if (!device) return;
      device.note = '⚠️ 這台裝置的加入網址不完整，請重新掃描 QR code。';
      draw();
    },
  });
  onWake(() => transport.wake());
  keepAwake();

  stage.replaceChildren(
    status.el,
    h(
      'section',
      {},
      h('h2', {}, '1. 讓其他裝置加入'),
      h('p', {}, '用手機或平板的相機掃描。沒有相機的電腦，請用連結加入。'),
      qrImage(link),
      h('div', { class: 'row' }, copyLink, copied),
    ),
    h(
      'section',
      {},
      h('h2', {}, '2. 看結果'),
      h('p', {}, '測試時請讓這一頁一直開著，不要鎖定螢幕。'),
      list,
      ...resultTools(() =>
        [...devices].flatMap(([id, { report }]) => (report ? [{ name: nameOf(id), report }] : [])),
      ),
    ),
    h('div', { class: 'row' }, button('結束測試', 'red', leave)),
  );
}

function guestPage(session: Session, sealer: Sealer): void {
  const { report } = session;
  let name = '這台裝置';
  let transport: RelayTransport;
  let hostOn = false;
  let onlineSince: number | null = null;
  let echo = { n: 0, at: 0 };
  let hiddenAt: number | null = null;
  /** 等待房主回應的計時：加入測試和鎖屏接回共用。 */
  let waiting: { after: number; done: (ms: number | null) => void } | null = null;
  let testing = false;

  const status = statusLine();
  const title = h('h2', {}, '這台裝置的結果');
  const results = h('div', { class: 'device', id: 'mine' });

  const draw = () => {
    if (onlineSince !== null) report.longest = Math.max(report.longest, performance.now() - onlineSince);
    title.textContent = `${name}（${report.device}）的結果`;
    results.replaceChildren(reportList(report));
    save(session);
  };

  const ping = () => {
    echo = { n: echo.n + 1, at: performance.now() };
    transport.send(HOST, { t: 'echo', n: echo.n });
  };

  /** 從現在開始，等到房主回應為止要多久。 */
  const untilReply = (): Promise<number | null> =>
    new Promise((ok) => {
      waiting?.done(null);
      const from = performance.now();
      const done = (ms: number | null) => {
        clearTimeout(timer);
        waiting = null;
        ok(ms);
      };
      const timer = setTimeout(() => done(null), LIMIT_MS);
      waiting = { after: from, done };
    });

  const connect = () => {
    transport?.close();
    hostOn = false;
    onlineSince = null;
    const mine = new RelayTransport({
      url: relay,
      room: session.room,
      role: 'guest',
      key: session.key,
      sealer,
      onState: (state, code) => {
        status.link(state, code);
        if (state === 'online') status.set('⏳ 連到中繼站了，正在等房主…');
        else hostOn = false;
        if (state === 'offline' || state === 'closed') {
          draw();
          if (onlineSince !== null && !testing) report.drops += 1;
          onlineSince = null;
          draw();
        }
      },
      onPeer: (_, on) => {
        hostOn = on;
        if (on) ping();
        else status.set('⏳ 房主離線了，正在等房主回來…');
      },
      onUnreadable: () => status.set('⚠️ 加入網址不完整，請重新掃描 QR code。', 'bad'),
      onMessage: (_, message) => {
        const msg = (message ?? {}) as Record<string, unknown>;
        if (msg.t === 'hello' && typeof msg.name === 'string') name = msg.name.slice(0, 20);
        if (msg.t !== 'echo' || msg.n !== echo.n) return;
        const now = performance.now();
        report.rtt = now - echo.at;
        onlineSince ??= now;
        status.set('✅ 已經和房主連上了。', 'good');
        if (waiting && echo.at >= waiting.after) waiting.done(now - waiting.after);
        draw();
        transport.send(HOST, { t: 'report', report });
      },
    });
    transport = mine;
  };

  const trial = button(`▶️ 連續加入 ${TRIALS} 次`, 'green', async () => {
    trial.disabled = true;
    testing = true;
    report.trials = [];
    for (let i = 1; i <= TRIALS; i++) {
      trial.textContent = `測試中 ${i}／${TRIALS}…`;
      const reply = untilReply();
      connect();
      report.trials.push(await reply);
      draw();
      transport.send(HOST, { t: 'report', report });
      await new Promise((ok) => setTimeout(ok, 700));
    }
    testing = false;
    trial.disabled = false;
    trial.textContent = `🔁 再測 ${TRIALS} 次`;
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') hiddenAt = Date.now();
  });
  onWake(() => {
    const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
    hiddenAt = null;
    if (away >= AWAY_MS && !testing)
      void untilReply().then((ms) => {
        report.resumes.push(ms);
        draw();
        transport.send(HOST, { t: 'report', report });
      });
    transport.wake();
    if (hostOn) ping();
  });

  connect();
  draw();
  setInterval(() => hostOn && ping(), ECHO_MS);

  stage.replaceChildren(
    status.el,
    h(
      'section',
      {},
      h('h2', {}, '請做這 3 件事'),
      h(
        'ol',
        {},
        h('li', {}, `按下面的按鈕，連續加入 ${TRIALS} 次。`),
        h('li', {}, '鎖定螢幕 10 秒，再打開。重複 3 次。'),
        h('li', {}, '讓這一頁開著 15 分鐘，看看會不會中斷。'),
      ),
      h('div', { class: 'row' }, trial),
    ),
    h('section', {}, title, results, ...resultTools(() => [{ name, report }])),
    h('div', { class: 'row' }, button('離開測試', 'red', leave)),
  );
}

async function begin(session: Session): Promise<void> {
  save(session);
  const sealer = await createSealer(session);
  if (session.role === 'host') hostPage(session, sealer);
  else guestPage(session, sealer);
}

function welcome(invite: Invite | null): void {
  const go = invite
    ? button('加入測試', 'green', () => void begin(newSession('guest', invite, newToken())))
    : button('開測試房（這台當房主）', 'green', async () => {
        const room = await newRoom();
        await begin(newSession('host', room, room.key));
      });
  stage.replaceChildren(
    h('p', {}, '這一頁用來確認：在這個地方，大家的手機、平板和電腦能不能連在一起。還不能玩遊戲。'),
    h(
      'div',
      { class: 'note' },
      h('b', {}, '連線前請先知道'),
      h(
        'ul',
        {},
        h('li', {}, '資料會經過 Cloudflare 的中繼站轉送，所以 Cloudflare 會知道這台裝置的 IP 位址。'),
        h('li', {}, '內容會先加密，中繼站看不懂。同房的其他裝置看不到你的 IP 位址。'),
        h('li', {}, '房主會看到裝置種類（例如 iPhone）和測試結果。不需要輸入名字。'),
      ),
    ),
    h('div', { class: 'row' }, go),
  );
}

const invite = readInvite(location.hash);
if (location.hash) history.replaceState(null, '', page);
const session = loadSession();
if (!window.isSecureContext) stage.replaceChildren(h('p', {}, '請用 https 開頭的網址打開這一頁。'));
else if (session && (!invite || invite.room === session.room)) void begin(session);
else welcome(invite);
// 頁面已經開著時又點了另一個加入連結，瀏覽器只會改 # 後面的部分，不會重新載入
addEventListener('hashchange', () => readInvite(location.hash) && location.reload());
