import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { StudyStore } from '../study/store';
import type { TutorAnswer, TutorBrain, TutorTurn } from './brain';
import type { CourseBrief } from './brief';
import { contradicts, Lesson, optionOf, plotView } from './lesson';
import { LessonStore } from './store';
import type { LessonRecord, RoomEvent } from './types';

const COURSE = 'Статистика';
const TOPIC = 'Л1#1';

/** Мозг по сценарию: ответ на каждый запрос заранее известен, запросы запоминаются. */
class FakeBrain implements TutorBrain {
  readonly kind = 'claude-code' as const;
  readonly asked: string[] = [];
  images = 0;
  constructor(private readonly replies: string[]) {}
  warm(): void {}
  sessionId(): string { return 'сессия'; }
  dispose(): void {}
  async ask(turn: TutorTurn): Promise<TutorAnswer> {
    this.asked.push(turn.text);
    if (turn.image) this.images += 1;
    const reply = this.replies.shift() ?? 'Дальше.';
    let text = '';
    for (const line of reply.split(/(?<=\n)/u)) {
      await Promise.resolve();
      if (turn.signal?.aborted) return { ok: false, aborted: true, text, outputTokens: 5 };
      text += line;
      turn.onText?.(line);
    }
    return { ok: !turn.signal?.aborted, aborted: turn.signal?.aborted ?? false, text, outputTokens: 10 };
  }
}

const brief = {
  course: COURSE,
  topic: { id: TOPIC, lecture: 'Л1', title: 'Медиана' },
  notes: 'Медиана делит ряд пополам.', transcript: '', concepts: [], tasks: [], neighbours: [], lectureLabel: 'лекция 1', state: 'covered', neverChecked: false,
  questions: [{ key: 'q1', failed: false, question: { id: 'Л1#q1', topicId: TOPIC, prompt: 'מהו חציון?', promptTranslation: 'Что такое медиана?', options: [{ text: 'א', rationale: 'это среднее' }, { text: 'ב', rationale: 'верно' }, { text: 'ג', rationale: 'это мода' }], correctIndex: 1, explanation: '', memoryHint: '', answer: 'середина ряда', source: { lecture: 'Л1' } } }],
} as unknown as CourseBrief;

let dir: string;
let events: RoomEvent[];
let study: StudyStore;
let clock: number;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'tutor-'));
  events = [];
  study = new StudyStore(path.join(dir, 'study'));
  clock = 1_000_000;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function record(): LessonRecord {
  return { version: 1, id: 'u1', plan: { mode: 'course', course: COURSE, topicId: TOPIC }, title: 'Медиана', courseTitle: COURSE, startedAt: clock, updatedAt: clock, activeMs: 0, step: 'recall', turns: [], pages: [], tasks: [], cards: 0, replies: 0, tokens: 0 };
}

/** Комната, которая успевает проиграть всё, что ей прислали. */
function lesson(replies: string[], options: { examine?: (p: string) => Promise<string>; plays?: boolean; record?: LessonRecord } = {}) {
  const brain = new FakeBrain(replies);
  const it: Lesson = new Lesson(
    {
      brain, study, brief, lessons: new LessonStore(path.join(dir, 'lessons')), examine: options.examine, now: () => (clock += 1000),
      emit: (e) => {
        events.push(e);
        if (options.plays !== false && (e.type === 'say' || e.type === 'draw' || e.type === 'page')) queueMicrotask(() => it.played(e.turn, e.n));
      },
    },
    options.record ?? record(),
  );
  return { it, brain };
}

const said = (): string[] => events.flatMap((e) => (e.type === 'say' ? [e.text] : []));
const verdicts = (): string[] => events.flatMap((e) => (e.type === 'verdict' && e.verdict ? [e.verdict] : []));
const outcomes = (): string[] => study.progress(COURSE).events.map((e) => `${e.kind} ${e.outcome}`);

