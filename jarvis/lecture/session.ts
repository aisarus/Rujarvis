/**
 * Конспект лекции на ходу: звук → расшифровка → разделы конспекта → итог.
 *
 * Конспект пишется на языке интерфейса (русский или английский), рядом —
 * дословная расшифровка на языке лекции и звук. Лекция на другом языке —
 * термины в конспекте идут в скобках так, как их сказал лектор: по ним потом
 * ищут в учебнике и на экзамене. Конспект пишется в Obsidian и виден, пока
 * идёт лекция.
 *
 * ## Две очереди
 *
 * Расшифровка кусок за куском дописывается сразу: это то, что человек видит
 * живым. Разделы конспекта делает модель, и каждый — десятки секунд: в одной
 * очереди с расшифровкой они задерживали бы её на всё это время. Поэтому у
 * разделов своя очередь, а расшифровка их не ждёт.
 *
 * ## Что здесь не делается
 *
 * Звук не распознаётся и модель не зовётся — это приходит снаружи
 * (`transcribe`, `summarize`): мост подставляет сервер whisper.cpp и Claude
 * Code по подписке, проверки — подделки.
 */

import { closeSync, openSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { appendFile, mkdir, open, readFile, stat, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  finalStyleRules,
  fromSummary,
  NOTES_LANGUAGES,
  notesLanguageName,
  obsidianRules,
  sectionStyleRules,
  tidyNoteMarkdown,
  writeAllIn,
  type NoteLanguages,
  type NotesLanguage,
  type NotesStyle,
} from '../notes/style';
import { writeFileAtomic } from './atomicWrite';
import { splitCourseAndTopic } from './courses';
import { gapLine, gapsSeconds, mergeGaps, transcribeRange, type Gap } from './retranscribe';
import { lectureFileBase } from './vault';

export type { NotesLanguage } from '../notes/style';

export interface LectureDeps {
  transcribe(samples: Float32Array, sampleRate: number): Promise<string>;
  summarize(prompt: string): Promise<string>;
  /** Итог лекции — сильнейшей моделью (`createFinalSummarizer`); нет — тем же `summarize`. */
  summarizeFinal?(prompt: string): Promise<string>;
  /** Язык лекции — код Whisper («ru», «en», «he»…). По умолчанию — язык конспекта. */
  lectureLanguage?: string;
  /** Язык конспекта. По умолчанию — русский. */
  notesLanguage?: NotesLanguage;
  /** Вид конспекта в Obsidian. По умолчанию — «Разбор». */
  notesStyle?: NotesStyle;
  /** Не чаще, чем раз в столько звука, — раздел конспекта. */
  sectionEveryMs?: number;
  /** И не меньше стольких новых слов расшифровки. */
  sectionMinWords?: number;
  log?(line: string): void;
  /**
   * Беда, о которой человек должен узнать сразу, а не вечером над пустой
   * заметкой: звук не пишется на диск или куски не распознаются. `problem` —
   * причина; null — прошло.
   */
  trouble?(what: 'audio' | 'transcribe', problem: string | null): void;
}

export interface LectureResult {
  notesFile: string;
  transcriptFile: string;
  audioFile: string;
  words: number;
  sections: number;
  /** Сколько звука записано, секунды. */
  durationSec: number;
  /** Курс и тема — как их назвала модель в итоге; итога нет — нет и их. */
  course?: string;
  topic?: string;
  /** Итог написан. Нет при непустой расшифровке — конспект не дописан. */
  summary: boolean;
  /** Почему итога нет — словами модели или CLI (кончился лимит, нет сети). */
  summaryError?: string;
  /** Сколько разделов осталось заглушками «Раздел не собрался». */
  failedSections: number;
  /** Сколько секунд звука записано, но не распознано: дыры в расшифровке. */
  untranscribedSec: number;
  /** Сколько секунд звука не легло на диск (кончилось место): в записи на их месте тишина. */
  audioLostSec: number;
}

/** Конспект не дописан: есть что переделать при следующем запуске. */
export function lectureIncomplete(итог: Pick<LectureResult, 'words' | 'summary' | 'failedSections' | 'untranscribedSec'>): boolean {
  return итог.failedSections > 0 || итог.untranscribedSec > 0 || (итог.words > 0 && !итог.summary);
}

/** Заглушка раздела, который модель не написала, — на любом языке конспекта. */
export const FAILED_SECTION = /^> (?:Раздел не собрался|This section failed|החלק הזה לא נכתב) \(.*$/mu;

/** Слова самой заметки: заголовки и подписи — на языке конспекта. */
export const NOTES_WORDS = {
  ru: {
    notes: '## Конспект',
    lecture: 'Лекция',
    transcript: 'Расшифровка',
    transcriptFile: 'расшифровка',
    audio: 'звук',
    notesLink: 'Конспект',
    section: 'Раздел',
    skip: 'ПРОПУСК',
    failed: (why: string) => `> Раздел не собрался (${why}). Текст — в расшифровке.`,
  },
  en: {
    notes: '## Notes',
    lecture: 'Lecture',
    transcript: 'Transcript',
    transcriptFile: 'transcript',
    audio: 'audio',
    notesLink: 'Notes',
    section: 'Section',
    skip: 'SKIP',
    failed: (why: string) => `> This section failed (${why}). The text is in the transcript.`,
  },
  he: {
    notes: '## סיכום',
    lecture: 'הרצאה',
    transcript: 'תמלול',
    transcriptFile: 'תמלול',
    audio: 'הקלטה',
    notesLink: 'סיכום',
    section: 'חלק',
    skip: 'SKIP',
    failed: (why: string) => `> החלק הזה לא נכתב (${why}). הטקסט נמצא בתמלול.`,
  },
} as const;

/**
 * На каком языке написана заметка — по заголовку раздела конспекта; не понять
 * — null. Язык конспекта курса можно сменить, а прежние лекции остаются на
 * прежнем языке: читать заметку надо на её языке, а не на нынешнем курса.
 */
export function notesLanguageOf(text: string): NotesLanguage | null {
  for (const язык of NOTES_LANGUAGES) {
    if (new RegExp(`^${NOTES_WORDS[язык].notes}[ \\t]*$`, 'mu').test(text)) return язык;
  }
  return null;
}

/**
 * Названия языков лекции в тексте промпта. Нет в списке — код как есть:
 * модель его поймёт, а человеку в промпте он не виден.
 */
const ЯЗЫКИ: Record<string, { ru: string; en: string }> = {
  ru: { ru: 'русском', en: 'Russian' },
  en: { ru: 'английском', en: 'English' },
  he: { ru: 'иврите', en: 'Hebrew' },
  uk: { ru: 'украинском', en: 'Ukrainian' },
  de: { ru: 'немецком', en: 'German' },
  fr: { ru: 'французском', en: 'French' },
  es: { ru: 'испанском', en: 'Spanish' },
  ar: { ru: 'арабском', en: 'Arabic' },
};

function названиеЯзыка(код: string, notes: NotesLanguage): string {
  return ЯЗЫКИ[код]?.[notes === 'ru' ? 'ru' : 'en'] ?? (notes === 'ru' ? `языке «${код}»` : `language "${код}"`);
}

export interface PromptLanguages {
  lecture: string;
  notes: NotesLanguage;
  /** Вид конспекта (`jarvis/notes/style.ts`); нет — «Разбор». */
  style?: NotesStyle;
}

function слова(текст: string): number {
  return текст.split(/\s+/u).filter(Boolean).length;
}

export function метка(мс: number): string {
  const всего = Math.max(0, Math.floor(мс / 1000));
  const часы = Math.floor(всего / 3600);
  const минуты = Math.floor((всего % 3600) / 60);
  const секунды = всего % 60;
  const мм = `${String(минуты).padStart(2, '0')}:${String(секунды).padStart(2, '0')}`;
  return часы > 0 ? `${часы}:${мм}` : мм;
}

/**
 * Куски расшифровки для модели — каждый со своей меткой времени: по ней
 * пометка о сомнительном числе ведёт к месту в звуке, где его можно переслушать.
 */
export function timedTranscript(куски: ReadonlyArray<{ текст: string; от: number }>): string {
  return куски.map((к) => `[${метка(к.от)}] ${к.текст}`).join('\n');
}

/**
 * Правило проверки — общее для раздела и итога: числа, а за ними формулы,
 * обозначения, определения и ответы.
 *
 * Живой прогон 03.11.2026 (микроэкономика на иврите): Whisper услышал «340»
 * вместо 3140, «1200» вместо 1250 и разрезал 1890 на «1000, 890», а конспект
 * молча записал точку A как (1000, 890). По конспекту учатся к экзамену, так
 * что число правится только тогда, когда его доказывает арифметика самой
 * лекции, и всегда с пометкой; знания модели доказательством не считаются —
 * данные задачи берутся только из лекции.
 *
 * Тот же день, статистика: конспект записал формулу медианы с n — шириной
 * класса (в курсе n — число наблюдений, ширина — l), назвал частоту
 * плотностью и переписал ответ лектора «1 и 3», хотя по расчёту медиану
 * меняют 1 и 4. Буквы путает распознавание, ошибается и сам лектор, так что
 * формулы и ответы сверяются ещё и со знанием предмета. Но на экзамене
 * принимают только формулу и символы курса: знание предмета проверяет смысл,
 * а не меняет обозначения курса на учебниковые.
 *
 * Примеры — нарочно не из этих лекций: иначе живой прогон проверял бы
 * пример, а не правило.
 */
function правилоПроверки(notes: NotesLanguage, где: 'кусок' | 'лекция'): string[] {
  if (notes !== 'ru') {
    const область = где === 'кусок' ? 'in this chunk and in the sections already written' : 'anywhere in the transcript';
    return [
      'Numbers need special care. The student studies for exams from these notes, so a wrong number teaches the wrong thing — and recognition gets numbers wrong in particular: it splits one into two ("1000, 450" for 1450), drops a digit ("270" for 2070), swaps in a near one ("1300" for 1350).',
      `Check every number in a problem statement, calculation or answer against the data and arithmetic stated in this same lecture — ${область} — including how many values the problem has and the result the lecture states for it later:`,
      '- it agrees — write it as is, with no mark;',
      "- the lecture's own data and arithmetic prove a different value beyond doubt — write the proven value followed right away by a mark with the time of the line where the misheard number was said: \"(⚠ 12:05: heard 1300, by calculation 1350)\";",
      '- it does not agree or looks cut off, and the right value cannot be derived from the lecture — keep it as heard and flag the doubt: "(⚠ 12:05: heard 270 — does not agree with …, cannot be checked)";',
      '- never put in a number that cannot be derived from the lecture itself — not from your own knowledge, not "by sense". This is about the givens; a computed result and a stated answer you check by arithmetic, as below.',
      '',
      `Formulas, notation, definitions, solution steps and stated answers need the same care. Do not copy them blindly: recognition mixes up letters and terms, and the lecturer can be wrong too. Check them against the lecture itself — ${область} — and against knowledge of the subject:`,
      "- notation is the course's: take which letter stands for what, and its case, from the lecture when it is clear and consistent — a small and a capital letter are different symbols, so \"small k\" is k, not K; do not swap in textbook notation — the exam accepts the course's formula and symbols only;",
      '- it agrees — write it as is, with no mark;',
      "- what was heard contradicts the subject or the lecture itself, and the right version is beyond doubt — write the right version followed right away by a mark with the time of the line where it was heard: \"(⚠ 12:05: heard 'k is the mass', in the course formula k is the spring constant)\"; this includes a wrong letter or term heard in a substitution or worked example;",
      '- one quantity is called by two terms that are different things in the subject — keep the right one and mark the other, even if the lecturer said it;',
      "- a formula was not said in full but all its parts were named — assemble it in the course notation and mark it: \"(⚠ 12:05: the formula was not said in full, assembled from its named parts — check against the slide)\";",
      "- the lecturer's answer or conclusion fails by calculation — do not write it down as right: write what the calculation gives and mark it: \"(⚠ 12:05: the lecturer said 'answer B', by calculation it is C — check against the slide)\";",
      '- not sure which is right — keep it as heard and flag the doubt;',
      '- correct none of this silently: every correction gets a mark.',
      'The time in a mark is the label of the line where it was said, in full as the transcript has it — past the first hour with the hour: 1:05:07.',
      'Write nothing about the checking itself beyond these marks.',
    ];
  }
  const область = где === 'кусок' ? 'в этом куске и в уже написанных разделах' : 'во всей расшифровке';
  return [
    'Числа — отдельно. По конспекту учатся к экзамену, и неверное число в нём учит неправильному, — а распознавание путает именно числа: режет одно на два («1000, 450» вместо 1450), теряет разряд («270» вместо 2070), подменяет близким («1300» вместо 1350).',
    `Каждое число в условии, расчёте или ответе сверяй с данными и арифметикой, прозвучавшими в этой же лекции, — ${область}, — в том числе сколько значений в условии задачи и какой итог для неё назван дальше:`,
    '- сходится — пиши как есть, без пометок;',
    '- данные и расчёт самой лекции однозначно доказывают другое значение — пиши доказанное, а сразу за ним пометку с меткой строки, где прозвучало услышанное: «(⚠ 12:05: на слух 1300, по расчёту 1350)»;',
    '- не сходится или выглядит обрезанным, а верное из лекции не вывести — оставь как услышано и пометь сомнение: «(⚠ 12:05: на слух 270 — не сходится с …, проверить нечем)»;',
    '- никогда не подставляй число, которого нельзя вывести из самой лекции: ни из своих знаний, ни «по смыслу». Это о данных; итог расчёта и названный ответ проверяй арифметикой, как ниже.',
    '',
    `Формулы, обозначения, определения, шаги решения и названные ответы — так же строго. Не переписывай их вслепую: распознавание путает буквы и термины, а лектор и сам может ошибиться. Сверяй их с самой лекцией — ${область} — и со знанием предмета:`,
    '- обозначения — курса: какой буквой что обозначено и в каком регистре, бери из лекции, когда это видно и не противоречит ей самой, — маленькая и большая буква — разные обозначения, «маленькое k» — это k, а не K; учебниковых обозначений вместо них не ставь — на экзамене принимают только формулу и символы курса;',
    '- сходится — пиши как есть, без пометок;',
    '- услышанное противоречит предмету или самой лекции, а верное не вызывает сомнений — пиши верное, а сразу за ним пометку с меткой строки, где прозвучало услышанное: «(⚠ 12:05: на слух «k — масса груза», в формуле курса k — жёсткость пружины)»; это касается и не той буквы или не того термина в подстановке или разборе примера;',
    '- одну величину называют двумя терминами, а в предмете это разные понятия, — оставь верный и пометь другой, даже если так сказал сам лектор;',
    '- формула прозвучала не целиком, а все её части названы — собери её в обозначениях курса и пометь: «(⚠ 12:05: формула целиком не прозвучала, собрана по названным частям — сверить со слайдом)»;',
    '- ответ или вывод лектора не сходится с расчётом — не записывай его как верный: пиши, что выходит по расчёту, и пометь: «(⚠ 12:05: лектор сказал «ответ Б», по расчёту выходит В — сверить со слайдом)»;',
    '- не уверен, что верно, — оставь как услышано и пометь сомнение;',
    '- молча не правь ничего из этого: каждое исправление — с пометкой.',
    'Время в пометке — метка той строки, где это прозвучало, целиком, как в расшифровке: после первого часа — с часами, 1:05:07.',
    'О самой проверке не пиши ничего, кроме этих пометок.',
  ];
}

/**
 * Ответ — это и есть текст заметки.
 *
 * Живая проверка 20.10.2026: в промпте стояло «конспект живёт в Obsidian», и
 * Claude Code полез открывать хранилище, получил отказ и начал раздел словами
 * «Доступа к хранилищу Obsidian сейчас нет — вставьте раздел сами». Модели
 * незачем знать, куда ляжет текст: только что вернуть.
 */
const ОТВЕТ_ТЕКСТОМ = {
  ru: 'Ответь только текстом в разметке Markdown: ничего не открывай, не читай и не сохраняй — твой ответ целиком и есть текст, его вставит программа. Никаких пояснений до и после.',
  en: 'Reply with the Markdown text only: open, read or save nothing — your whole reply is the text, a program inserts it. No remarks before or after.',
} as const;

/** Языки для правил оформления: чужой язык лекции — по имени, свой — null. */
function языкиЗаметки(языки: PromptLanguages): NoteLanguages {
  return {
    notes: языки.notes,
    foreign: языки.lecture !== языки.notes ? названиеЯзыка(языки.lecture, языки.notes) : null,
  };
}

const ПРИМЕР_ЗАГОЛОВКА: Record<NotesLanguage, string> = { ru: 'Кривая спроса', en: 'The demand curve', he: 'עקומת הביקוש' };

/** Сколько символов из написанных разделов получает следующий: около 2 тыс. токенов. */
export const PRIOR_DIGEST_CHARS = 6000;

/**
 * Что нужно следующему разделу из уже написанных.
 *
 * Все прежние целиком — расход растёт с квадратом длины лекции: на статистике
 * 03.11.2026 (26 разделов) это 370 тыс. символов сверх самой расшифровки. Для
 * сверки хватает последнего раздела целиком — задача обычно ещё продолжается — и
 * строк с числами, формулами и пометками из более ранних, начиная со свежих.
 */
export function priorDigest(прежние: readonly string[], лимит = PRIOR_DIGEST_CHARS): string {
  const последний = (прежние.at(-1) ?? '').slice(0, лимит);
  const части = [последний];
  let осталось = лимит - последний.length;
  for (let i = прежние.length - 2; i >= 0; i--) {
    const [заголовок = '', ...строки] = (прежние[i] ?? '').split('\n');
    const нужные = строки.filter((строка) => /[\d$⚠]/u.test(строка));
    if (нужные.length === 0) continue;
    const часть = [заголовок, ...нужные].join('\n');
    if (часть.length + 2 > осталось) break;
    части.unshift(часть);
    осталось -= часть.length + 2;
  }
  return части.join('\n\n');
}

/**
 * Раздел конспекта: кусок расшифровки → один раздел.
 *
 * Метки «[мм:сс]» в куске — место в звуке лекции: по ним модель ставит минуту
 * у слов лектора и у пометок. Как оформлять раздел — по виду конспекта, который
 * выбрал человек; общие правила разметки — одни на все заметки Джарвиса.
 *
 * `прежние` — тексты уже написанных разделов, а не одни их названия: условие
 * задачи звучит в одном куске, а ответ — через десять минут в другом, и сверить
 * число из куска без них не с чем. В промпт они идут сводкой (`priorDigest`).
 *
 * Заголовок раздела и тема лекции — без формул: их видят не только в Obsidian.
 * Тему произносит голос, показывает оверлей, она уходит в имя файла; заголовки
 * как есть показывает окно учёбы.
 */
export function sectionPrompt(
  кусок: string,
  subject: string,
  прежние: readonly string[],
  языки: PromptLanguages = { lecture: 'ru', notes: 'ru' },
): string {
  const чужой = языки.lecture !== языки.notes;
  const язык = названиеЯзыка(языки.lecture, языки.notes);
  const вид = языки.style ?? 'razbor';
  const правила = [...sectionStyleRules(вид, языкиЗаметки(языки)), ...obsidianRules(языкиЗаметки(языки)).map((п) => `- ${п}`)];
  if (языки.notes !== 'ru') {
    const имя = notesLanguageName(языки.notes);
    return [
      `You are taking notes on a lecture${чужой ? ` in ${язык}` : ''} for a student who reads ${имя}.`,
      ОТВЕТ_ТЕКСТОМ.en,
      ...writeAllIn(языки.notes),
      `Subject: ${subject || 'not given'}.`,
      'Below is a new chunk of the verbatim transcript; each line starts with its time [mm:ss]. Recognition is automatic and has errors: restore the meaning, not the letters — except numbers, formulas and notation, see below. The "[mm:ss]" labels are only for citing the lecturer and for marks, do not copy them otherwise.',
      '',
      `Write ONE section of notes in ${имя}:`,
      `- the first line is a heading: "### " and the topic of this chunk in your own words, with no formulas (for example, "### ${ПРИМЕР_ЗАГОЛОВКА[языки.notes]}");`,
      ...правила,
      '- no introductions, no retelling of earlier sections, nothing made up;',
      '- the chunk is cut by time and may start and end mid-sentence: leave out what is cut off at the edges, do not mark it.',
      `If the chunk has neither lecture content nor course logistics (noise, chatter, sound checks), reply with one word: ${NOTES_WORDS.en.skip}`,
      '',
      ...правилоПроверки(языки.notes, 'кусок'),
      '',
      прежние.length > 0
        ? `Sections already written — do not repeat them, but check numbers, formulas and notation against them:\n\n${priorDigest(прежние)}`
        : 'Sections already written: none yet.',
      '',
      'Transcript:',
      кусок,
    ].join('\n');
  }
  return [
    `Ты конспектируешь лекцию${чужой ? ` на ${язык}` : ''} для студента, который читает по-русски.`,
    ОТВЕТ_ТЕКСТОМ.ru,
    `Предмет: ${subject || 'не назван'}.`,
    'Ниже — новый кусок дословной расшифровки, каждая строка начинается со своего времени [мм:сс]. Распознавание автоматическое, в нём бывают ошибки: восстанавливай смысл, а не буквы, — кроме чисел, формул и обозначений, о них ниже. Метки «[мм:сс]» — только для подписи слов лектора и пометок, больше никуда их не переноси.',
    '',
    'Сделай ОДИН раздел конспекта на русском:',
    '- первая строка — заголовок: «### » и тема этого куска своими словами, без формул (например, «### Кривая спроса»);',
    ...правила,
    '- без вступлений, без пересказа прошлых разделов, без выдуманного;',
    '- кусок режется по времени и может начинаться и кончаться на полуслове: оборванное по краям просто опусти, не помечай.',
    `Если в куске нет ни содержания лекции, ни организационного (шум, болтовня, проверка звука) — ответь одним словом: ${NOTES_WORDS.ru.skip}`,
    '',
    ...правилоПроверки('ru', 'кусок'),
    '',
    прежние.length > 0
      ? `Уже написанные разделы — не повторяй их, но сверяй с ними числа, формулы и обозначения:\n\n${priorDigest(прежние)}`
      : 'Уже написанные разделы: ещё нет.',
    '',
    'Расшифровка:',
    кусок,
  ].join('\n');
}

/** Итог лекции: курс и тема двумя строками, дальше — части по виду конспекта. */
export function finalPrompt(
  расшифровка: string,
  subject: string,
  языки: PromptLanguages = { lecture: 'ru', notes: 'ru' },
  курсы: readonly string[] = [],
): string {
  const чужой = языки.lecture !== языки.notes;
  const язык = названиеЯзыка(языки.lecture, языки.notes);
  const вид = языки.style ?? 'razbor';
  const части = finalStyleRules(вид, языкиЗаметки(языки));
  const разметка = obsidianRules(языкиЗаметки(языки)).map((п) => `- ${п}`);
  if (языки.notes !== 'ru') {
    const имя = notesLanguageName(языки.notes);
    return [
      `Below is the whole transcript of a lecture${чужой ? ` in ${язык}` : ''} (automatic recognition, with errors; each line starts with its time [mm:ss]).`,
      ОТВЕТ_ТЕКСТОМ.en,
      ...writeAllIn(языки.notes),
      `Subject as the student named it: ${subject || 'not given'}.`,
      `The student's courses: ${курсы.length > 0 ? курсы.join('; ') : 'none yet'}.`,
      '',
      'Start with two lines:',
      `Course: <which of the student's courses this lecture belongs to, exactly as listed; if none fits — a short name for a new course, in ${имя}>`,
      `Topic: <the topic of this lecture in 3–6 words, in ${имя}, with no formulas>`,
      '',
      `Then write these parts in ${имя}, in this order, with no introduction and nothing made up:`,
      ...части,
      '',
      'Formatting:',
      ...разметка,
      '',
      ...правилоПроверки(языки.notes, 'лекция'),
      '',
      'Transcript:',
      расшифровка,
    ].join('\n');
  }
  return [
    `Ниже — вся расшифровка лекции${чужой ? ` на ${язык}` : ''} (распознавание автоматическое, с ошибками; каждая строка начинается со своего времени [мм:сс]).`,
    ОТВЕТ_ТЕКСТОМ.ru,
    `Предмет, как его назвал студент: ${subject || 'не назван'}.`,
    `Курсы студента: ${курсы.length > 0 ? курсы.join('; ') : 'пока нет'}.`,
    '',
    'Начни с двух строк:',
    'Предмет: <к какому из курсов студента относится лекция — точно как в списке; если ни один не подходит — короткое название нового курса по-русски, в именительном падеже>',
    'Тема: <тема этой лекции в 3–6 словах, по-русски, без формул>',
    '',
    'Дальше напиши на русском эти части, по порядку, без вступлений и без выдуманного:',
    ...части,
    '',
    'Оформление:',
    ...разметка,
    '',
    ...правилоПроверки('ru', 'лекция'),
    '',
    'Расшифровка:',
    расшифровка,
  ].join('\n');
}

/**
 * Ответ модели → раздел: заголовок обязателен, отказ — ничего. Отказ
 * узнаётся на обоих языках: модель иногда отвечает не тем словом, что просили.
 */
export function sectionFromReply(ответ: string, номер: number, notes: NotesLanguage = 'ru'): string | null {
  let текст = tidyNoteMarkdown(ответ);
  // Слова модели до заголовка раздела — не конспект («доступа нет, вставьте сами»).
  const заголовок = текст.search(/^### /mu);
  if (заголовок > 0) текст = текст.slice(заголовок);
  const начало = текст.toUpperCase();
  if (!текст || начало.startsWith(NOTES_WORDS.ru.skip) || начало.startsWith(NOTES_WORDS.en.skip)) return null;
  return текст.startsWith('### ') ? текст : `### ${NOTES_WORDS[notes].section} ${номер}\n${текст}`;
}

/**
 * Время раздела — в его заголовке: «### Пределы (12:40–17:55)». Своё время
 * модель иногда пишет сама — по образцу прежних разделов, которые видит со
 * временем (живой прогон 03.11.2026: «(10:41–13:51) (10:41–16:03)»); верное —
 * только то, что знает код. Время снимается и со второго заголовка, если
 * модель разбила кусок надвое: там она теряла час — «### Организационное
 * (10:22–10:41)» посреди второго часа лекции.
 */
export function withRange(раздел: string, отМс: number, доМс: number): string {
  const [первая, ...остальное] = раздел.split('\n').map((строка) =>
    строка.startsWith('### ') ? строка.replace(/\s*\(\d+(?::\d\d){1,2}\s*[–-]\s*\d+(?::\d\d){1,2}\)\s*$/u, '') : строка,
  );
  return [`${первая ?? ''} (${метка(отМс)}–${метка(доМс)})`, ...остальное].join('\n');
}

/** Название раздела без «### » и без времени. */
export function sectionTitle(строка: string): string {
  return строка
    .replace(/^###\s*/u, '')
    .replace(/\s*\(\d[\d:]*–\d[\d:]*\)\s*$/u, '')
    // Прежний промпт показывал заголовок «### Тема куска», и модель
    // иногда повторяла его буквально: «Тема куска: Большая история».
    .replace(/^(тема куска|topic of the chunk)\s*[:—-]\s*/iu, '')
    .trim();
}

export class LectureSession {
  readonly notesFile: string;
  readonly transcriptFile: string;
  readonly audioFile: string;
  /** Когда лекция началась — для свойств заметки и расписания. */
  readonly startedAt: Date;

  private расшифровка: Promise<void> = Promise.resolve();
  private разделы: Promise<void> = Promise.resolve();
  private копится: Array<{ текст: string; от: number; до: number }> = [];
  private readonly вся: Array<{ текст: string; от: number }> = [];
  /** Написанные разделы целиком, со временем: следующим — чтобы сверять числа. */
  private readonly прежние: string[] = [];
  /** Сколько звука принято, мс: запись сплошная, и это же — место в WAV. */
  private мсЗвука = 0;
  /** Сколько секунд звука ждёт распознавания. */
  private вОчереди = 0;
  /** Запись звука в файл — своей очередью, впереди распознавания. */
  private запись: Promise<void> = Promise.resolve();
  /** Где кончился прошлый раздел, мс звука. */
  private последнийРаздел = 0;
  private номерРаздела = 0;
  /** Сколько байт звука принято: столько должно лежать в файле за заголовком. */
  private принятоБайт = 0;
  /** Запись звука на диск сорвалась и ещё не наладилась. */
  private сбойЗвука = false;
  /** Сколько байт звука не легло на диск: на их месте в записи тишина. */
  private потеряноБайт = 0;
  /** Куски, которые не распознались: звук в записи есть, текста нет. */
  private дыры: Gap[] = [];
  private бедаРаспознавания = false;
  /** Расшифровку на диске пора переписать целиком: строка не дописалась или дыру добрали. */
  private переписать = false;
  private несобранных = 0;
  private шапка = '';
  private частотаЗвука = 16_000;
  private закончена = false;
  private readonly языки: PromptLanguages;
  private readonly слова: (typeof NOTES_WORDS)[NotesLanguage];

  constructor(
    private readonly folder: string,
    private readonly subject: string,
    private readonly deps: LectureDeps,
    when: Date = new Date(),
  ) {
    const notes = deps.notesLanguage ?? 'ru';
    this.языки = { lecture: deps.lectureLanguage ?? notes, notes, style: deps.notesStyle };
    this.слова = NOTES_WORDS[notes];
    const base = lectureFileBase(subject, when, notes);
    this.notesFile = path.join(folder, `${base}.md`);
    this.transcriptFile = path.join(folder, `${base} — ${this.слова.transcriptFile}.md`);
    this.audioFile = path.join(folder, `${base}.wav`);
    this.startedAt = when;
  }

  async start(): Promise<void> {
    await mkdir(this.folder, { recursive: true });
    const base = path.basename(this.notesFile, '.md');
    const с = this.слова;
    const предмет = this.subject || с.lecture;
    const расшифровка = path.basename(this.transcriptFile, '.md');
    await writeFile(
      this.notesFile,
      [
        `# ${предмет}`,
        '',
        `${с.transcript}: [[${расшифровка}]] · ${с.audio}: ${path.basename(this.audioFile)}`,
        '',
        с.notes,
        '',
        '',
      ].join('\n'),
      'utf8',
    );
    this.шапка = `# ${с.transcript} — ${предмет}\n\n${с.notesLink}: [[${base}]]\n\n`;
    await writeFile(this.transcriptFile, this.шапка, 'utf8');
    await writeFile(this.audioFile, wavHeader(0, this.частотаЗвука));
  }

  /**
   * Кусок звука лекции: в запись, в расшифровку, и — когда накопилось — в раздел.
   *
   * Запись сплошная, тишина тоже пишется: метка куска — его место в самом
   * звуке, а не время прихода. По ней потом включается звук «с той минуты»,
   * и она обязана с ним совпадать.
   */
  addAudio(samples: Float32Array, sampleRate: number): void {
    if (this.закончена) return;
    const когда = this.мсЗвука;
    const конец = когда + (samples.length / sampleRate) * 1000;
    this.мсЗвука = конец;
    const секунд = samples.length / sampleRate;
    if (когда === 0) this.частотаЗвука = sampleRate;
    // Звук — в файл сразу, своей очередью, а не когда до куска дойдёт
    // распознавание. На машине, которая распознаёт медленнее речи (мак на
    // Intel без видеокарты), очередь распознавания отстаёт на десятки минут,
    // и закрой человек Джарвис в это время — нераспознанный звук пропал бы
    // вместе с памятью. Запись от скорости распознавания не зависит.
    const pcm = pcm16(samples);
    this.запись = this.запись.then(() => this.дописатьЗвук(pcm, когда));
    this.вОчереди += секунд;
    // Упавший кусок не должен останавливать очередь: цепочка обещаний после
    // отказа пропускала бы все следующие куски до конца лекции.
    this.расшифровка = this.расшифровка.then(async () => {
      try {
        await this.кусок(samples, sampleRate, когда, конец);
      } catch (error) {
        this.deps.log?.(`кусок ${метка(когда)} не записан: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        this.вОчереди -= секунд;
      }
    });
  }

  /**
   * Звук куска — в файл, и ровно на своё место.
   *
   * Метка времени куска — его место в записи. Не записался кусок (кончилось
   * место на диске) — и всё, что записалось после, съехало бы раньше своих
   * меток: «▶ с этой минуты» играл бы другую минуту, а дыры добирались бы не
   * из того звука. Поэтому перед следующей удачной записью недостающее
   * добивается тишиной, а человеку о беде говорится сразу.
   */
  private async дописатьЗвук(pcm: Buffer, когда: number): Promise<void> {
    try {
      if (this.сбойЗвука) await this.выровнятьЗвук();
      await appendFile(this.audioFile, pcm);
      if (this.сбойЗвука) {
        this.сбойЗвука = false;
        this.deps.log?.(`звук снова пишется, с ${метка(когда)}`);
        this.deps.trouble?.('audio', null);
      }
    } catch (error) {
      const причина = error instanceof Error ? error.message : String(error);
      this.deps.log?.(`звук куска ${метка(когда)} не записан: ${причина}`);
      if (!this.сбойЗвука) {
        this.сбойЗвука = true;
        this.deps.trouble?.('audio', причина);
      }
    } finally {
      this.принятоБайт += pcm.length;
    }
  }

  /** Файл короче принятого звука — добить тишиной; длиннее (обрывок куска) — обрезать. */
  private async выровнятьЗвук(): Promise<void> {
    const есть = Math.max(0, (await stat(this.audioFile)).size - 44);
    if (есть > this.принятоБайт) {
      await truncate(this.audioFile, 44 + this.принятоБайт);
      return;
    }
    let долг = this.принятоБайт - есть;
    while (долг > 0) {
      const часть = Math.min(долг, 1 << 20);
      await appendFile(this.audioFile, Buffer.alloc(часть));
      долг -= часть;
      this.потеряноБайт += часть;
    }
  }

  private async кусок(samples: Float32Array, sampleRate: number, когда: number, конец: number): Promise<void> {
    let текст = '';
    try {
      текст = (await this.deps.transcribe(samples, sampleRate)).trim();
    } catch (error) {
      await this.дыра({ from: когда, to: конец }, error instanceof Error ? error.message : String(error));
      return;
    }
    if (this.бедаРаспознавания) {
      this.бедаРаспознавания = false;
      this.deps.trouble?.('transcribe', null);
    }
    if (!текст) return;
    this.принять(текст, когда, конец);
    try {
      await appendFile(this.transcriptFile, `**[${метка(когда)}]** ${текст}\n\n`, 'utf8');
    } catch (error) {
      // Текст распознан и лежит в памяти: расшифровка перепишется целиком в конце.
      this.переписать = true;
      this.deps.log?.(`строка расшифровки ${метка(когда)} не записана: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.deps.log?.(`кусок ${метка(когда)}: ${слова(текст)} слов`);
    this.maybeSection(false);
  }

  private принять(текст: string, когда: number, конец: number): void {
    this.копится.push({ текст, от: когда, до: конец });
    this.вся.push({ текст, от: когда });
  }

  /**
   * Кусок не распознался. Звук его в записи есть — значит, дыру можно добрать;
   * пометка в расшифровке переживает и закрытие Джарвиса, и перезагрузку.
   */
  private async дыра(дыра: Gap, причина: string): Promise<void> {
    this.дыры.push(дыра);
    this.deps.log?.(`кусок ${метка(дыра.from)} не распознан: ${причина}`);
    if (!this.бедаРаспознавания) {
      this.бедаРаспознавания = true;
      this.deps.trouble?.('transcribe', причина);
    }
    try {
      await appendFile(this.transcriptFile, `${gapLine(дыра)}\n\n`, 'utf8');
    } catch {
      this.переписать = true;
    }
  }

  /** Расшифровка целиком: шапка, строки по времени и пометки о дырах, которые остались. */
  private текстРасшифровки(): string {
    const строки = [
      ...this.вся.map((к) => ({ от: к.от, строка: `**[${метка(к.от)}]** ${к.текст}` })),
      ...mergeGaps(this.дыры).map((д) => ({ от: д.from, строка: gapLine(д) })),
    ].sort((a, b) => a.от - b.от);
    return `${this.шапка}${строки.map((с) => `${с.строка}\n\n`).join('')}`;
  }

  /**
   * Дыры — ещё раз, из записи: сервер распознавания к концу лекции мог
   * подняться заново. Что не вышло и теперь — остаётся пометкой в расшифровке.
   */
  private async добратьДыры(): Promise<void> {
    if (this.дыры.length > 0) {
      const остались: Gap[] = [];
      for (const дыра of mergeGaps(this.дыры)) {
        try {
          const { lines, failed } = await transcribeRange(this.audioFile, дыра, this.deps.transcribe);
          for (const [i, строка] of lines.entries()) this.принять(строка.text, строка.at, lines[i + 1]?.at ?? дыра.to);
          остались.push(...failed);
          if (lines.length > 0) this.deps.log?.(`дыра ${метка(дыра.from)}–${метка(дыра.to)} добрана: кусков ${lines.length}`);
        } catch (error) {
          остались.push(дыра);
          this.deps.log?.(`дыра ${метка(дыра.from)} не добрана: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      this.дыры = остались;
      this.вся.sort((a, b) => a.от - b.от);
      this.копится.sort((a, b) => a.от - b.от);
      this.переписать = true;
    }
    if (!this.переписать) return;
    try {
      await writeFileAtomic(this.transcriptFile, this.текстРасшифровки());
      this.переписать = false;
    } catch (error) {
      this.deps.log?.(`расшифровка не переписана: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Раздел, когда накопилось достаточно и прошло достаточно; `всё` — при завершении. */
  private maybeSection(всё: boolean): void {
    const накоплено = this.копится.map((к) => к.текст).join(' ');
    if (!накоплено.trim()) return;
    const порогСлов = this.deps.sectionMinWords ?? 120;
    const порогВремени = this.deps.sectionEveryMs ?? 5 * 60_000;
    const от = this.копится[0]?.от ?? 0;
    const до = this.копится[this.копится.length - 1]?.до ?? от;
    if (!всё && (слова(накоплено) < порогСлов || до - this.последнийРаздел < порогВремени)) return;

    const кусок = timedTranscript(this.копится);
    this.копится = [];
    this.последнийРаздел = до;
    const номер = ++this.номерРаздела;
    this.разделы = this.разделы.then(async () => {
      let раздел: string | null;
      try {
        // Прежние берутся здесь, а не при постановке в очередь: к этому
        // времени предыдущий раздел уже дописан, и его числа нужны этому.
        раздел = sectionFromReply(await this.deps.summarize(sectionPrompt(кусок, this.subject, [...this.прежние], this.языки)), номер, this.языки.notes);
      } catch (error) {
        const причина = error instanceof Error ? error.message : String(error);
        this.deps.log?.(`раздел ${номер} не собрался: ${причина}`);
        this.несобранных += 1;
        // Причина — одной строкой: по этой строке заглушку потом находят и переделывают.
        раздел = `### ${this.слова.section} ${номер}\n${this.слова.failed(причина.replace(/\s+/gu, ' ').slice(0, 120))}`;
      }
      if (!раздел) return;
      const сВременем = withRange(раздел, от, до);
      this.прежние.push(сВременем);
      await appendFile(this.notesFile, `${сВременем}\n\n`, 'utf8');
    });
  }

  /**
   * Джарвис закрывается посреди лекции: итога не будет, а звук должен
   * остаться целым.
   *
   * Размер в заголовке WAV дописывался только в `finish`, и после выхода
   * посреди лекции (живой прогон 29.09.2026) файл на 11 МБ плеер показывал
   * пустым. Здесь — синхронно и по настоящему размеру файла: ждать очередь
   * закрытие не может.
   */
  abandon(): void {
    this.закончена = true;
    this.заголовокПоРазмеру();
    // И ещё раз, когда очередь допишет уже принятые куски: иначе их звук
    // оказался бы за объявленным размером и не проигрывался бы.
    void this.запись.finally(() => this.заголовокПоРазмеру());
    if (this.переписать) {
      try {
        writeFileSync(this.transcriptFile, this.текстРасшифровки(), 'utf8');
        this.переписать = false;
      } catch {
        // Диск всё ещё не пишет — звук цел, расшифровку доберёт следующий запуск.
      }
    }
  }

  /**
   * Дождаться, пока в очереди распознавания останется не больше `maxSec`
   * звука. Файл раскрывается быстрее, чем распознаётся (полтора часа — за
   * полминуты против десяти минут), и без этого весь звук лежал бы в памяти
   * очередью.
   */
  /** Сколько секунд звука ещё ждёт распознавания: столько распознавание отстаёт от лекции. */
  get lagSeconds(): number {
    return this.вОчереди;
  }

  async backlog(maxSec: number): Promise<void> {
    while (this.вОчереди > maxSec) await new Promise((готово) => setTimeout(готово, 200));
  }

  private заголовокПоРазмеру(): void {
    try {
      const данные = Math.max(0, statSync(this.audioFile).size - 44);
      const файл = openSync(this.audioFile, 'r+');
      try {
        writeSync(файл, wavHeader(данные, this.частотаЗвука), 0, 44, 0);
      } finally {
        closeSync(файл);
      }
    } catch {
      // Файла нет — беречь нечего.
    }
  }

  /**
   * Дописать последний раздел, итог — над разделами, и закрыть запись звука.
   * `курсы` — курсы человека: модель выбирает из них, к какому относится лекция.
   */
  async finish(курсы: readonly string[] = []): Promise<LectureResult> {
    this.закончена = true;
    await this.расшифровка;
    await this.запись;
    await this.добратьДыры();
    this.maybeSection(true);
    await this.разделы;

    const расшифровка = timedTranscript(this.вся);
    let course: string | undefined;
    let topic: string | undefined;
    let summary = false;
    let summaryError: string | undefined;
    if (this.вся.length > 0) {
      try {
        const итогом = this.deps.summarizeFinal ?? this.deps.summarize;
        const ответ = splitCourseAndTopic(await итогом(finalPrompt(расшифровка, this.subject, this.языки, курсы)));
        ({ course, topic } = ответ);
        const итог = ответ.rest ? tidyNoteMarkdown(fromSummary(ответ.rest)) : '';
        if (итог) {
          const заметка = await readFile(this.notesFile, 'utf8');
          const место = заметка.indexOf(this.слова.notes);
          const новая = место >= 0 ? `${заметка.slice(0, место)}${итог}\n\n${заметка.slice(место)}` : `${заметка}\n${итог}\n`;
          await writeFileAtomic(this.notesFile, новая);
          summary = true;
        } else {
          summaryError = 'модель ответила пусто';
        }
      } catch (error) {
        summaryError = (error instanceof Error ? error.message : String(error)).replace(/\s+/gu, ' ').slice(0, 200);
        this.deps.log?.(`итог не собрался: ${summaryError}`);
      }
    }

    // Запись могла кончиться сбоем: хвост добивается тишиной, если диск уже пишет.
    if (this.сбойЗвука) await this.выровнятьЗвук().catch(() => undefined);
    // Размер — по самому файлу: после сбоя записи счёт принятого с ним расходится.
    const данные = Math.max(0, (await stat(this.audioFile)).size - 44);
    const файл = await open(this.audioFile, 'r+');
    try {
      await файл.write(wavHeader(данные, this.частотаЗвука), 0, 44, 0);
    } finally {
      await файл.close();
    }
    const байтВСекунде = this.частотаЗвука * 2;
    return {
      notesFile: this.notesFile,
      transcriptFile: this.transcriptFile,
      audioFile: this.audioFile,
      words: this.вся.reduce((всего, к) => всего + слова(к.текст), 0),
      sections: this.прежние.length,
      durationSec: this.мсЗвука / 1000,
      course,
      topic,
      summary,
      ...(summaryError ? { summaryError } : {}),
      failedSections: this.несобранных,
      untranscribedSec: gapsSeconds(this.дыры),
      audioLostSec: (this.потеряноБайт + Math.max(0, this.принятоБайт - данные)) / байтВСекунде,
    };
  }
}

function pcm16(samples: Float32Array): Buffer {
  const buffer = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    buffer.writeInt16LE(Math.round(s * 0x7fff), i * 2);
  }
  return buffer;
}

/** Заголовок WAV: 16 бит, моно. Размеры дописываются в конце лекции. */
function wavHeader(dataBytes: number, rate: number): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + dataBytes, 4);
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(dataBytes, 40);
  return h;
}
