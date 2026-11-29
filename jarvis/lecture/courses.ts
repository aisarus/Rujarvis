/**
 * Курсы и лекции в хранилище: у каждого курса своя папка, у лекции — тема.
 *
 *     Лекции/
 *       История человечества/
 *         История человечества.md                 страница курса
 *         2026-09-30 — Неолитическая революция.md
 *         2026-09-30 — Неолитическая революция — расшифровка.md
 *         2026-09-30 — Неолитическая революция.wav
 *
 * Лекция знает о себе по свойствам Obsidian в начале заметки (курс, номер,
 * дата, начало, тема, длительность) — по ним же Джарвис узнаёт расписание:
 * две лекции истории по вторникам около десяти — и нажатие кнопки во вторник
 * в 10:05 уже пишет в историю.
 *
 * Предмет со слуха приходит в падеже: «конспект по истории человечества» —
 * это «истории». Поэтому курсы сравниваются по основам слов, а не по буквам.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import path from 'node:path';

import { tr } from '../locale/language';
import { NOTES_LANGUAGES, type NotesLanguage } from '../notes/style';
import { writeFileAtomicSync } from './atomicWrite';

export interface LectureMeta {
  course: string;
  /** Номер лекции в курсе, с единицы. */
  number?: number;
  /** YYYY-MM-DD. */
  date: string;
  /** HH:MM — когда началась. */
  start?: string;
  topic?: string;
  /** Длительность, «1:28». */
  duration?: string;
  /** Формулы заметки уже в LaTeX: новая лекция или обработано «Упорядочить хранилище». */
  formulas?: boolean;
}

/** Имена свойств — на языке конспекта; читаются оба. */
const СВОЙСТВА = {
  ru: { course: 'курс', number: 'лекция', date: 'дата', start: 'начало', topic: 'тема', duration: 'длительность', formulas: 'формулы' },
  en: { course: 'course', number: 'lecture', date: 'date', start: 'start', topic: 'topic', duration: 'duration', formulas: 'formulas' },
  // Свойства читает код, а он знает русские и английские ключи.
  he: { course: 'course', number: 'lecture', date: 'date', start: 'start', topic: 'topic', duration: 'duration', formulas: 'formulas' },
} as const;

/** Слова папок и подписей — на языке конспекта. */
export const COURSE_WORDS = {
  ru: { folder: 'Лекции', unsorted: 'Без курса', inbox: 'Входящие', transcriptSuffix: 'расшифровка', listStart: '%% список лекций ведёт Джарвис %%', listEnd: '%% конец списка %%' },
  en: { folder: 'Lectures', unsorted: 'Unsorted', inbox: 'Inbox', transcriptSuffix: 'transcript', listStart: '%% lecture list kept by Jarvis %%', listEnd: '%% end of list %%' },
  he: { folder: 'הרצאות', unsorted: 'ללא קורס', inbox: 'תיבת נכנסים', transcriptSuffix: 'תמלול', listStart: '%% את רשימת ההרצאות מנהל Jarvis %%', listEnd: '%% סוף הרשימה %%' },
} as const;

const ВСЕ_СЛОВА = Object.values(COURSE_WORDS);

/** Основы слов: регистр, ё и окончания не важны; предлоги и союзы — мимо. */
export function courseStems(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/ё/gu, 'е')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/u)
    .filter((слово) => слово.length >= 3)
    .map((слово) => слово.slice(0, 5));
}

function словаКурса(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/ё/gu, 'е')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/u)
    .filter(Boolean);
}

/**
 * Метки, которыми различаются части одного предмета: номер («Математика 2»),
 * римская цифра («Physics II»), одиночная буква иврита («מתמטיקה ב»).
 * Основы их не видят — слова короче трёх букв туда не попадают, — и без
 * отдельной сверки «Математика 2» записывалась в «Математику 1».
 */
