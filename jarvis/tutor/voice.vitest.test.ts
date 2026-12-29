import { describe, expect, it } from 'vitest';

import { breaths, headAndTail, speechRuns, tidied, withoutStress } from './voice';

describe('начало первой фразы', () => {
  it.each<[string, [string, string] | null]>([
    ['Про медиану верно, если уточнить одно.', ['Про медиану верно,', 'если уточнить одно.']],
    ['Да, это значение посередине, когда всё по порядку.', ['Да, это значение посередине,', 'когда всё по порядку.']],
    ['Медиана — это тот, кто стоит посередине.', ['Медиана —', 'это тот, кто стоит посередине.']],
    ['Выходит 22,86 минуты ровно', null],
    ['Давай на мороженом.', null],
    ['Посчитаем вместе, ладно?', null],
    ['Смотри, тут всё держится на порядке.', ['Смотри,', 'тут всё держится на порядке.']],
  ])('%s', (text, parts) => {
    expect(headAndTail(text)).toEqual(parts);
  });
});

describe('длинная фраза на вдохах', () => {
  it('куски не длиннее восьмидесяти знаков, слова на месте', () => {
    const text = 'Сначала складываем частоты по порядку, пока не дойдём до половины всех данных: этот интервал и есть медианный, в нём лежит тот, кто стоит ровно посередине.';
    const parts = breaths(text);
    expect(parts.join(' ')).toBe(text);
    expect(parts.length).toBeGreaterThan(1);
    expect(Math.max(...parts.map((p) => p.length))).toBeLessThanOrEqual(80);
  });
  it('короткая остаётся целой, хвостик в одно слово не отрывается', () => {
    expect(breaths('Медиана — это тот, кто стоит посередине.')).toEqual(['Медиана — это тот, кто стоит посередине.']);
    expect(breaths('Значит, половина класса получила меньше двадцати двух баллов, а половина больше, верно?')).toHaveLength(1);
  });
  it('число с запятой не режется', () => {
    expect(breaths('Получилось 22,86 минуты, то есть чуть меньше двадцати трёх минут, и это уже похоже на правду, проверь.').some((p) => p.endsWith('22,'))).toBe(false);
  });
});

describe('фраза по голосам', () => {
  it('русская — одним куском, латиница внутри остаётся', () => {
    expect(speechRuns('Возьмём x равно два.', 'ru')).toEqual([{ text: 'Возьмём x равно два.', language: 'ru' }]);
  });
  it('ивритский термин — своим голосом', () => {
    expect(speechRuns('Это חציון, то есть середина.', 'ru')).toEqual([
      { text: 'Это', language: 'ru' },
      { text: 'חציון', language: 'he' },
      { text: ', то есть середина.', language: 'ru' },
    ]);
  });
  it('целиком на иврите или по-английски', () => {
    expect(speechRuns('מה שלומך היום?', 'ru')).toEqual([{ text: 'מה שלומך היום?', language: 'he' }]);
    expect(speechRuns('How are you?', 'ru')).toEqual([{ text: 'How are you?', language: 'en' }]);
  });
});

it('в субтитрах ударения нет, а «й» и «ё» целы', () => {
  expect(withoutStress('диспе́рсия, йод, ёлка, замо́к')).toBe('дисперсия, йод, ёлка, замок');
});

describe('края и громкость фразы', () => {
  const RATE = 16_000;
  /** `loud` секунд тона между двумя тишинами. */
  const tone = (before: number, loud: number, after: number, level: number): Float32Array =>
    Float32Array.from({ length: (before + loud + after) * RATE }, (_, i) => (i >= before * RATE && i < (before + loud) * RATE ? level * Math.sin(i / 5) : 0));
  const rms = (x: Float32Array): number => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);

  it('тишина по краям срезана, речь цела', () => {
    const { samples } = tidied({ samples: tone(0.5, 1, 0.7, 0.3), sampleRate: RATE });
    expect(samples.length / RATE).toBeGreaterThan(1.15);
    expect(samples.length / RATE).toBeLessThan(1.3);
  });
  it('тихая и громкая фразы звучат одинаково и не хрипят', () => {
    const [quiet, loud] = [0.1, 1.4].map((level) => tidied({ samples: tone(0, 1, 0, level), sampleRate: RATE }).samples) as [Float32Array, Float32Array];
    expect(rms(quiet) / rms(loud)).toBeCloseTo(1, 1);
    expect(Math.max(...loud)).toBeLessThanOrEqual(0.95);
  });
  it('пустой звук не ломает', () => {
    expect(tidied({ samples: new Float32Array(100), sampleRate: RATE }).samples).toHaveLength(100);
    expect(tidied({ samples: new Float32Array(0), sampleRate: RATE }).samples).toHaveLength(0);
  });
});
