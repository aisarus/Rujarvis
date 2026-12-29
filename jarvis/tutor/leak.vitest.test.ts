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
  it('ровный шум комнаты — не колонки', () => {
    const leak = new Leak();
    talk(200, 3).forEach((out, i) => leak.explains(0.006 * (1 + 0.05 * Math.sin(i)), out));
    expect(leak.audible).toBe(false);
  });
  it('колонки поверх шума слышны', () => {
    const leak = new Leak();
    const tutor = talk(200, 3);
    tutor.forEach((out, i) => leak.explains(Math.hypot(0.006, (tutor[i - 3] ?? 0) * 0.2), out));
    expect(leak.audible).toBe(true);
  });
  it('колонки смолкли, детектор ещё договаривает — не ученик, а заговоривший тут же — ученик', () => {
    const leak = new Leak();
    for (const out of talk(200, 3)) leak.explains(0.0006 + out * 0.35, out);
    const after = Array.from({ length: 40 }, () => leak.explains(0.0006, 0));
    expect(after.every(Boolean)).toBe(true);
    expect(leak.explains(0.03, 0)).toBe(false);
  });
  it('тихие колонки: и слышны, и после них тишина — не ученик', () => {
    const leak = new Leak();
    const tutor = talk(200, 3);
    tutor.forEach((out, i) => leak.explains(0.0006 + (tutor[i - 1] ?? 0) * 0.03, out));
    expect(leak.audible).toBe(true);
    expect(Array.from({ length: 40 }, () => leak.explains(0.0006, 0)).every(Boolean)).toBe(true);
  });
  it('подавление эха оставило полную тишину — она тоже не ученик', () => {
    const leak = new Leak();
    for (const out of talk(200, 3)) leak.explains(0, out);
    expect(leak.explains(0, 0)).toBe(true);
    expect(leak.explains(0.03, 0)).toBe(false);
  });
  it('ученик перебил громко — громкость колонок от этого не выросла', () => {
    const leak = new Leak();
    const tutor = talk(260, 3);
    const heard = (i: number): boolean => leak.explains(0.0006 + (tutor[i] ?? 0) * 0.3 + (i >= 200 && i < 240 ? 0.15 : 0), tutor[i] ?? 0);
    for (let i = 0; i < 240; i += 1) heard(i);
    leak.forget(40);
    const before = leak.numbers;
    for (let i = 240; i < 260; i += 1) heard(i);
    expect(Number(/доля ([\d.]+)/u.exec(leak.numbers)?.[1]), before).toBeLessThan(0.36);
  });
  it('эха нет вовсе — колонки не слышны', () => {
    const leak = new Leak();
    for (const out of talk(200, 3)) leak.explains(0.001, out);
    expect(leak.audible).toBe(false);
  });
});
