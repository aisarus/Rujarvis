/**
 * Числа проверяет программа, а не модель.
 *
 * Модель складно объясняет и уверенно ошибается в счёте, а ученик такую
 * ошибку запомнит как правило. Поэтому каждое числовое равенство на доске
 * пересчитывается до показа, эталон задачи считается по её же формуле, и
 * ответ ученика сверяется с эталоном здесь.
 *
 * Чего не умеем посчитать наверняка — то не проверено (`null`), а не верно:
 * ложная тревога сбила бы урок не хуже ошибки.
 */

import { all, create, type MathJsInstance } from 'mathjs';

type Compute = (expression: string, scope: Record<string, number>) => unknown;
let счёт: Compute | null = null;

/** Библиотека собирается при первом счёте, а не при запуске приложения. */
function calculator(): Compute {
  if (счёт) return счёт;
  const math = create(all ?? {}, {}) as MathJsInstance;
  счёт = math.evaluate.bind(math) as Compute;
  // Выражение пишет модель: менять саму библиотеку и плодить функции ему незачем.
  const запрещено = (): never => {
    throw new Error('недоступно');
  };
  math.import(
    { import: запрещено, createUnit: запрещено, evaluate: запрещено, parse: запрещено, simplify: запрещено, derivative: запрещено, compile: запрещено },
    { override: true },
  );
  return счёт;
}

/** Посчитать запись mathjs; не число — `null`. */
export function evaluate(expression: string, scope: Record<string, number> = {}): number | null {
  if (expression.length > 400) return null;
  try {
    const value: unknown = calculator()(expression, { ...scope });
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'bigint') return Number(value);
    if (value && typeof value === 'object' && 'toNumber' in value) {
      const n = (value as { toNumber(): number }).toNumber();
      return Number.isFinite(n) ? n : null;
    }
    return null;
  } catch {
    return null;
  }
}

/** Содержимое скобок, открытых на `at`; `null` — не закрыты. */
function group(tex: string, at: number): { body: string; end: number } | null {
  if (tex[at] !== '{') {
    const one = tex[at];
    return one === undefined ? null : { body: one, end: at + 1 };
  }
  let depth = 0;
  for (let i = at; i < tex.length; i += 1) {
    if (tex[i] === '{') depth += 1;
    else if (tex[i] === '}') {
      depth -= 1;
      if (depth === 0) return { body: tex.slice(at + 1, i), end: i + 1 };
    }
  }
  return null;
}

const FUNCTIONS: Record<string, string> = { sin: 'sin', cos: 'cos', tan: 'tan', tg: 'tan', ln: 'log', exp: 'exp' };

/**
 * Числовая запись LaTeX → запись mathjs. Есть буквы, суммы со знаком Σ или
 * что-то незнакомое — `null`.
 */
