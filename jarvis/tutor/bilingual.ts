/**
 * Слух языкового урока: ученик говорит на чужом языке, а спрашивает на своём.
 *
 * Модель слышит на своём языке всё: из «Не понял» ивритская делает «נה פונה».
 * Две свои модели слушают разом, и верим той, что увереннее (`surer`). Пока их
 * нет, язык узнаёт общая (`hearBilingual`) — и только уверенно: «Medium» с
 * акцентом она принимает за русское слово.
 */

import type { Said } from './hearing';
import { roomCommand } from './roomCommands';
import type { SpeechLanguage } from './types';

/** Замер на 60 людских записях и 62 синтезированных фразах: чужой языку урока речь отстаёт сильнее, кроме слов в один слог. */
const MARGIN = 0.4;

export function surer(own: Said, target: Said): Said {
  if (!target.text || !own.text) return target.text ? target : own;
  if (roomCommand(own.text)) return own;
  if (roomCommand(target.text)) return target;
  return own.sure - target.sure > MARGIN ? own : target;
}

export interface Heard {
  text: string;
  /** Вероятности языков, когда распознавание само определяло язык. */
  languages?: Record<string, number>;
}

export interface BilingualEars {
  native: SpeechLanguage;
  target: SpeechLanguage;
  /** `auto` — язык определяет сама модель. */
  hear(language: SpeechLanguage | 'auto'): Promise<Heard>;
}

const SURE = 0.8;

export async function hearBilingual(e: BilingualEars): Promise<string> {
  if (e.native === e.target) return (await e.hear(e.target)).text;
  const guess = await e.hear('auto');
  const chance = (language: SpeechLanguage): number => guess.languages?.[language] ?? 0;
  if (chance(e.native) >= SURE || chance(e.target) >= SURE) return guess.text;
  return (await e.hear(e.target)).text;
}
