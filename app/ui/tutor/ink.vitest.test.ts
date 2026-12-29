import { describe, expect, it } from 'vitest';

import { segmentGap, strokeTouched } from './ink';

describe('ластик', () => {
  const stroke = (...points: Array<[number, number]>) => ({ color: '#000', size: 5, points: points.flatMap(([x, y]) => [x / 1000, y / 1000, 0.5]) });

  it('отрезки: пересеклись, рядом, далеко', () => {
    expect(segmentGap([0, 0], [10, 10], [0, 10], [10, 0])).toBe(0);
    expect(segmentGap([0, 0], [10, 0], [0, 4], [10, 4])).toBe(4);
    expect(segmentGap([0, 0], [10, 0], [13, 4], [20, 4])).toBe(5);
  });

  it('стирает штрих, у которого точки далеко друг от друга и от руки', () => {
    const line = stroke([100, 100], [500, 100]);
    expect(strokeTouched(line, [300, 40], [300, 160])).toBe(true);
    expect(strokeTouched(line, [300, 130], [600, 130])).toBe(false);
  });

  it('точка тоже стирается', () => expect(strokeTouched(stroke([50, 50]), [50, 60], [50, 60])).toBe(true));
});
