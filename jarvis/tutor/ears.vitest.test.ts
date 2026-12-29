import { describe, expect, it } from 'vitest';

import { EAR_FRAME, Ears, heardText, isBackchannel, looksFinished } from './ears';

const FRAME = new Float32Array(EAR_FRAME);
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

/** Прогнать по 32 мс: речь или тишина столько миллисекунд. */
function room(texts: string[], tutor = { speaking: false, asking: false }, turnEnd?: () => Promise<number | null>, leaky = false) {
  const log: string[] = [];
  let ms = 0;
  const ears = new Ears({
    transcribe: async () => texts.shift() ?? '',
    turnEnd,
    tutor: () => tutor,
    isEcho: (t) => t.includes('эхо'),
    leaky: () => leaky,
    onListening: () => undefined,
    onHush: () => log.push(`придержал ${ms}`),
    onFalseAlarm: () => log.push('показалось'),
    onPhrase: (text, i) => log.push(`${text}${i.interrupted ? ' (перебил)' : ''} @${Math.round(i.waitedMs)}`),
  });
  const run = async (speech: boolean, length: number, own = false): Promise<void> => {
    for (let t = 0; t < length; t += 32) {
      ms += 32;
      ears.frame(FRAME, speech, own);
      await tick();
    }
  };
  return { log, run, ears };
}

describe('когда ученик договорил', () => {
  it('законченная фраза уходит быстро', async () => {
    const r = room(['Медиана равна пяти.']);
    await r.run(true, 1200);
    await r.run(false, 700);
    expect(r.log).toEqual(['Медиана равна пяти. @608']);
  });
  it('на полуслове ждём, а продолжение приклеивается', async () => {
    const r = room(['Ну я сложил и', 'Ну я сложил и поделил на три.']);
    await r.run(true, 900);
    await r.run(false, 1500);
    expect(r.log).toEqual([]);
    await r.run(true, 900);
    await r.run(false, 700);
    expect(r.log).toEqual(['Ну я сложил и поделил на три. @608']);
  });
  it('заговорил дальше — ненужное распознавание брошено, нужное — нет', async () => {
    const stale: AbortSignal[] = [];
    const log: string[] = [];
    const ears = new Ears({
      transcribe: (_s, signal) => {
        stale.push(signal as AbortSignal);
        return stale.length === 1 ? new Promise((_r, reject) => signal?.addEventListener('abort', () => reject(new Error('брошено')))) : Promise.resolve('Получилось пять.');
      },
      tutor: () => ({ speaking: false, asking: true }), isEcho: () => false, onListening: () => undefined, onHush: () => undefined, onFalseAlarm: () => undefined,
      onPhrase: (t) => log.push(t), log: (l) => log.push(l),
    });
    const run = async (speech: boolean, frames: number): Promise<void> => {
      for (let i = 0; i < frames; i += 1) {
        ears.frame(FRAME, speech);
        await tick();
      }
    };
    await run(true, 20);
    await run(false, 10);
    await run(true, 20);
    await run(false, 25);
    expect(stale.map((s) => s.aborted)).toEqual([true, false]);
    expect(log).toEqual(['Получилось пять.']);
  });
  it('модель конца реплики торопит и придерживает', async () => {
    const quick = room(['наверное пять'], undefined, async () => 0.95);
    await quick.run(true, 600);
    await quick.run(false, 520);
    expect(quick.log).toEqual(['наверное пять @480']);
    const patient = room(['наверное пять'], undefined, async () => 0.1);
    await patient.run(true, 600);
    await patient.run(false, 1200);
    expect(patient.log).toEqual([]);
  });
  it('щелчок короче слова фразой не становится, шум без слов — тоже', async () => {
    const r = room(['[музыка]']);
    await r.run(true, 64);
    await r.run(false, 700);
    await r.run(true, 600);
    await r.run(false, 700);
    expect(r.log).toEqual([]);
  });
});