export function courseMarks(name: string): string[] {
  return словаКурса(name)
    .filter((слово) => /\p{N}/u.test(слово) || /^(?:i{1,3}|iv|vi{0,3}|ix|x)$/u.test(слово) || /^[א-ת]$/u.test(слово))
    .sort();
}

/**
 * Какой из известных курсов назван. Точное имя важнее всего; дальше совпасть
 * должны почти все основы — «история» — не «история древнего мира» — и все
 * метки части: номер или буква.
 */
export function matchCourse(name: string, courses: readonly string[]): string | null {
  const дословно = словаКурса(name).join(' ');
  if (дословно) {
    const точный = courses.find((курс) => словаКурса(курс).join(' ') === дословно);
    if (точный) return точный;
  }
  const искомое = courseStems(name);
  if (искомое.length === 0) return null;
  const метки = courseMarks(name).join(' ');
  let лучший: string | null = null;
  let счёт = 0;
  for (const курс of courses) {
    const основы = courseStems(курс);
    if (основы.length === 0) continue;
    if (courseMarks(курс).join(' ') !== метки) continue;
    const общих = искомое.filter((о) => основы.includes(о)).length;
    const доля = общих / Math.max(искомое.length, основы.length);
    if (доля > счёт) {
      счёт = доля;
      лучший = курс;
    }
  }
  return счёт >= 0.66 ? лучший : null;
}

function минуты(hhmm: string | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})$/u.exec(hhmm ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * Курс по расписанию: лекции того же дня недели в пределах часа от этого
 * времени. Нужно хотя бы две — одна могла быть переносом — и явный лидер.
 */
export function guessBySchedule(when: Date, lectures: readonly LectureMeta[], windowMin = 60, minCount = 2): string | null {
  const сейчас = when.getHours() * 60 + when.getMinutes();
  const счёт = new Map<string, number>();
  for (const л of lectures) {
    const начало = минуты(л.start);
    const день = new Date(`${л.date}T12:00:00`);
    if (начало === null || Number.isNaN(день.getTime()) || день.getDay() !== when.getDay()) continue;
    if (Math.abs(начало - сейчас) > windowMin) continue;
    счёт.set(л.course, (счёт.get(л.course) ?? 0) + 1);
  }
  const по = [...счёт.entries()].sort((a, b) => b[1] - a[1]);
  const [первый, второй] = по;
  if (!первый || первый[1] < minCount || (второй && второй[1] === первый[1])) return null;
  return первый[0];
}

/** Значение пометки «формулы уже в LaTeX». */
const FORMULAS_DONE = 'LaTeX';

function вСтроку(значение: string): string {
  // Двоеточие, решётка или кавычка в начале ломают YAML — такие берём в кавычки.
  return /[:#"'[\]{}]|^\s|\s$/u.test(значение) ? JSON.stringify(значение) : значение;
}

export function renderFrontmatter(meta: LectureMeta, notes: NotesLanguage): string {
  const к = СВОЙСТВА[notes];
  const строки = ['---', `${к.course}: ${вСтроку(meta.course)}`];
  if (meta.number !== undefined) строки.push(`${к.number}: ${meta.number}`);
  строки.push(`${к.date}: ${meta.date}`);
  if (meta.start) строки.push(`${к.start}: "${meta.start}"`);
  if (meta.topic) строки.push(`${к.topic}: ${вСтроку(meta.topic)}`);
  if (meta.duration) строки.push(`${к.duration}: "${meta.duration}"`);
  if (meta.formulas) строки.push(`${к.formulas}: ${FORMULAS_DONE}`);
  строки.push('---', '');
  return строки.join('\n');
}

/** Свойства из начала заметки; не лекция Джарвиса — null. */
/**
 * Свойства в начале заметки — плоско, ключ → строка. Значения в двойных
 * кавычках (как пишет Джарвис) и в одинарных (так Obsidian и люди пишут
 * иврит с апострофом: `'מתמטיקה א'''`) раскрываются.
 */
export function frontmatterFields(text: string): Map<string, string> | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text);
  if (!m) return null;
  const поля = new Map<string, string>();
  for (const строка of (m[1] ?? '').split(/\r?\n/u)) {
    const пара = /^([^:]+):\s*(.*)$/u.exec(строка);
    if (!пара) continue;
    let значение = (пара[2] ?? '').trim();
    if (/^".*"$/u.test(значение)) {
      try {
        значение = JSON.parse(значение) as string;
      } catch {
        значение = значение.slice(1, -1);
      }
    } else if (/^'.*'$/u.test(значение)) {
      значение = значение.slice(1, -1).replace(/''/gu, "'");
    }
    поля.set((пара[1] ?? '').trim().toLowerCase(), значение);
  }
  return поля;
}

