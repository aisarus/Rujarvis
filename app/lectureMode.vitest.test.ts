import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const папка = vi.hoisted(() => ({ путь: '' }));
/** Чем модель отказывает; null — отвечает. */
const поломка = vi.hoisted(() => ({ модель: null as string | null, вызовов: 0 }));

vi.mock('electron', () => ({ shell: { openExternal: vi.fn(async () => undefined) } }));
// Настоящий obsidian.json владельца указывает на его заметки: проверка туда не пишет.
vi.mock('../jarvis/lecture/vault', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../jarvis/lecture/vault')>()),
  lectureFolder: () => ({ folder: папка.путь, vault: null }),
}));

// Модель конспекта понарошку: курс, тема и итог — без настоящего Claude Code.
vi.mock('../jarvis/lecture/summarize', async (importOriginal) => {
  const настоящий = await importOriginal<typeof import('../jarvis/lecture/summarize')>();
  const модель = () => async (prompt: string) => {
    поломка.вызовов += 1;
    if (поломка.модель) {
      const ошибка = new Error(поломка.модель);
      // Как настоящий выбор мозга: каждый ответ запоминается, отказ входа — тоже.
      настоящий.rememberBrainOutcome('claude', ошибка);
      throw ошибка;
    }
    настоящий.rememberBrainOutcome('claude', null);
    return prompt.includes('[!abstract]') ? 'Предмет: История\nТема: Аграрная революция\n\n## Кратко\nО земледелии.' : '### Земледелие\n- пункт';
  };
  return { ...настоящий, createClaudeSummarizer: модель, createFinalSummarizer: модель, createSummarizer: модель };
});

const { feedLecture, finishLecture, latestNotesFile, lectureActive, lectureFromFile, lectureInfo, lectureState, onLectureFiled, onLectureState, recoverAbandonedLectures, startLecture } =
  await import('./lectureMode');
const { LectureSession } = await import('../jarvis/lecture/session');
const { parseFrontmatter, renderFrontmatter } = await import('../jarvis/lecture/courses');
const { encodeWav16 } = await import('../jarvis/voice/wav');
const { readWavParts } = await import('../jarvis/lecture/mediaSlices');
const { forgetBrainOutcomes } = await import('../jarvis/lecture/summarize');

afterEach(async () => {
  поломка.модель = null;
  поломка.вызовов = 0;
  forgetBrainOutcomes();
  onLectureFiled(null);
  await finishLecture();
  if (папка.путь) await rm(папка.путь, { recursive: true, force: true });
});

