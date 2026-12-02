import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { hasSummary } from '../notes/style';
import { readLectureSource, studyPrompt } from '../study/generate';
import { coursePage, isUnsortedName, listCourses } from './courses';
import { finishFromTranscript } from './finishFromTranscript';
import { findAbandonedLectures, findIncompleteLectures } from './recover';
import { FAILED_SECTION, finalPrompt, NOTES_WORDS, notesLanguageOf, sectionFromReply, sectionPrompt } from './session';
import { lectureFileBase, lectureFolder } from './vault';

const папки: string[] = [];
afterEach(async () => {
  for (const п of папки.splice(0)) await rm(п, { recursive: true, force: true });
});

describe('конспект на иврите', () => {
  const иврит = { lecture: 'he', notes: 'he' } as const;

  it('раздел: английский промпт, а писать — всё на иврите', () => {
    const промпт = sectionPrompt('[17:24] הביקוש יורד', 'מיקרו', [], иврит);
    expect(промпт).toMatch(/for a student who reads Hebrew\./u);
    expect(промпт).toMatch(/Write ONE section of notes in Hebrew:/u);
    expect(промпт).toMatch(/Everything you write is in Hebrew/u);
    expect(промпт).toContain('"### עקומת הביקוש"');
    expect(промпт).toContain('"### מנהלות"');
    // Лекция на том же языке, что конспект: переводить нечего.
    expect(промпт).not.toMatch(/a lecture in Hebrew/u);
    expect(промпт).not.toMatch(/notes in English|bullet points in English/u);
    // Проверка чисел — та же, что у английского конспекта.
    expect(промпт).toMatch(/Numbers need special care/u);
  });

  it('итог: заголовки, по которым Джарвис потом читает заметку, — на иврите', () => {
    const промпт = finalPrompt('[17:24] טקסט', '', иврит, ['מיקרו']);
    expect(промпт).toContain('> [!abstract] בקצרה');
    expect(промпт).toContain('## מושגים');
    expect(промпт).toContain('## שאלות למבחן');
    expect(промпт).toMatch(/Topic: <the topic of this lecture in 3–6 words, in Hebrew, with no formulas>/u);
    // Подписи «Course:» и «Topic:» разбирает код — их модель не переводит.
    expect(промпт).toMatch(/Keep exactly as given:[^\n]*"Course:" and "Topic:" labels/u);
  });

  it('лекция на английском, конспект на иврите: термины лектора — на английском', () => {
    const промпт = sectionPrompt('[01:00] demand falls', '', [], { lecture: 'en', notes: 'he' });
    expect(промпт).toMatch(/a lecture in English for a student who reads Hebrew/u);
    expect(промпт).toMatch(/terms in Hebrew with the lecturer's own word in English/u);
  });

  it('заметку на иврите узнают: язык, итог, несобранный раздел, раздел без заголовка', () => {
    expect(notesLanguageOf(`---\ncourse: מיקרו\n---\n\n${NOTES_WORDS.he.notes}\n\n### חלק`)).toBe('he');
    expect(hasSummary('> [!abstract] בקצרה\n> על הביקוש')).toBe(true);
    expect(FAILED_SECTION.test(NOTES_WORDS.he.failed('timeout'))).toBe(true);
    expect(sectionFromReply('- הביקוש יורד', 3, 'he')).toBe('### חלק 3\n- הביקוש יורד');
    expect(sectionFromReply('SKIP', 3, 'he')).toBeNull();
  });

  it('папка «הרצאות», имя лекции без предмета, страница курса и служебные папки', () => {
    expect(path.basename(lectureFolder('C:/out', 'he', () => null).folder)).toBe('הרצאות');
    expect(lectureFileBase('', new Date(2026, 10, 29, 10, 5), 'he')).toBe('2026-11-29 1005 הרצאה');
    const страница = coursePage(null, 'מיקרו', [], 'he');
    expect(страница).toContain('%% את רשימת ההרצאות מנהל Jarvis %%');
    // Страницу, заведённую с русскими пометками, список на иврите не дублирует.
    const русская = '# מיקרו\n\n%% список лекций ведёт Джарвис %%\n%% конец списка %%\n';
    expect(coursePage(русская, 'מיקרו', [], 'he').match(/%%/gu)?.length).toBe(4);
  });

  it('«Без курса» и «Входящие» на иврите — не курсы', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'jarvis-he-'));
    папки.push(root);
    for (const п of ['מיקרו', 'ללא קורס', 'תיבת נכנסים']) await mkdir(path.join(root, п));
    expect(listCourses(root)).toEqual(['מיקרו']);
    expect(isUnsortedName('ללא קורס')).toBe(true);
    expect(isUnsortedName('תיבת נכנסים')).toBe(true);
  });

  it('недописанную лекцию в «ללא קורס» запуск находит и дописывает', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'jarvis-he-'));
    папки.push(root);
    const папка = path.join(root, 'ללא קורס');
    await mkdir(папка);
    const заметка = path.join(папка, '2026-12-02 1005 הרצאה.md');
    await writeFile(заметка, ['---', 'course: ללא קורס', 'date: 2026-12-02', '---', '', NOTES_WORDS.he.notes, ''].join('\n'), 'utf8');
    await writeFile(path.join(папка, '2026-12-02 1005 הרצאה — תמלול.md'), '**[00:10]** הביקוש יורד\n', 'utf8');
    expect(findIncompleteLectures(root, new Date('2026-12-02T20:00:00').getTime())).toEqual([заметка]);
  });

  it('дописывание: заглушка на иврите переделывается на месте, итог встаёт над разделами', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'jarvis-he-'));
    папки.push(root);
    const заметка = path.join(root, '2026-11-29 ביקוש.md');
    await writeFile(заметка, ['# מיקרו', '', NOTES_WORDS.he.notes, '', '### חלק 1 (00:00–02:00)', NOTES_WORDS.he.failed('timeout'), ''].join('\n'), 'utf8');
    await writeFile(path.join(root, '2026-11-29 ביקוש — תמלול.md'), '**[00:10]** הביקוש יורד\n\n**[01:30]** המחיר עולה\n', 'utf8');
    await writeFile(path.join(root, '2026-11-29 ביקוש.wav'), '', 'utf8');
    // Брошенная лекция — заметка со звуком и расшифровкой на иврите рядом.
    expect(findAbandonedLectures(root)).toEqual([заметка]);
    const итог = await finishFromTranscript({
      notesFile: заметка,
      lectureLanguage: 'he',
      notesLanguage: 'he',
      summarize: async (промпт) =>
        промпт.startsWith('Below is the whole transcript') ? 'Course: מיקרו\nTopic: ביקוש\n> [!abstract] בקצרה\n> על הביקוש.' : '### עקומת הביקוש\n- הביקוש יורד',
    });
    expect(итог).toMatchObject({ sections: 1, failedSections: 0, complete: true, course: 'מיקרו' });
    const текст = await readFile(заметка, 'utf8');
    expect(FAILED_SECTION.test(текст)).toBe(false);
    expect(текст).toContain('### עקומת הביקוש (00:00–02:00)');
    expect(текст.indexOf('> [!abstract] בקצרה')).toBeLessThan(текст.indexOf(NOTES_WORDS.he.notes));
  });

  it('«Учёба» читает заметку на иврите: разделы без «מנהלות», понятия, расшифровка', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'jarvis-he-'));
    папки.push(root);
    const заметка = path.join(root, '2026-11-29 ביקוש.md');
    await writeFile(
      заметка,
      [
        '---', 'course: מיקרו', 'lecture: 1', 'date: 2026-11-29', 'start: "10:00"', 'topic: ביקוש', '---',
        '', '> [!abstract] בקצרה', '> על הביקוש.', '',
        '## מושגים', '| מושג | בקצרה |', '| --- | --- |', '| ביקוש | כמה יקנו |', '',
        '## סיכום', '', '### מנהלות (00:00–01:00)', '- מבחן בסוף', '',
        '### עקומת הביקוש (01:00–05:00)', '- הביקוש יורד כשהמחיר עולה', '',
      ].join('\n'),
      'utf8',
    );
    await writeFile(path.join(root, '2026-11-29 ביקוש — תמלול.md'), '# תמלול\n\n**[00:10]** מבחן בסוף\n\n**[01:30]** הביקוש יורד\n', 'utf8');
    const src = await readLectureSource(заметка, 'ru');
    expect(src?.topics.map((t) => [t.title, t.from, t.to])).toEqual([['עקומת הביקוש', 60, 300]]);
    expect(src?.concepts).toEqual(['ביקוש — כמה יקנו']);
    expect(src?.sectionTranscript[0]).toBe('[01:30] הביקוש יורד');
    // Лекция и конспект на иврите — вопросы на иврите, без перевода.
    expect(studyPrompt(src!, 'he', 'he')).toMatch(/Вопрос и варианты — на иврите\./u);
  });
});
