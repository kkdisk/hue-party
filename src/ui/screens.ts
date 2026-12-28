/** 主選單、開局設定與各種面板。 */
import type { ResultRow, RoundResult } from '../app/result';
import { ANIM_SPEEDS, type Settings } from '../app/storage';
import { PROFILES } from '../game/ai';
import { type Color, makeCard, type Rank } from '../game/cards';
import {
  buildPlayers,
  type GameConfig,
  matchingPreset,
  RULE_KEYS,
  RULE_PRESETS,
  type RuleFlags,
  type RuleKey,
  sanitizeConfig,
  TARGETS,
} from '../game/config';
import {
  COSMETICS,
  type Cosmetic,
  type CosmeticKind,
  equipped,
  type Gains,
  isUnlocked,
  type LevelInfo,
  levelFor,
} from '../game/progression';
import { ACHIEVEMENTS, type CareerStats } from '../game/stats';
import { avatarEl } from './avatar';
import { cardEl, cardSvg, HEX } from './card';
import { button, type DialogHandle, h, openDialog, span } from './dom';

declare const __APP_VERSION__: string;

export interface MenuActions {
  start: () => void;
  resume: (() => void) | null;
  tutorial: () => void;
  /** 多人連線。 */
  party: () => void;
  /** 沒玩過的人：把教學放在顯眼的位置。 */
  newcomer: boolean;
  xp: number;
  looks: () => void;
  stats: () => void;
  settings: () => void;
  help: () => void;
}

/** 等級與經驗值進度條；給 from 時從那個比例長到目前進度。 */
function levelBar(info: LevelInfo, from?: number): HTMLElement {
  const fill = span('fill');
  fill.style.width = `${(info.into / info.needed) * 100}%`;
  if (from !== undefined) {
    fill.classList.add('grow');
    fill.style.setProperty('--from', `${from * 100}%`);
  }
  return h(
    'div',
    { class: 'xp-bar' },
    span('lv', `Lv ${info.level}`),
    h('div', { class: 'track' }, fill),
    span('amount', `${info.into} / ${info.needed}`),
  );
}

export function menuScreen(a: MenuActions): HTMLElement {
  const colors = [HEX.red, HEX.yellow, HEX.green, HEX.blue];
  const logo = h('h1', { class: 'logo', 'aria-label': '四色派對' });
  [...'四色派對'].forEach((ch, i) => {
    const tile = span('tile', ch);
    tile.style.background = colors[i];
    logo.append(tile);
  });
  return h(
    'main',
    { class: 'menu' },
    logo,
    h('p', { class: 'sub' }, 'HUE PARTY'),
    a.resume && button('▶ 繼續牌局', 'green', a.resume, { class: 'big' }),
    button(a.resume ? '🆕 開新的一場' : '▶ 開始遊戲', 'yellow', a.start, { class: 'big' }),
    a.newcomer && button('📖 第一次玩？先看教學', 'green', a.tutorial, { class: 'big' }),
    button('👥 一起玩（beta）', 'blue', a.party, { class: 'big' }),
    levelBar(levelFor(a.xp)),
    h(
      'div',
      { class: 'row' },
      !a.newcomer && button('📖 教學', 'white', a.tutorial),
      button('🎨 外觀', 'white', a.looks),
      button('🏆 戰績', 'white', a.stats),
      button('⚙️ 設定', 'white', a.settings),
      button('❓ 玩法', 'white', a.help),
      // 開新分頁，回來時主選單和牌局都還在
      h('a', { class: 'btn white', href: './lab.html', target: '_blank', rel: 'noopener' }, '🧪 實驗室'),
    ),
    h('footer', {}, `v${__APP_VERSION__}・獨立製作的卡牌遊戲`),
  );
}

/** 一組單選按鈕（原生 radio，鍵盤可操作）。 */
export function choices<T extends string | number>(
  label: string,
  options: readonly (readonly [T, string])[],
  value: T,
  onChange: (v: T) => void,
): HTMLFieldSetElement {
  const name = `opt-${label}`;
  return h(
    'fieldset',
    {},
    h('legend', {}, label),
    h(
      'div',
      { class: 'segments' },
      ...options.map(([v, text]) =>
        h(
          'label',
          {},
          h('input', { type: 'radio', name, value: v, checked: v === value, onChange: () => onChange(v) }),
          span('', text),
        ),
      ),
    ),
  );
}