describe('поверх репетитора', () => {
  const speaking = { speaking: true, asking: false };
  it('заговорил — голос придержан за четверть секунды, фраза дошла', async () => {
    const r = room(['Подожди, а почему делим?'], speaking);
    await r.run(true, 1200);
    await r.run(false, 700);
    expect(r.log).toEqual(['придержал 224', 'Подожди, а почему делим? (перебил) @608']);
  });
  it('начало слова, сказанного поверх, не обрезается; при слышных колонках запас короткий', async () => {
    const lengths: number[] = [];
    for (const leaky of [false, true]) {
      const ears = new Ears({
        transcribe: (samples) => {
          lengths.push(Math.round((samples.length / 16_000) * 1000));
          return Promise.resolve('Подожди, а почему делим?');
        },
        tutor: () => speaking, isEcho: () => false, leaky: () => leaky, onListening: () => undefined, onHush: () => undefined, onFalseAlarm: () => undefined, onPhrase: () => undefined,
      });
      for (let i = 0; i < 40; i += 1) ears.frame(FRAME, false);
      for (let i = 0; i < 30; i += 1) ears.frame(FRAME, true);
      for (let i = 0; i < 10; i += 1) ears.frame(FRAME, false);
      await tick();
    }
    expect((lengths[0] as number) - (lengths[1] as number)).toBe(480);
  });
  it('начало, наполовину заглушённое колонками, возвращается', async () => {
    let length = 0;
    const ears = new Ears({
      transcribe: (samples) => ((length = Math.round((samples.length / 16_000) * 1000)), Promise.resolve('Подожди, а почему делим?')),
      tutor: () => speaking, isEcho: () => false, leaky: () => true, onListening: () => undefined, onHush: () => undefined, onFalseAlarm: () => undefined, onPhrase: () => undefined,
    });
    for (let i = 0; i < 40; i += 1) ears.frame(FRAME, true, true);
    // Ученик громче колонок через кусок: до придержки проходит секунда с лишним.
    for (let i = 0; i < 40; i += 1) ears.frame(FRAME, true, i % 3 === 2);
    for (let i = 0; i < 10; i += 1) ears.frame(FRAME, false);
    await tick();
    expect(length).toBeGreaterThanOrEqual((40 + 3 + 8) * 32);
  });
  it.each([['угу'], ['Да, понятно.'], ['[кашель]'], ['это эхо из колонок'], ['Субтитры сделал DimaTorzok']])('%s — показалось, репетитор продолжает', async (text) => {
    const r = room([text], speaking);
    await r.run(true, 400);
    await r.run(false, 500);
    expect(r.log).toEqual(['придержал 224', 'показалось']);
  });
  it('«да» на вопрос репетитора — ответ, а не поддакивание', async () => {
    const r = room(['Да.'], { speaking: true, asking: true });
    await r.run(true, 300);
    await r.run(false, 700);
    expect(r.log.at(-1)).toBe('Да. (перебил) @608');
  });
  it('голос, который объясняется колонками, репетитора не придерживает', async () => {
    const r = room([], speaking, undefined, true);
    await r.run(true, 3_000, true);
    expect(r.log).toEqual([]);
  });
  it('колонки слышны, и речь смолкла вместе с репетитором — это обрывок эха', async () => {
    const r = room(['в 10 дел'], speaking, undefined, true);
    await r.run(true, 450);
    await r.run(false, 500);
    expect(r.log).toEqual(['придержал 224', 'показалось']);
  });
  it('колонки слышны, но речь продолжается в тишине — это ученик', async () => {
    const r = room(['Подожди, а почему делим?'], speaking, undefined, true);
    await r.run(true, 1_200);
    await r.run(false, 700);
    expect(r.log.at(-1)).toBe('Подожди, а почему делим? (перебил) @608');
  });
  it('вопрос словами самого репетитора — не эхо, если репетитор давно молчит', async () => {
    const r = room(['А что такое эхо?'], speaking);
    await r.run(true, 1_500);
    await r.run(false, 700);
    expect(r.log.at(-1)).toBe('А что такое эхо? (перебил) @608');
  });
  it('короткое «стоп» доходит и при слышных колонках', async () => {
    const r = room(['Стоп.'], speaking, undefined, true);
    await r.run(true, 350);
    await r.run(false, 500);
    expect(r.log.at(-1)).toBe('Стоп. (перебил) @288');
  });
  it('«стоп» короче придержки всё равно слышен, а «угу» и стук голос не трогают', async () => {
    for (const [text, log] of [['Стоп.', ['Стоп. (перебил) @224']], ['Угу.', []], ['', []], ['Пять.', []]] as const) {
      const r = room([text], speaking);
      await r.run(false, 1_000);
      await r.run(true, 160);
      await r.run(false, 600);
      expect(r.log).toEqual(log);
    }
  });
  it('короткое «стоп» не теряется, когда детектор ещё полсекунды принимает тишину за голос', async () => {
    const r = room(['Стоп.'], speaking);
    await r.run(true, 64);
    await r.run(true, 480, true);
    await r.run(false, 300);
    expect(r.log).toEqual(['Стоп. (перебил) @224']);
  });
  it('щелчок короче слова не распознаётся вовсе', async () => {
    const r = room(['Стоп.'], speaking);
    for (let i = 0; i < 6; i += 1) {
      await r.run(true, 32);
      await r.run(false, 320);
    }
    expect(r.log).toEqual([]);
  });
  it('«стоп» — самым коротким путём', async () => {
    const r = room(['Стоп'], speaking);
    await r.run(true, 400);
    await r.run(false, 400);
    expect(r.log.at(-1)).toBe('Стоп (перебил) @288');
  });
});

describe('слова', () => {
  it('законченность', () => {
    expect(['Пять.', 'пять', 'я думаю, что', 'ну...', 'потому что'].map(looksFinished)).toEqual(['yes', 'unsure', 'no', 'no', 'no']);
  });
  it('поддакивание', () => {
    expect(['Угу', 'да, понятно', 'ок', 'да, но почему', 'пять'].map(isBackchannel)).toEqual([true, true, true, false, false]);
  });
  it('цифры остаются, шум уходит', () => {
    expect(['22,86', '5', ' (смеётся) ', '♪♪', 'Продолжение следует...', 'Ответ [вздох] три'].map(heardText)).toEqual(['22,86', '5', '', '', '', 'Ответ три']);
  });
});
