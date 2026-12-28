/** 電腦角色的名字、代表色與台詞（純資料；頭像畫在 ui/avatar.ts）。個性只影響說話，不影響打法。 */
import type { GameEvent } from './engine';
import type { Rng } from './rng';

/** 說話的時機。skip、stack、penalty、caught 是遭殃的人在說，其餘是行動的人在說。 */
export type QuipKind =
  | 'skip'
  | 'reverse'
  | 'stack'
  | 'penalty'
  | 'last_call'
  | 'caught'
  | 'jump_in'
  | 'challenge'
  | 'challenge_fail'
  | 'swap'
  | 'round_end'
  | 'eliminated';

export type CharacterId = 'pepper' | 'gulu' | 'rabbit' | 'uncle' | 'bot' | 'tutor';

export interface Character {
  readonly id: CharacterId;
  readonly name: string;
  /** 頭像底色。 */
  readonly color: string;
  readonly lines: Readonly<Partial<Record<QuipKind, readonly string[]>>>;
}

/** 對手，依入座順序。 */
export const OPPONENTS: readonly Character[] = [
  {
    // 急性子、好勝
    id: 'pepper',
    name: '小辣椒',
    color: '#ffd0d5',
    lines: {
      skip: ['喂！我還沒出耶！', '居然敢跳過我！'],
      reverse: ['給我轉回去！', '換邊，再來！'],
      stack: ['衝著我來是吧？', '你惹到我了！'],
      penalty: ['氣到冒煙了啦！', '這筆帳我記住了！'],
      last_call: ['剩一張！怕了吧！', '要贏了，都讓開！'],
      caught: ['吼！太急忘了喊！', '可惡，被抓到了！'],
      jump_in: ['閃開，我先出！', '等不及了，我先！'],
      challenge: ['我就知道你在騙人！', '想騙我？沒門！'],
      challenge_fail: ['什麼？你是說真的？', '哼，算你走運！'],
      swap: ['你的牌，拿來！', '換！不准說不要！'],
      round_end: ['夠辣吧！我贏了！', '就說我最強吧！'],
      eliminated: ['不算！再來一場！', '可惡，我會回來的！'],
    },
  },
  {
    // 貪吃、慢吞吞
    id: 'gulu',
    name: '咕嚕獸',
    color: '#cfe3ff',
    lines: {
      skip: ['那我先吃個點心。', '咕嚕？輪到誰了？'],
      reverse: ['轉得我好餓喔…', '轉圈圈，咕嚕嚕～'],
      stack: ['這個看起來不好吃…', '咕嚕…可以不要嗎？'],
      penalty: ['吃太飽了，嗝！', '這麼多，吃不完啦！'],
      last_call: ['剩最後一口！', '吃完這張就收工！'],
      caught: ['嘴巴塞滿，忘了喊…', '咕嚕！被發現了！'],
      jump_in: ['這口是我的！', '啊嗚！先吃一口！'],
      challenge: ['我聞到說謊的味道！', '偷藏點心被我抓到！'],
      challenge_fail: ['咕嚕…聞錯了…', '原來是鼻子塞住了…'],
      swap: ['你那盤比較好吃！', '交換便當好不好？'],
      round_end: ['全部吃光光！', '咕嚕！贏了好開胃！'],
      eliminated: ['我先去吃點心了…', '咕嚕…吃太多牌了…'],
    },
  },
  {
    // 講求速度、愛炫耀
    id: 'rabbit',
    name: '閃電兔',
    color: '#c9f2dc',
    lines: {
      skip: ['咦？我都起跑了耶！', '害我緊急煞車！'],
      reverse: ['甩尾，掉頭！', '這個彎道我最熟！'],
      stack: ['哇，前面有路障！', '這個我閃得掉嗎？'],
      penalty: ['太重了，跑不動…', '我需要進站休息…'],
      last_call: ['最後衝刺！', '終點線就在前面！'],
      caught: ['跑太快，忘了喊！', '糟糕，超速被抓！'],
      jump_in: ['咻！超車成功！', '慢一步就輸囉！'],
      challenge: ['你的小動作太慢了！', '一眼就看穿你！'],
      challenge_fail: ['啊，衝太快了…', '搶跑犯規，嗚…'],
      swap: ['換一輛快的來！', '交棒！快快快！'],
      round_end: ['第一個衝過終點！', '咻！你看到我了嗎？'],
      eliminated: ['引擎冒煙了…', '下一場我會更快！'],
    },
  },
  {
    // 悠哉、像鄰居長輩
    id: 'uncle',
    name: '阿土伯',
    color: '#ffe9b0',
    lines: {
      skip: ['沒關係，我泡個茶。', '剛好休息一下。'],
      reverse: ['風水輪流轉喔！', '來，換個方向走。'],
      stack: ['唉唷，這麼客氣！', '這份大禮太重啦！'],
      penalty: ['今年大豐收啊…', '收成太好也煩惱…'],
      last_call: ['剩一張，準備收工！', '太陽下山前搞定！'],
      caught: ['唉，記性不好囉！', '老花眼，沒注意到！'],
      jump_in: ['歹勢，借過一下！', '這張我剛好有種！'],
      challenge: ['我吃的鹽比你多喔！', '這招我看多了！'],
      challenge_fail: ['唉，看走眼了！', '錯怪你了，歹勢！'],
      swap: ['跟鄰居換個菜！', '來，有來有往嘛！'],
      round_end: ['慢慢來，比較快！', '薑還是老的辣！'],
      eliminated: ['剩下的交給你了！', '我先回去泡茶啦！'],
    },
  },
  {
    // 一板一眼、愛報機率
    id: 'bot',
    name: 'Bot-9000',
    color: '#e2d6ff',
    lines: {
      skip: ['系統待機中…', '找不到我的回合…'],
      reverse: ['方向參數：已反轉', '重新計算路線…'],
      stack: ['警告！警告！', '偵測到大量來牌！'],
      penalty: ['記憶體快滿了…', '手牌過多，散熱中…'],
      last_call: ['勝率 99.9%', '倒數：剩餘 1 張'],
      caught: ['錯誤：忘記呼叫函式', '語音模組故障…'],
      jump_in: ['反應時間 0.01 秒', '插隊程式，啟動！'],
      challenge: ['測謊結果：說謊！', '謊言偵測完成！'],
      challenge_fail: ['計算錯誤…不可能…', '測謊器需要送修…'],
      swap: ['資料交換中…', '開始同步手牌…'],
      round_end: ['任務完成，嗶！', '結果符合預測。'],
      eliminated: ['系統關機中…', '能量不足，先離線…'],
    },
  },
];

