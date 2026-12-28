import { expect, test } from 'vitest';
import { handLink, readLink, roundLink } from '../src/lab-link';

const PAGE = 'https://example.com/hue-party/lab.html';
const open = (link: string) => readLink(new URL(link).search);

test('產生的連結會打開同一題', () => {
  expect(open(roundLink(PAGE, 25))).toEqual({ round: 25, hand: null });
  for (const difficulty of ['easy', 'normal', 'hard'] as const)
    for (const threat of [false, true]) {
      const hand = { number: 25, threat, difficulty };
      expect(open(handLink(PAGE, hand))).toEqual({ round: null, hand });
    }
});

// 老師可能已經把連結發給學生：格式不能改
test('連結格式固定不變', () => {
  expect(roundLink(PAGE, 25)).toBe(`${PAGE}?round=25#referee`);
  expect(handLink(PAGE, { number: 25, threat: true, difficulty: 'hard' })).toBe(
    `${PAGE}?hand=25&next=few&level=hard#thinking`,
  );
});

test('網址寫錯時當作沒指定', () => {
  expect(readLink('')).toEqual({ round: null, hand: null });
  expect(readLink('?round=0&hand=abc')).toEqual({ round: null, hand: null });
  expect(readLink('?hand=7&level=boss').hand).toEqual({ number: 7, threat: false, difficulty: 'easy' });
});
