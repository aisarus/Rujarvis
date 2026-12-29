import { describe, expect, it } from 'vitest';

import { mathParts } from './mathText';

const tex = (text: string): string[] => mathParts(text).filter((p) => p.math).map((p) => p.text);

describe('формулы в тексте', () => {
  it('находятся в долларах, скобках и без всего', () => {
    expect(tex('$\\dbinom{n+k-1}{k}$')).toEqual(['\\dbinom{n+k-1}{k}']);
    expect(tex('$$n!$$')).toEqual(['n!']);
    expect(tex('בחירת \\(k\\) מתוך \\[n\\]')).toEqual(['k', 'n']);
    expect(tex('\\dfrac{n!}{(n-k)!}')).toEqual(['\\dfrac{n!}{(n-k)!}']);
  });

  it('обычный текст остаётся текстом', () => {
    expect(tex('C(5, 2) = 10')).toEqual([]);
    expect(tex('стоит 5$ и точка')).toEqual([]);
    expect(mathParts('порядок $n^k$ важен').map((p) => p.text)).toEqual(['порядок ', 'n^k', ' важен']);
  });
});