export function texToExpression(source: string): string | null {
  let tex = source
    .replace(/\\(?:left|right|displaystyle|textstyle|bigl?|bigr?|Bigl?|Bigr?)(?![a-zA-Z])/gu, '')
    .replace(/\\[dt]frac/gu, '\\frac')
    .replace(/\{,\}/gu, '.')
    .replace(/(\d)(?:\\[,;:! ]|~|\s)(?=\d{3}(?!\d))/gu, '$1')
    .replace(/\\(?:quad|qquad|[,;:! ])/gu, ' ')
    .replace(/(\d),(?=\d)/gu, '$1.')
    .trim();
  // Единицы в конце («5\text{ кг}») счёту не мешают; слова посреди числа — уже не счёт.
  tex = tex.replace(/(?:\\(?:text|mathrm|textbf)\s*\{[^{}]*\}\s*)+$/u, '').trim();
  if (!tex || /\\(?:text|mathrm)/u.test(tex)) return null;

  let out = '';
  let i = 0;
  while (i < tex.length) {
    const c = tex[i] as string;
    if (c === '\\') {
      const name = /^\\([a-zA-Z]+|.)/u.exec(tex.slice(i))?.[1] ?? '';
      i += name.length + 1;
      if (name === 'frac' || name === 'binom') {
        while (tex[i] === ' ') i += 1;
        const a = group(tex, i);
        if (!a) return null;
        let next = a.end;
        while (tex[next] === ' ') next += 1;
        const b = group(tex, next);
        if (!b) return null;
        const top = texToExpression(a.body);
        const bottom = texToExpression(b.body);
        if (!top || !bottom) return null;
        // Смешанное число: «3\frac{1}{2}» — это три с половиной, а не три умножить.
        const mixed = name === 'frac' && /\d\s*$/u.test(out) && !/[)]\s*$/u.test(out);
        out += name === 'binom' ? `combinations(${top},${bottom})` : `${mixed ? '+' : ''}((${top})/(${bottom}))`;
        i = b.end;
      } else if (name === 'sqrt') {
        const degree = /^\s*\[(\d+)\]/u.exec(tex.slice(i));
        if (degree) i += degree[0].length;
        while (tex[i] === ' ') i += 1;
        const a = group(tex, i);
        const body = a && texToExpression(a.body);
        if (!a || !body) return null;
        out += degree ? `nthRoot(${body},${degree[1]})` : `sqrt(${body})`;
        i = a.end;
      } else if (name === 'cdot' || name === 'times' || name === 'ast') out += '*';
      else if (name === 'div') out += '/';
      else if (name === 'pi') out += 'pi';
      else if (name === '%') out += '/100';
      else if (name === '{') out += '(';
      else if (name === '}') out += ')';
      else if (FUNCTIONS[name]) {
        const arg = /^\s*(\([^()]*\)|\{[^{}]*\}|\d+(?:\.\d+)?)/u.exec(tex.slice(i));
        const inner = arg && texToExpression((arg[1] ?? '').replace(/^[({]|[)}]$/gu, ''));
        if (!arg || !inner) return null;
        out += `${FUNCTIONS[name]}(${inner})`;
        i += arg[0].length;
      } else return null;
      continue;
    }
    if (c === '^') {
      const a = group(tex, i + 1);
      const body = a && texToExpression(a.body);
      if (!a || !body) return null;
      out += `^(${body})`;
      i = a.end;
      continue;
    }
    if (c === '{') out += '(';
    else if (c === '}') out += ')';
    else if (c === '[') out += '(';
    else if (c === ']') out += ')';
    else if (c === '%') out += '/100';
    else if (c === '−' || c === '–') out += '-';
    else if (c === '·' || c === '×') out += '*';
    else if (c === '÷' || c === ':') out += '/';
    else if (/[\d.+\-*/()! ]/u.test(c)) out += c;
    else return null;
    i += 1;
  }
  // Два числа через пробел — перечисление, а не произведение.
  if (/\d\s+\d/u.test(out)) return null;
  return /\d|pi/u.test(out) ? out.trim() : null;
}

/** Сколько знаков после запятой показано в записи числа. */
function shownDecimals(tex: string): number | null {
  const plain = tex.replace(/\{,\}/gu, '.').replace(/(\d),(\d)/gu, '$1.$2').replace(/\\[,;:! ]|\s|\\?%|\\text\{[^{}]*\}/gu, '');
  const m = /^[-−+]?\d+(?:\.(\d+))?$/u.exec(plain);
  return m ? (m[1]?.length ?? 0) : null;
}

const close = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

export interface ChainError {
  left: string;
  leftValue: number;
  right: string;
  rightValue: number;
}

/**
 * Числовые равенства в строке формулы. `null` — проверять нечего; `ok` — всё
 * сошлось; иначе — где разошлось. Записанное округлённо («100/3 = 33,3»)
 * сходится: в учебных выкладках так пишут всегда.
 */
