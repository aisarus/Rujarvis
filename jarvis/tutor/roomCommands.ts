/**
 * Слова, которые комната выполняет сама, без модели: замолчать, подождать,
 * повторить, помедленнее. Стоп и пауза берутся из общей таблицы Джарвиса —
 * она разбирается первой и на обоих языках.
 */

import { matchVoiceControl } from '../voice/interrupts';

export type RoomCommand = 'stop' | 'pause' | 'resume' | 'repeat' | 'slower' | 'faster' | 'hint' | 'confused' | 'end';

const PHRASES: Array<[RoomCommand, RegExp]> = [
  ['repeat', /^(?:повтори|ещё раз|еще раз|скажи ещ[её] раз|что ты сказал[аи]?|не расслышал[аи]?|не услышал[аи]?|repeat(?: that)?|say (?:that|it) again|once more|one more time|pardon|תחזור|עוד פעם|שוב)$/iu],
  ['slower', /^(?:(?:говори |а |можно |давай )?(?:по)?медленнее|не так быстро|slower|slow down|speak slower|more slowly|לאט יותר|יותר לאט)$/iu],
  ['faster', /^(?:(?:говори |а |можно |давай )?(?:по)?быстрее|faster|speed up|speak faster|יותר מהר)$/iu],
  ['hint', /^(?:(?:дай |можно )?подсказк[ау]|подскажи|намекни|(?:give me )?a hint|hint|רמז|תן לי רמז)$/iu],
  ['confused', /^(?:(?:я )?(?:вообще |ничего )?не (?:понял[аи]?|понимаю)|непонятно|объясни (?:по-другому|проще|ещ[её] раз)|i don'?t (?:understand|get it)|i'?m lost|לא הבנתי)$/iu],
  ['end', /^(?:(?:давай |всё |все )?(?:законч(?:им|и)(?: урок)?|заканчиваем|конец урока|на сегодня (?:всё|все|хватит))|end (?:the )?lesson|let'?s (?:finish|stop here)|that'?s (?:all|enough) for today|נסיים|סיימנו להיום)$/iu],
];

/** «Стоп» доходит как «Стобу», «Стом», «Стоун», «Сто был». */
const MISHEARD_STOP = /^сто(?:[пб]\p{L}{0,2}|м\p{L}?|ун| был)[.!]?$/iu;
/** Ещё и «Стогу», «Сток», «Том», «Top», «Жарис стоп»: такое поверх репетитора — «стоп», а в свой ход может быть ответом. */
const CUT_IN_STOP = /^(?:сто[гкдтнх]\p{L}{0,3}|том|(?!не )\p{L}+[\s,]+стоп|(?:s?top|sop|sto[bp]e?)(?: it| please)?)[.!]?$/iu;

export function roomCommand(said: string, overTutor = false): RoomCommand | null {
  const control = matchVoiceControl(said)?.control;
  if (control === 'stop' || control === 'cancel' || control === 'mute' || MISHEARD_STOP.test(said.trim()) || (overTutor && CUT_IN_STOP.test(said.trim()))) return 'stop';
  if (control === 'pause') return 'pause';
  if (control === 'resume') return 'resume';
  const text = said.trim().replace(/[.!?…]+$/u, '').replace(/^(?:джарвис|jarvis|пожалуйста|слушай|а|ну|так|please)[\s,]+/iu, '').replace(/[\s,]+(?:пожалуйста|please)$/iu, '');
  return PHRASES.find(([, re]) => re.test(text))?.[0] ?? null;
}