export function parseFrontmatter(text: string): LectureMeta | null {
  const поля = frontmatterFields(text);
  if (!поля) return null;
  const взять = (ключ: keyof (typeof СВОЙСТВА)['ru']): string | undefined => поля.get(СВОЙСТВА.ru[ключ]) ?? поля.get(СВОЙСТВА.en[ключ]);
  const course = взять('course');
  const date = взять('date');
  if (!course || !date) return null;
  const номер = Number(взять('number'));
  return {
    course,
    date,
    number: Number.isInteger(номер) && номер > 0 ? номер : undefined,
    start: взять('start') || undefined,
    topic: взять('topic') || undefined,
    duration: взять('duration') || undefined,
    formulas: взять('formulas') === FORMULAS_DONE || undefined,
  };
}

/** Снять пометку «формулы уже в LaTeX» — только её строку; в свойствах, а не в тексте заметки. */
export function withoutFormulasMark(text: string): string {
  const блок = /^---\r?\n[\s\S]*?\r?\n---/u.exec(text);
  if (!блок) return text;
  const без = блок[0].replace(new RegExp(`^(?:${СВОЙСТВА.ru.formulas}|${СВОЙСТВА.en.formulas}):[ \\t]*${FORMULAS_DONE}[ \\t]*\\r?\\n`, 'mu'), '');
  return `${без}${text.slice(блок[0].length)}`;
}

/**
 * Поставить пометку «формулы уже в LaTeX», не трогая ни остальные свойства, ни
 * текст: `withFrontmatter` переписал бы блок целиком и потерял бы то, что человек
 * дописал в свойства сам.
 */
export function withFormulasMark(text: string): string {
  const блок = /^---(\r?\n)([\s\S]*?)\r?\n---/u.exec(text);
  if (!блок || parseFrontmatter(text)?.formulas) return text;
  const [всё, конец = '\n', строки = ''] = блок;
  const ключ = СВОЙСТВА[frontmatterFields(text)?.has(СВОЙСТВА.ru.course) ? 'ru' : 'en'].formulas;
  return `---${конец}${строки}${конец}${ключ}: ${FORMULAS_DONE}${конец}---${text.slice(всё.length)}`;
}

/**
 * Свойства, которые человек дописал в заметку сам (теги, преподаватель,
 * ссылки), — строками как есть. Свои свойства лекции Джарвис пишет заново, а
 * чужие обязан вернуть: перенос лекции в другой курс стирал их все.
 * Многострочное значение (список тегов) идёт вместе со своим ключом.
 */
function чужиеСвойства(text: string): string[] {
  const блок = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text);
  if (!блок) return [];
  const свои = new Set<string>([...Object.values(СВОЙСТВА.ru), ...Object.values(СВОЙСТВА.en)]);
  const чужие: string[] = [];
  let берём = false;
  for (const строка of (блок[1] ?? '').split(/\r?\n/u)) {
    const ключ = /^([^\s:#-][^:]*):/u.exec(строка);
    if (ключ) берём = !свои.has((ключ[1] ?? '').trim().toLowerCase());
    if (берём && строка.trim()) чужие.push(строка);
  }
  return чужие;
}

/** Заметка без свойств в начале — те же строки; со свойствами — свои заменены, дописанные человеком остались. */
export function withFrontmatter(text: string, meta: LectureMeta, notes: NotesLanguage): string {
  const чужие = чужиеСвойства(text);
  const без = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, '');
  const свойства = renderFrontmatter(meta, notes);
  const сЧужими = чужие.length > 0 ? свойства.replace(/---\n$/u, `${чужие.join('\n')}\n---\n`) : свойства;
  return `${сЧужими}${без.replace(/^\s+/u, '')}`;
}

