import { describe, expect, it } from 'vitest';

import { speechRuns, withoutStress } from './voice';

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
