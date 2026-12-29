/**
 * Движок урока: ходы, задания, зачёты, перебивания, итог.
 *
 * Модель здесь только говорит и рисует. Что верно, что засчитано и что
 * ученик успел услышать, решает этот файл: модель узнаёт об этом из пометок в
 * квадратных скобках и спорить с ними не может — ответ, который спорит,
 * обрывается до того, как прозвучал.
 */

import { randomUUID } from 'node:crypto';

import { tr } from '../locale/language';
import { answersOther, parseOpenVerdict } from '../study/openAnswer';
import type { StudyStore } from '../study/store';
import type { EvidenceKind } from '../study/types';
import type { TutorBrain } from './brain';
import type { CourseBrief } from './brief';
import { answerNumber, answerSaid, checkChain, evaluate, numbersIn, rounded, sameAnswer, taskReference } from './mathCheck';
import { examinerPrompt } from './prompt';
import { ScriptReader, type PlotSpec, type ScriptOp, type Segment } from './script';
import type { LessonStore } from './store';
import { LESSON_STEPS, type BoardItem, type BoardPage, type LessonRecord, type LessonReport, type LessonStep, type PlotView, type RoomEvent, type SheetArea, type SheetChange, type SheetLook, type TaskRecord, type Verdict } from './types';

/** Сколько раз за ход просить модель исправить счёт; дальше ошибка просто не рисуется. */
const MAX_CORRECTIONS = 2;
/** Молчание длиннее этого в длительность урока не идёт. */
const IDLE_MS = 2 * 60_000;
const PLOT_POINTS = 160;

export interface LessonDeps {
  brain: TutorBrain;
  lessons: LessonStore;
  study: StudyStore;
  emit(event: RoomEvent): void;
  /** Независимая проверка ответа словами; нет — такие ответы в прогресс не идут. */
  examine?(prompt: string): Promise<string>;
  brief?: CourseBrief;
  now?(): number;
  log?(line: string): void;
}

export interface StudentTurn {
  text: string;
  /** Снимок доски, если ученик на ней писал. */
  board?: SheetLook;
  /** Текст набран, а не распознан из речи. */
  typed?: boolean;
}

interface TapeItem {
  n: number;
  kind: 'say' | 'draw';
  /** Для пометки «не прозвучало» и «не появилось». */
  label: string;
  played: boolean;
  item?: BoardItem;
  page?: string;
  task?: string;
}

const NOT_LETTER = '(?!\\p{L})';
const SAYS_RIGHT = new RegExp(`^(?:да|верно|ход верный|правильно|точно|именно|отлично|супер|молодец|вс[её] так|всё верно|yes|right|correct|exactly|great|perfect|נכון|מצוין|בדיוק|כן)${NOT_LETTER}`, 'iu');
const SAYS_WRONG = new RegExp(`^(?:нет|не совсем|не так|пока не|не сходится|неверно|неправильно|почти|мимо|no|not quite|wrong|almost|incorrect|לא|כמעט)${NOT_LETTER}`, 'iu');
const HEDGE = /почти|но\s|однако|не\s|almost|but\s|אבל/iu;

/** Просит помочь: решённое после этого — уже не сам. */
const STUCK = /подска[зж]|намек|наведи|помоги|не знаю|не понима|не понял|с чего начать|\bhint\b|help me|don'?t (?:know|understand)|no idea|רמז|לא יודע|לא הבנתי/iu;

/** Репетитор спорит с тем, что насчитала программа. */
export function contradicts(sentence: string, verdict: Verdict): boolean {
  if (verdict === 'wrong') return SAYS_RIGHT.test(sentence) && !HEDGE.test(sentence);
  if (verdict === 'correct') return SAYS_WRONG.test(sentence);
  return false;
}

const OPTION_WORDS: Array<[RegExp, number]> = [
  [/^(?:вариант\s+|ответ\s+|option\s+|answer\s+)?(?:1|а|a|перв\p{L}*|один|first|one|אחת|ראשונה?|א)[.!]?$/iu, 0],
  [/^(?:вариант\s+|ответ\s+|option\s+|answer\s+)?(?:2|б|бэ|b|втор\p{L}*|два|second|two|שתיים|שנייה?|ב)[.!]?$/iu, 1],
  [/^(?:вариант\s+|ответ\s+|option\s+|answer\s+)?(?:3|в|вэ|c|трет\p{L}*|три|third|three|שלוש|שלישית?|ג)[.!]?$/iu, 2],
  [/^(?:вариант\s+|ответ\s+|option\s+|answer\s+)?(?:4|г|гэ|d|четв[её]рт\p{L}*|четыре|fourth|four|ארבע|רביעית?|ד)[.!]?$/iu, 3],
];

