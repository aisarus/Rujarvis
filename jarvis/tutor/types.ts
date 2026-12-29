/** Урок с репетитором: что хранится на диске и что видит комната. */

import type { BoardOp, SpotOp } from './script';

/** Шаги урока по порядку; репетитор переходит между ними, полоса сверху их показывает. */
export const LESSON_STEPS = ['recall', 'explain', 'together', 'own', 'check'] as const;
export type LessonStep = (typeof LESSON_STEPS)[number];

export type SpeechLanguage = 'ru' | 'en' | 'he';
export type Verdict = 'correct' | 'partial' | 'wrong';

/** О чём урок: тема курса или разговор на языке. */
export type LessonPlan =
  | { mode: 'course'; course: string; topicId: string }
  | { mode: 'language'; target: 'he' | 'en'; level: LanguageLevel; scene: string };

export type LanguageLevel = 'start' | 'basic' | 'free';

/** График с уже посчитанными точками: странице считать нечего. */
export interface PlotView {
  title?: string;
  curves: Array<{ label?: string; dash?: boolean; points: Array<[number, number | null]> }>;
  area?: Array<[number, number]>;
  points: Array<{ x: number; y: number; label?: string }>;
  x: [number, number];
  y: [number, number];
  xLabel?: string;
  yLabel?: string;
}

/** Задание на доске, каким его видит ученик: без эталона. */
export interface TaskCard {
  id: string;
  kind: 'number' | 'words' | 'quiz';
  text: string;
  translation?: string;
  unit?: string;
  options?: Array<{ text: string; translation?: string }>;
}

/** `y` — высота на листе: ученик писал рядом, и после возврата всё должно лечь туда же. */
export type BoardItem = { id: string; y?: number } & (
  | { op: Exclude<BoardOp, { op: 'plot' } | { op: 'page' }> }
  | { op: { op: 'plot'; view: PlotView } }
  | { op: SpotOp & { box?: SheetArea } }
  | { op: { op: 'task'; card: TaskCard; verdict?: Verdict; given?: string } }
);

/** Левый верхний угол, ширина и высота в единицах листа. */
export type SheetArea = [x: number, y: number, w: number, h: number];

export interface BoardPage {
  title: string;
  items: BoardItem[];
  /** Чернила ученика: штрихи в долях ширины доски, чтобы пережить другой размер окна. */
  ink: InkStroke[];
  /** Что ученик поставил на лист сам: надписи, фигуры, таблицы, картинки. */
  things: SheetThing[];
}

/** Вещь на листе. Место и размер — в единицах листа (1000 в ширину); у линии `w` и `h` бывают отрицательными. */
export type SheetThing = { id: string; x: number; y: number; w: number; h: number } & (
  | { kind: 'text'; html: string; size: number; color: string; font: ThingFont }
  | { kind: 'table'; cells: string[][]; size: number; color: string; font: ThingFont }
  | { kind: 'shape'; shape: 'line' | 'arrow' | 'rect' | 'ellipse'; color: string; width: number; fill: boolean }
  | { kind: 'image'; picture: string }
);

export type ThingFont = 'print' | 'hand' | 'code';

/** Что ученик изменил на листе. */
export type SheetChange = Pick<BoardPage, 'title' | 'ink' | 'things'>;

/** Доска глазами репетитора: снимок, если есть на что смотреть, и всё напечатанное словами. */
export interface SheetLook {
  png: Buffer | null;
  text: string;
}

export interface InkStroke {
  color: string;
  size: number;
  /** Маркер: широкий и прозрачный, строкой решения не считается. */
  marker?: true;
  /** x, y, нажим — подряд. */
  points: number[];
}

export interface TaskRecord extends TaskCard {
  answer: string;
  reference?: number;
  correctIndex?: number;
  questionId?: string;
  topicId?: string;
  rationales?: string[];
  attempts: Array<{ given: string; verdict: Verdict; at: number }>;
  /** Подсказка была или решение показано — самостоятельным успехом не считается. */
  helped: boolean;
  shown: boolean;
  done: boolean;
}

export interface TurnRecord {
  who: 'tutor' | 'student';
  text: string;
  at: number;
}

export interface LessonReport {
  minutes: number;
  /** Решено самостоятельно, решено с помощью, не решено. */
  own: number;
  helped: number;
  failed: number;
  mistakes: string[];
  cards: number;
  summary: string;
  next?: string;
  replies: number;
  tokens: number;
  /** Сколько модель перечитала: конспект и разговор уходят ей с каждым ответом. */
  readTokens?: number;
}

export interface LessonRecord {
  version: 1;
  id: string;
  plan: LessonPlan;
  title: string;
  courseTitle: string;
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
  /** Сколько длились сами занятия, без перерывов. */
  activeMs: number;
  brainSession?: string;
  step: LessonStep;
  turns: TurnRecord[];
  pages: BoardPage[];
  tasks: TaskRecord[];
  currentTask?: string;
  cards: number;
  replies: number;
  tokens: number;
  readTokens?: number;
  report?: LessonReport;
}

/** Что движок урока говорит комнате. `n` — место в ленте хода: комната проигрывает их по порядку. */
export type RoomEvent =
  | { type: 'say'; turn: number; n: number; text: string }
  | { type: 'draw'; turn: number; n: number; item: BoardItem }
  | { type: 'page'; turn: number; n: number; title: string }
  | { type: 'step'; step: LessonStep }
  /** `null` — зачёт снят: ответ был не на это задание. */
  | { type: 'verdict'; task: string; verdict: Verdict | null; given: string; why?: string }
  | { type: 'card'; front: string; back: string }
  | { type: 'thinking'; turn: number }
  | { type: 'end-of-turn'; turn: number; expects: 'answer' | 'nothing' }
  | { type: 'trouble'; text: string; kind: 'limit' | 'offline' | 'other' }
  | { type: 'finished'; report: LessonReport };
