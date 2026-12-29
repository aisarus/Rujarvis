import { describe, expect, it } from 'vitest';

import { answerNumber, answerSaid, checkChain, evaluate, numbersIn, sameAnswer, taskReference, texToExpression } from './mathCheck';

describe('запись LaTeX → счёт', () => {
  it.each([
    ['\\frac{2+4+4+5+10}{5}', 5],
    ['\\dfrac{3+5}{2}', 4],
    ['3\\frac{1}{2}', 3.5],
    ['\\sqrt{16} + 2^{3}', 12],
    ['20 + \\frac{25-16}{14}\\cdot 10', 26.4285714],
    ['1\\,250 + 750', 2000],
    ['4{,}6 \\times 2', 9.2],
    ['4,6 \\cdot 2', 9.2],
    ['25\\% \\cdot 40', 10],
    ['5\\text{ кг}', 5],
    ['\\binom{5}{2}', 10],
    ['\\left(2+3\\right)^2', 25],
    ['5!', 120],
  ])('%s', (tex, value) => {
    expect(evaluate(texToExpression(tex) ?? '')).toBeCloseTo(value as number, 5);
  });

  it.each(['x^2+1', '\\bar{x}', '2, 4, 4, 5', '5 \\text{ из } 10', '\\sum_{i=1}^{n} x_i', '2 4 4 5', ''])('не счёт: %s', (tex) => {
    expect(texToExpression(tex)).toBeNull();
  });
});

describe('равенства на доске', () => {
  it.each([
    '\\bar{x} = \\frac{2+4+4+5+10}{5} = 5',
    '\\frac{100}{3} = 33.3',
    '\\frac{100}{3} \\approx 33',
    '\\text{Медиана} = \\frac{3+5}{2} = 4',
    '0.25 = 25\\%',
    's^2 = \\frac{36}{5} = 7{,}2 \\Rightarrow s = \\sqrt{7{,}2} \\approx 2{,}68',
    '20 + \\frac{25-16}{14}\\cdot 10 \\approx 26{,}43',
  ])('верное проходит: %s', (tex) => {
    expect(checkChain(tex)).toEqual({ ok: true });
  });

  it.each([
    ['\\frac{2+4+4+5+10}{5} = 6', 5, 6],
    ['2 + 2 = 5', 4, 5],
    ['\\bar{x} = \\frac{100}{3} = 34{,}3', 33.333, 34.3],
    ['7 \\cdot 8 = 54', 56, 54],
    ['\\sqrt{7{,}2} \\approx 2{,}86', 2.683, 2.86],
  ])('неверное поймано: %s', (tex, left, right) => {
    const found = checkChain(tex as string);
    expect(found).toMatchObject({ ok: false });
    if (found && !found.ok) {
      expect(found.error.leftValue).toBeCloseTo(left as number, 2);
      expect(found.error.rightValue).toBeCloseTo(right as number, 2);
    }
  });

  it.each(['2, 4, 4, 5, 10', 'y = 3x + 2', 'n = 40', 'x > 5 = y', '\\sigma = \\sqrt{\\frac{\\sum (x-\\mu)^2}{N}}', 'x_1 = 2,\\ x_2 = 3'])('проверять нечего: %s', (tex) => {
    expect(checkChain(tex)).toBeNull();
  });
});

describe('ответ ученика', () => {
  it.each([
    ['двадцать два и восемьдесят шесть сотых', [22.86]],
    ['Ответ 22,86', [22.86]],
    ['ну, получается минус три', [-3]],
    ['три четверти', [0.75]],
    ['две целых пять десятых', [2.5]],
    ['пять с половиной', [5.5]],
    ['классы 10-20 и 20-30', [10, 20, 20, 30]],
    ['сто двадцать пять', [125]],
    ['тысяча двести', [1200]],
    ['25 процентов', [25, 0.25]],
    ['twenty three', [23]],
    ['пять семь', [5, 7]],
    ['не знаю', []],
  ])('%s', (said, numbers) => {
    expect(numbersIn(said)).toEqual(numbers);
  });

  it.each<[string, number[]]>([
    ['шесть', [6]],
    ['Тогда пять', [5]],
    ['Ну, я думаю, сто двадцать.', [120]],
    ['Двести пятьдесят шесть способов.', [256]],
    ['Получилось у меня сто двадцать, потому что пять на двадцать четыре.', [120]],
    ['Двенадцать умножить на десять, получилось сто пятнадцать.', [115]],
    ['Ответ 22,86.', [22.86]],
    ['Двадцать пять процентов', [25, 0.25]], ['25%', [25, 0.25]],
    ['Один.', [1]],
    ['Приведи ещё один пример с числами.', []],
    ['Объясни ещё раз на одном примере', []],
    ['Не получается, дай ещё один пример.', []],
    ['А что будет, если взять два шара', []],
    ['Подожди две минуты', []],
    ['Пять или шесть', []],
    ['Сто двадцать?', []],
    ['Give me one more example.', []],
    ['I get twelve', [12]],
  ])('назвал ответом: %s', (said, answer) => {
    const found = answerSaid(said);
    expect(found).toHaveLength(answer.length);
    answer.forEach((n, i) => expect(found[i]).toBeCloseTo(n, 6));
  });

  it('запись ответа', () => {
    expect(answerNumber('160/7')).toBeCloseTo(22.857, 3);
    expect(answerNumber('M = 22,86')).toBe(22.86);
    expect(answerNumber('\\frac{3}{4}')).toBe(0.75);
    expect(answerNumber('25%')).toBe(0.25);
    expect(answerNumber('медиана')).toBeNull();
  });

  it('верный проходит и округлённым, неверный — нет', () => {
    expect(sameAnswer(22.86, 160 / 7, '22,86')).toBe(true);
    expect(sameAnswer(22.9, 160 / 7, '22,9')).toBe(true);
    expect(sameAnswer(23, 160 / 7, '23')).toBe(false);
    expect(sameAnswer(21.86, 160 / 7, '21,86')).toBe(false);
    expect(sameAnswer(4, 4)).toBe(true);
    expect(sameAnswer(5, 4)).toBe(false);
  });
});

describe('эталон задачи', () => {
  it('считается по формуле', () => {
    expect(taskReference('22.86', '20 + (20-16)/14*10')).toEqual({ value: expect.closeTo(22.857, 3) });
    expect(taskReference('', 'mean([2,4,4,5,10])')).toEqual({ value: 5 });
    expect(taskReference('25%', '10/40')).toEqual({ value: 0.25 });
  });
  it('модель ошиблась — задача не годится', () => {
    expect(taskReference('25', '20 + (20-16)/14*10')).toHaveProperty('error');
    expect(taskReference('5', undefined)).toHaveProperty('error');
    expect(taskReference('5', 'оно само')).toHaveProperty('error');
  });
  it('словесный эталон программа не судит', () => {
    expect(taskReference('Спрос падает, потому что цена выросла', undefined)).toBeNull();
  });
  it('выражение не добирается до самой библиотеки', () => {
    expect(evaluate('import({a:1})')).toBeNull();
    expect(evaluate('evaluate("1+1")')).toBeNull();
    expect(evaluate('createUnit("foo")')).toBeNull();
  });
});
