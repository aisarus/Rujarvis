import { describe, expect, it } from 'vitest';

import { AudioGap } from './audioGap';

/** Лекция по секунде: `доля` — какая часть звука доходит после `отКакой`. */
function лекция(секунд: number, доля: number, отКакой = 0): { gap: AudioGap; сказано: number[] } {
  const gap = new AudioGap();
  const сказано: number[] = [];
  for (let i = 1; i <= секунд; i += 1) {
    const потеря = gap.take(i > отКакой ? доля : 1, i * 1000);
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

  it('после 30-й секунды доходит 40% — сказано сразу, потом раз в минуту потери', () => {
    const { gap, сказано } = лекция(300, 0.4, 30);
    expect(сказано[0]).toBe(5);
    expect(сказано).toHaveLength(3);
    expect(Math.round(gap.missing(300_000))).toBe(162);
  });

  it('микрофон замолчал совсем — потеря видна и без новых кусков', () => {
    const { gap } = лекция(60, 1);
    expect(gap.missing(60_000)).toBe(0);
    expect(gap.missing(360_000)).toBe(300);
  });

  it('звука не было вовсе — сверять не с чем', () => {
    expect(new AudioGap().missing(10_000)).toBe(0);
  });
});