describe('режим лекции в мосте', () => {
  it('«Конспект ↗» без лекции в памяти — самый свежий конспект на диске, «без курса» тоже', async () => {
    // Идёт первым: после перезапуска Джарвис последнюю лекцию не помнит.
    папка.путь = await mkdtemp(path.join(tmpdir(), 'jarvis-latest-notes-'));
    const options = { outputDir: папка.путь, notesLanguage: 'ru' as const };
    expect(latestNotesFile(options)).toBeNull();
    const положить = async (курс: string, имя: string, date: string, start?: string): Promise<string> => {
      await mkdir(path.join(папка.путь, курс), { recursive: true });
      const файл = path.join(папка.путь, курс, `${имя}.md`);
      await writeFile(файл, `${renderFrontmatter({ course: курс, date, start }, 'ru')}текст`, 'utf8');
      return файл;
    };
    await положить('История', '2026-10-14 — Неолит', '2026-10-14', '10:00');
    const свежая = await положить('Без курса', '2026-10-20', '2026-10-20', '18:30');
    await положить('Физика', '2026-10-20 — Оптика', '2026-10-20', '09:00');
    // Расшифровка — не конспект, хоть и новее.
    await положить('Физика', '2026-10-21 — Свет — расшифровка', '2026-10-21');
    expect(latestNotesFile(options)).toBe(свежая);
  });

  it('«закончи» не держит мост: лекция кончается сразу, итог приходит потом', async () => {
    папка.путь = await mkdtemp(path.join(tmpdir(), 'jarvis-lecture-mode-'));
    const options = { home: папка.путь, outputDir: папка.путь, lectureLanguage: 'ru', notesLanguage: 'ru' as const, mainEndpoint: () => null };

    // Ни модели для лекций, ни общего сервера: звук пишется, а расшифровать
    // нечем — так и сказано. До 13.10.2026 здесь ждали «Конспектирую общим
    // распознаванием», и тест закреплял неправду: на чистой машине конспект
    // выходил пустым.
    expect(await startLecture('Физика', options)).toMatch(/нечем|nothing to transcribe/u);
    expect(lectureInfo()?.line).toMatch(/Только запись|Recording only/u);
    expect(lectureActive()).toBe(true);
    // Пока лекция идёт, «Конспект ↗» открывает её живую заметку.
    expect(latestNotesFile(options)?.startsWith(папка.путь)).toBe(true);
    expect(await startLecture('Физика', options)).toMatch(/уже пишется|Already/u);

    const итог = finishLecture();
    expect(итог).not.toBeNull();
    // Следующая фраза — уже разговор, а не лекция.
    expect(lectureActive()).toBe(false);
    // Прошлая ещё дописывается и держит порт своего сервера — новая ждёт.
    expect(await startLecture('Химия', options)).toMatch(/дописываю|Still finishing/u);
    expect(lectureActive()).toBe(false);

    expect(await итог).toMatch(/разделов — 0|0 sections/u);
    // Ничего не услышано — модели нечего назвать, и лекция ложится «без курса»:
    // заметка со свойствами, расшифровка и страница курса.
    const безКурса = path.join(папка.путь, 'Без курса');
    expect((await readdir(безКурса)).filter((f) => f.endsWith('.md')).sort()).toHaveLength(3);
    expect((await readdir(папка.путь)).filter((f) => f.endsWith('.md'))).toHaveLength(0);
    // Закончили — та же лекция, уже разложенная.
    expect(path.dirname(latestNotesFile(options) ?? '')).toBe(безКурса);
    expect(await startLecture('Химия', options)).not.toMatch(/дописываю|Still finishing/u);
    expect(lectureActive()).toBe(true);
  });

  it('«закончи», когда конспекта нет, — не ошибка и не ожидание', () => {
    expect(finishLecture()).toBeNull();
  });

  it('лекция, брошенная обновлением или выходом, дописывается при запуске и встаёт в курс', async () => {
    папка.путь = await mkdtemp(path.join(tmpdir(), 'jarvis-lecture-recover-'));
    const options = { home: папка.путь, outputDir: папка.путь, lectureLanguage: 'he', notesLanguage: 'ru' as const, mainEndpoint: () => null };
    const курс = path.join(папка.путь, 'История');
    await mkdir(курс, { recursive: true });
    const сессия = new LectureSession(курс, '', { transcribe: async () => 'החקלאות שינתה הכול', summarize: async () => '' }, new Date(2026, 9, 20, 10, 5));
    await сессия.start();
    сессия.addAudio(new Float32Array(16_000), 16_000);
    await new Promise((r) => setTimeout(r, 50));
    сессия.abandon();

    const сказано: string[] = [];
    await recoverAbandonedLectures(options, (текст) => сказано.push(текст));
    expect(сказано).toEqual(['Дописал лекцию, которую прервали: История, лекция 1.']);
    const заметка = latestNotesFile(options)!;
    expect(path.dirname(заметка)).toBe(курс);
    expect(parseFrontmatter(await readFile(заметка, 'utf8'))).toMatchObject({ course: 'История', number: 1, topic: 'Аграрная революция' });
    // Второй запуск — дописывать нечего.
    await recoverAbandonedLectures(options, (текст) => сказано.push(текст));
    expect(сказано).toHaveLength(1);
  });
});

