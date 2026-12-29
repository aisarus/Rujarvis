import { describe, expect, it, vi } from 'vitest';

import { hearBilingual, surer, type Heard } from './bilingual';

const model = (auto: Heard, forced = 'как велено') => vi.fn(async (language: string) => (language === 'auto' ? auto : { text: forced }));

describe('кому из двух моделей верить', () => {
  it.each([
    ['русский вопрос', { text: 'Не понял.', sure: -0.22 }, { text: 'ניה פרוניהו', sure: -1.57 }, 'Не понял.'],
    ['короткое русское', { text: 'Да.', sure: -0.32 }, { text: 'דעה', sure: -0.88 }, 'Да.'],
    ['«стоп» — команда, хоть модели и близки', { text: 'Стоп.', sure: -0.31 }, { text: 'סטופ', sure: -0.56 }, 'Стоп.'],
    ['иврит', { text: 'And you will take a fair calbe.', sure: -0.56 }, { text: 'אני רוצה קפה קר', sure: -0.55 }, 'אני רוצה קפה קר'],
    ['иврит, где русская модель увереннее', { text: 'Мотает их на рай холову.', sure: -0.29 }, { text: 'מתי הטכנאי יכול לבוא', sure: -0.59 }, 'מתי הטכנאי יכול לבוא'],
    ['русская модель промолчала', { text: '', sure: -Infinity }, { text: 'שלום', sure: -0.9 }, 'שלום'],
    ['ивритская промолчала', { text: 'Что?', sure: -0.6 }, { text: '', sure: -Infinity }, 'Что?'],
  ])('%s', (_name, own, target, text) => {
    expect(surer(own, target).text).toBe(text);
  });
});

describe('слух языкового урока, пока своих моделей нет', () => {
  it('русский вопрос на уроке иврита остаётся русским', async () => {
    const hear = model({ text: 'Не понял.', languages: { ru: 0.87, en: 0.01 } });
    expect(await hearBilingual({ native: 'ru', target: 'he', hear })).toBe('Не понял.');
  });
  it('английский узнан — второй раз не распознаётся', async () => {
    const hear = model({ text: 'Yes, please.', languages: { en: 0.95 } });
    expect(await hearBilingual({ native: 'ru', target: 'en', hear })).toBe('Yes, please.');
    expect(hear).toHaveBeenCalledTimes(1);
  });
  it('слово с акцентом похоже на русское, но неуверенно — слушаем языком урока', async () => {
    const hear = model({ text: 'Берем.', languages: { ru: 0.62, en: 0.13 } }, 'Medium.');
    expect(await hearBilingual({ native: 'ru', target: 'en', hear })).toBe('Medium.');
  });
  it('язык урока — свой: ничего не гадает', async () => {
    const hear = model({ text: 'нет' }, 'Yes.');
    expect(await hearBilingual({ native: 'en', target: 'en', hear })).toBe('Yes.');
    expect(hear).toHaveBeenCalledWith('en');
  });
});
