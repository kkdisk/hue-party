/** 多人連線的畫面：開房、加入、等候室、牌桌和結算。 */
import './party.css';
import type { RoundResult } from '../app/result';
import { isVictory } from '../app/result';
import type { Settings } from '../app/storage';
import type { GameConfig } from '../game/config';
import { newToken, plainSealer, readTable, tableLink } from '../net/invite';
import { type ClientMessage, MAX_SEATS, type Manage, PROTO, type ServerMessage } from '../net/protocol';
import { CLOSED_TEXT } from '../net/reasons';
import { findRoom, RelayTransport, relayUrl } from '../net/relay';
import { RemoteGame } from '../net/remote';
import { HOST, type Role, roomIdOf } from '../net/wire';
import { keepAwake, onWake } from './awake';
import { button, type DialogHandle, h, openDialog } from './dom';
import { confetti } from './fx';
import { qrImage } from './qr';
import { configFields, resultSummary } from './screens';
import type { Sound } from './sound';
import { TableScreen } from './table';

export interface PartyShell {
  settings: Settings;
  sound: Sound;
  persist: () => void;
  show: (screen: HTMLElement) => void;
  openSettings: () => void;
  /** 牌桌的快捷鍵由主程式轉交。 */
  setTable: (table: TableScreen | null) => void;
}

/** 重新整理後可以回到原座位；關掉分頁就消失。 */
interface Session {
  role: Role;
  room: string;
  key: string;
  name: string;
}

type Lobby = Extract<ServerMessage, { t: 'lobby' }>;

const SESSION_KEY = 'hue-party:party:v1';
const page = () => location.origin + location.pathname;

function loadSession(): Session | null {
  try {
    return JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? 'null');
  } catch {
    return null;
  }
}

const FIND_FAILED = {
  unknown: '找不到這個房號。請再看一次數字；已經開局的房間要用 QR code 或連結加入。',
  busy: '試太多次了，請等 1 分鐘再試。',
  offline: '連不到伺服器，請檢查網路。',
};

/** 回主選單：重新載入最單純，連線和計時全部清掉。 */
function goHome(): void {
  sessionStorage.removeItem(SESSION_KEY);
  location.replace(page());
}

export function openParty(shell: PartyShell): void {
  const invited = readTable(location.hash);
  // 讀完就從網址列移除，重新整理時改用 sessionStorage
  if (location.hash) history.replaceState(null, '', `${page()}?party`);
  addEventListener('hashchange', () => readTable(location.hash) && location.reload());
  const session = loadSession();
  if (session && (!invited || invited === session.room)) enter(shell, session);
  else shell.show(welcome(shell, invited));
}

function welcome(shell: PartyShell, invited: string | null): HTMLElement {
  const name = h('input', {
    type: 'text',
    id: 'party-name',
    maxlength: 12,
    value: shell.settings.lastConfig.name,
    autocomplete: 'off',
  });
  const note = h('p', { role: 'alert' });
  const join = (session: Session) => {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    enter(shell, session);
  };
  const asGuest = (room: string) => join({ role: 'guest', room, key: newToken(), name: name.value });
  const open = async () => {
    const key = newToken();
    join({ role: 'host', room: await roomIdOf(key), key, name: name.value });
  };
  const code = h('input', {
    type: 'text',
    id: 'party-code',
    class: 'code-input',
    inputmode: 'numeric',
    maxlength: 7,
    placeholder: '6 位數',
    autocomplete: 'off',
  });
  const find = h('button', { type: 'submit', class: 'btn green' }, '🙋 加入');
  const byCode = async (ev: Event) => {
    ev.preventDefault();
    const digits = code.value.normalize('NFKC').replace(/\D/g, '');
    if (digits.length !== 6) {
      note.textContent = '房號是 6 個數字。';
      return;
    }
    find.disabled = true;
    note.textContent = '⏳ 找房間中…';
    const room = await findRoom(relayUrl(), digits);
    find.disabled = false;
    if (room === 'unknown' || room === 'busy' || room === 'offline') note.textContent = FIND_FAILED[room];
    else asGuest(room);
  };
  return h(
    'main',
    { class: 'party' },
    h(
      'section',
      { class: 'panel' },
      h('h2', {}, invited ? '👥 加入朋友的房間' : '👥 一起玩'),
      h('label', { for: 'party-name' }, '你的暱稱（不要用真名）'),
      name,
      h(
        'ul',
        { class: 'note' },
        h('li', {}, '暱稱和牌局會傳到雲端，由雲端裁判發牌。大家離開 30 分鐘後就會刪除。'),
        h('li', {}, '同房的人看得到你的暱稱，看不到你的手牌。'),
      ),
      invited
        ? button('🙋 加入房間', 'yellow', () => asGuest(invited), { class: 'big' })
        : button('🏠 開房間', 'yellow', open, { class: 'big' }),
      !invited &&
        h(
          'form',
          { onSubmit: byCode },
          h('label', { for: 'party-code' }, '或輸入朋友的房號'),
          h('div', { class: 'row' }, code, find),
        ),
      note,
      h('div', { class: 'row end' }, button('🏠 主選單', 'white', goHome)),
    ),
  );
}