/** Сервер распознавания понарошку: отвечает текстом и уверенностью, как whisper.cpp. */
async function поддельныйСлух(): Promise<{ адрес: string; закрыть(): Promise<void> }> {
  const сервер = createServer((req, res) => {
    if (req.method === 'POST') {
      req.resume();
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ text: ' היום נדבר על המהפכה החקלאית', segments: [{ start: 0, end: 5, avg_logprob: -0.05 }] }));
      });
      return;
    }
    res.end('ok');
  });
  await new Promise<void>((r) => сервер.listen(0, '127.0.0.1', () => r()));
  const { port } = сервер.address() as AddressInfo;
  return { адрес: `http://127.0.0.1:${port}`, закрыть: () => new Promise((r) => сервер.close(() => r())) };
}

/** Слоги и паузы — чтобы кусок не приняли за тишину. */
function речь(секунд: number): Float32Array {
  const out = new Float32Array(секунд * 16_000);
  for (let i = 0; i < out.length; i += 1) {
    const t = i / 16_000;
    out[i] = t % 1 < 0.7 ? 0.3 * Math.sin(2 * Math.PI * 220 * t) : 0;
  }
  return out;
}

describe('конспект по файлу', () => {
  it('новый файл: курс и тема от модели, папка курса; своя лекция — перерасшифровка с прежним номером', async () => {
    папка.путь = await mkdtemp(path.join(tmpdir(), 'jarvis-lecture-file-'));
    const слух = await поддельныйСлух();
    const вКорзине: string[] = [];
    const корзина = path.join(папка.путь, '.корзина');
    await mkdir(корзина);
    const options = {
      home: папка.путь,
      outputDir: папка.путь,
      lectureLanguage: 'he',
      notesLanguage: 'ru' as const,
      mainEndpoint: () => слух.адрес,
      // Настоящий потоковый читатель WAV, кусками по 10 с.
      decode: (file: string, onPart: (samples: Float32Array, rate: number) => void) => readWavParts(file, onPart, 10).then(() => undefined),
      trash: async (file: string) => {
        вКорзине.push(path.basename(file));
        await rename(file, path.join(корзина, path.basename(file)));
      },
    };
    try {
      const запись = path.join(папка.путь, 'Запись 12.m4a.wav');
      await writeFile(запись, encodeWav16(речь(40), 16_000));
      const состояния: string[] = [];
      const отписка = onLectureState((state) => состояния.push(state));
      const ответ = await lectureFromFile(запись, options);
      отписка();
      expect(ответ).toMatch(/«Аграрная революция» — История, лекция 1/u);
      expect(состояния).toContain('importing');
      expect(lectureState()).toBe('off');

      const курс = path.join(папка.путь, 'История');
      const заметки = (await readdir(курс)).filter((f) => f.endsWith(' — Аграрная революция.md'));
      expect(заметки).toHaveLength(1);
      const заметка = path.join(курс, заметки[0] as string);
      expect(parseFrontmatter(await readFile(заметка, 'utf8'))).toMatchObject({ course: 'История', number: 1, topic: 'Аграрная революция' });
      // Чужой файл не трогаем: он остаётся, где был.
      expect(existsSync(запись)).toBe(true);
      expect(вКорзине).toEqual([]);

      // Звук своей же лекции — перерасшифровать её: прежние файлы — в Корзину.
      const звук = заметка.replace(/\.md$/u, '.wav');
      expect(await lectureFromFile(звук, options)).toMatch(/лекция 1/u);
      expect(вКорзине.sort()).toEqual([path.basename(заметка), path.basename(звук), path.basename(заметка).replace(/\.md$/u, ' — расшифровка.md')].sort());
      expect((await readdir(курс)).filter((f) => f.endsWith('.md') && !f.startsWith('История'))).toHaveLength(2);
    } finally {
      await слух.закрыть();
    }
  });

  it('не звук и не видео — сразу отказ, без раскрытия', async () => {
    let раскрыто = false;
    const ответ = await lectureFromFile('C:/x/конспект.docx', {
      home: '',
      outputDir: '',
      lectureLanguage: 'he',
      notesLanguage: 'ru',
      mainEndpoint: () => null,
      decode: async () => {
        раскрыто = true;
      },
      trash: async () => undefined,
    });
    expect(ответ).toMatch(/не звук и не видео/u);
    expect(раскрыто).toBe(false);
  });
});

