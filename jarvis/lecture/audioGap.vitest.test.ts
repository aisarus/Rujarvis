import { describe, expect, it } from 'vitest';

import { AudioGap } from './audioGap';

/** Лекция по секунде: `доля` — какая часть звука доходит после `отКакой`. */
function лекция(секунд: number, доля: number, отКакой = 0): { gap: AudioGap; сказано: number[] } {
  const gap = new AudioGap(0);
  const сказано: number[] = [];
  for (let i = 1; i <= секунд; i += 1) {
    gap.take(i > отКакой ? доля : 1, i * 1000);
    const потеря = gap.news(i * 1000);
    if (потеря !== null) сказано.push(Math.round(потеря));
  }
  return { gap, сказано };
}

describe('потеря звука между микрофоном и записью', () => {
  it('целая пара — ни слова, даже если часы звуковой карты чуть отстают', () => {
    const { gap, сказано } = лекция(5400, 0.9995);
    expect(сказано).toEqual([]);
    expect(gap.missing(5_400_000)).toBe(0);
  });

  it('после 30-й секунды доходит 40% — сказано сразу, потом по мере роста потери', () => {
    const { gap, сказано } = лекция(300, 0.4, 30);
    expect(сказано[0]).toBe(5);
    expect(сказано.slice(1, 3)).toEqual([16, 26]);
    expect(сказано.length).toBeLessThan(20);
    expect(Math.round(gap.missing(300_000))).toBe(162);
  });

  it('микрофон замолчал совсем — потеря видна и без новых кусков', () => {
    const { gap } = лекция(60, 1);
    expect(gap.missing(60_000)).toBe(0);
    expect(gap.missing(360_000)).toBe(300);
    expect(gap.news(66_000)).toBe(6);
  });

  it('первого звука нет: сначала ждём, потом это потеря, и пришедший звук её не отменяет', () => {
    const gap = new AudioGap(0);
    expect(gap.news(10_000)).toBeNull();
    expect(gap.news(20_000)).toBe(20);
    gap.take(1, 40_000);
    expect(gap.missing(40_000)).toBe(39);
  });

  it('микрофон поднимался пять секунд — это не потеря', () => {
    const gap = new AudioGap(0);
    gap.take(1, 6_000);
    expect(gap.missing(6_000)).toBe(0);
  });
});
