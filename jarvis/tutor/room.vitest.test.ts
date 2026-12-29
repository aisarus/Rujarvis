import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Lesson, StudentTurn } from './lesson';
import { Room, type RoomMessage } from './room';
import type { RoomEvent } from './types';
import type { TutorVoice } from './voice';

const speech = { samples: new Float32Array(160), sampleRate: 16_000 };

/** Комната без модели: урок запоминает реплики, а отвечает за него сам тест. */
function room() {
  const sent: RoomMessage[] = [];
  const turns: StudentTurn[] = [];
  let emit: (e: RoomEvent) => void = () => undefined;
  let turn = 1;
  const voice: TutorVoice = { say: async () => speech, drop: () => undefined, dispose: () => undefined };
  const r = new Room({
    lesson: (e) => {
      emit = e;
      return {
        student: async (t: StudentTurn) => {
          turns.push(t);
          turn += 1;
          emit({ type: 'thinking', turn });
        },
        interrupt: () => undefined, played: () => undefined, close: () => undefined,
      } as unknown as Lesson;
    },
    voice, language: 'ru', send: (m) => sent.push(m), snapshot: async () => null, now: () => Date.now(),
  });
  emit({ type: 'thinking', turn });
  return { r, sent, turns, emit: (e: RoomEvent) => emit(e), turn: () => turn, kinds: () => sent.map((m) => m.type) };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('первая фраза хода', () => {
  it('идёт кусками, остальные — целиком', async () => {
    const t = room();
    t.emit({ type: 'say', turn: 1, n: 0, text: 'Про медиану верно, если уточнить одно.' });
    t.emit({ type: 'say', turn: 1, n: 1, text: 'Это середина, когда всё по порядку стоит.' });
    await vi.advanceTimersByTimeAsync(0);
    const sounds = t.sent.flatMap((m) => (m.type === 'audio' ? [[m.n, m.more ?? false]] : []));
    expect(sounds.filter(([n]) => n === 0)).toEqual([[0, true], [0, false]]);
    expect(sounds.filter(([n]) => n === 1)).toEqual([[1, false]]);
  });
});

describe('тишина, пока модель думает', () => {
  const learned = async (t: ReturnType<typeof room>): Promise<void> => {
    t.emit({ type: 'end-of-turn', turn: 1, expects: 'answer' });
    await vi.advanceTimersByTimeAsync(0);
  };

  it('думает долго — подаёт голос один раз; ответ пришёл сразу — молчит', async () => {
    const t = room();
    await learned(t);
    await t.r.typed('пять');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.kinds()).not.toContain('murmur');
    await vi.advanceTimersByTimeAsync(4_000);
    expect(t.kinds().filter((k) => k === 'murmur')).toHaveLength(1);

    await t.r.typed('шесть');
    t.emit({ type: 'say', turn: t.turn(), n: 0, text: 'Верно.' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.kinds().filter((k) => k === 'murmur')).toHaveLength(1);
  });

  it('«Так…» ответом не считается: задержка меряется до настоящей фразы', async () => {
    const t = room();
    await learned(t);
    await t.r.typed('пять');
    await vi.advanceTimersByTimeAsync(2_000);
    t.r.played(t.turn(), -1, 'say');
    expect(t.r.delays).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    t.emit({ type: 'say', turn: t.turn(), n: 0, text: 'Верно.' });
    t.r.played(t.turn(), 0, 'say');
    expect(t.r.delays).toEqual([3_000]);
  });

  it('хвост прошлой фразы ответом тоже не считается', async () => {
    const t = room();
    t.emit({ type: 'say', turn: 1, n: 0, text: 'Рассказываю.' });
    void t.r.show();
    t.r.played(1, 0, 'say');
    expect(t.r.delays).toEqual([]);
  });

  it('на паузе и после закрытия молчит', async () => {
    const t = room();
    await learned(t);
    await t.r.typed('пять');
    await t.r.command('pause');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.kinds()).not.toContain('murmur');
    await t.r.command('resume');
    await t.r.typed('шесть');
    t.r.close();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.kinds()).not.toContain('murmur');
  });
});