function enter(shell: PartyShell, session: Session): void {
  const say = (message: ClientMessage) => transport.send(HOST, message);
  const manage = (m: Manage) => say({ t: 'manage', manage: m });
  const game = new RemoteGame(say);
  const table = new TableScreen(game, shell.settings, shell.sound, {
    pause: () => openMenu(),
    saveSettings: shell.persist,
  });
  let dialog: DialogHandle | null = null;
  let leaving = false;
  /** 告訴裁判不會再回來，座位和房主才能馬上交出去。 */
  const leave = () => {
    leaving = true;
    say({ t: 'leave' });
    setTimeout(goHome, 200); // 等訊息送出去
  };
  const closeDialog = () => {
    dialog?.close();
    dialog = null;
  };
  const replaceDialog = (next: DialogHandle) => {
    closeDialog();
    dialog = next;
  };

  const openMenu = () =>
    replaceDialog(
      openDialog(
        { title: '👥 房間選單', class: 'pause', onEscape: closeDialog },
        h('p', { class: 'note' }, '牌局不會暫停喔！離開後由電腦接手，不能再回到這個座位。'),
        button('▶ 繼續', 'yellow', closeDialog, { class: 'big', autofocus: true }),
        button('⚙️ 設定', 'white', shell.openSettings),
        menuPeople,
        button('🚪 離開房間', 'white', leave),
      ),
    );

  // ---------------------------------------------------------------- 等候室
  const status = h('p', { class: 'note', role: 'status' }, '⏳ 連線中…');
  const people = h('ul', { class: 'people' });
  const menuPeople = h('ul', { class: 'people' });
  // 插隊看誰的網路快，多人局預設關閉
  const config: GameConfig = { ...shell.settings.lastConfig, mode: 'single', aiCount: 0, jumpIn: false };
  const startBtn = button('▶ 開始', 'yellow', () => manage({ op: 'start', config, bots: config.aiCount }), {
    class: 'big',
  });
  const codeEl = h('p', { class: 'code' });
  const codeRow = h('div', {}, h('p', {}, '或到「一起玩」輸入房號：'), codeEl);
  const hosting = () => {
    const link = tableLink(page(), session.room);
    const copied = h('span', { 'aria-live': 'polite' });
    const copy = button('🔗 複製連結', 'white', () => {
      navigator.clipboard.writeText(link).then(
        () => copied.replaceChildren('✅ 複製好了'),
        () => copied.replaceChildren(h('a', { href: link }, '長按這裡複製連結')),
      );
    });
    const { basics, details } = configFields(config, { label: '補幾位電腦', options: [0, 1, 2, 3, 4] });
    return [
      h('p', {}, '請朋友用手機或平板的相機掃描：'),
      qrImage(link, '加入房間的 QR code'),
      h('div', { class: 'row' }, copy, copied),
      codeRow,
      ...basics,
      h('details', {}, h('summary', {}, '⚙️ 村規和電腦難度'), ...details),
    ];
  };
  let isHost = false;
  const hostPanel = h('div', { class: 'hosting', hidden: true });
  startBtn.hidden = true;
  const lobbyScreen = h(
    'main',
    { class: 'party' },
    h(
      'section',
      { class: 'panel' },
      h('h2', {}, '👥 等候室'),
      status,
      people,
      hostPanel,
      h('div', { class: 'row end' }, button('🚪 離開房間', 'white', leave), startBtn),
    ),
  );

  /** 已經提醒過的申請人。 */
  const asked = new Set<string>();
  let away = false;
  const drawLobby = (lobby: Lobby) => {
    const { approved, members } = lobby;
    away = lobby.away;
    if (away && !document.hidden) say({ t: 'sync' }); // 人在：把座位要回來
    if (lobby.isHost !== isHost) {
      isHost = lobby.isHost;
      if (isHost && !hostPanel.hasChildNodes()) hostPanel.append(...hosting());
      hostPanel.hidden = !isHost;
      startBtn.hidden = !isHost;
      if (shownResult) showResult(shownResult); // 換人按「下一局」
    }
    codeRow.hidden = lobby.code === null;
    codeEl.textContent = lobby.code ? `${lobby.code.slice(0, 3)} ${lobby.code.slice(3)}` : '';
    table.setAbsent(lobby.absent);
    if (playing && !lobby.playing && !lobby.seated) showLobby(); // 打牌的人都走了

    const ready = members.filter((m) => m.approved && m.online).length;
    startBtn.disabled = ready < 2;
    status.textContent = !approved
      ? '⏳ 等房主同意你加入…'
      : lobby.playing
        ? '🎮 牌局進行中，下一場就能一起玩。'
        : isHost
          ? ready < 2
            ? `還沒有人加入。最多 ${MAX_SEATS} 個人一起玩。`
            : `✅ ${ready} 個人準備好了，可以開始。`
          : '✅ 加入成功！等房主開始。';
    for (const list of [people, menuPeople]) list.replaceChildren(...members.map(personRow));

    for (const m of members) {
      if (!isHost || m.approved || asked.has(m.id!)) continue;
      asked.add(m.id!);
      if (playing) table.showCoachTip(`🙋 ${m.name} 想加入，按 ⏸ 就能同意`);
    }
  };
  const personRow = (m: Lobby['members'][number]) =>
    h(
      'li',
      {},
      h('span', {}, `${m.online ? '🟢' : '⚪'} ${m.name}${m.isMe ? '（你）' : ''}${m.isHost ? ' 👑' : ''}`),
      !m.online && h('small', {}, '離線'),
      isHost && !m.approved && button('同意', 'green', () => manage({ op: 'approve', id: m.id! })),
      isHost &&
        !m.isMe &&
        button(m.approved ? '移出' : '拒絕', 'white', () => manage({ op: 'remove', id: m.id! })),
    );

  // ---------------------------------------------------------------- 牌桌
  let playing = false;
  const showLobby = () => {
    closeDialog();
    shownResult = null;
    playing = false;
    shell.setTable(null);
    shell.show(lobbyScreen);
  };
  const showTable = () => {
    table.reset();
    if (playing) return;
    playing = true;
    shell.setTable(table);
    shell.show(table.el);
  };

  let shownResult: RoundResult | null = null;
  game.onResult = (result) => {
    // 牌局中開著的選單不要跟著關掉
    if (!result && shownResult) closeDialog();
    shownResult = result;
    if (!result) return;
    showResult(result);
    if (isVictory(result) && !shell.settings.reducedMotion) dialog!.el.append(confetti());
  };
  const showResult = (result: RoundResult) => {
    const { title, note, list } = resultSummary(result);
    const next = result.over
      ? button('🔁 再來一場', 'yellow', showLobby, { class: 'big', autofocus: true })
      : button('下一局 →', 'yellow', () => manage({ op: 'next' }), { class: 'big', autofocus: true });
    const waiting = result.over ? '等房主再開一場，或離開房間。' : '等房主開始下一局…';
    replaceDialog(
      openDialog(
        { title, class: 'result' },
        note,
        list,
        !isHost && h('p', { class: 'note' }, waiting),
        h('div', { class: 'row end' }, button('🚪 離開房間', 'white', leave), isHost && next),
      ),
    );
  };

  const transport = new RelayTransport({
    url: relayUrl(),
    path: 'table',
    room: session.room,
    role: session.role,
    key: session.key,
    sealer: plainSealer,
    onState: (state, code) => {
      if (leaving) return;
      if (state === 'online') say({ t: 'hello', proto: PROTO, name: session.name });
      else if (state === 'offline') {
        status.textContent = '⚠️ 連線中斷，正在重連…';
        if (playing) table.showHint('⚠️ 連線中斷，正在重連…');
      } else if (state === 'closed') {
        game.stop();
        replaceDialog(
          openDialog(
            { title: '⛔ 連線結束' },
            h('p', {}, CLOSED_TEXT[code ?? 0] ?? '已經離開房間。'),
            button('🏠 回主選單', 'yellow', goHome, { class: 'big', autofocus: true }),
          ),
        );
      }
    },
    onMessage: (_, raw) => {
      const message = raw as ServerMessage;
      if (message.t === 'lobby') drawLobby(message);
      else {
        if (message.t === 'update' && message.full) showTable();
        if (message.t === 'hint' && !playing) status.textContent = message.text;
        else game.receive(message);
      }
    },
  });
  onWake(() => {
    transport.wake();
    if (away) say({ t: 'sync' });
  });
  keepAwake();
  shell.show(lobbyScreen);
}
