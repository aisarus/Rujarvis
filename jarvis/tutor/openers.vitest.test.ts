import { expect, it } from 'vitest';

import { isOpener, OPENERS } from './openers';
import { MURMURS } from './room';
import { roomCommand } from './roomCommands';

const ALL = Object.values(OPENERS).flat();

it.each(ALL)('«%s» узнаётся как готовое начало', (text) => {
  expect(isOpener(text)).toBe(true);
});

it.each([...ALL, ...Object.values(MURMURS).flat()])('«%s» из колонок не команда', (text) => {
  expect(roomCommand(text, true)).toBeNull();
});
