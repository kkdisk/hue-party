/**
 * 互動式教學局：固定牌序的一局二人對戰，一步一步教出牌、抽牌、跳過、萬用牌選色與喊「最後一張」。
 * 玩家每一步只能做劇本要求的動作，對手（小老師）也照劇本行動。由 GameController 掛載。
 */
import {
  type Card,
  COLOR_NAME,
  type Color,
  cardName,
  makeCard,
  type PlayableColor,
  type Rank,
} from './cards';
import { TUTOR } from './characters';
import { GameEngine, Player } from './engine';
import { Rng } from './rng';

const FIRST_UID = 900_000;

const CARDS = {
  r1: ['red', '1'],
  r3: ['red', '3'],
  r5: ['red', '5'],
  r7: ['red', '7'],
  r8: ['red', '8'],
  y1: ['yellow', '1'],
  y6: ['yellow', '6'],
  y9: ['yellow', '9'],
  g5: ['green', '5'],
  g9: ['green', '9'],
  b2: ['blue', '2'],
  b4: ['blue', '4'],
  b7: ['blue', '7'],
  b8: ['blue', '8'],
  bskip: ['blue', 'skip'],
  wild: ['wild', 'wild'],
} as const satisfies Record<string, readonly [Color, Rank]>;
type Key = keyof typeof CARDS;

interface Step {
  who: 'human' | 'tutor';
  /** 要出的牌；null = 抽牌。 */
  card: Key | null;
  /** 萬用牌要選的顏色。 */
  color?: PlayableColor;
  /** 出牌前要先喊「最後一張」。 */
  call?: boolean;
  /** 輪到玩家時顯示在狀態列的提示。手機上要放得下，盡量在 45 字內。 */
  coach?: string;
}

const STEPS: readonly Step[] = [
  {
    who: 'human',
    card: 'r3',
    coach: '歡迎！桌上是紅 5，先出一張「同顏色」的牌：點發光的紅 3。',
  },
  { who: 'tutor', card: 'r8' },
  { who: 'human', card: 'b8', coach: '「同數字」也能出：桌上是紅 8，出藍 8，顏色就換成藍色。' },
  { who: 'tutor', card: 'bskip' },
  { who: 'tutor', card: 'b2' },
  {
    who: 'human',
    card: null,
    coach: '小老師出了「跳過」，你停了一回合。現在試試抽牌：點牌堆，或按「抽牌」。',
  },
  { who: 'tutor', card: 'b4' },
  {
    who: 'human',
    card: 'wild',
    color: 'yellow',
    coach: '萬用牌可以接在任何牌上，還能指定顏色。出萬用牌，再選「黃」。',
  },
  { who: 'tutor', card: null },
  { who: 'human', card: 'y1', coach: '現在是黃色，小老師抽了一張牌。換你出黃 1。' },
  { who: 'tutor', card: 'y6' },
  {
    who: 'human',
    card: 'y9',
    call: true,
    coach: '剩兩張了！先按「最後一張！」再出牌，忘記喊被抓到要罰抽兩張。',
  },
  { who: 'tutor', card: 'g9' },
  { who: 'human', card: 'g5', coach: '最後一張！出綠 5 就贏了！' },
];

export class TutorialScript {
  private index = 0;
  private readonly cards: Record<Key, Card>;

  constructor() {
    const entries = Object.entries(CARDS).map(([key, [color, rank]], i) => [
      key,
      makeCard(color, rank, FIRST_UID + i),
    ]);
    this.cards = Object.fromEntries(entries) as Record<Key, Card>;
  }

  buildEngine(name: string): GameEngine {
    const pick = (...keys: Key[]) => keys.map((k) => this.cards[k]);
    const players = [new Player(name, true), new Player(TUTOR.name, false, 'easy')];
    const rules = { stacking: false, comboPlay: false, challengeDrawFour: false, targetScore: 1 };
    const e = new GameEngine(players, rules, Rng.seeded(0));
    e.roundNo = 1;
    e.dealer = 1;
    e.phase = 'playing';
    e.discard = pick('r5');
    e.currentColor = 'red';
    players[0].hand = pick('r3', 'b8', 'wild', 'y1', 'y9');
    players[1].hand = pick('r8', 'bskip', 'b2', 'b4', 'y6', 'g9', 'r7', 'b7');
    // 從尾端抽：玩家先抽到綠 5、小老師再抽到紅 1，當下都不能出
    const filler = Array.from({ length: 20 }, (_, i) => makeCard('red', '0', FIRST_UID + 100 + i));
    e.drawPile = [...filler, ...pick('r1', 'g5')];
    for (const p of players) p.maxHandInRound = p.hand.length;
    e.current = 0;
    return e;
  }

  get step(): Step | null {
    return STEPS[this.index] ?? null;
  }

  /** 目前是第幾個玩家步驟（1 起算）與總步數。 */
  get progress(): { step: number; total: number } {
    const count = (steps: readonly Step[]) => steps.filter((s) => s.who === 'human').length;
    return { step: count(STEPS.slice(0, this.index + 1)), total: count(STEPS) };
  }

  private get mine(): Step | null {
    return this.step?.who === 'human' ? this.step : null;
  }

  /** 玩家這一步該出的牌。 */
  get expected(): Card | null {
    const key = this.mine?.card;
    return key ? this.cards[key] : null;
  }

  get wantsDraw(): boolean {
    return this.mine?.card === null;
  }

  coach(saidLast: boolean): string {
    if (this.mine?.call && saidLast) return `喊好了！現在出${cardName(this.expected!)}。`;
    return this.mine?.coach ?? '';
  }

  /** 檢查玩家要出的牌；回傳提示文字，null 表示可以。 */
  checkPlay(card: Card, saidLast: boolean, color: PlayableColor | null = null): string | null {
    const s = this.mine;
    if (!s) return '等小老師出完牌喔！';
    if (!this.expected) return '這一步先抽牌：點牌堆，或按「抽牌」。';
    if (card.uid !== this.expected.uid) return `這一步請出發光的${cardName(this.expected)}。`;
    if (s.call && !saidLast) return '先按「最後一張！」再出牌！';
    if (s.color && color && color !== s.color) return `這次請選「${COLOR_NAME[s.color]}」。`;
    return null;
  }

  checkDraw(): string | null {
    if (!this.mine) return '等小老師出完牌喔！';
    return this.wantsDraw ? null : '這一步不用抽牌，照提示做就好。';
  }

  advance(): void {
    this.index += 1;
  }

  /** 照劇本讓小老師行動。 */
  tutorMove(e: GameEngine): void {
    const s = this.step;
    if (s?.who !== 'tutor') return;
    if (s.card) e.play(1, this.cards[s.card]);
    else e.draw(1);
    this.advance();
  }
}