function toggle(
  title: string,
  desc: string,
  value: boolean,
  onChange: (v: boolean) => void,
): HTMLLabelElement {
  const input = h('input', {
    type: 'checkbox',
    checked: value,
    onChange: () => onChange(input.checked),
  });
  return h('label', { class: 'toggle' }, input, h('span', {}, h('b', {}, title), h('small', {}, desc)));
}

const RULES = [
  ['comboPlay', '🔥 同號連出', '出牌後可接著出同數字／同符號的牌'],
  ['stacking', '💣 +2 / +4 疊加', '被罰抽時可再出 +2 / +4 轉給下一家'],
  ['challengeDrawFour', '🤨 質疑 +4', '懷疑上家手上還有同色牌時可以質疑'],
  ['sevenZero', '🔄 7-0 換手牌', '出 7 指定一人交換、出 0 全體傳手牌'],
  ['jumpIn', '⚡ 插隊搶出', '有完全相同的牌可以不等輪到就搶出'],
  ['drawToMatch', '🎯 抽到能出為止', '沒牌可出時連抽，最多 5 張'],
] as const;

/** 模式、規則和電腦的選項；直接修改 cfg。單人開局和多人等候室共用。 */
export function configFields(
  cfg: GameConfig,
  bots: { label: string; options: readonly number[] },
): { basics: HTMLElement[]; details: HTMLElement[] } {
  const target = choices(
    '目標分數',
    TARGETS.map((t) => [t, String(t)] as const),
    cfg.target,
    (v) => {
      cfg.target = v as GameConfig['target'];
    },
  );
  const note = h('p', { class: 'note' });
  const lineup = h('ul', { class: 'lineup', 'aria-label': '對手' });
  const refresh = () => {
    target.hidden = cfg.mode !== 'classic';
    note.hidden = cfg.mode === 'classic';
    note.textContent =
      cfg.mode === 'single'
        ? '🎯 先出完手牌的人直接獲勝，幾分鐘就能玩一場。'
        : cfg.mode === 'quick'
          ? '⚡ 起手 5 張、150 分獲勝，每回合限時 12 秒，時間到自動抽牌。'
          : '💥 每局結束時手牌最多的人出局，撐到最後的人奪冠。';
    lineup.replaceChildren(
      ...buildPlayers(cfg)
        .slice(1)
        .map((p) =>
          h('li', {}, avatarEl(p, 'mini'), span('', p.name), h('small', {}, PROFILES[p.difficulty].label)),
        ),
    );
  };
  const set =
    <K extends keyof GameConfig>(key: K) =>
    (v: GameConfig[K]) => {
      cfg[key] = v;
      refresh();
    };
  const ruleInputs = new Map<RuleKey, HTMLInputElement>();
  const presetBtns = new Map<string, HTMLButtonElement>();
  const customBadge = span('preset-custom', '自選');
  const syncPresets = () => {
    const matched = matchingPreset(cfg);
    for (const [id, btn] of presetBtns) {
      const active = id === matched;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    customBadge.hidden = matched !== null;
  };
  const applyPreset = (rules: Readonly<RuleFlags>) => {
    for (const key of RULE_KEYS) {
      cfg[key] = rules[key];
      const input = ruleInputs.get(key);
      if (input) input.checked = rules[key];
    }
    syncPresets();
  };
  const ruleToggles = RULES.map(([key, t, d]) => {
    const label = toggle(t, d, cfg[key], (v) => {
      cfg[key] = v;
      syncPresets();
    });
    ruleInputs.set(key, label.querySelector('input')!);
    return label;
  });
  const presetRow = h(
    'div',
    { class: 'presets', role: 'group', 'aria-label': '規則組合' },
    ...RULE_PRESETS.map((p) => {
      const btn = button(p.label, 'white', () => applyPreset(p.rules), {
        class: 'preset',
        'aria-pressed': 'false',
      });
      presetBtns.set(p.id, btn);
      return btn;
    }),
    customBadge,
  );
  syncPresets();
  refresh();
  return {
    basics: [
      choices<GameConfig['mode']>(
        '遊戲模式',
        [
          ['single', '🎯 一局定勝負'],
          ['classic', '🎴 經典'],
          ['quick', '⚡ 快速局'],
          ['elimination', '💥 淘汰賽'],
        ],
        cfg.mode,
        set('mode'),
      ),
      note,
      target,
      choices(
        bots.label,
        bots.options.map((n) => [n, String(n)] as const),
        cfg.aiCount,
        set('aiCount'),
      ),
    ],
    details: [
      choices<GameConfig['difficulty']>(
        '電腦難度',
        [
          ['mixed', '混合'],
          ['easy', '簡單'],
          ['normal', '普通'],
          ['hard', '困難'],
        ],
        cfg.difficulty,
        set('difficulty'),
      ),
      lineup,
      h(
        'fieldset',
        {},
        h('legend', {}, '牌桌規則'),
        presetRow,
        h('div', { class: 'toggles' }, ...ruleToggles),
      ),
    ],
  };
}

export function setupScreen(
  initial: GameConfig,
  start: (c: GameConfig) => void,
  back: () => void,
  tip = '',
): HTMLElement {
  const cfg: GameConfig = { ...initial };
  const name = h('input', { type: 'text', id: 'name', maxlength: 12, value: cfg.name, autocomplete: 'off' });
  const { basics, details } = configFields(cfg, { label: '電腦人數', options: [1, 2, 3, 4, 5] });
  return h(
    'main',
    { class: 'setup' },
    h(
      'form',
      {
        class: 'panel',
        onSubmit: (ev) => {
          ev.preventDefault();
          start(sanitizeConfig({ ...cfg, name: name.value }));
        },
      },
      h('h2', {}, '🎴 開局設定'),
      tip && h('p', { class: 'tip' }, tip),
      h('div', { class: 'field' }, h('label', { for: 'name' }, '暱稱'), name),
      ...basics,
      ...details,
      h(
        'div',
        { class: 'row end' },
        button('← 返回', 'white', back),
        h('button', { type: 'submit', class: 'btn yellow big' }, '🚀 開始對戰！'),
      ),
    ),
  );
}

/** 只有一個關閉鈕的資訊面板。 */
function infoDialog(title: string, cls: string, ...children: (Node | string)[]): DialogHandle {
  const close = () => dlg.close();
  const dlg = openDialog(
    { title, class: cls, onEscape: close },
    ...children,
    h('div', { class: 'row end' }, button('關閉', 'yellow', close, { autofocus: true })),
  );
  return dlg;
}

export function settingsDialog(s: Settings, changed: () => void): void {
  const update = (fn: () => void) => () => {
    fn();
    changed();
  };
  const volume = h('input', {
    type: 'range',
    id: 'volume',
    min: 0,
    max: 100,
    value: Math.round(s.volume * 100),
    onInput: () => update(() => (s.volume = Number(volume.value) / 100))(),
  });
  const labels = ['慢', '正常', '快', '極快'];
  infoDialog(
    '⚙️ 設定',
    'settings',
    h('div', { class: 'field' }, h('label', { for: 'volume' }, '音量'), volume),
    toggle('🔇 靜音', '關閉所有音效', s.muted, (v) => update(() => (s.muted = v))()),
    choices(
      '動畫速度',
      ANIM_SPEEDS.map((v, i) => [v, labels[i]] as const),
      s.animSpeed,
      (v) => update(() => (s.animSpeed = v))(),
    ),
    toggle('🔷 色盲輔助', '每種顏色加上不同形狀的記號', s.colorBlind, (v) =>
      update(() => (s.colorBlind = v))(),
    ),
    toggle('🍃 減少動態效果', '不播放飛牌、粒子、彩帶、震動與旋轉', s.reducedMotion, (v) =>
      update(() => (s.reducedMotion = v))(),
    ),
    toggle('👆 觸控點兩下出牌', '常點錯時可以打開：點一下先選牌，再點一次才出牌', s.touchConfirm, (v) =>
      update(() => (s.touchConfirm = v))(),
    ),
  );
}

type HelpItem = readonly [cards: readonly (readonly [Color, Rank] | null)[], title: string, text: string];
/** 圖解玩法；null 畫牌背。 */
const HELP: readonly (readonly [heading: string, items: readonly HelpItem[]])[] = [
  [
    '基本玩法',
    [
      [
        [
          ['red', '5'],
          ['red', '8'],
          ['blue', '5'],
        ],
        '出牌',
        '和桌上的牌同顏色、同數字或同符號就能出。最先出完手牌的人贏。',
      ],
      [[null], '抽牌', '沒有牌可以出就抽一張。抽到能出的牌，可以馬上出。'],
      [[['yellow', '1']], '最後一張！', '剩兩張、要出牌前先按。忘記喊又被抓到，罰抽兩張。'],
    ],
  ],
  [
    '功能牌',
    [
      [[['green', 'skip']], '跳過', '下一家停一回合。'],
      [[['blue', 'reverse']], '反轉', '出牌方向反過來。兩人對戰時等同跳過。'],
      [[['red', 'draw2']], '+2', '下一家抽兩張，並停一回合。'],
      [[['wild', 'wild']], '萬用變色', '接在任何顏色後面都能出，再選一個顏色。'],
      [[['wild', 'wild4']], '萬用 +4', '選一個顏色，下一家抽四張，並停一回合。'],
    ],
  ],
  [
    '進階規則（開局設定可以開關）',
    [
      [
        [
          ['red', '4'],
          ['blue', '4'],
          ['green', '4'],
        ],
        '同號連出',
        '同一回合可以接著出相同數字或符號的牌。',
      ],
      [
        [
          ['red', 'draw2'],
          ['blue', 'draw2'],
          ['wild', 'wild4'],
        ],
        '+2 / +4 疊加',
        '被罰抽時再出 +2 或 +4，全部加起來轉給下一家。+4 後面只能接 +4。',
      ],
      [[['wild', 'wild4']], '質疑 +4', '懷疑對手手上還有同色牌就按質疑。抓到換他抽，錯了你要多抽兩張。'],
      [
        [
          ['yellow', '7'],
          ['green', '0'],
        ],
        '7-0 換手牌',
        '出 7 選一人交換手牌，出 0 大家一起傳手牌。',
      ],
      [
        [
          ['blue', '6'],
          ['blue', '6'],
        ],
        '插隊搶出',
        '有和桌上完全相同的牌，不用等輪到就能搶出。',
      ],
      [[null, null, ['green', '3']], '抽到能出為止', '沒牌可以出時連抽，最多 5 張。'],
    ],
  ],
];

export function helpDialog(): void {
  const keys = [
    ['1–9', '出第 N 張發光的牌'],
    ['Space', '抽牌／結束回合'],
    ['Enter', '結束回合'],
    ['U', '喊「最後一張」／抓人'],
    ['C', '質疑 +4'],
    ['S', '切換手牌排序'],
    ['F', '快轉演出'],
    ['L', '對戰紀錄'],
    ['M', '靜音'],
    ['Esc', '暫停'],
  ];
  infoDialog(
    '❓ 玩法說明',
    'help',
    ...HELP.flatMap(([heading, items]) => [
      h('h3', {}, heading),
      h(
        'ul',
        { class: 'guide' },
        ...items.map(([cards, title, text]) =>
          h(
            'li',
            {},
            h(
              'span',
              { class: 'figure', 'aria-hidden': 'true' },
              ...cards.map((c) => cardEl(c && makeCard(c[0], c[1], 0))),
            ),
            h('span', {}, h('b', {}, title), h('small', {}, text)),
          ),
        ),
      ),
    ]),
    h('h3', {}, '計分'),
    h(
      'p',
      {},
      '贏家拿到其他人手牌的點數：數字牌照面額、功能牌 20 分、萬用牌 50 分。「一局定勝負」不看分數，先出完就贏。',
    ),
    // 開新分頁，才不會中斷進行中的牌局或教學
    h(
      'a',
      { class: 'btn blue guide-link', href: './architecture.html', target: '_blank', rel: 'noopener' },
      '🔍 看圖解：遊戲背後的三個小隊',
    ),
    h(
      'section',
      { class: 'shortcuts' },
      h('h3', {}, '快捷鍵'),
      h('dl', { class: 'keys' }, ...keys.map(([k, d]) => h('div', {}, h('dt', {}, k), h('dd', {}, d)))),
    ),
  );
}

export function statsDialog(s: CareerStats): void {
  const rate = s.gamesPlayed ? Math.round((s.gamesWon / s.gamesPlayed) * 100) : 0;
  const cells: [string, string | number][] = [
    ['比賽', `${s.gamesWon} 勝 / ${s.gamesPlayed} 場`],
    ['勝率', `${rate}%`],
    ['目前連勝', `${s.winStreak} 場`],
    ['最佳連勝', `${s.bestStreak} 場`],
    ['單局', `${s.roundsWon} 勝 / ${s.roundsPlayed} 局`],
    ['單局最高分', s.highestRoundScore],
    ['最高疊加', `+${s.maxStackSeen}`],
    ['抓到沒喊', `${s.caughtCount} 次`],
    ['質疑成功', `${s.successfulChallenges} 次`],
    ['插隊', `${s.jumpIns} 次`],
    ['最多連出', `${s.bestCombo} 張`],
    ['擊敗困難電腦', `${s.hardBeaten} 個`],
  ];
  infoDialog(
    '🏆 戰績與成就',
    'stats',
    levelBar(levelFor(s.xp)),
    h(
      'dl',
      { class: 'numbers' },
      ...cells.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, String(v)))),
    ),
    h(
      'ul',
      { class: 'achievements' },
      ...ACHIEVEMENTS.map((a) => {
        const done = s.unlocked.includes(a.id);
        const progress = a.goal && !done ? `（${Math.min(s[a.goal[0]], a.goal[1])} / ${a.goal[1]}）` : '';
        return h(
          'li',
          { class: done ? 'done' : '' },
          span('emoji', done ? a.icon : '🔒'),
          h('span', {}, h('b', {}, a.title), h('small', {}, a.desc + progress)),
        );
      }),
    ),
    h('p', { class: 'note' }, '戰績只存在這個瀏覽器裡。'),
  );
}