/** «Второй», «бэ», «вариант три» → номер варианта с нуля. */
export function optionOf(said: string): number | null {
  const text = said.trim().replace(/^(?:я\s+думаю|наверное|думаю|это|пусть|let me say|i think)[\s,]+/iu, '');
  return OPTION_WORDS.find(([re]) => re.test(text))?.[1] ?? null;
}

/** График → готовые точки. Функция не считается — ошибка словами для модели. */
export function plotView(spec: PlotSpec): PlotView {
  const xs = spec.points?.map((p) => p.x) ?? [];
  const x: [number, number] = spec.x ?? (xs.length ? [Math.min(...xs) - 1, Math.max(...xs) + 1] : [-5, 5]);
  const curves = (spec.fn ?? []).map((fn) => {
    const points = Array.from({ length: PLOT_POINTS + 1 }, (_, i): [number, number | null] => {
      const at = x[0] + ((x[1] - x[0]) * i) / PLOT_POINTS;
      return [at, evaluate(fn.f, { x: at })];
    });
    if (points.every(([, y]) => y === null)) throw new Error(`функция «${fn.f}» не считается`);
    return { label: fn.label, dash: fn.dash, points };
  });
  const values = [...curves.flatMap((c) => c.points.map(([, y]) => y).filter((y): y is number => y !== null)), ...(spec.points ?? []).map((p) => p.y)].sort((a, b) => a - b);
  // Вертикальная асимптота растянула бы ось до миллиона: края берутся по основной массе точек.
  const low = values[Math.floor(values.length * 0.03)] ?? 0;
  const high = values[Math.ceil(values.length * 0.97) - 1] ?? 1;
  const pad = (high - low || 1) * 0.12;
  const area = spec.area && curves[0] ? curves[0].points.filter((p): p is [number, number] => p[1] !== null && p[0] >= (spec.area?.from ?? 0) && p[0] <= (spec.area?.to ?? 0)) : undefined;
  return { title: spec.title, curves, area, points: spec.points ?? [], x, y: spec.y ?? [low - pad, high + pad], xLabel: spec.xLabel, yLabel: spec.yLabel };
}

const MAX_PAGES = 60;

const emptyPage = (title: string): BoardPage => ({ title, items: [], ink: [], things: [] });

export class Lesson {
  private turn = 0;
  private tape: TapeItem[] = [];
  private abort: AbortController | null = null;
  private veto: string | null = null;
  private corrections = 0;
  /** Вердикт программы в этом ходу — с ним репетитор спорить не может. */
  private turnVerdict: Verdict | null = null;
  private heardNumbers: number[] = [];
  private said = '';
  /** Что ученик напечатал на листе — словами. */
  private printed = '';
  /** На снимке есть рукописное: какие там числа, знает только модель. */
  private sawInk = false;
  private firstSay = true;
  private notes: string[] = [];
  private lastAt: number;
  private lastTurn: { text: string; image?: Buffer } | null = null;
  private closed = false;
  private finishing: string | null = null;
  /** С какой реплики идёт разговор о задании: ответ словами судят вместе с ним. */
  private readonly talkFrom = new Map<string, number>();
  private running: Promise<void> = Promise.resolve();