export function checkChain(tex: string): { ok: true } | { ok: false; error: ChainError } | null {
  let checked = false;
  // Каждая строка и каждое следствие — своя цепочка.
  for (const line of tex.split(/\\\\|\\(?:Rightarrow|implies|iff|Leftrightarrow|to|quad|qquad)(?![a-zA-Z])|⇒|;|,\s/u)) {
    const clean = line.replace(/\\(?:begin|end)\{[^}]*\}|&/gu, ' ');
    // «≤», «>» и «±» рвут цепочку: через них равенство не тянется.
    for (const chain of clean.split(/\\(?:leq?|geq?|neq?|pm|mp|sim|propto|in)(?![a-zA-Z])|[<>≤≥≠±∈]/u)) {
      const sides = chain.split(/=|\\approx(?![a-zA-Z])|\\simeq(?![a-zA-Z])|≈/u);
      if (sides.length < 2) continue;
      let previous: { tex: string; value: number } | null = null;
      for (const side of sides) {
        const expression = texToExpression(side);
        const value = expression === null ? null : evaluate(expression);
        if (value === null) continue;
        if (previous) {
          checked = true;
          const digits = [shownDecimals(side), shownDecimals(previous.tex)].filter((d): d is number => d !== null);
          const percent = /%/u.test(side + previous.tex) ? 0.01 : 1;
          const slack = digits.length > 0 ? Math.max(...digits.map((d) => (d === 0 ? 0 : 0.51 * 10 ** -d * percent))) : 0;
          const approx = /\\approx|\\simeq|≈/u.test(chain);
          const loose = approx ? Math.max(slack, 0.51 * 10 ** -Math.min(...(digits.length ? digits : [2])) * percent) : slack;
          if (!close(previous.value, value) && Math.abs(previous.value - value) > loose) {
            return { ok: false, error: { left: previous.tex.trim(), leftValue: previous.value, right: side.trim(), rightValue: value } };
          }
        }
        previous = { tex: side, value };
      }
    }
  }
  return checked ? { ok: true } : null;
}

const RU_UNITS: Record<string, number> = {
  ноль: 0, нуль: 0, один: 1, одна: 1, одно: 1, одной: 1, два: 2, две: 2, двух: 2, три: 3, трех: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9,
  десять: 10, одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14, пятнадцать: 15, шестнадцать: 16, семнадцать: 17, восемнадцать: 18, девятнадцать: 19,
  двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, шестьдесят: 60, семьдесят: 70, восемьдесят: 80, девяносто: 90,
  сто: 100, двести: 200, триста: 300, четыреста: 400, пятьсот: 500, шестьсот: 600, семьсот: 700, восемьсот: 800, девятьсот: 900,
};
const EN_UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const DENOMINATORS: Array<[RegExp, number]> = [
  [/^(половин[аыу]|втор(ая|ых|ые|ой)|half|halves)$/u, 2], [/^(треть|трети|третьих|thirds?)$/u, 3], [/^(четверть|четверти|четвертых|quarters?)$/u, 4], [/^(пятая|пятых|пятые|fifths?)$/u, 5],
  [/^(шестая|шестых|sixths?)$/u, 6], [/^(седьмая|седьмых|sevenths?)$/u, 7], [/^(восьмая|восьмых|eighths?)$/u, 8], [/^(девятая|девятых|ninths?)$/u, 9],
  [/^(десятая|десятых|tenths?)$/u, 10], [/^(сотая|сотых|hundredths?)$/u, 100], [/^(тысячная|тысячных|thousandths?)$/u, 1000],
];