const TASK = '@task {"text":"Среднее чисел 2, 4, 9?","answer":"5","compute":"(2+4+9)/3"}\nСколько выйдет?';

describe('урок', () => {
  it('здоровается сразу, не дожидаясь модели, и начинает с шага', async () => {
    const { it, brain } = lesson(['@step recall\nНачнём с медианы. Что это такое?']);
    const started = it.start('Привет! Сегодня медиана.');
    expect(said()).toEqual(['Привет! Сегодня медиана.']);
    await started;
    expect(said()).toEqual(['Привет! Сегодня медиана.', 'Начнём с медианы.', 'Что это такое?']);
    expect(brain.asked[0]).toContain('Не здоровайся второй раз');
    expect(events.at(-1)).toMatchObject({ type: 'end-of-turn', expects: 'answer' });
    expect(events.some((e) => e.type === 'step' && e.step === 'recall')).toBe(true);
  });

  it('верный ответ засчитан программой до модели, неверный — нет, и эталон ушёл модели', async () => {
    const { it, brain } = lesson([TASK, 'Проверь ещё раз сумму.', 'Да, пять.']);
    await it.start('Привет!');
    await it.student({ text: 'шесть' });
    expect(verdicts()).toEqual(['wrong']);
    expect(brain.asked[1]).toContain('НЕВЕРНО, эталон 5');
    await it.student({ text: 'Тогда пять' });
    expect(verdicts()).toEqual(['wrong', 'correct']);
    // Верно со второго раза, после разбора ошибки, — ещё не знание.
    expect(outcomes()).toEqual(['application failure']);
    expect(it.end()).toMatchObject({ own: 0, helped: 1, failed: 0 });
  });

  it('репетитор не может похвалить неверный ответ: фраза обрывается и исправляется', async () => {
    const { it, brain } = lesson([TASK, 'Верно, молодец!', 'Не сходится. Сложи ещё раз.']);
    await it.start('Привет!');
    await it.student({ text: 'шесть' });
    expect(said()).not.toContain('Верно, молодец!');
    expect(said().slice(-2)).toEqual(['Не сходится.', 'Сложи ещё раз.']);
    expect(brain.asked).toHaveLength(3);
    expect(brain.asked[2]).toContain('НЕВЕРНЫЙ');
  });

  it('неверное равенство на доску не попадает', async () => {
    const { it, brain } = lesson(['Считаем.\n@math \\frac{15}{3} = 6\nШесть.', '@math \\frac{15}{3} = 5\nВыходит пять.']);
    await it.start('Привет!');
    const drawn = events.flatMap((e) => (e.type === 'draw' && e.item.op.op === 'math' ? [e.item.op.tex] : []));
    expect(drawn).toEqual(['\\frac{15}{3} = 5']);
    expect(said()).toEqual(['Привет!', 'Считаем.', 'Выходит пять.']);
    expect(brain.asked[1]).toContain('= 5, а справа 6 = 6');
  });

  it('задача с неверным эталоном не показывается', async () => {
    const { it } = lesson(['@task {"text":"Среднее 2, 4, 9?","answer":"6","compute":"(2+4+9)/3"}\nСколько?', TASK]);
    await it.start('Привет!');
    expect(it.record.tasks).toHaveLength(1);
    expect(it.record.tasks[0]).toMatchObject({ reference: 5, answer: '5' });
  });

  it('эталон в комнату не уходит', async () => {
    const { it } = lesson([TASK]);
    await it.start('Привет!');
    const card = events.find((e) => e.type === 'draw' && e.item.op.op === 'task');
    expect(JSON.stringify(card)).not.toMatch(/answer|reference|compute/u);
  });

  it('решение, которое подсказал сам репетитор, самостоятельным не считается', async () => {
    const { it } = lesson([TASK, 'Получается пять, смотри.', 'Да.']);
    await it.start('Привет!');
    await it.student({ text: 'не знаю' });
    await it.student({ text: 'пять' });
    expect(verdicts()).toEqual(['correct']);
    expect(outcomes()).toEqual([]);
    expect(it.end()).toMatchObject({ own: 0, helped: 1, failed: 0 });
  });

  it('после подсказки — тоже', async () => {
    const { it, brain } = lesson([TASK, 'Сколько всего чисел?', 'Да.']);
    await it.start('Привет!');
    await it.hint();
    expect(brain.asked[1]).toContain('Подсказка');
    await it.student({ text: 'ответ пять' });
    expect(it.end()).toMatchObject({ own: 0, helped: 1 });
  });

  it('верно с первого раза и без помощи — сам; ошибка в ходе решения — уже нет', async () => {
    const clean = lesson([TASK, 'Да, пять.']);
    await clean.it.start('Привет!');
    await clean.it.student({ text: 'пять' });
    expect(clean.it.end()).toMatchObject({ own: 1, helped: 0 });

    const corrected = lesson([TASK, 'Не сходится.\n@spot 1 ошибка\nПосмотри на первую строку.', 'Да, пять.']);
    await corrected.it.start('Привет!');
    await corrected.it.student({ text: 'проверь ход', board: { png: null, text: '1. напечатано: 2 + 4 + 9 = 14' } });
    await corrected.it.student({ text: 'пять' });
    expect(corrected.it.end()).toMatchObject({ own: 0, helped: 1 });
  });

  it('отметка на записи ученика: ошибка и верное — разные, остаётся там, куда её поставила страница', async () => {
    const { it } = lesson(['Смотри.', '@spot 1 верно\n@spot 2 ошибка\n@spot 3\nВторая не сошлась.'], { plays: false });
    await it.start('Привет!');
    await it.student({ text: 'проверь', board: { png: null, text: '1. напечатано: а\n2. напечатано: б' } });
    const spots = events.flatMap((e) => (e.type === 'draw' && e.item.op.op === 'spot' ? [{ turn: e.turn, n: e.n, mark: e.item.op.mark }] : []));
    expect(spots.map((s) => s.mark)).toEqual(['right', 'wrong', 'look']);
    it.played(spots[0]!.turn, spots[0]!.n, undefined, [10, 20, 30, 40]);
    it.played(spots[2]!.turn, spots[2]!.n);
    expect(it.record.pages.flatMap((p) => p.items).map((i) => i.op)).toEqual([{ op: 'spot', line: 1, mark: 'right', box: [10, 20, 30, 40] }]);
  });

  it('число из хода решения попыткой не считается, но модель о нём знает', async () => {
    const { it, brain } = lesson([TASK, 'И дальше?']);
    await it.start('Привет!');
    await it.student({ text: 'я сначала сложил все числа, там было пятнадцать, а потом надо поделить на три' });
    expect(verdicts()).toEqual([]);
    expect(brain.asked[1]).toContain('попытку не считай');
  });

  it('ответ, которого ученик не называл, не засчитывается; прочитанный с доски — сверяется', async () => {
    const { it, brain } = lesson([TASK, '@answer 5\nХорошо.', '@answer 5\nВижу решение.', 'Дальше.']);
    await it.start('Привет!');
    await it.student({ text: 'ну не знаю' });
    expect(verdicts()).toEqual([]);
    await it.student({ text: '', board: { png: Buffer.from('png'), text: '' } });
    expect(verdicts()).toEqual(['correct']);
    expect(brain.images).toBe(1);
    expect(brain.asked[2]).toContain('не засчитан: ученик его не называл');
  });

  it('напечатанное на листе доходит словами, картинка — только когда она есть', async () => {
    const { it, brain } = lesson([TASK, 'Вижу.']);
    await it.start('Привет!');
    await it.student({ text: 'проверь', board: { png: null, text: '1. напечатано: 15 / 3 = 5' } });
    expect(brain.images).toBe(0);
    expect(brain.asked[1]).toContain('1. напечатано: 15 / 3 = 5');
  });

  it('свой лист ученика и лист репетитора не расходятся в номерах', async () => {
    const { it } = lesson(['@page Медиана\nСмотри.', '@page Ещё пример\nА вот так.']);
    await it.start('Привет!');
    const { pages } = it.record;
    const own = pages.length;
    it.sheet(own, { title: 'Мой лист', ink: [], things: [] });
    expect(pages[own]?.title).toBe('Мой лист');
    it.sheet(own + 5, { title: 'мимо', ink: [], things: [] });
    expect(pages).toHaveLength(own + 1);
    // Пустой лист ученика репетитор занимает, а не заводит рядом второй.
    await it.student({ text: 'ещё' });
    expect(pages).toHaveLength(own + 1);
    expect(pages[own]?.title).toBe('Ещё пример');
  });

  it('вопрос из банка: вариант голосом и мышкой, ошибка — в прогресс', async () => {
    const { it } = lesson(['@quiz q1\nКакой вариант?', 'Это среднее.', 'Точно.']);
    await it.start('Привет!');
    await it.student({ text: 'Первый' });
    expect(verdicts()).toEqual(['wrong']);
    await it.choose(it.record.tasks[0]?.id ?? '', 1);
    expect(verdicts()).toEqual(['wrong', 'correct']);
    expect(outcomes()).toEqual(['recognition failure']);
  });

  it('ответ на устный вопрос репетитора к заданию не приписывается', async () => {
    const words = '@task {"text":"Важен ли порядок?","answer":"Нет"}\nКак думаешь?';
    const asked: string[] = [];
    const { it } = lesson([words, '@grade wrong | наоборот\nПосмотри ещё раз.', '@grade correct | да\nТочно.\nА сколько перегородок?'], {
      examine: async (p) => {
        asked.push(p);
        return asked.length === 1 ? '{"verdict":"wrong","feedback":"порядок не важен"}' : '{"verdict":"other","feedback":"это про перегородки"}';
      },
    });
    await it.start('Привет!');
    await it.student({ text: 'да, важен' });
    await new Promise((r) => setTimeout(r, 0));
    await it.student({ text: 'четыре перегородки' });
    await new Promise((r) => setTimeout(r, 0));
    expect(asked[1]).toContain('Студент: да, важен');
    expect(asked[1]).toContain('Репетитор: Посмотри ещё раз.');
    expect(events.flatMap((e) => (e.type === 'verdict' ? [e.verdict] : []))).toEqual(['wrong', 'correct', 'wrong']);
    expect(it.record.tasks[0]?.attempts.map((a) => a.given)).toEqual(['да, важен']);
    expect(it.current()?.text).toBe('Важен ли порядок?');
  });

  it('ответ словами идёт в прогресс только с согласия второго проверяющего', async () => {
    const words = '@task {"text":"Что делает медиана?","answer":"Делит ряд пополам"}\nСвоими словами.';
    const agree = lesson([words, '@grade correct | смысл верный\nДа, именно.'], { examine: async () => '{"verdict":"correct","feedback":"верно"}' });
    await agree.it.start('Привет!');
    await agree.it.student({ text: 'она делит ряд на две половины' });
    await new Promise((r) => setTimeout(r, 0));
    expect(outcomes()).toEqual(['explanation success']);

    events = [];
    const differ = lesson([words, '@grade correct | да\nДа.', 'Вернёмся.'], { examine: async () => '{"verdict":"wrong","feedback":"это среднее"}' });
    await differ.it.start('Привет!');
    await differ.it.student({ text: 'это сумма, делённая на количество' });
    await new Promise((r) => setTimeout(r, 0));
    expect(verdicts()).toEqual(['correct', 'wrong']);
    expect(outcomes()).toEqual(['explanation success', 'explanation failure']);
    await differ.it.student({ text: 'понятно' });
    expect(differ.brain.asked[2]).toContain('не согласен с тобой');
  });

  it('перебили — модель узнаёт, что не прозвучало, а непоказанная задача не открыта', async () => {
    const { it, brain } = lesson([`Сначала одно. Потом другое.\n${TASK}`, 'Слушаю.'], { plays: false });
    await it.start('Привет!');
    it.played(1, 0);
    it.played(1, 1);
    it.interrupt();
    await it.student({ text: 'подожди, а почему?' });
    expect(brain.asked[1]).toContain('Тебя перебили на «Сначала одно.»');
    expect(brain.asked[1]).toContain('Потом другое.');
    expect(it.record.tasks).toEqual([]);
  });

  it('закрыли посреди урока — продолжается с того же места', async () => {
    const first = lesson([TASK, 'Проверь сумму.']);
    await first.it.start('Привет!');
    await first.it.student({ text: 'шесть' });
    first.it.close();

    const store = new LessonStore(path.join(dir, 'lessons'));
    const saved = store.unfinished(undefined, clock);
    expect(saved).toMatchObject({ id: 'u1', brainSession: 'сессия' });
    events = [];
    const second = lesson(['Мы искали среднее.', 'Да.'], { record: saved as LessonRecord });
    await second.it.start('Продолжаем.');
    expect(second.brain.asked[0]).toContain('Урок продолжается после перерыва');
    expect(second.brain.asked[0]).toContain('Ученик: шесть');
    expect(second.brain.asked[0]).toContain('эталон 5, попыток 1');
    await second.it.student({ text: 'пять' });
    expect(verdicts()).toEqual(['correct']);
  });

  it('карточка и конец урока', async () => {
    const { it } = lesson(['@card Медиана | середина ряда\n@end Медиана теперь понятна.\nНа сегодня всё.']);
    await it.start('Привет!');
    expect(study.progress(COURSE).extraCards).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: 'finished', report: { cards: 1, summary: 'Медиана теперь понятна.', replies: 1 } });
    expect(new LessonStore(path.join(dir, 'lessons')).unfinished(undefined, clock)).toBeNull();
  });

  it('нет ответа — урок сохранён, повтор возможен', async () => {
    const { it, brain } = lesson(['Привет.', 'Вот теперь.']);
    await it.start('Привет!');
    const ask = brain.ask.bind(brain);
    brain.ask = async () => ({ ok: false, aborted: false, text: '', outputTokens: 0, error: 'limit reached', usageLimited: true });
    await it.student({ text: 'что дальше?' });
    expect(events.at(-1)).toMatchObject({ type: 'trouble', kind: 'limit' });
    brain.ask = ask;
    await it.retry();
    expect(said().at(-1)).toBe('Вот теперь.');
  });
});

describe('мелочи', () => {
  it('номер варианта', () => {
    expect(['первый', 'Б', 'вариант 3', 'я думаю, четвёртый', 'second', 'ב', 'не знаю', 'два человека'].map(optionOf)).toEqual([0, 1, 2, 3, 1, 1, null, null]);
  });
  it('спор с программой', () => {
    expect(contradicts('Да, верно!', 'wrong')).toBe(true);
    expect(contradicts('Почти, но не совсем.', 'wrong')).toBe(false);
    expect(contradicts('Давай посмотрим.', 'wrong')).toBe(false);
    expect(contradicts('Нет, мимо.', 'correct')).toBe(true);
    expect(contradicts('Именно так.', 'correct')).toBe(false);
  });
  it('график считается, а асимптота не растягивает ось', () => {
    const view = plotView({ fn: [{ f: '1/x' }], x: [-2, 2] });
    expect(view.y[1]).toBeLessThan(40);
    expect(view.curves[0]?.points.some(([, y]) => y === null)).toBe(true);
    expect(() => plotView({ fn: [{ f: 'чепуха(' }] })).toThrow('не считается');
  });
});
