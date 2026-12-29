/**
 * Слух языкового урока: ученик говорит на чужом языке, а спрашивает на своём.
 *
 * Если назвать распознаванию один язык, оно услышит на нём всё: из «Не понял»
 * модель иврита делает «נה פונה». Поэтому свой язык узнаёт общая модель, и
 * только уверенно: «Medium» с акцентом она тоже принимает за русское слово.
 */

import type { SpeechLanguage } from './types';

export interface Heard {
  text: string;
  /** Вероятности языков, когда распознавание само определяло язык. */
  languages?: Record<string, number>;
}

export interface BilingualEars {
  native: SpeechLanguage;
  target: SpeechLanguage;
  /** Общая модель; `auto` — язык определяет сама. */
  general(language: SpeechLanguage | 'auto'): Promise<Heard>;
  /** Модель языка урока, если стоит отдельная; `null` — её сейчас нет. */
  special?(): Promise<Heard | null>;
}

const SURE = 0.8;

export async function hearBilingual(e: BilingualEars): Promise<string> {
  if (e.native === e.target) return (await e.general(e.target)).text;
  const special = e.special?.().catch(() => null);
  const own = await e.general('auto');
  const chance = (language: SpeechLanguage): number => own.languages?.[language] ?? 0;
  if (chance(e.native) >= SURE) return own.text;
  const better = await special;
  if (better) return better.text;
  return chance(e.target) >= SURE ? own.text : (await e.general(e.target)).text;
}