/** Числа словами: «двадцать два и восемьдесят шесть сотых», «минус три», «три четверти». */
function wordNumbers(text: string): number[] {
  const words = text.toLowerCase().replace(/ё/gu, 'е').split(/[^\p{L}]+/u).filter(Boolean);
  const out: number[] = [];
  let i = 0;
  const integer = (): number | null => {
    let total = 0;
    let current = 0;
    let seen = false;
    let last = Infinity;
    for (; i < words.length; i += 1) {
      const w = words[i] as string;
      const value = RU_UNITS[w] ?? EN_UNITS[w];
      if (value !== undefined) {
        // «пять семь» — два числа подряд, а не двенадцать.
        if (seen && last !== Infinity && !(last >= 100 && value < 100) && !(last >= 20 && last < 100 && value < 10 && value > 0)) break;
        current += value;
        last = value;
        seen = true;
      } else if (/^тысяч[аиу]?$|^thousand$/u.test(w)) {
        total += (current || 1) * 1000;
        current = 0;
        last = Infinity;
        seen = true;
      } else if (/^hundred$/u.test(w) && seen) {
        current *= 100;
        last = 100;
      } else break;
    }
    return seen ? total + current : null;
  };
  while (i < words.length) {
    const minus = words[i] === 'минус' || words[i] === 'minus';
    const start = i;
    if (minus) i += 1;
    if (/^половин[аыу]$|^half$/u.test(words[i] ?? '')) {
      out.push(minus ? -0.5 : 0.5);
      i += 1;
      continue;
    }
    const whole = integer();
    if (whole === null) {
      i = start + 1;
      continue;
    }
    let value = whole;
    const fraction = DENOMINATORS.find(([re]) => re.test(words[i] ?? ''));
    if (fraction) {
      value = whole / fraction[1];
      i += 1;
    } else {
      const mark = i;
      while (/^(цел(ая|ых|ые)|и|and|point|запятая|точка)$/u.test(words[i] ?? '')) i += 1;
      if (i > mark) {
        const joint = words.slice(mark, i).join(' ');
        if (/^половин/u.test(words[i] ?? '') || (words[i] === 'с' && /^половин/u.test(words[i + 1] ?? ''))) {
          value += 0.5;
          i += words[i] === 'с' ? 2 : 1;
        } else {
          const before = i;
          const part = integer();
          const den = part === null ? undefined : DENOMINATORS.find(([re]) => re.test(words[i] ?? ''));
          if (part !== null && den) {
            value += part / den[1];
            i += 1;
          } else if (part !== null && /запятая|точка|point/u.test(joint)) value += part / 10 ** String(part).length;
          else i = joint === '' ? mark : before;
        }
      } else if (words[i] === 'с' && /^половин/u.test(words[i + 1] ?? '')) {
        value += 0.5;
        i += 2;
      }
    }
    if (minus) value = -value;
    out.push(value);
    if (/^(?:процент\p{L}*|percent)$/u.test(words[i] ?? '')) out.push(value / 100);
  }
  return out;
}

/** Все числа, которые прозвучали или написаны: цифрами, дробью, процентами, словами. */
export function numbersIn(text: string): number[] {
  const out: number[] = [];
  const digits = text.replace(/(\d)[\s ](?=\d{3}(?!\d))/gu, '$1');
  const rest = digits.replace(/([-−–]\s?|минус\s+|minus\s+)?(\d+(?:[.,]\d+)?)(?:\s*\/\s*(\d+(?:[.,]\d+)?))?\s*(%|процент\p{L}*|percent)?/giu, (_whole, sign: string | undefined, a: string, b: string | undefined, percent: string | undefined, at: number) => {
    let value = Number(a.replace(',', '.'));
    if (b) value /= Number(b.replace(',', '.')) || 1;
    // Дефис между числами («10-20») — отрезок, а не минус.
    const range = sign !== undefined && /[-−–]/u.test(sign) && /\d\s*$/u.test(digits.slice(0, at));
    if (sign && !range) value = -value;
    out.push(value);
    if (percent) out.push(value / 100);
    return ' ';
  });
  return [...out, ...wordNumbers(rest)];
}

const FILLER = /^(?:ну|вот|так|это|тогда|значит|наверное|наверно|думаю|я|мне|кажется|по|моему|где|то|примерно|около|может|быть|да|нет|и|с|всего|у|меня|а|целых|целая|well|so|it|its|is|i|think|maybe|about|then|the|a|and|s)$/u;
const LEAD = /^(?:ответ\p{L}*|получ(?:ил|ает|ит)\p{L}*|равн\p{L}*|итог\p{L}*|выход(?:ит|ят)|вышл[оаи]|будет|answer|equals?|get|got|gives|תשובה|יוצא)$/u;
const ASKS = /^(?:а\s+)?(?:что|как|какой|какая|какие|почему|зачем|сколько|где|когда|откуда|если|what|how|why|where|when|if)(?!\p{L})/iu;
const LONELY = /^(?:один|одна|одно|одной|one)$/u;

function isNumberWord(word: string): boolean {
  return /^\d/u.test(word) || word in RU_UNITS || word in EN_UNITS || /^(?:минус|minus|процент\p{L}*|percent|тысяч[аиу]?|thousand|hundred|запятая|точка|point|half|половин[аыу]\p{L}*)$/u.test(word) || DENOMINATORS.some(([re]) => re.test(word));
}

/**
 * Числа, названные как ответ, а не по ходу речи: почти без других слов или
 * сразу после «получилось». «Приведи ещё один пример» — не ответ «1».
 */
