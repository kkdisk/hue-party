/** 遊戲實驗室的題目連結：老師貼一個網址，全班就直接打開同一題。 */
import type { Difficulty } from './game/engine';
import { parseNumber } from './game/numbered';

export interface HandLink {
  number: number;
  threat: boolean;
  difficulty: Difficulty;
}

const LEVELS: readonly Difficulty[] = ['easy', 'normal', 'hard'];

/** page 是實驗室網址，不含 ? 和 # 之後的部分。 */
export const roundLink = (page: string, number: number): string => `${page}?round=${number}#referee`;

export const handLink = (page: string, { number, threat, difficulty }: HandLink): string =>
  `${page}?hand=${number}&next=${threat ? 'few' : 'many'}&level=${difficulty}#thinking`;

/** 讀出網址指定的題目；沒寫或寫錯的部分就當作沒指定。 */
export function readLink(search: string): { round: number | null; hand: HandLink | null } {
  const query = new URLSearchParams(search);
  const number = parseNumber(query.get('hand') ?? '');
  return {
    round: parseNumber(query.get('round') ?? ''),
    hand:
      number === null
        ? null
        : {
            number,
            threat: query.get('next') === 'few',
            difficulty: LEVELS.find((d) => d === query.get('level')) ?? 'easy',
          },
  };
}
