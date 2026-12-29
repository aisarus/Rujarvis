/**
 * Начала ответа, озвученные заранее. Синтез даже слова «Так» занимает около
 * секунды, а готовая запись звучит в тот же миг — пока озвучивается остальное.
 * Род ученика и того, кто говорит, ни в одной не назван.
 */

import type { SpeechLanguage } from './types';

type Case = 'right' | 'wrong' | 'question' | 'lost' | 'any';

/** По случаям: одним списком модель утешала того, кто просто спросил. */
export const OPENERS_BY_CASE: Record<SpeechLanguage, Record<Case, readonly string[]>> = {
  ru: {
    right: ['Верно.', 'Да, сходится.', 'Именно так.', 'Точно.', 'Ход верный.'],
    wrong: ['Пока не сходится.', 'Почти.', 'Не совсем.', 'Давай проверим.', 'Тут есть подвох.'],
    question: ['Хороший вопрос.', 'Смотри.', 'Сейчас покажу.', 'Давай на примере.', 'Давай разберёмся.', 'Тут всё просто.'],
    lost: ['Давай проще.', 'Зайдём с другой стороны.', 'Тут легко запутаться.', 'Ничего страшного.', 'Бывает.'],
    any: ['Так.', 'Хорошо.', 'Понятно.', 'Идём дальше.', 'Давай попробуем.', 'Держи ещё один.', 'Теперь твоя очередь.'],
  },
  en: {
    right: ['Right.', 'Exactly.', 'That works.'],
    wrong: ['Not quite.', 'Almost.', "Let's check."],
    question: ['Good question.', 'Fair question.', 'Look.', 'Let me show you.', "Let's take an example."],
    lost: ['No problem.', "Let's see.", 'Try this.'],
    any: ['Okay.', 'Sure.', 'Of course.', 'I see.', 'Oh, really?', 'Here we go.', 'Your turn.'],
  },
  he: {
    right: ['נכון.', 'בדיוק.', 'מצוין.'],
    wrong: ['כמעט.', 'לא בדיוק.'],
    question: ['שאלה טובה.', 'ברור.', 'בטח.', 'בשמחה.'],
    lost: ['אין בעיה.', 'בסדר גמור.'],
    any: ['הבנתי.', 'באמת?', 'איזה יופי.', 'אה, יפה.', 'יופי.', 'טוב.', 'אוקיי.', 'סבבה.'],
  },
};

const flat = (language: SpeechLanguage): readonly string[] => Object.values(OPENERS_BY_CASE[language]).flat();
export const OPENERS: Record<SpeechLanguage, readonly string[]> = { ru: flat('ru'), en: flat('en'), he: flat('he') };

/** Одно и то же с точностью до знаков и регистра. */
export function spokenKey(text: string): string {
  return text.toLowerCase().replace(/ё/gu, 'е').replace(/[^\p{L}\d]+/gu, ' ').trim();
}

const KNOWN = new Set(Object.values(OPENERS).flat().map(spokenKey));

export function isOpener(text: string): boolean {
  return KNOWN.has(spokenKey(text));
}
