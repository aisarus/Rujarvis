/** Что главный процесс и страница урока говорят друг другу. */

import type { LessonWish } from '../jarvis/tutor/choose';
import type { RoomCommand } from '../jarvis/tutor/roomCommands';
import type { RoomMessage } from '../jarvis/tutor/room';
import type { BoardPage, InkStroke, LessonStep, SheetArea, SheetChange, SheetThing, TaskCard, Verdict } from '../jarvis/tutor/types';

export const TUTOR_CHANNEL = 'jarvis-tutor';

export interface LessonView {
  id: string;
  title: string;
  courseTitle: string;
  mode: 'course' | 'language';
  step: LessonStep;
  /** Сколько урок уже длился, без долгого молчания. */
  activeMs: number;
  pages: BoardPage[];
  /** Вставленные картинки: номер → сама картинка. */
  pictures: Record<string, string>;
  /** Открытое задание — чтобы после возврата варианты снова нажимались. */
  currentTask?: string;
  resumed: boolean;
  turns: Array<{ who: 'tutor' | 'student'; text: string }>;
}

export interface ChoiceView {
  /** Почему выбирать приходится человеку. */
  why?: string;
  resume?: { id: string; title: string; course: string };
  courses: Array<{ name: string; topics: Array<{ id: string; title: string; state: string; lecture: string }> }>;
  scenes: Array<{ target: 'he' | 'en'; level: 'start' | 'basic' | 'free'; scene: string }>;
  /** Есть ли чем говорить на иврите. */
  hebrew: boolean;
}

export type Hearing = 'starting' | 'ready' | 'none';

export type ToPage =
  | RoomMessage
  | { type: 'opening'; text: string }
  | { type: 'lesson'; view: LessonView }
  | { type: 'choice'; view: ChoiceView }
  | { type: 'notice'; text: string; progress?: number }
  | { type: 'hearing'; state: Hearing; why?: string }
  | { type: 'snapshot'; id: number }
  /** Окно выбора голоса; `note` — чего от выбора не ждать. */
  | { type: 'voices'; now: number; note?: string }
  | { type: 'sample'; n: number; samples: Float32Array; sampleRate: number };

export type FromPage =
  | { type: 'ready' }
  | { type: 'begin'; wish: LessonWish }
  | { type: 'menu' }
  | { type: 'played'; turn: number; n: number; kind: 'say' | 'draw'; y?: number; box?: SheetArea }
  | { type: 'speaking'; on: boolean }
  | { type: 'pen'; down: boolean }
  | { type: 'sheet'; page: number; change: SheetChange }
  | { type: 'picture'; id: string; bytes: Uint8Array }
  | { type: 'snapshot'; id: number; look: { png: Uint8Array | null; text: string } | null }
  | { type: 'typed'; text: string }
  | { type: 'show' }
  | { type: 'choose'; task: string; index: number }
  | { type: 'command'; command: RoomCommand }
  | { type: 'mute'; on: boolean }
  | { type: 'voices'; open: boolean }
  | { type: 'voice'; n: number }
  | { type: 'retry' }
  | { type: 'study' }
  | { type: 'close' }
  | { type: 'trouble'; text: string };

export type { BoardPage, InkStroke, LessonStep, SheetChange, SheetThing, TaskCard, Verdict };