/** 牌背與牌桌主題；已解鎖的點一下就套用。 */
export function looksDialog(s: Settings, stats: CareerStats, changed: () => void): void {
  const requirement = (c: Cosmetic) =>
    c.achievement ? `成就「${ACHIEVEMENTS.find((a) => a.id === c.achievement)!.title}」` : `等級 ${c.level}`;
  const group = (kind: CosmeticKind, title: string, key: 'cardBack' | 'tableTheme') =>
    h(
      'fieldset',
      {},
      h('legend', {}, title),
      h(
        'div',
        { class: 'looks' },
        ...COSMETICS.filter((c) => c.kind === kind).map((c) => {
          const open = isUnlocked(c, stats);
          const preview = span(kind === 'back' ? 'card' : 'swatch');
          if (kind === 'back') preview.innerHTML = cardSvg(null, c.id);
          else preview.dataset.table = c.id;
          const input = h('input', {
            type: 'radio',
            name: key,
            value: c.id,
            disabled: !open,
            checked: equipped(kind, s[key], stats) === c.id,
            onChange: () => {
              s[key] = c.id;
              changed();
            },
          });
          return h(
            'label',
            { class: open ? '' : 'locked' },
            input,
            preview,
            h('b', {}, c.name),
            h('small', {}, open ? '' : `🔒 ${requirement(c)}`),
          );
        }),
      ),
    );
  infoDialog(
    '🎨 外觀',
    'looks-dialog',
    levelBar(levelFor(stats.xp)),
    group('back', '牌背', 'cardBack'),
    group('table', '牌桌', 'tableTheme'),
    h('p', { class: 'note' }, '出牌、贏牌和解鎖成就都會累積經驗值，升級就能換新外觀。'),
  );
}

