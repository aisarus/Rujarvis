/**
 * Начала ответа, озвученные заранее. Синтез даже слова «Так» занимает около
 * секунды, а готовая запись звучит в тот же миг — пока озвучивается остальное.
 * Род ученика и того, кто говорит, ни в одной не назван.
 */

import type { SpeechLanguage } from './types';

export const OPENERS: Record<SpeechLanguage, readonly string[]> = {
  ru: [
    'Верно.', 'Да, сходится.', 'Именно так.', 'Точно.', 'Ход верный.',
    'Пока не сходится.', 'Почти.', 'Не совсем.', 'Давай проверим.', 'Тут есть подвох.',
    'Хороший вопрос.', 'Вопрос честный.', 'Смотри.', 'Сейчас покажу.', 'Давай на примере.', 'Давай разберёмся.', 'Давай проще.', 'Зайдём с другой стороны.', 'Тут легко запутаться.',
    'Так.', 'Хорошо.', 'Понятно.', 'Идём дальше.', 'Давай попробуем.', 'Ничего страшного.', 'Бывает.', 'Держи ещё один.', 'Теперь твоя очередь.',
  ],
  en: [
    'Right.', 'Exactly.', 'That works.', 'Not quite.', 'Almost.', "Let's check.",
    'Good question.', 'Fair question.', 'Look.', 'Let me show you.', "Let's take an example.", "Let's see.", 'Try this.',
    'Okay.', 'Sure.', 'Of course.', 'I see.', 'Oh, really?', 'No problem.', 'Here we go.', 'Your turn.',
  ],
  he: [
    'נכון.', 'בדיוק.', 'מצוין.', 'כמעט.', 'לא בדיוק.',
    'שאלה טובה.', 'הבנתי.', 'ברור.', 'באמת?', 'איזה יופי.', 'אה, יפה.',
    'יופי.', 'טוב.', 'אוקיי.', 'סבבה.', 'בטח.', 'בשמחה.', 'אין בעיה.', 'בסדר גמור.',
  ],
};

/** Одно и то же с точностью до знаков и регистра. */
export function spokenKey(text: string): string {
  return text.toLowerCase().replace(/ё/gu, 'е').replace(/[^\p{L}\d]+/gu, ' ').trim();
}

const KNOWN = new Set(Object.values(OPENERS).flat().map(spokenKey));

export function isOpener(text: string): boolean {
  return KNOWN.has(spokenKey(text));
}
