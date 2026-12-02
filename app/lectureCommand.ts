/**
 * Конспект извне — ключами запуска, без сети.
 *
 * `--lecture=start [--source=system|mic] [--course=<папка курса>]` и
 * `--lecture=stop` — при первом запуске или повторным запуском того же exe
 * (`second-instance`). Так конспект включает Зум-бот владельца, который сам
 * заходит на пару и не кликает по экрану. Что сейчас с конспектом, бот читает
 * из `data/lecture-state.json`.
 *
 * Модуль не знает про Электрон.
 */

import path from 'node:path';

import { writeFileAtomicSync } from '../jarvis/lecture/atomicWrite';
import type { LectureState } from './lectureMode';
import type { LectureSource } from './statusOverlay';

export type LectureCommand = { action: 'start'; source: LectureSource; course?: string } | { action: 'stop' };

function ключ(argv: readonly string[], имя: string): string | undefined {
  for (const арг of argv) {
    const найдено = new RegExp(`^--${имя}=(.*)$`, 'su').exec(арг)?.[1];
    if (найдено !== undefined) return найдено.trim().replace(/^"(.*)"$/su, '$1').trim();
  }
  return undefined;
}

/** Ключи конспекта из командной строки; их нет — null, непонятные — `error`. */
export function parseLectureCommand(argv: readonly string[]): LectureCommand | { error: string } | null {
  const действие = ключ(argv, 'lecture')?.toLowerCase();
  if (действие === undefined) return null;
  if (действие === 'stop') return { action: 'stop' };
  if (действие !== 'start') return { error: `--lecture=${действие}: ждали start или stop` };
  const источник = (ключ(argv, 'source') ?? 'mic').toLowerCase();
  if (источник !== 'mic' && источник !== 'system') return { error: `--source=${источник}: ждали system или mic` };
  const курс = ключ(argv, 'course');
  return курс ? { action: 'start', source: источник, course: курс } : { action: 'start', source: источник };
}

export interface LectureControls {
  state(): LectureState;
  /** Тот же путь, что кнопка на плашке: старт с источником и курсом или стоп с итогом. */
  toggle(on: boolean, course: string | undefined, source: LectureSource): Promise<void>;
  onState(listener: (state: LectureState) => void): () => void;
}

/**
 * Выполнить команду. Уже что-то идёт — старт ничего не трогает, в том числе
 * источник идущей лекции; стоп без конспекта — тоже. Стоп, пока лекция
 * поднимается, ждёт подъёма. Ответ — только для журнала.
 */
export async function runLectureCommand(команда: LectureCommand, controls: LectureControls, ждатьМс = 120_000): Promise<string> {
  if (команда.action === 'start') {
    const сейчас = controls.state();
    if (сейчас !== 'off') return `не начинаю: конспект уже ${сейчас}`;
    await controls.toggle(true, команда.course, команда.source);
    return controls.state() === 'on' ? 'начат' : `не начался: ${controls.state()}`;
  }
  if (controls.state() === 'starting') {
    await new Promise<void>((resolve) => {
      const конец = (): void => {
        clearTimeout(таймер);
        отписка();
        resolve();
      };
      const таймер = setTimeout(конец, ждатьМс);
      const отписка = controls.onState((state) => {
        if (state !== 'starting') конец();
      });
    });
  }
  const сейчас = controls.state();
  if (сейчас !== 'on') return `заканчивать нечего: конспект ${сейчас}`;
  await controls.toggle(false, undefined, 'mic');
  return 'закончен, итог дописывается';
}

/** Файл состояния — в папке данных Джарвиса. */
export function lectureStateFile(dataDir: string): string {
  return path.join(dataDir, 'lecture-state.json');
}

/** Что лежит в `data/lecture-state.json`. */
export interface LectureStateFile {
  /** off — не пишется; starting, on, finishing (дописывается итог), importing (конспект по файлу). */
  state: LectureState;
  /** Откуда звук идущей лекции; не идёт — null. */
  source: LectureSource | null;
  course: string | null;
  notesFile: string | null;
  /** Процесс Джарвиса: файл с state «on» от мёртвого процесса — после падения, а не идущая лекция. */
  pid: number;
  updatedAt: string;
}

export function writeLectureState(file: string, snapshot: Omit<LectureStateFile, 'pid' | 'updatedAt'>, now: Date = new Date()): void {
  const полный: LectureStateFile = { ...snapshot, pid: process.pid, updatedAt: now.toISOString() };
  try {
    writeFileAtomicSync(file, `${JSON.stringify(полный, null, 2)}\n`);
  } catch (error) {
    // Не записался — конспект от этого не страдает; бот увидит старое время.
    console.error(`[main] состояние конспекта не записалось: ${error instanceof Error ? error.message : String(error)}`);
  }
}