  constructor(
    private readonly d: LessonDeps,
    readonly record: LessonRecord,
  ) {
    this.lastAt = this.now();
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  // ——— Что зовёт комната ———

  /** Начать урок или вернуться к прерванному. `greeting` звучит сразу, пока модель думает. */
  start(greeting: string): Promise<void> {
    const back = this.record.turns.length > 0;
    this.turn += 1;
    this.tape = [];
    this.say(greeting);
    const open = this.current();
    const note = back
      ? [
          `[Урок продолжается после перерыва. Ученику уже сказали вслух: «${greeting}». Не здоровайся.`,
          `Вот конец разговора:\n${this.record.turns.slice(-10).map((t) => `${t.who === 'tutor' ? 'Ты' : 'Ученик'}: ${t.text}`).join('\n')}`,
          open ? `Открыто задание: «${open.text}», эталон ${open.answer}, попыток ${open.attempts.length}.` : '',
          `Доска на месте, на ней последняя страница «${this.record.pages.at(-1)?.title ?? ''}». Напомни одной фразой, на чём остановились, и продолжай с того же места.]`,
        ]
          .filter(Boolean)
          .join('\n')
      : `[Урок начался. Ученику уже сказали вслух: «${greeting}». Не здоровайся второй раз. Одной фразой скажи, почему начинаем с этого, и начинай первый шаг.]`;
    return this.reply(note, undefined, true);
  }

  student(turn: StudentTurn): Promise<void> {
    const text = turn.text.trim();
    this.settleTape();
    this.active();
    this.said = text;
    const look = turn.board;
    this.sawInk = Boolean(look?.png);
    this.printed = look && !look.png ? look.text : '';
    this.heardNumbers = numbersIn(text);
    this.turnVerdict = null;
    if (STUCK.test(text)) this.lent();
    if (text) this.record.turns.push({ who: 'student', text, at: this.now() });
    this.precheck(text);
    const board = look ? `[${look.png ? 'Приложен снимок доски. ' : ''}Записи ученика на листе по номерам:\n${look.text}]\n` : '';
    return this.reply(`${board}${text ? `Ученик${turn.typed ? ' (набрал)' : ''}: ${text}` : 'Ученик показал на доску: прочти, что написано.'}`, look?.png ?? undefined);
  }

  /** Вариант выбран мышкой. */
  choose(taskId: string, index: number): Promise<void> {
    const task = this.current();
    if (!task || task.id !== taskId || task.kind !== 'quiz') return Promise.resolve();
    const option = task.options?.[index];
    if (!option) return Promise.resolve();
    return this.student({ text: `Вариант ${index + 1}`, typed: true });
  }

  hint(): Promise<void> {
    this.lent();
    this.settleTape();
    this.active();
    return this.reply('[Ученик нажал «Подсказка». Дай одну следующую ступеньку лесенки, не ответ.]');
  }

  confused(): Promise<void> {
    this.lent();
    this.settleTape();
    this.active();
    return this.reply('[Ученик нажал «Не понял». Объясни последнюю мысль другим путём: пример из жизни или рисунок. Короче, чем в прошлый раз.]');
  }

  /** Повторить последний запрос после сбоя. */
  retry(): Promise<void> {
    const last = this.lastTurn;
    if (!last) return Promise.resolve();
    return this.reply(last.text, last.image);
  }

  /** Открытую задачу дальше решают вдвоём. */
  private lent(): void {
    const task = this.current();
    if (task) task.helped = true;
  }

  /** Строка ленты дошла до ученика: прозвучала или нарисована на высоте `y`. */
  played(turn: number, n: number, y?: number, box?: SheetArea): void {
    if (turn !== this.turn) return;
    const entry = this.tape.find((t) => t.n === n);
    if (!entry || entry.played) return;
    entry.played = true;
    if (entry.page !== undefined) this.openPage(entry.page);
    if (entry.item?.op.op === 'spot') {
      if (box) this.page().items.push({ ...entry.item, op: { ...entry.item.op, box } });
    } else if (entry.item) this.page().items.push(y === undefined ? entry.item : { ...entry.item, y });
    if (entry.task) this.record.currentTask = entry.task;
  }

  /** Ученик заговорил поверх: генерация обрывается сразу, что прозвучало — уже отмечено. */
  interrupt(): void {
    this.abort?.abort();
  }

  /** Сказать репетитору между делом: дойдёт со следующей репликой ученика. */
  tell(note: string): void {
    this.notes.push(note);
  }

  /** Записи ученика живут на странице; сюда приходят для сохранения. Новый лист он тоже может завести сам. */
  sheet(page: number, change: SheetChange): void {
    const { pages } = this.record;
    if (page > pages.length || page > MAX_PAGES) return;
    if (page === pages.length) pages.push(emptyPage(change.title));
    Object.assign(pages[page] as BoardPage, change);
    this.save();
  }

  /** Пустой лист новым не заводится — так же решает и страница, иначе номера листов разойдутся. */
  private openPage(title: string): void {
    const last = this.record.pages.at(-1);
    if (last && last.items.length + last.ink.length + last.things.length === 0) last.title = title;
    else this.record.pages.push(emptyPage(title));
  }

  /** Закончить по просьбе ученика: прощается программа, модель для этого не нужна. */
  end(): LessonReport {
    this.abort?.abort();
    this.settleTape();
    return this.finish('');
  }

  /** Окно закрыли: урок остаётся незаконченным и ждёт на диске. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.abort?.abort();
    this.settleTape();
    this.active();
    this.save();
    this.d.brain.dispose();
  }

  current(): TaskRecord | undefined {
    const task = this.record.tasks.find((t) => t.id === this.record.currentTask);
    return task && !task.done ? task : undefined;
  }

  // ——— Ход репетитора ———

  /** `sameTurn` — приветствие ещё звучит, и ответ продолжает его ленту. */
  private reply(text: string, image?: Buffer, sameTurn = false): Promise<void> {
    if (!sameTurn) {
      this.abort?.abort();
      this.turn += 1;
      this.tape = [];
    }
    this.corrections = 0;
    this.firstSay = true;
    this.d.emit({ type: 'thinking', turn: this.turn });
    const minute = Math.round(this.record.activeMs / 60_000);
    const message = [`[мин ${minute} · шаг ${this.record.step}]`, ...this.notes, text].join('\n');
    this.notes = [];
    this.lastTurn = { text: message, image };
    const turn = this.turn;
    const previous = this.running;
    const run = previous.then(() => (turn === this.turn && !this.closed ? this.generate(turn, message, image) : undefined));
    this.running = run.catch((error: unknown) => {
      this.d.log?.(`ход сорвался: ${error instanceof Error ? error.message : String(error)}`);
    });
    return this.running;
  }

  private async generate(turn: number, message: string, image?: Buffer): Promise<void> {
    const control = new AbortController();
    this.abort = control;
    this.veto = null;
    const reader = new ScriptReader((segment) => {
      if (turn === this.turn && !control.signal.aborted) this.segment(segment, control);
    });
    const answer = await this.d.brain.ask({ text: message, image, signal: control.signal, onText: (delta) => reader.push(delta) });
    if (!control.signal.aborted) reader.finish();
    this.record.tokens += answer.outputTokens;
    this.record.readTokens = (this.record.readTokens ?? 0) + (answer.readTokens ?? 0);
    if (this.d.brain.sessionId()) this.record.brainSession = this.d.brain.sessionId();
    if (turn !== this.turn || this.closed) return;

    const veto = this.veto as string | null;
    if (veto) {
      this.corrections += 1;
      this.d.log?.(`ответ остановлен: ${veto}`);
      return this.generate(turn, veto);
    }
    if (control.signal.aborted) {
      this.save();
      return;
    }
    if (!answer.ok) {
      this.trouble(answer.error ?? '', answer.usageLimited === true);
      this.save();
      return;
    }
    this.record.replies += 1;
    const spoken = this.tape.filter((t) => t.kind === 'say').map((t) => t.label).join(' ');
    if (spoken) this.record.turns.push({ who: 'tutor', text: spoken, at: this.now() });
    this.save();
    const last = this.tape.filter((t) => t.kind === 'say').at(-1)?.label ?? '';
    this.d.emit({ type: 'end-of-turn', turn, expects: /[?？]\s*$/u.test(last) || this.tape.some((t) => t.task) || this.current() ? 'answer' : 'nothing' });
    if (this.finishing !== null) this.finish(this.finishing);
  }

  private trouble(error: string, limited: boolean): void {
    this.d.log?.(`репетитор не ответил: ${error}`);
    if (limited) this.d.emit({ type: 'trouble', kind: 'limit', text: tr('Лимит подписки кончился. Урок сохранён: продолжим с этого места, когда лимит вернётся.', 'Your subscription limit is used up. The lesson is saved and will continue from here once the limit resets.') });
    else if (/ENOTFOUND|ECONN|network|fetch failed|offline|connect/iu.test(error)) this.d.emit({ type: 'trouble', kind: 'offline', text: tr('Нет связи. Урок сохранён, можно попробовать ещё раз.', 'No connection. The lesson is saved; you can try again.') });
    else this.d.emit({ type: 'trouble', kind: 'other', text: tr('Репетитор не ответил. Попробуй ещё раз, урок сохранён.', 'The tutor did not answer. Try again; the lesson is saved.') });
  }

  /** Остановить ответ и заставить модель исправиться; исчерпано — просто пропустить строку. */
  private reject(control: AbortController, note: string): void {
    if (this.corrections >= MAX_CORRECTIONS) {
      this.notes.push(note);
      return;
    }
    this.veto = `${note.slice(0, -1)} Прозвучавшее до этого ученик слышал: не повторяй, исправь и продолжай с этого места.]`;
    control.abort();
  }

  private segment(segment: Segment, control: AbortController): void {
    if (segment.kind === 'bad') {
      this.d.log?.(`строка не понята: ${segment.line} (${segment.why})`);
      this.notes.push(`[Действие «${segment.line.slice(0, 80)}» не нарисовалось: ${segment.why}.]`);
      return;
    }
    if (segment.kind === 'say') {
      if (this.firstSay && this.turnVerdict && contradicts(segment.text, this.turnVerdict)) {
        this.reject(control, `[Программа сверила ответ: ${this.turnVerdict === 'wrong' ? 'он НЕВЕРНЫЙ' : 'он ВЕРНЫЙ'}. Твоя фраза «${segment.text.slice(0, 60)}» говорит обратное и не прозвучала.]`);
        return;
      }
      // «Не сходится» на ход решения попыткой не считается, но дальше это уже решение вдвоём.
      if (this.firstSay && !this.turnVerdict && SAYS_WRONG.test(segment.text)) this.lent();
      this.firstSay = false;
      this.leak(segment.text);
      this.say(segment.text);
      return;
    }
    this.op(segment.op, control);
  }

  private say(text: string): void {
    const n = this.tape.length;
    this.tape.push({ n, kind: 'say', label: text, played: false });
    this.d.emit({ type: 'say', turn: this.turn, n, text });
  }

  private draw(op: BoardItem['op'], label: string, task?: string): void {
    const n = this.tape.length;
    const item = { id: `b${randomUUID().slice(0, 8)}`, op } as BoardItem;
    this.tape.push({ n, kind: 'draw', label, played: false, item, task });
    this.d.emit({ type: 'draw', turn: this.turn, n, item });
  }

  private op(op: ScriptOp, control: AbortController): void {
    switch (op.op) {
      case 'page': {
        const n = this.tape.length;
        this.tape.push({ n, kind: 'draw', label: `@page ${op.title}`, played: false, page: op.title });
        this.d.emit({ type: 'page', turn: this.turn, n, title: op.title });
        return;
      }
      case 'math':
      case 'write': {
        const source = op.op === 'math' ? op.tex : op.text;
        // «10–20 = 6» от руки — это класс и его частота, а не вычитание.
        const checked = op.op === 'write' && /\d\s*[–—]\s*\d/u.test(source) ? null : checkChain(source);
        if (checked && !checked.ok) {
          const { left, leftValue, right, rightValue } = checked.error;
          this.reject(control, `[Программа не пустила на доску «${source}»: слева ${left} = ${rounded(leftValue)}, а справа ${right} = ${rounded(rightValue)}.]`);
          return;
        }
        this.leak(source);
        this.draw(op, `@${op.op} ${source}`);
        return;
      }
      case 'plot':
        try {
          this.draw({ op: 'plot', view: plotView(op.spec) }, '@plot');
        } catch (error) {
          this.notes.push(`[График не нарисовался: ${error instanceof Error ? error.message : String(error)}.]`);
        }
        return;
      case 'task':
        this.openTask(op.spec, control);
        return;
      case 'quiz':
        this.openQuiz(op.key);
        return;
      case 'answer':
        this.answered(op.value);
        return;
      case 'grade':
        this.graded(op.verdict, op.why, control);
        return;
      case 'spot': {
        const mark = op.mark ?? (this.turnVerdict === 'correct' ? 'right' : this.turnVerdict === 'wrong' ? 'wrong' : 'look');
        if (mark === 'wrong') this.lent();
        this.draw({ op: 'spot', line: op.line, mark }, `@spot ${op.line}`);
        return;
      }
      case 'step':
        if ((LESSON_STEPS as readonly string[]).includes(op.id)) {
          this.record.step = op.id as LessonStep;
          this.d.emit({ type: 'step', step: this.record.step });
        }
        return;
      case 'card':
        this.card(op.front, op.back);
        return;
      case 'end':
        this.finishing = op.summary;
        return;
      default:
        this.draw(op, `@${op.op}`);
    }
  }

  // ——— Задания и зачёт ———

  private open(task: TaskRecord): void {
    // Прежнее задание бросили: с ошибкой — не решено, без попыток — будто не было.
    const old = this.current();
    if (old) old.done = true;
    this.record.tasks.push(task);
    this.talkFrom.set(task.id, this.record.turns.length);
    const { id, kind, text, translation, unit, options } = task;
    this.draw({ op: 'task', card: { id, kind, text, translation, unit, options } }, `задание «${text}»`, id);
  }

  private openTask(spec: { text: string; answer: string; compute?: string; unit?: string }, control: AbortController): void {
    const reference = taskReference(spec.answer, spec.compute);
    if (reference && 'error' in reference) {
      this.reject(control, `[Задача «${spec.text.slice(0, 80)}» не показана: ${reference.error}.]`);
      return;
    }
    this.open({
      id: `t${randomUUID().slice(0, 8)}`,
      kind: reference ? 'number' : 'words',
      text: spec.text,
      unit: spec.unit,
      answer: spec.answer || (reference ? rounded(reference.value) : ''),
      reference: reference?.value,
      topicId: this.topicId(),
      attempts: [], helped: false, shown: false, done: false,
    });
  }

  private openQuiz(key: string): void {
    const found = this.d.brief?.questions.find((q) => q.key === key.trim())?.question;
    if (!found) {
      this.notes.push(`[Вопроса «${key}» в банке нет.]`);
      return;
    }
    this.open({
      id: `t${randomUUID().slice(0, 8)}`,
      kind: 'quiz',
      text: found.prompt,
      translation: found.promptTranslation,
      options: found.options.map((o) => ({ text: o.text, translation: o.translation })),
      answer: found.answer,
      correctIndex: found.correctIndex,
      questionId: found.id,
      topicId: found.topicId,
      rationales: found.options.map((o) => o.rationale),
      attempts: [], helped: false, shown: false, done: false,
    });
  }

  /** Ответ, который программа понимает сама, засчитывается до модели: ✓ или ✗ появляется сразу. */
  private precheck(text: string): void {
    const task = this.current();
    if (!task || !text) return;
    if (task.kind === 'quiz') {
      const index = optionOf(text);
      if (index !== null && task.options?.[index]) this.judge(task, String(index + 1));
      return;
    }
    if (task.kind !== 'number' || task.reference === undefined || this.heardNumbers.length === 0) return;
    const reference = task.reference;
    const match = this.heardNumbers.find((n) => sameAnswer(n, reference));
    const final = answerSaid(text);
    if (final.length > 0) this.judge(task, rounded(final.find((n) => sameAnswer(n, reference)) ?? (final[0] as number)));
    else if (match !== undefined) this.notes.push(`[Программа: среди сказанного есть верный ответ ${rounded(match)}. Если это ответ, а не догадка по ходу, поставь @answer.]`);
    else this.notes.push(`[Программа: ни одно из чисел ${this.heardNumbers.map(rounded).join(', ')} не равно эталону ${rounded(reference)}. Если это был ответ, поставь @answer; если ход решения, попытку не считай.]`);
  }

  /** Репетитор прочёл ответ — в речи или на рисунке. Сверяет всё равно программа. */
  private answered(value: string): void {
    const task = this.current() ?? this.record.tasks.at(-1);
    if (!task || (task.done && task.attempts.length > 0) || this.turnVerdict) return;
    if (task.kind === 'words') return;
    if (task.kind === 'quiz') {
      const index = optionOf(value);
      if (index !== null) this.judge(task, String(index + 1));
      return;
    }
    const given = answerNumber(value);
    const heard = given !== null && [...this.heardNumbers, ...numbersIn(this.printed)].some((n) => sameAnswer(n, given) || sameAnswer(given, n));
    if (given === null || (!heard && !this.sawInk)) {
      this.notes.push(`[Ответ «${value}» не засчитан: ученик его не называл.]`);
      return;
    }
    this.judge(task, value);
  }

  private judge(task: TaskRecord, given: string): void {
    let verdict: Verdict;
    let shown = given;
    let why: string | undefined;
    if (task.kind === 'quiz') {
      const index = Number(given) - 1;
      verdict = index === task.correctIndex ? 'correct' : 'wrong';
      shown = given;
      why = task.rationales?.[index];
    } else {
      const value = answerNumber(given);
      verdict = value !== null && task.reference !== undefined && sameAnswer(value, task.reference, given) ? 'correct' : 'wrong';
    }
    this.settle(task, verdict, shown, why);
    this.turnVerdict = verdict;
    const reference = task.kind === 'quiz' ? `верный вариант ${(task.correctIndex ?? 0) + 1}` : `эталон ${rounded(task.reference ?? 0)}`;
    this.notes.push(`[Программа сверила: ответ ${shown} — ${verdict === 'correct' ? 'ВЕРНО' : `НЕВЕРНО, ${reference}`}. Попытка ${task.attempts.length}${task.helped ? ', подсказка была' : ''}.${verdict === 'wrong' && why ? ` Почему так отвечают: ${why}` : ''} Ставить @answer уже не нужно.]`);
  }

  private settle(task: TaskRecord, verdict: Verdict, given: string, why?: string): void {
    task.attempts.push({ given, verdict, at: this.now() });
    if (verdict === 'correct') task.done = true;
    this.paint(task.id, verdict, given);
    this.d.emit({ type: 'verdict', task: task.id, verdict, given, why });
    if (task.kind !== 'words') this.evidence(task, verdict, task.kind === 'quiz' ? 'recognition' : 'application');
  }

  /** Отметка остаётся на доске и после перезапуска. */
  private paint(taskId: string, verdict: Verdict | null, given: string): void {
    for (const page of this.record.pages) for (const item of page.items) if (item.op.op === 'task' && item.op.card.id === taskId) Object.assign(item.op, { verdict: verdict ?? undefined, given });
  }

  /** Ответ словами: репетитор говорит своё сразу, а в прогресс идёт только подтверждённое со стороны. */
  private graded(verdict: Verdict, why: string, control: AbortController): void {
    const task = this.current();
    if (!task) return;
    if (task.kind !== 'words') {
      if (verdict === 'correct' && this.turnVerdict !== 'correct') this.reject(control, '[Зачёт за это задание ставит программа: верного ответа ученик ещё не дал.]');
      return;
    }
    const given = [this.said, this.printed].filter(Boolean).join('\n') || 'ответ на доске';
    this.settle(task, verdict, given, why);
    const attempt = task.attempts.at(-1);
    if (!this.d.examine || this.sawInk) return;
    const material = [this.d.brief?.notes, this.d.brief?.transcript].filter(Boolean).join('\n').slice(0, 9_000);
    void this.d
      .examine(examinerPrompt(task, given, material, this.talkAbout(task)))
      .then((raw) => {
        if (this.closed) return;
        if (!attempt || !task.attempts.includes(attempt)) return;
        const latest = task.attempts.at(-1) === attempt;
        if (answersOther(raw)) {
          this.unsettle(task, attempt);
          return;
        }
        const second = parseOpenVerdict(raw);
        if (second.verdict === verdict) {
          this.evidence(task, verdict, 'explanation');
          return;
        }
        this.d.log?.(`проверяющий не согласен: ${verdict} → ${second.verdict}`);
        attempt.verdict = second.verdict;
        if (!latest) return;
        task.done = second.verdict === 'correct';
        this.paint(task.id, second.verdict, given);
        this.d.emit({ type: 'verdict', task: task.id, verdict: second.verdict, given, why: second.feedback });
        this.evidence(task, second.verdict, 'explanation');
        this.notes.push(`[Второй проверяющий сверил ответ «${given.slice(0, 80)}» с конспектом и не согласен с тобой: ${second.verdict}. ${second.feedback} Вернись к этому одной фразой.]`);
        this.save();
      })
      .catch((error: unknown) => this.d.log?.(`проверяющий не ответил: ${error instanceof Error ? error.message : String(error)}`));
  }

  /** Репетитор отметил ответ на свой устный вопрос: к заданию он не относится. */
  private unsettle(task: TaskRecord, attempt: TaskRecord['attempts'][number]): void {
    this.d.log?.(`зачёт снят: ответ не на задание «${task.text.slice(0, 60)}»`);
    task.attempts.splice(task.attempts.indexOf(attempt), 1);
    const before = task.attempts.at(-1);
    task.done = before?.verdict === 'correct';
    this.paint(task.id, before?.verdict ?? null, before?.given ?? '');
    this.d.emit({ type: 'verdict', task: task.id, verdict: before?.verdict ?? null, given: before?.given ?? '' });
    this.save();
  }

  private talkAbout(task: TaskRecord): string {
    const from = this.talkFrom.get(task.id) ?? this.record.turns.length - 6;
    return this.record.turns
      .slice(Math.max(0, from))
      .slice(-12)
      .map((t) => `${t.who === 'tutor' ? 'Репетитор' : 'Студент'}: ${t.text}`)
      .join('\n')
      .slice(-3_000);
  }

  /** Репетитор сам назвал ответ открытой задачи — дальше это уже не самостоятельное решение. */
  private leak(text: string): void {
    const task = this.current();
    if (!task || task.kind !== 'number' || task.reference === undefined || task.shown) return;
    const reference = task.reference;
    const hits = (source: string): boolean => numbersIn(source.replace(/\{,\}/gu, '.')).some((n) => sameAnswer(n, reference));
    if (hits(text) && !hits(task.text)) task.shown = true;
  }

  private own(task: TaskRecord): boolean {
    return !task.helped && !task.shown && task.attempts[0]?.verdict === 'correct';
  }

  private topicId(): string | undefined {
    return this.record.plan.mode === 'course' ? this.record.plan.topicId : undefined;
  }

  private evidence(task: TaskRecord, verdict: Verdict, kind: EvidenceKind): void {
    if (this.record.plan.mode !== 'course' || !task.topicId || verdict === 'partial') return;
    // Решённое с подсказкой знанием не считается, а ошибка в одном задании считается один раз.
    if (verdict === 'correct' && !this.own(task)) return;
    if (verdict === 'wrong' && task.attempts.filter((a) => a.verdict === 'wrong').length > 1) return;
    const { course } = this.record.plan;
    const event = { id: randomUUID(), topicId: task.topicId, itemId: task.questionId ?? `${this.record.id}#${task.id}`, kind, source: 'lesson' as const, outcome: verdict === 'correct' ? ('success' as const) : ('failure' as const), at: this.now() };
    try {
      this.d.study.updateProgress(course, (p) => {
        p.events.push(event);
      });
    } catch (error) {
      this.d.log?.(`прогресс не записался: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private card(front: string, back: string): void {
    const plan = this.record.plan;
    const course = plan.mode === 'course' ? plan.course : languageCourse(plan.target);
    const topicId = this.topicId() ?? `${course}#разговор`;
    const lecture = plan.mode === 'course' ? (this.d.brief?.topic.lecture ?? '') : course;
    this.d.study.updateProgress(course, (p) => {
      if (p.extraCards.some((c) => c.front === front)) return;
      p.extraCards.push({ id: `${topicId}#урок-${randomUUID().slice(0, 8)}`, topicId, front, back, source: { lecture }, origin: 'mistake' });
    });
    this.record.cards += 1;
    this.d.emit({ type: 'card', front, back });
  }

  // ——— Лента, время, итог ———

  private page(): LessonRecord['pages'][number] {
    const last = this.record.pages.at(-1);
    if (last) return last;
    const first = emptyPage('');
    this.record.pages.push(first);
    return first;
  }

  /** Новый ход: что из прошлого ответа ученик не услышал и не увидел — модель должна знать. */
  private settleTape(): void {
    this.abort?.abort();
    const missed = this.tape.filter((t) => !t.played);
    if (missed.length > 0 && this.tape.some((t) => t.played)) {
      const heard = this.tape.filter((t) => t.kind === 'say' && t.played).at(-1)?.label ?? '';
      const silent = missed.filter((t) => t.kind === 'say').map((t) => t.label).join(' ');
      const blank = missed.filter((t) => t.kind === 'draw').map((t) => t.label).join('; ');
      this.notes.push(`[Тебя перебили на «${heard.slice(-80)}».${silent ? ` Не прозвучало: «${silent.slice(0, 200)}».` : ''}${blank ? ` На доске не появилось: ${blank.slice(0, 200)}.` : ''}]`);
      // Прозвучавшее до обрыва — тоже часть разговора.
      const spoken = this.tape.filter((t) => t.kind === 'say' && t.played).map((t) => t.label).join(' ');
      if (spoken && this.record.turns.at(-1)?.who !== 'tutor') this.record.turns.push({ who: 'tutor', text: spoken, at: this.now() });
    }
    // Задание, которого ученик не увидел, не открыто.
    const unseen = new Set(missed.map((t) => t.task).filter(Boolean));
    if (unseen.size > 0) this.record.tasks = this.record.tasks.filter((t) => !unseen.has(t.id));
    this.tape = [];
  }

  private active(): void {
    const now = this.now();
    this.record.activeMs += Math.min(IDLE_MS, Math.max(0, now - this.lastAt));
    this.lastAt = now;
  }

  private save(): void {
    this.record.updatedAt = this.now();
    try {
      this.d.lessons.save(this.record);
    } catch (error) {
      this.d.log?.(`урок не сохранился: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private finish(summary: string): LessonReport {
    this.finishing = null;
    this.active();
    const tried = this.record.tasks.filter((t) => t.attempts.length > 0);
    const solved = tried.filter((t) => t.attempts.some((a) => a.verdict === 'correct'));
    const report: LessonReport = {
      minutes: Math.max(1, Math.round(this.record.activeMs / 60_000)),
      own: solved.filter((t) => this.own(t)).length,
      helped: solved.filter((t) => !this.own(t)).length,
      failed: tried.length - solved.length,
      mistakes: tried.filter((t) => t.attempts.some((a) => a.verdict === 'wrong')).map((t) => t.translation ?? t.text).slice(0, 5),
      cards: this.record.cards,
      summary,
      replies: this.record.replies,
      tokens: this.record.tokens,
      readTokens: this.record.readTokens,
    };
    this.record.report = report;
    this.record.endedAt = this.now();
    this.save();
    this.d.emit({ type: 'finished', report });
    return report;
  }
}

/** Карточки разговорных уроков лежат как отдельный курс: их повторяют в том же окне учёбы. */
export function languageCourse(target: 'he' | 'en'): string {
  return target === 'he' ? tr('Разговорный иврит', 'Spoken Hebrew') : tr('Разговорный английский', 'Spoken English');
}
