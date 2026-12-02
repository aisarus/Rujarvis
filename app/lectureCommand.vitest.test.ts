import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { lectureStateFile, parseLectureCommand, runLectureCommand, writeLectureState, type LectureControls } from './lectureCommand';
import type { LectureState } from './lectureMode';

const exe = ['C:\\Rujarvis\\src\\node_modules\\electron\\dist\\electron.exe', 'C:\\Rujarvis\\src\\dist\\app\\main.cjs'];

describe('ключи конспекта', () => {
  it('без ключа — не команда: обычный запуск не меняется', () => {
    expect(parseLectureCommand(exe)).toBeNull();
    expect(parseLectureCommand([...exe, '--jarvis-home=D:\\Jarvis'])).toBeNull();
  });

  it('старт со звука компьютера и курсом — с пробелами, по-русски, в кавычках; порядок ключей любой', () => {
    expect(parseLectureCommand([...exe, '--lecture=start', '--source=system', '--course=Введение в микроэкономику'])).toEqual({
      action: 'start',
      source: 'system',
      course: 'Введение в микроэкономику',
    });
    // Chromium ставит ключи перед путём к приложению — порядок не важен.
    expect(parseLectureCommand([exe[0]!, '--course="yaadut blya"', '--source=SYSTEM', '--lecture=Start', exe[1]!])).toEqual({
      action: 'start',
      source: 'system',
      course: 'yaadut blya',
    });
  });

  it('без источника — микрофон, как у кнопки; без курса — курс угадает расписание', () => {
    expect(parseLectureCommand([...exe, '--lecture=start'])).toEqual({ action: 'start', source: 'mic' });
  });

  it('стоп', () => {
    expect(parseLectureCommand([...exe, '--lecture=stop'])).toEqual({ action: 'stop' });
  });

  it('непонятное — ошибка, а не молчаливый старт с микрофона', () => {
    expect(parseLectureCommand([...exe, '--lecture=pause'])).toMatchObject({ error: expect.stringMatching(/start или stop/u) });
    expect(parseLectureCommand([...exe, '--lecture=start', '--source=zoom'])).toMatchObject({ error: expect.stringMatching(/system или mic/u) });
  });
});

describe('выполнение команды', () => {
  /** Конспект-подделка: состояние и вызовы того же пути, что у кнопки. */
  function стенд(начало: LectureState) {
    let state: LectureState = начало;
    const слушатели = new Set<(s: LectureState) => void>();
    const вызовы: Array<[boolean, string | undefined, string]> = [];
    const сменить = (s: LectureState): void => {
      state = s;
      for (const с of слушатели) с(s);
    };
    const controls: LectureControls = {
      state: () => state,
      toggle: async (on, course, source) => {
        вызовы.push([on, course, source]);
        state = on ? 'on' : 'finishing';
      },
      onState: (с) => {
        слушатели.add(с);
        return () => слушатели.delete(с);
      },
    };
    return { controls, вызовы, сменить };
  }

  it('старт: путь кнопки с источником и курсом', async () => {
    const { controls, вызовы } = стенд('off');
    expect(await runLectureCommand({ action: 'start', source: 'system', course: 'Микро' }, controls)).toBe('начат');
    expect(вызовы).toEqual([[true, 'Микро', 'system']]);
  });

  it('старт при идущем конспекте ничего не трогает — ни запись, ни её источник', async () => {
    for (const s of ['on', 'starting', 'finishing', 'importing'] as const) {
      const { controls, вызовы } = стенд(s);
      expect(await runLectureCommand({ action: 'start', source: 'system' }, controls)).toMatch(/не начинаю/u);
      expect(вызовы).toEqual([]);
    }
  });

  it('стоп: путь кнопки; без конспекта — ничего', async () => {
    const идёт = стенд('on');
    expect(await runLectureCommand({ action: 'stop' }, идёт.controls)).toMatch(/закончен/u);
    expect(идёт.вызовы).toEqual([[false, undefined, 'mic']]);
    for (const s of ['off', 'finishing'] as const) {
      const { controls, вызовы } = стенд(s);
      expect(await runLectureCommand({ action: 'stop' }, controls)).toMatch(/заканчивать нечего/u);
      expect(вызовы).toEqual([]);
    }
  });

  it('стоп, пока лекция поднимается, ждёт подъёма и заканчивает её', async () => {
    const { controls, вызовы, сменить } = стенд('starting');
    const ответ = runLectureCommand({ action: 'stop' }, controls);
    await Promise.resolve();
    expect(вызовы).toEqual([]);
    сменить('on');
    expect(await ответ).toMatch(/закончен/u);
    expect(вызовы).toEqual([[false, undefined, 'mic']]);
  });
});

describe('файл состояния', () => {
  it('JSON с процессом и временем — по нему бот видит идущую лекцию и её источник', () => {
    const файл = lectureStateFile(mkdtempSync(path.join(os.tmpdir(), 'jarvis-lecture-state-')));
    expect(path.basename(файл)).toBe('lecture-state.json');
    writeLectureState(файл, { state: 'on', source: 'system', course: 'Микро', notesFile: 'C:\\Лекции\\Микро\\2026-12-02.md' }, new Date('2026-12-02T08:00:00Z'));
    expect(JSON.parse(readFileSync(файл, 'utf8'))).toEqual({
      state: 'on',
      source: 'system',
      course: 'Микро',
      notesFile: 'C:\\Лекции\\Микро\\2026-12-02.md',
      pid: process.pid,
      updatedAt: '2026-12-02T08:00:00.000Z',
    });
    writeLectureState(файл, { state: 'off', source: null, course: null, notesFile: null });
    expect(JSON.parse(readFileSync(файл, 'utf8'))).toMatchObject({ state: 'off', source: null });
  });

  it('не записался — не роняет конспект', () => {
    expect(() => writeLectureState(path.join(os.tmpdir(), 'нет-такой-папки-jarvis', 'x', 'lecture-state.json'), { state: 'on', source: 'mic', course: null, notesFile: null })).not.toThrow();
  });
});