/** Сервер распознавания понарошку, который запоминает, на каком языке его просили слушать. */
async function слухСЯзыком(): Promise<{ адрес: string; языки: string[]; закрыть(): Promise<void> }> {
  const языки: string[] = [];
  const сервер = createServer((req, res) => {
    if (req.method !== 'POST') {
      res.end('ok');
      return;
    }
    const части: Buffer[] = [];
    req.on('data', (c: Buffer) => части.push(c));
    req.on('end', () => {
      const язык = /name="language"\r\n\r\n([a-z]+)/u.exec(Buffer.concat(части).toString('latin1'))?.[1];
      языки.push(язык ?? '—');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ text: ' today we talk about Hamlet', segments: [{ start: 0, end: 5, avg_logprob: -0.05 }] }));
    });
  });
  await new Promise<void>((r) => сервер.listen(0, '127.0.0.1', () => r()));
  const { port } = сервер.address() as AddressInfo;
  return { адрес: `http://127.0.0.1:${port}`, языки, закрыть: () => new Promise((r) => сервер.close(() => r())) };
}

describe('лекция не пропадает (ревью 10.11.2026)', () => {
  it('звук с микрофона дошёл не весь: сказано, сколько пропало, и «целы» не обещано', async () => {
    папка.путь = await mkdtemp(path.join(tmpdir(), 'jarvis-lecture-gap-'));
    const слух = await поддельныйСлух();
    const options = { home: папка.путь, outputDir: папка.путь, lectureLanguage: 'he', notesLanguage: 'ru' as const, mainEndpoint: () => слух.адрес };
    const сейчас = Date.now;
    let сдвиг = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => сейчас() + сдвиг);
    try {
      await mkdir(path.join(папка.путь, 'История'), { recursive: true });
      for (const [прошло, модель] of [[0, null], [90, null], [90, "You've hit your limit"]] as const) {
        поломка.модель = модель;
        await startLecture('История', options);
        feedLecture(речь(6), 16_000);
        сдвиг += прошло * 1000;
        const ответ = await finishLecture();
        if (прошло === 0) expect(ответ).not.toMatch(/не хватает/u);
        else expect(ответ).toMatch(/В записи не хватает 2 мин/u);
        if (модель) {
          expect(ответ).toMatch(/Записанное сохранено — допишу сам/u);
          expect(ответ).not.toMatch(/целы/u);
        }
      }
    } finally {
      vi.restoreAllMocks();
      поломка.модель = null;
      await слух.закрыть();
    }
  });

  it('звук пропал и не вернулся: сказано на плашке, пока лекция идёт, и осталось в конспекте', async () => {
    папка.путь = await mkdtemp(path.join(tmpdir(), 'jarvis-lecture-silent-'));
    const слух = await поддельныйСлух();
    const options = { home: папка.путь, outputDir: папка.путь, lectureLanguage: 'he', notesLanguage: 'ru' as const, mainEndpoint: () => слух.адрес };
    const сейчас = Date.now;
    let сдвиг = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => сейчас() + сдвиг);
    const учёба: string[] = [];
    onLectureFiled((файл) => учёба.push(файл));
    try {
      await mkdir(path.join(папка.путь, 'История'), { recursive: true });
      await startLecture('История', options);
      feedLecture(речь(6), 16_000);
      сдвиг += 40_000;
      await vi.waitFor(() => expect(lectureInfo()?.line).toMatch(/уже не хватает 4\d с\. Включите запись на телефоне/u), { timeout: 5000 });
      поломка.модель = "You've hit your limit";
      await finishLecture();
      // Пометка переживает и дописывание конспекта при следующем запуске.
      поломка.модель = null;
      await recoverAbandonedLectures(options, () => undefined);
      const текст = await readFile(учёба[0] as string, 'utf8');
      expect(текст).toContain('## Кратко');
      expect(текст).toMatch(/> \[!warning\] В записи не хватает 4\d с/u);
    } finally {
      vi.restoreAllMocks();
      await слух.закрыть();
    }
  });

  it('кончился лимит подписки: «готов» не говорится, учёба не заготавливается; следующий запуск дописывает', async () => {
    папка.путь = await mkdtemp(path.join(tmpdir(), 'jarvis-lecture-limit-'));
    const слух = await поддельныйСлух();
    const options = { home: папка.путь, outputDir: папка.путь, lectureLanguage: 'he', notesLanguage: 'ru' as const, mainEndpoint: () => слух.адрес };
    const учёба: string[] = [];
    onLectureFiled((файл) => учёба.push(файл));
    try {
      await mkdir(path.join(папка.путь, 'История'), { recursive: true });
      await startLecture('История', options);
      feedLecture(речь(6), 16_000);
      поломка.модель = "You've hit your limit · resets 9pm";
      const ответ = await finishLecture();
      expect(ответ).toMatch(/записана и разложена/u);
      expect(ответ).toMatch(/конспект не дописан: не собралось разделов — 1, нет итога \(You've hit your limit/u);
      expect(ответ).not.toMatch(/Конспект готов/u);
      expect(учёба).toEqual([]);
      const курс = path.join(папка.путь, 'История');
      const недописанная = (await readdir(курс)).find((f) => f.endsWith('.md') && !f.startsWith('История') && !f.includes(' — расшифровка'));
      expect(await readFile(path.join(курс, недописанная as string), 'utf8')).toContain('Раздел не собрался');

      // Лимит не вернулся — запуск ничего не портит и не хвалится.
      const сказано: string[] = [];
      await recoverAbandonedLectures(options, (текст) => сказано.push(текст));
      expect(сказано).toEqual([]);
      expect(учёба).toEqual([]);

      поломка.модель = null;
      await recoverAbandonedLectures(options, (текст) => сказано.push(текст));
      expect(сказано).toHaveLength(1);
      expect(сказано[0]).toMatch(/Дописал конспект, который не собрался в прошлый раз: История/u);
      expect(учёба).toHaveLength(1);
      const текст = await readFile(учёба[0] as string, 'utf8');
      expect(текст).not.toContain('Раздел не собрался');
      expect(текст).toContain('### Земледелие (00:00–00:06)');
      expect(текст).toContain('## Кратко');
      expect(parseFrontmatter(текст)).toMatchObject({ course: 'История', number: 1, topic: 'Аграрная революция' });
      // Третий запуск — дописывать нечего.
      await recoverAbandonedLectures(options, (ещё) => сказано.push(ещё));
      expect(сказано).toHaveLength(1);
    } finally {
      await слух.закрыть();
    }
  });

  it('Claude Code вышел из аккаунта: сказано, как войти; запуск не проваливает лекцию за лекцией', async () => {
    // Тестер 11.11.2026: вход истёк, две пары — 44 заглушки и ни слова.
    папка.путь = await mkdtemp(path.join(tmpdir(), 'jarvis-lecture-signin-'));
    const слух = await поддельныйСлух();
    const options = { home: папка.путь, outputDir: папка.путь, lectureLanguage: 'he', notesLanguage: 'ru' as const, mainEndpoint: () => слух.адрес };
    const учёба: string[] = [];
    onLectureFiled((файл) => учёба.push(файл));
    try {
      await mkdir(path.join(папка.путь, 'История'), { recursive: true });
      поломка.модель = 'Claude Code вышел с кодом 1: Failed to authenticate: OAuth session expired and could not be refreshed';
      for (let пара = 0; пара < 2; пара += 1) {
        await startLecture('История', options);
        feedLecture(речь(6), 16_000);
        const ответ = await finishLecture();
        expect(ответ).toMatch(/конспект не дописан/u);
        // «Допишу при следующем запуске» без входа было бы неправдой.
        expect(ответ).toMatch(/Claude Code вышел из аккаунта\. Войдите заново: .*claude auth login\. Запись и расшифровка целы — после входа допишу сам/u);
      }

      // Вход не вернулся: одна фраза на обе лекции, вторую даже не начинали.
      const сказано: string[] = [];
      поломка.вызовов = 0;
      await recoverAbandonedLectures(options, (текст) => сказано.push(текст));
      const наОдну = поломка.вызовов;
      expect(сказано).toHaveLength(1);
      expect(сказано[0]).toMatch(/^Не могу дописать лекции \(2\): Claude Code вышел из аккаунта\. .*claude auth login\. Потом перезапустите Джарвиса/u);
      expect(учёба).toEqual([]);

      // Вошёл — следующий запуск дописывает обе.
      поломка.модель = null;
      поломка.вызовов = 0;
      await recoverAbandonedLectures(options, (текст) => сказано.push(текст));
      expect(сказано.slice(1)).toHaveLength(2);
      expect(учёба).toHaveLength(2);
      expect(наОдну * 2).toBe(поломка.вызовов);
    } finally {
      await слух.закрыть();
    }
  });

  it('«Из файла…» по своей лекции, а распознавание не отвечает — прежняя лекция не уходит в Корзину', async () => {
    папка.путь = await mkdtemp(path.join(tmpdir(), 'jarvis-lecture-keep-'));
    const слух = await поддельныйСлух();
    let адрес: string = слух.адрес;
    const вКорзине: string[] = [];
    const корзина = path.join(папка.путь, '.корзина');
    await mkdir(корзина);
    const options = {
      home: папка.путь,
      outputDir: папка.путь,
      lectureLanguage: 'he',
      notesLanguage: 'ru' as const,
      mainEndpoint: () => адрес,
      decode: (file: string, onPart: (samples: Float32Array, rate: number) => void) => readWavParts(file, onPart, 10).then(() => undefined),
      trash: async (file: string) => {
        вКорзине.push(path.basename(file));
        await rename(file, path.join(корзина, path.basename(file)));
      },
    };
    const запись = path.join(папка.путь, 'Запись.wav');
    await writeFile(запись, encodeWav16(речь(40), 16_000));
    expect(await lectureFromFile(запись, options)).toMatch(/Конспект готов/u);
    await слух.закрыть();
    const курс = path.join(папка.путь, 'История');
    const было = (await readdir(курс)).sort();
    const заметка = path.join(курс, было.find((f) => f.endsWith(' — Аграрная революция.md')) as string);
    const текстБыл = await readFile(заметка, 'utf8');

    // Сервер распознавания умер: порт закрыт, ни один кусок не распознаётся.
    адрес = 'http://127.0.0.1:9';
    const ответ = await lectureFromFile(заметка.replace(/\.md$/u, '.wav'), options);
    expect(ответ).toMatch(/прежняя лекция осталась как была/u);
    // В Корзине — только пустые заготовки новой попытки, а лекция на месте и не тронута.
    expect(вКорзине.some((имя) => было.includes(имя))).toBe(false);
    expect((await readdir(курс)).sort()).toEqual(было);
    expect(await readFile(заметка, 'utf8')).toBe(текстБыл);
    expect((await readdir(папка.путь)).filter((f) => f.endsWith('.md'))).toEqual([]);
  });
});

