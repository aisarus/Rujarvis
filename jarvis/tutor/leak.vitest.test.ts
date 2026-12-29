import { describe, expect, it } from 'vitest';

import { Leak } from './leak';

/** Громкость речи по кускам в 32 мс: слоги и паузы. */
function talk(frames: number, seed: number, level = 0.1): number[] {
  let x = seed;
  const random = (): number => (x = (x * 16_807) % 2_147_483_647) / 2_147_483_647;
  const out: number[] = [];
  while (out.length < frames) {
    const loud = level * (0.4 + random());
    const long = 3 + Math.floor(random() * 5);
    for (let i = 0; i < long; i += 1) out.push(loud * Math.sin((Math.PI * (i + 0.5)) / long));
    if (random() < 0.3) for (let i = 0; i < 4; i += 1) out.push(0);
  }
  return out.slice(0, frames);
}

/** Доля кусков, которые приняты за ученика, начиная с `from`. */
function foreign(share: number, lag: number, student: number[], from: number, volume: (i: number) => number = () => 1): number {
  const tutor = talk(400, 7);
  const leak = new Leak();
  let loud = 0;
  let passed = 0;
  tutor.forEach((out, i) => {
    const echo = (tutor[i - lag] ?? 0) * share * volume(i) + (tutor[i - lag - 3] ?? 0) * share * volume(i) * 0.3;
    const mic = 0.001 + echo + (i >= from ? (student[i - from] ?? 0) : 0);
    const own = leak.explains(mic, out);
    if (i < from || mic < 0.01) return;
    loud += 1;
    if (!own) passed += 1;
  });
  return loud ? passed / loud : 0;
}

const NOBODY: number[] = [];

describe('свой голос из колонок', () => {
  it.each([[0.1, 1], [0.3, 6], [0.6, 12]])('утечка %d с задержкой %d кусков — не ученик', (share, lag) => {
    expect(foreign(share, lag, NOBODY, 40)).toBeLessThan(0.1);
  });
  it('ученик поверх тихого эха слышен', () => {
    expect(foreign(0.05, 3, talk(80, 99, 0.08), 200)).toBeGreaterThan(0.6);
  });
  it('колонки сделали громче — привыкает за несколько секунд', () => {
    expect(foreign(0.1, 2, NOBODY, 300, (i) => (i > 100 ? 4 : 1))).toBeLessThan(0.1);
  });
  it('колонки молчат — всё чужое', () => {
    const leak = new Leak();
    expect([0.2, 0.1, 0.05].map((mic) => leak.explains(mic, 0))).toEqual([false, false, false]);
    expect(leak.audible).toBe(false);
  });
  it('эха нет вовсе — колонки не слышны', () => {
    const leak = new Leak();
    for (const out of talk(200, 3)) leak.explains(0.001, out);
    expect(leak.audible).toBe(false);
  });
});