/** То, что Windows не пускает в имена, и лишние пробелы. */
export function safeName(text: string, max = 80): string {
  return text
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, ' ')
    .replace(/[.\s]+$/u, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

/** Имя лекции: дата и тема; без темы — одна дата. */
export function lectureBase(date: string, topic: string | undefined): string {
  const тема = safeName(topic ?? '', 70);
  return тема ? `${date} — ${тема}` : date;
}

/** Дата и время по-человечески для свойств: YYYY-MM-DD и HH:MM. */
export function dateParts(when: Date): { date: string; start: string } {
  const д = (n: number): string => String(n).padStart(2, '0');
  return { date: `${when.getFullYear()}-${д(when.getMonth() + 1)}-${д(when.getDate())}`, start: `${д(when.getHours())}:${д(when.getMinutes())}` };
}

export function durationText(seconds: number): string {
  const всего = Math.max(0, Math.round(seconds / 60));
  return `${Math.floor(всего / 60)}:${String(всего % 60).padStart(2, '0')}`;
}

export interface LectureFile {
  file: string;
  meta: LectureMeta;
}

function заметкаЛекции(имя: string, папка: string): boolean {
  if (!имя.endsWith('.md')) return false;
  const база = имя.slice(0, -3);
  if (база === папка) return false;
  return ВСЕ_СЛОВА.every((с) => !база.endsWith(` — ${с.transcriptSuffix}`));
}

/**
 * Курсы — папки в `Лекции`. «Без курса» — не курс: это лекции, которым
 * курс не нашёлся, и предлагать его в списке или модели незачем.
 */
export function listCourses(root: string): string[] {
  if (!existsSync(root)) return [];
  // «Входящие» — папка конвейера документов: туда кладут файлы на разбор.
  const неКурсы = new Set<string>(ВСЕ_СЛОВА.flatMap((с) => [с.unsorted, с.inbox]));
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !неКурсы.has(e.name))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
}

/** Лекции курса (или всех курсов) — по свойствам заметок. */
export function listLectures(root: string, course?: string): LectureFile[] {
  const курсы = course ? [course] : listCourses(root);
  const лекции: LectureFile[] = [];
  for (const курс of курсы) {
    const папка = path.join(root, курс);
    if (!existsSync(папка)) continue;
    for (const имя of readdirSync(папка)) {
      if (!заметкаЛекции(имя, курс)) continue;
      const файл = path.join(папка, имя);
      let текст: string;
      try {
        текст = readFileSync(файл, 'utf8');
      } catch {
        continue;
      }
      const meta = parseFrontmatter(текст);
      if (meta) лекции.push({ file: файл, meta: { ...meta, course: курс } });
    }
  }
  return лекции.sort((a, b) => a.meta.date.localeCompare(b.meta.date) || (a.meta.start ?? '').localeCompare(b.meta.start ?? ''));
}

/**
 * Список лекций на странице курса — между двумя пометками. Всё, что человек
 * написал на странице сам, остаётся как было.
 */