/** 教學局的小老師。 */
export const TUTOR: Character = {
  id: 'tutor',
  name: '小老師',
  color: '#ffe3c2',
  lines: {}, // 教學提示都寫在狀態列
};

export const characterOf = (name: string): Character | undefined =>
  [...OPPONENTS, TUTOR].find((c) => c.name === name);

/** 這個事件輪到誰說話、屬於哪一種台詞；沒人說話時回傳 null。 */
export function quipCue(ev: GameEvent): { speaker: number; kind: QuipKind } | null {
  const by = (speaker: number | null, kind: QuipKind) => (speaker === null ? null : { speaker, kind });
  switch (ev.kind) {
    case 'skip':
    case 'stack':
    case 'penalty':
    case 'caught':
      return by(ev.target ?? ev.player, ev.kind);
    case 'challenge':
      return by(ev.actor, ev.success ? 'challenge' : 'challenge_fail');
    case 'reverse':
    case 'last_call':
    case 'jump_in':
    case 'swap':
    case 'round_end':
    case 'eliminated':
      return by(ev.player, ev.kind);
    default:
      return null;
  }
}

export function pickQuip(name: string, kind: QuipKind, rng: Rng): string | null {
  const options = characterOf(name)?.lines[kind];
  return options ? rng.choice(options) : null;
}
