import { describe, expect, it, vi } from 'vitest';

import { hearBilingual, type Heard } from './bilingual';

const general = (auto: Heard, forced = 'как велено') => vi.fn(async (language: string) => (language === 'auto' ? auto : { text: forced }));

describe('слух языкового урока', () => {
  it('русский вопрос на уроке иврита остаётся русским', async () => {
    const ears = { native: 'ru', target: 'he', general: general({ text: 'Не понял.', languages: { ru: 0.87, en: 0.01 } }), special: async () => ({ text: 'נה פונה.' }) } as const;
    expect(await hearBilingual(ears)).toBe('Не понял.');
  });
  it('иврит слышит своя модель, даже когда общая приняла его за английский', async () => {
    const ears = { native: 'ru', target: 'he', general: general({ text: 'and you will take a fair call.', languages: { en: 0.63 } }), special: async () => ({ text: 'אני רוצה קפה קר.' }) } as const;
    expect(await hearBilingual(ears)).toBe('אני רוצה קפה קר.');
  });
  it('английский узнан — второй раз не распознаётся', async () => {
    const g = general({ text: 'Yes, please.', languages: { en: 0.95 } });
    expect(await hearBilingual({ native: 'ru', target: 'en', general: g })).toBe('Yes, please.');
    expect(g).toHaveBeenCalledTimes(1);
  });
  it('слово с акцентом похоже на русское, но неуверенно — слушаем языком урока', async () => {
    const g = general({ text: 'Берем.', languages: { ru: 0.62, en: 0.13 } }, 'Medium.');
    expect(await hearBilingual({ native: 'ru', target: 'en', general: g })).toBe('Medium.');
  });
  it('своя модель отказала — остаётся общая', async () => {
    const g = general({ text: 'lo evvanti', languages: { he: 0.02 } }, 'לא הבנתי');
    expect(await hearBilingual({ native: 'ru', target: 'he', general: g, special: async () => Promise.reject(new Error('сервер упал')) })).toBe('לא הבנתי');
  });
  it('язык урока — свой: ничего не гадает', async () => {
    const g = general({ text: 'нет' }, 'Yes.');
    expect(await hearBilingual({ native: 'en', target: 'en', general: g })).toBe('Yes.');
    expect(g).toHaveBeenCalledWith('en');
  });
});