export function coursePage(existing: string | null, course: string, lectures: readonly LectureFile[], notes: NotesLanguage): string {
  const пункты = lectures.map((л) => {
    const база = path.basename(л.file, '.md');
    const [г, м, д] = л.meta.date.split('-');
    const номер = л.meta.number ? `${л.meta.number}. ` : '- ';
    return `${номер}[[${база}]] — ${д}.${м}.${г}`;
  });
  const блок = (с: (typeof COURSE_WORDS)[NotesLanguage]): string => [с.listStart, ...пункты, с.listEnd].join('\n');
  if (existing) {
    // Список ищется с пометками на всех языках: у курса бывает свой язык
    // конспекта, а страницу окно учёбы заводит с русскими пометками.
    for (const с of [COURSE_WORDS[notes], ...ВСЕ_СЛОВА]) {
      const от = existing.indexOf(с.listStart);
      const до = existing.indexOf(с.listEnd);
      if (от >= 0 && до > от) return `${existing.slice(0, от)}${блок(с)}${existing.slice(до + с.listEnd.length)}`;
    }
    return `${existing.trimEnd()}\n\n${блок(COURSE_WORDS[notes])}\n`;
  }
  return `# ${course}\n\n${блок(COURSE_WORDS[notes])}\n`;
}

// ——— Страница курса: код, иврит, расписание, экзамен ———

/** Пара в неделе: день (0 — воскресенье, как у `Date.getDay`) и минуты от полуночи. */
export interface CourseSlot {
  day: number;
  from: number;
  to: number;
}

export interface CourseInfo {
  name: string;
  code?: string;
  hebrew?: string;
  credits?: number;
  lecturer?: string;
  slots: CourseSlot[];
  /** Дата экзамена, YYYY-MM-DD. */
  exam?: string;
  /** На каком языке говорит лектор — код Whisper; нет — как в настройках. */
  language?: string;
  /** На каком языке конспект; нет — как в настройках. */
  notesLanguage?: NotesLanguage;
}

/** Языки лекции: что слушать и на чём писать конспект. */
export interface LectureLanguages {
  lecture: string;
  notes: NotesLanguage;
}

/** Языки из настроек: не заданные — язык интерфейса. */
export function settingsLanguages(settings: { lectureLanguage: string; language: NotesLanguage; notesLanguage?: '' | NotesLanguage }): LectureLanguages {
  return { lecture: settings.lectureLanguage || settings.language, notes: settings.notesLanguage || settings.language };
}

/** Свои языки курса, а чего у курса нет — из настроек. Курс не известен — настройки целиком. */
export function courseLanguages(info: Pick<CourseInfo, 'language' | 'notesLanguage'> | null | undefined, defaults: LectureLanguages): LectureLanguages {
  return { lecture: info?.language || defaults.lecture, notes: info?.notesLanguage ?? defaults.notes };
}

/** Языки уже записанной лекции: её курс — папка, в которой лежит заметка. */
export function lectureLanguagesFor(notesFile: string, defaults: LectureLanguages): LectureLanguages {
  const папка = path.dirname(notesFile);
  return courseLanguages(readCourseInfo(path.dirname(папка), path.basename(папка)), defaults);
}

const ЯЗЫК_ЛЕКЦИИ = /^[a-z]{2,3}$/u;

