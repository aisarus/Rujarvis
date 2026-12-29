import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EAR_FRAME } from './ears';
import type { Lesson, StudentTurn } from './lesson';
import { OPENERS } from './openers';
import { Room, type RoomMessage } from './room';
import type { RoomEvent } from './types';
import type { TutorVoice } from './voice';

const speech = { samples: new Float32Array(160), sampleRate: 16_000 };

/** Комната без модели: урок запоминает реплики, а отвечает за него сам тест. */
function room(voice: TutorVoice = { say: async () => speech, drop: () => undefined, dispose: () => undefined }, hears?: string) {
  const sent: RoomMessage[] = [];
  const toJarvis: string[] = [];
  const told: string[] = [];
  const turns: StudentTurn[] = [];
  let emit: (e: RoomEvent) => void = () => undefined;
  let turn = 1;
  const r = new Room({
    lesson: (e) => {
      emit = e;
      return {
        student: async (t: StudentTurn) => {
          turns.push(t);
          turn += 1;
          emit({ type: 'thinking', turn });
        },
        interrupt: () => undefined, played: () => undefined, close: () => undefined, tell: (note: string) => told.push(note),
      } as unknown as Lesson;
    },
    ...(hears === undefined ? {} : { transcribe: async () => hears, detector: { speech: (f: Float32Array) => (f[0] ?? 0) !== 0 } }),
    voice, language: 'ru', send: (m) => sent.push(m), snapshot: async () => null, toJarvis: (text) => toJarvis.push(text), now: () => Date.now(),
  });
  emit({ type: 'thinking', turn });
  return { r, sent, turns, toJarvis, told, emit: (e: RoomEvent) => emit(e), turn: () => turn, kinds: () => sent.map((m) => m.type) };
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

describe('готовые начала', () => {
  it('озвучиваются заранее, пока говорит ученик, и только голосом, который их хранит', async () => {
    const said: string[] = [];
    const voice = { keeps: true, say: async (text: string, o: { keep?: boolean }) => (o.keep && said.push(text), speech), drop: () => undefined, dispose: () => undefined };
    const t = room(voice);
    t.emit({ type: 'end-of-turn', turn: 1, expects: 'answer' });
    await vi.advanceTimersByTimeAsync(0);
    expect(said).toEqual(expect.arrayContaining([...OPENERS.ru]));
    const plain = room();
    plain.emit({ type: 'end-of-turn', turn: 1, expects: 'answer' });
    await vi.advanceTimersByTimeAsync(0);
    expect(new Set(said).size).toBe(said.length);
  });

  it('новый ход прерывает заготовку, следующая тишина её продолжает', async () => {
    const said: string[] = [];
    const t = room({ keeps: true, say: (text: string) => new Promise((r) => setTimeout(() => (said.push(text), r(speech)), 1_000)), drop: () => undefined, dispose: () => undefined });
    t.emit({ type: 'end-of-turn', turn: 1, expects: 'answer' });
    await vi.advanceTimersByTimeAsync(2_500);
    t.emit({ type: 'thinking', turn: 2 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(said).toHaveLength(3);
    t.emit({ type: 'end-of-turn', turn: 2, expects: 'answer' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(new Set(said).size).toBe(said.length);
    expect(said).toEqual(expect.arrayContaining([...OPENERS.ru]));
  });

  it('после готового начала вторая фраза тоже идёт кусками', async () => {
    const t = room();
    t.emit({ type: 'say', turn: 1, n: 0, text: 'Хороший вопрос!' });
    t.emit({ type: 'say', turn: 1, n: 1, text: 'Это середина, когда всё по порядку стоит.' });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sent.flatMap((m) => (m.type === 'audio' ? [[m.n, m.more ?? false]] : []))).toEqual([[0, false], [1, true], [1, false]]);
  });
});

describe('смена голоса', () => {
  const voices = () => {
    const said: Array<[string, number | undefined]> = [];
    return { said, voice: { keeps: true, say: async (text: string, o: { voice?: number }) => (said.push([text, o.voice]), speech), drop: () => undefined, dispose: () => undefined } };
  };

  it('ещё не звучавшее озвучивается заново, звучащее — нет', async () => {
    const { said, voice } = voices();
    const t = room(voice);
    t.emit({ type: 'say', turn: 1, n: 0, text: 'Первая.' });
    t.emit({ type: 'say', turn: 1, n: 1, text: 'Вторая.' });
    await vi.advanceTimersByTimeAsync(0);
    t.r.played(1, 0, 'say');
    t.r.setVoice(7);
    await vi.advanceTimersByTimeAsync(0);
    expect(said).toEqual([['Первая.', 0], ['Вторая.', 0], ['Вторая.', 7]]);
    expect(t.kinds().slice(-2)).toEqual(['recast', 'audio']);
  });

  it('запись прежним голосом, поспевшая после смены, не звучит', async () => {
    const t = room({ keeps: true, say: (_text, o) => new Promise((r) => setTimeout(() => r({ ...speech, sampleRate: o.voice ? 2 : 1 }), 500)), drop: () => undefined, dispose: () => undefined });
    t.emit({ type: 'say', turn: 1, n: 0, text: 'Первая.' });
    await vi.advanceTimersByTimeAsync(100);
    t.r.setVoice(7);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.sent.flatMap((m) => (m.type === 'audio' ? [m.sampleRate] : []))).toEqual([2]);
  });

  it('о роде репетитор узнаёт, только когда он сменился', () => {
    const t = room();
    t.r.setVoice(3);
    expect(t.told).toEqual([]);
    t.r.setVoice(6);
    expect(t.told).toEqual([expect.stringContaining('я обвёл')]);
  });

  it('пока выбирают, урок на паузе и пробы не слушает; закрыли — идёт дальше', async () => {
    const t = room(undefined, 'Привет, давай разберёмся.');
    const talk = async (): Promise<void> => {
      for (const level of [...Array<number>(20).fill(0.1), ...Array<number>(60).fill(0)]) {
        t.r.mic(new Float32Array(EAR_FRAME).fill(level));
        await vi.advanceTimersByTimeAsync(32);
      }
    };
    t.r.setChoosing(true);
    await talk();
    expect(t.turns).toEqual([]);
    expect(t.sent.at(-1)).toEqual({ type: 'hush' });
    t.r.setChoosing(false);
    expect(t.kinds()).toContain('unhush');
    await talk();
    expect(t.turns).toHaveLength(1);
  });

  it('пауза, поставленная до выбора, остаётся', async () => {
    const t = room();
    await t.r.command('pause');
    t.r.setChoosing(true);
    t.r.setChoosing(false);
    expect(t.kinds()).not.toContain('unhush');
  });
});

describe('слово сразу после репетитора', () => {
  const hear = async (after: number): Promise<{ turns: number; commands: number }> => {
    const t = room(undefined, 'Сток.');
    const run = async (mic: number, playing: number, ms: number): Promise<void> => {
      for (let i = 0; i < ms; i += 32) {
        t.r.mic(new Float32Array(EAR_FRAME).fill(mic), playing);
        await vi.advanceTimersByTimeAsync(32);
      }
    };
    await run(0, 0.1, 1_000);
    await run(0, 0, after);
    await run(0.1, 0, 320);
    await run(0, 0, 1_600);
    return { turns: t.turns.length, commands: t.sent.filter((m) => m.type === 'heard' && m.command).length };
  };
  it('он договорил на полслове «стоп» — это всё ещё «стоп»', async () => {
    expect(await hear(200)).toEqual({ turns: 0, commands: 1 });
  });
  it('в свой ход — ответ', async () => {
    expect(await hear(3_000)).toEqual({ turns: 1, commands: 0 });
  });
});

describe('слова управления, сказанные Джарвису по имени', () => {
  const said = async (text: string): Promise<string[]> => {
    const t = room(undefined, text);
    for (const [mic, ms] of [[0, 2_000], [0.1, 640], [0, 1_600]] as const) {
      for (let i = 0; i < ms; i += 32) {
        t.r.mic(new Float32Array(EAR_FRAME).fill(mic), 0);
        await vi.advanceTimersByTimeAsync(32);
      }
    }
    return t.toJarvis;
  };
  it.each(['Джарвис, стоп.', 'Джарвис, пауза.', 'Jarvis, stop.'])('«%s» доходит и до него', async (text) => {
    expect(await said(text)).toEqual([text]);
  });
  it.each(['Стоп.', 'Джарвис, открой браузер.', 'Медиана семь.'])('«%s» — только уроку', async (text) => {
    expect(await said(text)).toEqual([]);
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

  it('фраза написана, а голос её ещё готовит — «Так…» всё равно звучит вовремя', async () => {
    const t = room({ say: (text: string) => new Promise((r) => setTimeout(() => r(speech), text.startsWith('Медиана') ? 3_000 : 0)), drop: () => undefined, dispose: () => undefined });
    t.emit({ type: 'end-of-turn', turn: 1, expects: 'answer' });
    await vi.advanceTimersByTimeAsync(100);
    await t.r.typed('пять');
    await vi.advanceTimersByTimeAsync(1_000);
    t.emit({ type: 'say', turn: t.turn(), n: 0, text: 'Медиана стоит посередине ряда' });
    await vi.advanceTimersByTimeAsync(1_700);
    expect(t.kinds()).not.toContain('murmur');
    await vi.advanceTimersByTimeAsync(200);
    expect(t.kinds().filter((k) => k === 'murmur' || k === 'audio')).toEqual(['murmur']);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(t.kinds().filter((k) => k === 'murmur' || k === 'audio')).toEqual(['murmur', 'audio']);
  });

  it('«Так…» ответом не считается: задержка меряется до настоящей фразы', async () => {
    const t = room();
    await learned(t);
    await t.r.typed('пять');
    await vi.advanceTimersByTimeAsync(2_800);
    t.r.played(t.turn(), -1, 'say');
    expect(t.r.delays).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_200);
    t.emit({ type: 'say', turn: t.turn(), n: 0, text: 'Верно.' });
    t.r.played(t.turn(), 0, 'say');
    expect(t.r.delays).toEqual([4_000]);
    expect(t.r.firstSounds).toEqual([2_800]);
  });

  it('хвост прошлой фразы ответом тоже не считается', async () => {
    const t = room();
    t.emit({ type: 'say', turn: 1, n: 0, text: 'Рассказываю.' });
    void t.r.show();
    t.r.played(1, 0, 'say');
    expect(t.r.delays).toEqual([]);
  });

  it('«стоп» посреди раздумья отдаёт ход ученику и тоже молчит', async () => {
    const t = room();
    await learned(t);
    await t.r.typed('пять');
    await t.r.command('stop');
    expect(t.sent.at(-1)).toMatchObject({ type: 'end-of-turn', expects: 'answer' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.kinds()).not.toContain('murmur');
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