describe('язык курса', () => {
  /** Курс со своими языками на странице — как его сохраняет окно «Учёба». */
  async function курсНаАнглийском(root: string, ещё = ''): Promise<string> {
    const папкаКурса = path.join(root, 'English Literature');
    await mkdir(папкаКурса, { recursive: true });
    await writeFile(path.join(папкаКурса, 'English Literature.md'), `---\nкурс: 'English Literature'\nязык: en\nконспект: en\n${ещё}---\n\n# English Literature\n`, 'utf8');
    return папкаКурса;
  }

  it('курс назван — слушает и пишет на языке курса; не известен — на языках настроек', async () => {
    папка.путь = await mkdtemp(path.join(tmpdir(), 'jarvis-lecture-lang-'));
    const слух = await слухСЯзыком();
    // Настройки владельца: лекции на иврите, конспект по-русски.
    const options = { home: папка.путь, outputDir: папка.путь, lectureLanguage: 'he', notesLanguage: 'ru' as const, mainEndpoint: () => слух.адрес };
    try {
      const курс = await курсНаАнглийском(папка.путь);
      expect(await startLecture('English Literature', options)).toMatch(/English Literature/u);
      feedLecture(речь(6), 16_000);
      await finishLecture();
      expect(слух.языки).toEqual(['en']);
      const файлы = await readdir(курс);
      const заметка = файлы.find((f) => f.endsWith('.md') && !f.startsWith('English') && !f.includes(' — transcript'));
      expect(заметка).toBeDefined();
      const текст = await readFile(path.join(курс, заметка as string), 'utf8');
      // Конспект — на языке конспекта курса: английские заголовки и свойства.
      expect(текст).toMatch(/^## Notes$/mu);
      expect(текст).toMatch(/^course: /mu);
      expect(файлы.some((f) => f.endsWith(' — transcript.md'))).toBe(true);
      // Страница курса — одним списком, хоть и с английскими пометками.
      expect(await readFile(path.join(курс, 'English Literature.md'), 'utf8')).toContain('%% lecture list kept by Jarvis %%');

      // Курс не назван и расписания нет — иврит и русский конспект из настроек.
      слух.языки.length = 0;
      await startLecture(undefined, options);
      feedLecture(речь(6), 16_000);
      await finishLecture();
      expect(слух.языки).toEqual(['he']);
    } finally {
      await слух.закрыть();
    }
  });

  it('«Из файла…»: курс по расписанию на время записи — расшифровка на его языке', async () => {
    папка.путь = await mkdtemp(path.join(tmpdir(), 'jarvis-lecture-lang-file-'));
    const слух = await слухСЯзыком();
    const options = {
      home: папка.путь,
      outputDir: папка.путь,
      lectureLanguage: 'he',
      notesLanguage: 'ru' as const,
      mainEndpoint: () => слух.адрес,
      decode: (file: string, onPart: (samples: Float32Array, rate: number) => void) => readWavParts(file, onPart, 10).then(() => undefined),
      trash: async () => undefined,
    };
    try {
      const курс = await курсНаАнглийском(папка.путь, "расписание: 'пн 10:00-13:00'\n");
      const запись = path.join(папка.путь, 'Запись.wav');
      await writeFile(запись, encodeWav16(речь(40), 16_000));
      // Телефон кончил писать в понедельник 19.10.2026 в 11:00 — пара курса.
      const конец = new Date(2026, 9, 19, 11, 0);
      await utimes(запись, конец, конец);
      expect(await lectureFromFile(запись, options)).toMatch(/English Literature/u);
      expect(new Set(слух.языки)).toEqual(new Set(['en']));
      const заметки = (await readdir(курс)).filter((f) => f.endsWith('.md') && !f.startsWith('English') && !f.includes(' — transcript'));
      expect(заметки).toHaveLength(1);
      expect(await readFile(path.join(курс, заметки[0] as string), 'utf8')).toMatch(/^## Notes$/mu);
    } finally {
      await слух.закрыть();
    }
  });
});