const ДНИ: Record<string, number> = {
  вс: 0, пн: 1, вт: 2, ср: 3, чт: 4, пт: 5, сб: 6,
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

/** «вт 10:00-13:00; чт 12:00-14:00» → пары. Непонятное пропускается. */
export function parseSchedule(text: string): CourseSlot[] {
  const пары: CourseSlot[] = [];
  for (const кусок of text.split(/[;,]/u)) {
    const m = /^\s*([a-zа-яё]{2,3})\.?\s+(\d{1,2}):(\d{2})\s*[-–—]\s*(\d{1,2}):(\d{2})\s*$/iu.exec(кусок);
    const день = m ? ДНИ[(m[1] ?? '').toLowerCase()] : undefined;
    if (!m || день === undefined) continue;
    пары.push({ day: день, from: Number(m[2]) * 60 + Number(m[3]), to: Number(m[4]) * 60 + Number(m[5]) });
  }
  return пары;
}

/** Что написано на странице курса (`Лекции/<курс>/<курс>.md`). Страницы нет — только имя. */
export function readCourseInfo(root: string, course: string): CourseInfo {
  let поля: Map<string, string> | null = null;
  try {
    поля = frontmatterFields(readFileSync(path.join(root, course, `${course}.md`), 'utf8'));
  } catch {
    поля = null;
  }
  const взять = (...ключи: string[]): string | undefined => {
    for (const к of ключи) {
      const v = поля?.get(к)?.trim();
      if (v) return v;
    }
    return undefined;
  };
  const кредиты = Number(взять('кредиты', 'credits'));
  const экзамен = взять('экзамен', 'exam');
  const язык = взять('язык', 'language')?.toLowerCase();
  const конспект = взять('конспект', 'notes')?.toLowerCase();
  return {
    name: course,
    code: взять('код', 'code'),
    hebrew: взять('иврит', 'hebrew'),
    credits: Number.isFinite(кредиты) && кредиты > 0 ? кредиты : undefined,
    lecturer: взять('лектор', 'lecturer'),
    slots: parseSchedule(взять('расписание', 'schedule') ?? ''),
    exam: экзамен && /^\d{4}-\d{2}-\d{2}$/u.test(экзамен) ? экзамен : undefined,
    language: язык && ЯЗЫК_ЛЕКЦИИ.test(язык) ? язык : undefined,
    notesLanguage: NOTES_LANGUAGES.find((я) => я === конспект),
  };
}

/**
 * Курс по расписанию со страниц курсов: пара в этот день недели, и сейчас —
 * от получаса до её начала до её конца. Кнопку нажимают и заранее, и с
 * опозданием. Две пары подходят — ближайшая по началу.
 */
export function guessByDeclared(when: Date, courses: readonly CourseInfo[]): string | null {
  const сейчас = when.getHours() * 60 + when.getMinutes();
  let лучший: { курс: string; до: number } | null = null;
  for (const к of courses) {
    for (const пара of к.slots) {
      if (пара.day !== when.getDay() || сейчас < пара.from - 30 || сейчас > пара.to) continue;
      const до = Math.abs(сейчас - пара.from);
      if (!лучший || до < лучший.до) лучший = { курс: к.name, до };
    }
  }
  return лучший?.курс ?? null;
}

const ДНИ_ИМЕНА = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

function чч(минут: number): string {
  return `${String(Math.floor(минут / 60)).padStart(2, '0')}:${String(минут % 60).padStart(2, '0')}`;
}

/** Пары → строка расписания страницы курса: «вт 10:00-13:00; чт 12:00-14:00». */
export function formatSchedule(slots: readonly CourseSlot[]): string {
  return slots.map((s) => `${ДНИ_ИМЕНА[s.day] ?? 'вс'} ${чч(s.from)}-${чч(s.to)}`).join('; ');
}

function вЯмл(значение: string): string {
  return `'${значение.replace(/'/gu, "''")}'`;
}

export interface CoursePatch {
  hebrew?: string;
  code?: string;
  slots?: CourseSlot[];
  /** YYYY-MM-DD; null — убрать. */
  exam?: string | null;
  /** Язык лекций курса, код Whisper; пусто — как в настройках. */
  language?: string;
  /** Язык конспекта курса: ru, en; пусто — как в настройках. */
  notesLanguage?: string;
  /** Лектор и кредиты — их приносит силлабус из конвейера документов. */
  lecturer?: string;
  credits?: number;
}

/**
 * Поменять свойства страницы курса — из окна учёбы, кнопками, а не правкой
 * файла. Остальные свойства и всё, что человек написал на странице, остаются
 * как были; страницы нет — она создаётся.
 */
export function writeCourseInfo(root: string, course: string, patch: CoursePatch): void {
  const имя = safeName(course, 80);
  if (!имя) throw new Error(tr('пустое название курса', 'empty course name'));
  const папка = path.join(root, имя);
  const файл = path.join(папка, `${имя}.md`);
  mkdirSync(папка, { recursive: true });
  let текст = existsSync(файл) ? readFileSync(файл, 'utf8') : `---\nкурс: ${вЯмл(имя)}\n---\n\n# ${имя}\n\n${COURSE_WORDS.ru.listStart}\n${COURSE_WORDS.ru.listEnd}\n`;
  if (!/^---\r?\n[\s\S]*?\r?\n---/u.test(текст)) текст = `---\nкурс: ${вЯмл(имя)}\n---\n\n${текст}`;
  const поставить = (ключи: string[], значение: string | null): void => {
    const m = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(текст);
    const строки = (m?.[1] ?? '').split(/\r?\n/u).filter((с) => !ключи.some((к) => new RegExp(`^${к}\\s*:`, 'iu').test(с)));
    if (значение !== null) строки.push(`${ключи[0]}: ${значение}`);
    текст = текст.replace(/^---\r?\n[\s\S]*?\r?\n---/u, `---\n${строки.join('\n')}\n---`);
  };
  if (patch.hebrew !== undefined) поставить(['иврит', 'hebrew'], patch.hebrew.trim() ? вЯмл(patch.hebrew.trim()) : null);
  if (patch.code !== undefined) поставить(['код', 'code'], patch.code.trim() ? вЯмл(patch.code.trim()) : null);
  if (patch.slots !== undefined) поставить(['расписание', 'schedule'], patch.slots.length > 0 ? вЯмл(formatSchedule(patch.slots)) : null);
  if (patch.exam !== undefined) {
    if (patch.exam !== null && !/^\d{4}-\d{2}-\d{2}$/u.test(patch.exam)) throw new Error(tr('дата экзамена — ГГГГ-ММ-ДД', 'the exam date is YYYY-MM-DD'));
    поставить(['экзамен', 'exam'], patch.exam);
  }
  if (patch.language !== undefined) {
    const язык = patch.language.trim().toLowerCase();
    if (язык && !ЯЗЫК_ЛЕКЦИИ.test(язык)) throw new Error(tr(`непонятный язык лекций: «${patch.language}»`, `unknown lecture language: "${patch.language}"`));
    поставить(['язык', 'language'], язык || null);
  }
  if (patch.notesLanguage !== undefined) {
    const язык = patch.notesLanguage.trim().toLowerCase();
    if (язык && !NOTES_LANGUAGES.some((я) => я === язык)) {
      throw new Error(tr(`конспект пишется по-русски, по-английски или на иврите, а не «${patch.notesLanguage}»`, `notes are written in Russian, English or Hebrew, not "${patch.notesLanguage}"`));
    }
    поставить(['конспект', 'notes'], язык || null);
  }
  if (patch.lecturer !== undefined) поставить(['лектор', 'lecturer'], patch.lecturer.trim() ? вЯмл(patch.lecturer.trim()) : null);
  if (patch.credits !== undefined) поставить(['кредиты', 'credits'], patch.credits > 0 ? String(patch.credits) : null);
  writeFileAtomicSync(файл, текст);
}

function безСпецЗнаков(текст: string): string {
  return текст.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/** Переименовать, а Windows иногда держит папку секунду (проводник, антивирус). */
async function переименовать(от: string, куда: string): Promise<void> {
  for (let попытка = 0; ; попытка += 1) {
    try {
      await rename(от, куда);
      return;
    } catch (error) {
      const код = (error as NodeJS.ErrnoException).code;
      if (попытка >= 4 || (код !== 'EPERM' && код !== 'EBUSY' && код !== 'EACCES')) throw error;
      await new Promise((r) => setTimeout(r, 300 * (попытка + 1)));
    }
  }
}

function заметкиВПапке(папка: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(папка, { withFileTypes: true })) {
    const полный = path.join(папка, e.name);
    if (e.isDirectory() && !e.name.startsWith('.')) out.push(...заметкиВПапке(полный));
    else if (e.isFile() && e.name.endsWith('.md')) out.push(полный);
  }
  return out;
}

/**
 * Курс получает новое имя: папка, страница курса и всё, что внутри называет
 * курс по имени, — свойство «курс» у лекций, ссылки `[[курс]]`, заголовок
 * страницы и заметки без темы. Папка переименовывается первой: это шаг,
 * который может не выйти (папку держит проводник), и тогда не тронуто ничего.
 */
export async function renameCourseFolder(root: string, from: string, to: string): Promise<void> {
  const старая = path.join(root, from);
  const новая = path.join(root, to);
  if (!existsSync(старая)) return;
  await переименовать(старая, новая);
  const страница = path.join(новая, `${from}.md`);
  if (existsSync(страница)) await переименовать(страница, path.join(новая, `${to}.md`));
  const было = безСпецЗнаков(from);
  const ссылка = new RegExp(`\\[\\[${было}(?=[\\]|#])`, 'gu');
  const заголовок = new RegExp(`^# ((?:Расшифровка|Transcript) — )?${было}[ \\t]*$`, 'gmu');
  const свойство = new RegExp(`^(курс|course)[ \\t]*:.*$`, 'mu');
  for (const файл of заметкиВПапке(новая)) {
    const текст = readFileSync(файл, 'utf8');
    let новый = текст.replace(ссылка, `[[${to}`).replace(заголовок, (_всё, перед: string | undefined) => `# ${перед ?? ''}${to}`);
    const свойства = /^---\r?\n[\s\S]*?\r?\n---/u.exec(новый);
    if (свойства && свойство.test(свойства[0])) {
      новый = новый.replace(свойства[0], свойства[0].replace(свойство, (_всё, ключ: string) => `${ключ}: ${вЯмл(to)}`));
    }
    if (новый !== текст) writeFileAtomicSync(файл, новый);
  }
}

/** «Без курса» — не курс: так назвать курс нельзя, он пропал бы из списков. */
export function isUnsortedName(name: string): boolean {
  const имя = name.trim().toLowerCase();
  // «Входящие» — тоже не курс: папка конвейера документов.
  return [COURSE_WORDS.ru.unsorted, COURSE_WORDS.en.unsorted, COURSE_WORDS.ru.inbox, COURSE_WORDS.en.inbox].some((слово) => имя === слово.toLowerCase());
}

/** Курсы для модели: имя и, если есть, название на иврите — лектор говорит на нём. */
export function coursesForModel(root: string): string[] {
  return listCourses(root).map((курс) => {
    const иврит = readCourseInfo(root, курс).hebrew;
    return иврит ? `${курс} (${иврит})` : курс;
  });
}

/** «Курс (на иврите)» → «Курс»: модель повторяет строку списка целиком. */
export function stripCourseGloss(name: string): string {
  return name.replace(/\s*\([^)]*\)\s*$/u, '').trim();
}

/** Строки «Предмет: …» и «Тема: …» в начале ответа модели — и остальной ответ. */
export function splitCourseAndTopic(reply: string): { course?: string; topic?: string; rest: string } {
  const строки = reply.replace(/\r\n/gu, '\n').split('\n');
  let course: string | undefined;
  let topic: string | undefined;
  let i = 0;
  for (; i < строки.length; i += 1) {
    const строка = (строки[i] ?? '').trim().replace(/^\*\*|\*\*$/gu, '');
    if (!строка) continue;
    const курс = /^\**(предмет|курс|subject|course)\**\s*:\s*\**\s*(.+?)\s*\**$/iu.exec(строка);
    const тема = /^\**(тема|topic)\**\s*:\s*\**\s*(.+?)\s*\**$/iu.exec(строка);
    if (курс) course = (курс[2] ?? '').replace(/[«»"]/gu, '').trim() || undefined;
    else if (тема) topic = (тема[2] ?? '').replace(/[«»"]/gu, '').trim() || undefined;
    else break;
  }
  return { course, topic, rest: строки.slice(i).join('\n').trim() };
}