export function answerSaid(text: string): number[] {
  const clean = text.trim();
  if (/[?？]\s*$/u.test(clean) || ASKS.test(clean)) return [];
  const words = clean.toLowerCase().replace(/ё/gu, 'е').match(/\d+(?:[.,/]\d+)*|\p{L}+/gu) ?? [];
  const firstNumber = (from: string): number[] => {
    const [first, ...rest] = numbersIn(from);
    return first === undefined ? [] : [first, ...rest.filter((n) => n === first / 100)];
  };
  const lead = words.findLastIndex((w) => LEAD.test(w));
  if (lead >= 0 && !(words[lead - 1] === 'не') && words.length <= 25) {
    const after = words.slice(lead + 1);
    const at = after.findIndex(isNumberWord);
    const lonely = LONELY.test(after[at] ?? '') && after[at + 1] !== undefined;
    if (at >= 0 && after.slice(0, at).filter((w) => !FILLER.test(w)).length <= 1 && !lonely) return firstNumber(clean.slice(clean.toLowerCase().replace(/ё/gu, 'е').lastIndexOf(words[lead] as string)));
  }
  const numbers = words.filter(isNumberWord);
  const others = words.filter((w) => !isNumberWord(w) && !FILLER.test(w)).length;
  if (numbers.length === 0 || others > (numbers.every((w) => LONELY.test(w)) ? 0 : 1)) return [];
  const found = numbersIn(clean);
  const distinct = new Set(found.map((n) => (n < 1 && found.includes(n * 100) ? n * 100 : n)));
  return distinct.size === 1 ? found : [];
}

/** Один ответ → число: «22,86», «160/7», «3/4», «25%», «\frac{3}{4}». */
export function answerNumber(value: string): number | null {
  const plain = value.trim().replace(/^[a-zA-Zа-яёА-ЯЁ_\s]{0,12}[=≈]\s*/u, '');
  const expression = texToExpression(plain.replace(/(\d)\s*(?:процент\p{L}*|percent)/giu, '$1%'));
  const computed = expression === null ? null : evaluate(expression);
  if (computed !== null) return computed;
  const found = numbersIn(plain);
  return found.length >= 1 ? (found[0] ?? null) : null;
}

/**
 * Ответ сошёлся с эталоном: точно, округлённо (до знаков, которые сказаны, —
 * но не до целых, если эталон не целый) или в процентах вместо доли.
 */
export function sameAnswer(given: number, reference: number, shown?: string): boolean {
  if (close(given, reference)) return true;
  const decimals = shown ? (/[.,](\d+)/u.exec(shown)?.[1]?.length ?? 0) : (String(given).split('.')[1]?.length ?? 0);
  if (decimals >= 1 && Math.abs(given - reference) <= 0.51 * 10 ** -decimals + 1e-12) return true;
  if (reference !== 0 && Math.abs(given - reference) / Math.abs(reference) <= 0.001) return true;
  return false;
}

/** Эталон задачи: считается по формуле. Модель назвала другое число — задача не годится. */
export function taskReference(answer: string, formula: string | undefined): { value: number } | { error: string } | null {
  const declared = answer ? answerNumber(answer) : null;
  const numeric = /\d/u.test(answer) && answer.replace(/[\d\s.,/%+\-−=≈()\\{}a-zA-Zа-яёА-ЯЁ₪$€²³]/gu, '') === '' && answer.length <= 24;
  if (!formula) {
    if (!numeric || declared === null) return null;
    return { error: 'числовой ответ без формулы: добавь compute, чтобы программа его посчитала' };
  }
  const value = evaluate(formula) ?? answerNumber(formula);
  if (value === null) return { error: `формула «${formula}» не считается` };
  if (declared !== null && !sameAnswer(declared, value, answer) && !sameAnswer(declared / 100, value) && !sameAnswer(declared, value / 100)) {
    return { error: `в эталоне ${answer}, а по формуле ${formula} выходит ${rounded(value)}` };
  }
  return { value };
}

/** Число для показа и для модели: до четырёх знаков, без хвоста нулей. */
export function rounded(value: number): string {
  return String(Number(value.toFixed(4)));
}
