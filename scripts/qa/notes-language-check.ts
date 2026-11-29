/**
 * Живая проверка языка конспекта: `pnpm jarvis:notes-language-check -- расшифровка.md [--notes=he] [--lecture=he] [--minutes=15]`.
 *
 * Берёт начало настоящей расшифровки (сам файл не трогает), кладёт его во
 * временную папку и дописывает конспект настоящей моделью по подписке — как
 * брошенную лекцию. Отвечает: прошло — разделы и итог на нужном языке, Джарвис
 * читает заметку обратно; не прошло — что именно; нечем мерить — нет
 * расшифровки или в ней нет речи.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { COURSE_WORDS } from '../../jarvis/lecture/courses';
import { finishFromTranscript, parseTranscript } from '../../jarvis/lecture/finishFromTranscript';
import { метка, NOTES_WORDS, notesLanguageOf } from '../../jarvis/lecture/session';
import { brainFromArgs, createFinalSummarizer, createSummarizer, looksSignedOut, setBrain } from '../../jarvis/lecture/summarize';
import { hasSummary, NOTES_LANGUAGES, type NotesLanguage } from '../../jarvis/notes/style';
import { jarvisPaths } from '../../jarvis/setup/paths';
import { SettingsStore } from '../../jarvis/setup/settings';
import { readLectureSource } from '../../jarvis/study/generate';

const ПИСЬМО: Record<NotesLanguage, RegExp> = { ru: /\p{Script=Cyrillic}/gu, en: /\p{Script=Latin}/gu, he: /\p{Script=Hebrew}/gu };

function арг(имя: string): string | undefined {
  return process.argv.find((a) => a.startsWith(`--${имя}=`))?.slice(имя.length + 3);
}

/** Доля букв языка конспекта среди всех букв текста — без свойств и формул. */
function доляПисьма(текст: string, notes: NotesLanguage): number {
  const чистый = текст.replace(/^---[\s\S]*?\n---/u, '').replace(/\$\$?[^$]*\$\$?/gu, '');
  const всего = чистый.match(/\p{L}/gu)?.length ?? 0;
  return всего === 0 ? 0 : (чистый.match(ПИСЬМО[notes])?.length ?? 0) / всего;
}

async function main(): Promise<number> {
  const файл = process.argv.slice(2).find((a) => !a.startsWith('-'));
  const notes = (NOTES_LANGUAGES.find((я) => я === арг('notes')) ?? 'he') as NotesLanguage;
  const лекция = арг('lecture') ?? 'he';
  const минут = Number(арг('minutes') ?? 15);
  if (!файл || !existsSync(файл)) {
    console.log(`нечем мерить: нет расшифровки «${файл ?? ''}»`);
    return 2;
  }
  const куски = parseTranscript(readFileSync(файл, 'utf8')).filter((к) => к.at < минут * 60);
  if (куски.length === 0) {
    console.log('нечем мерить: в начале расшифровки нет речи');
    return 2;
  }

  const settings = new SettingsStore(jarvisPaths().settings).get();
  setBrain(() => brainFromArgs(process.argv, settings.brain));
  const с = NOTES_WORDS[notes];
  const папка = path.join(mkdtempSync(path.join(os.tmpdir(), 'jarvis-notes-language-')), COURSE_WORDS[notes].folder);
  mkdirSync(папка, { recursive: true });
  const заметка = path.join(папка, `проверка ${notes}.md`);
  writeFileSync(заметка, `# ${с.lecture}\n\n${с.notes}\n`, 'utf8');
  writeFileSync(
    path.join(папка, `проверка ${notes} — ${с.transcriptFile}.md`),
    `# ${с.transcript}\n\n${куски.map((к) => `**[${метка(к.at * 1000)}]** ${к.text}`).join('\n\n')}\n`,
    'utf8',
  );
  console.log(`${куски.length} кусков за ${минут} мин → ${заметка}`);

  const t0 = Date.now();
  const итог = await finishFromTranscript({
    notesFile: заметка,
    lectureLanguage: лекция,
    notesLanguage: notes,
    notesStyle: settings.notesStyle,
    summarize: createSummarizer(),
    summarizeFinal: createFinalSummarizer({ log: (строка) => console.log(`  ${строка}`) }),
    log: (строка) => console.log(`  ${строка}`),
  });
  console.log(`за ${Math.round((Date.now() - t0) / 1000)} с: разделов ${итог.sections}, итог ${итог.summary ? 'есть' : 'нет'}, заглушек ${итог.failedSections}`);
  // Модель не ответила ни разу, потому что не вошли, — о языке конспекта это ничего не говорит.
  if (итог.sections === 0 && !итог.summary && looksSignedOut(итог.summaryError ?? '')) {
    console.log(`нечем мерить: модель не вошла (${итог.summaryError}) — claude auth login`);
    return 2;
  }

  const текст = readFileSync(заметка, 'utf8');
  const src = await readLectureSource(заметка, 'ru');
  const доля = доляПисьма(текст, notes);
  const беды = [
    итог.sections === 0 ? 'ни одного раздела' : '',
    итог.failedSections > 0 ? `заглушек «${с.failed('…')}»: ${итог.failedSections}` : '',
    !hasSummary(текст) ? `нет итога — ${итог.summaryError ?? 'модель его не написала'}` : '',
    notesLanguageOf(текст) !== notes ? `язык заметки не узнаётся: ${notesLanguageOf(текст)}` : '',
    доля < 0.6 ? `букв языка конспекта ${Math.round(доля * 100)}% — ждали больше 60%` : '',
    (src?.topics.length ?? 0) === 0 ? '«Учёба» не нашла в заметке разделов' : '',
    (src?.concepts.length ?? 0) === 0 ? '«Учёба» не нашла понятий' : '',
  ].filter(Boolean);
  console.log(`букв языка конспекта: ${Math.round(доля * 100)}%; «Учёба» видит разделов ${src?.topics.length ?? 0}, понятий ${src?.concepts.length ?? 0}`);
  if (беды.length > 0) {
    console.log(`не прошло: ${беды.join('; ')}`);
    return 1;
  }
  console.log('прошло');
  return 0;
}

main().then(
  (код) => {
    process.exitCode = код;
  },
  (error: unknown) => {
    console.error(`не прошло: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  },
);