/** 教學完成：開始第一場或回主選單。 */
export function tutorialDoneDialog(a: { play: () => void; menu: () => void }): DialogHandle {
  return openDialog(
    { title: '🎉 教學完成！', class: 'result', onEscape: a.menu },
    h('p', {}, '你已經學會同色、同數字出牌、抽牌、跳過、萬用牌選色，還有喊「最後一張」。'),
    h('p', { class: 'note' }, '疊加、質疑 +4、換手牌、插隊等規則，可以在開局設定裡開關。'),
    h(
      'div',
      { class: 'row end' },
      button('🏠 主選單', 'white', a.menu),
      button('▶ 開始第一場', 'yellow', a.play, { class: 'big', autofocus: true }),
    ),
  );
}

export function pauseDialog(a: {
  resume: () => void;
  settings: () => void;
  help: () => void;
  menu: () => void;
  tutorial: boolean;
}): DialogHandle {
  return openDialog(
    { title: '⏸ 暫停', class: 'pause', onEscape: a.resume },
    button('▶ 繼續', 'yellow', a.resume, { class: 'big', autofocus: true }),
    button('⚙️ 設定', 'white', a.settings),
    button('❓ 玩法', 'white', a.help),
    button(a.tutorial ? '⏭ 跳過教學' : '🏠 回主選單', 'white', a.menu),
  );
}

