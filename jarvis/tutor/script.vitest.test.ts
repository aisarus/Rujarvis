import { describe, expect, it } from 'vitest';

import { readScript, ScriptReader, type Segment } from './script';

const REPLY = `Смотри, у нас пять чисел.
@write Ряд: 2, 4, 4, 5, 10
Сложим их и поделим на пять.
@math \\bar{x} = \\frac{25}{5} = 5
Получилось пять. А что будет, если десятку заменить на сто?
@turn посчитай новое среднее`;

function streamed(reply: string, size: number): Segment[] {
  const out: Segment[] = [];
  const reader = new ScriptReader((s) => out.push(s));
  for (let i = 0; i < reply.length; i += size) reader.push(reply.slice(i, i + size));
  reader.finish();
  return out;
}

describe('ответ репетитора', () => {
  it('речь и доска — в том же порядке', () => {
    expect(readScript(REPLY)).toEqual([
      { kind: 'say', text: 'Смотри, у нас пять чисел.' },
      { kind: 'op', op: { op: 'write', text: 'Ряд: 2, 4, 4, 5, 10' } },
      { kind: 'say', text: 'Сложим их и поделим на пять.' },
      { kind: 'op', op: { op: 'math', tex: '\\bar{x} = \\frac{25}{5} = 5' } },
      { kind: 'say', text: 'Получилось пять.' },
      { kind: 'say', text: 'А что будет, если десятку заменить на сто?' },
      { kind: 'op', op: { op: 'turn', text: 'посчитай новое среднее' } },
    ]);
  });

  it.each([1, 3, 7, 50])('поток кусками по %i даёт то же самое', (size) => {
    expect(streamed(REPLY, size)).toEqual(readScript(REPLY));
  });

  it('первая фраза отдаётся, не дожидаясь конца строки', () => {
    const out: Segment[] = [];
    const reader = new ScriptReader((s) => out.push(s));
    reader.push('Держи. Найди медиану');
    expect(out).toEqual([{ kind: 'say', text: 'Держи.' }]);
  });

  it('точка внутри числа и сокращения фразу не рвёт', () => {
    expect(readScript('Среднее 3.14 и т. д. Дальше сам.').map((s) => (s.kind === 'say' ? s.text : s.kind))).toEqual(['Среднее 3.14 и т. д. Дальше сам.']);
    expect(readScript('Берём число 3.5 отсюда. Теперь делим.')).toHaveLength(2);
  });

  it('фразы на иврите тоже режутся', () => {
    expect(readScript('שלום. מה שלומך?')).toHaveLength(2);
  });

  it('JSON в несколько строк собирается', () => {
    const [seg] = readScript('@chart {"type":"hist",\n "labels":["0–10","10–20"],\n "values":[6,10]}');
    expect(seg).toMatchObject({ kind: 'op', op: { op: 'chart', spec: { type: 'hist', values: [6, 10] } } });
  });

  it('график принимает и короткую запись', () => {
    const [seg] = readScript('@plot {"fn":"x^2","x":[-3,3],"points":[[1,1,"A"]]}');
    expect(seg).toMatchObject({ kind: 'op', op: { op: 'plot', spec: { fn: [{ f: 'x^2' }], x: [-3, 3], points: [{ x: 1, y: 1, label: 'A' }] } } });
  });

  it('код — со строками и отступами', () => {
    const [seg, after] = readScript('@code python\nfor i in range(3):\n    print(i)\n@end\nЧто напечатает?');
    expect(seg).toEqual({ kind: 'op', op: { op: 'code', lang: 'python', code: 'for i in range(3):\n    print(i)' } });
    expect(after).toEqual({ kind: 'say', text: 'Что напечатает?' });
  });

  it('сломанное действие не звучит и не рисуется, а возвращается замечанием', () => {
    expect(readScript('@chart {"type":"bar"}\n@танец раз\n@grade отлично | да\n@plot {кривой}')).toEqual([
      { kind: 'bad', line: '@chart {"type":"bar"}', why: 'у диаграммы нет чисел' },
      { kind: 'say', text: '@танец раз' },
      { kind: 'bad', line: '@grade отлично | да', why: 'непонятный вердикт «отлично»' },
      expect.objectContaining({ kind: 'bad' }),
    ]);
  });

  it('оборванный посреди действия ответ не теряет речь', () => {
    const out = readScript('Рисую график.\n@plot {"fn":["x');
    expect(out[0]).toEqual({ kind: 'say', text: 'Рисую график.' });
    expect(out[1]).toMatchObject({ kind: 'bad' });
  });

  it('разметка вслух не читается', () => {
    expect(readScript('**Важно:** берём `n/2`.')).toEqual([{ kind: 'say', text: 'Важно: берём n/2.' }]);
    expect(readScript('---')).toEqual([]);
  });
});