/** 別的分頁有更新的進度，這裡不能再玩下去，否則會互相蓋掉存檔。 */
export function otherTabDialog(reload: () => void): DialogHandle {
  return openDialog(
    { title: '遊戲已在另一個分頁打開', class: 'other-tab' },
    h('p', {}, '那邊的進度比較新。按下面的按鈕，就會讀取最新的存檔。'),
    button('▶ 在這裡繼續玩', 'yellow', reload, { class: 'big', autofocus: true }),
  );
}

interface Looks {
  equip: (c: Cosmetic) => void;
  worn: (c: Cosmetic) => boolean;
}

/** 本局的經驗值進帳、升級與新解鎖的外觀。 */
function gainsPanel({ xp, before, after, unlocks }: Gains, looks: Looks): HTMLElement {
  const buttons = unlocks.map((c) =>
    button('', 'white', () => {
      looks.equip(c);
      refresh();
    }),
  );
  // 同一種外觀一次只能用一個，換了就讓另一個可以再選
  const refresh = () =>
    unlocks.forEach((c, i) => {
      const worn = looks.worn(c);
      buttons[i].disabled = worn;
      buttons[i].textContent = worn ? '✓ 已換上' : '換上';
    });
  refresh();
  const up = after.level > before.level;
  return h(
    'section',
    { class: `gains${up ? ' up' : ''}`, 'aria-label': '經驗值' },
    h('b', {}, `+${xp} 經驗值${up ? '・⬆ 升級！' : ''}`),
    levelBar(after, up ? 0 : before.into / before.needed),
    ...unlocks.map((c, i) =>
      h(
        'div',
        { class: 'unlock' },
        span('', `🎁 新${c.kind === 'back' ? '牌背' : '牌桌'}「${c.name}」！`),
        buttons[i],
      ),
    ),
  );
}

/** 結算的標題、說明和名次表；單人和多人共用。 */
export function resultSummary({ over, scored, points, ranking }: RoundResult, winStreak = 0) {
  const winner = ranking.find((p) => p.won)!;
  const champion = ranking[0];
  const place = ranking.findIndex((p) => p.isMe);
  let title = winner.isMe ? '🎉 你贏了這一局！' : `${winner.name} 贏了這一局`;
  if (over) {
    if (champion.isMe) title = winStreak > 1 ? `🏆 奪冠！🔥 ${winStreak} 連勝` : '🏆 恭喜奪冠！';
    else title = ranking[place].leaving ? `💥 你出局了，第 ${place + 1} 名` : `🏁 ${champion.name} 奪冠`;
  }
  const row = (p: ResultRow, i: number) =>
    h(
      'li',
      { class: `${p.isMe ? 'me' : ''}${p.out ? ' out' : ''}` },
      span('place', String(i + 1)),
      avatarEl(p, 'mini'),
      span('name', p.name),
      span('gain', p.leaving ? '出局' : p.won && scored ? `+${points}` : ''),
      span('total', scored ? `${p.score} 分` : p.won ? '出完了！' : `剩 ${p.cardCount} 張`),
    );
  return {
    title,
    note: h(
      'p',
      { class: 'note' },
      scored ? `${winner.name} 出完手牌，拿下 ${points} 分。` : `${winner.name} 最先出完手牌。`,
    ),
    list: h('ol', { class: 'ranking' }, ...ranking.map(row)),
  };
}

export function resultDialog(
  result: RoundResult,
  gains: Gains,
  winStreak: number,
  a: { next: () => void; menu: () => void } & Looks,
): DialogHandle {
  const { title, note, list } = resultSummary(result, winStreak);
  return openDialog(
    { title, class: 'result' },
    note,
    list,
    gainsPanel(gains, a),
    h(
      'div',
      { class: 'row end' },
      button('🏠 主選單', 'white', a.menu),
      button(result.over ? '🔁 再來一場' : '下一局 →', 'yellow', a.next, { class: 'big', autofocus: true }),
    ),
  );
}
