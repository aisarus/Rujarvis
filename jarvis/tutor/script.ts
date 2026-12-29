/**
 * Ответ репетитора: речь и доска одной лентой.
 *
 * Модель пишет построчно. Обычная строка звучит, строка с `@` в начале —
 * действие на доске; оно стоит прямо перед фразой, которая о нём говорит.
 * Порядок строк и есть расписание: комната проигрывает ленту по очереди, и
 * рисунок появляется под свои слова, а не до них и не после.
 *
 * Лента читается, пока ответ ещё пишется: первая фраза уходит в голос, как
 * только кончилась.
 */

export type MarkKind = 'circle' | 'underline' | 'highlight' | 'box' | 'cross';

export interface PlotSpec {
  title?: string;
  /** Формулы от x в записи mathjs: `x^2 - 3*x`. */
  fn?: Array<{ f: string; label?: string; dash?: boolean }>;
  x?: [number, number];
  y?: [number, number];
  xLabel?: string;
  yLabel?: string;
  points?: Array<{ x: number; y: number; label?: string }>;
  /** Закрашенная область под первой функцией. */
  area?: { from: number; to: number };
}

export interface ChartSpec {
  type: 'bar' | 'hist' | 'line' | 'pie' | 'dots';
  title?: string;
  labels?: string[];
  values: number[];
  xLabel?: string;
  yLabel?: string;
  /** Какие столбики выделить, с нуля. */
  accent?: number[];
}

export interface SchemeSpec {
  title?: string;
  nodes: Array<{ id: string; text: string; accent?: boolean }>;
  edges: Array<{ from: string; to: string; text?: string }>;
  dir?: 'LR' | 'TB';
}

export interface TaskSpec {
  text: string;
  /** Эталон: число — проверит программа, слова — сверит экзаменатор. */
  answer: string;
  /** Как получить число: запись mathjs. Без неё числовой эталон не принимается. */
  compute?: string;
  unit?: string;
  hint?: string;
}

export type BoardOp =
  | { op: 'page'; title: string }
  | { op: 'write'; text: string }
  | { op: 'math'; tex: string }
  | { op: 'mark'; kind: MarkKind; target: string }
  | { op: 'plot'; spec: PlotSpec }
  | { op: 'chart'; spec: ChartSpec }
  | { op: 'scheme'; spec: SchemeSpec }
  | { op: 'table'; head: string[]; rows: string[][] }
  | { op: 'term'; term: string; reading: string; meaning: string }
  | { op: 'code'; lang: string; code: string }
  | { op: 'fix'; wrong: string; right: string; why: string }
  | { op: 'turn'; text: string };

/** Отметить запись ученика: номера стоят на доске. */
export interface SpotOp {
  op: 'spot';
  line: number;
  mark: 'right' | 'wrong' | 'look';
}

/** Действия, которые видит программа, а не ученик. */
export type ControlOp =
  | { op: 'task'; spec: TaskSpec }
  | { op: 'quiz'; key: string }
  | { op: 'answer'; value: string }
  | { op: 'grade'; verdict: 'correct' | 'partial' | 'wrong'; why: string }
  | (Omit<SpotOp, 'mark'> & { mark?: SpotOp['mark'] })
  | { op: 'step'; id: string }
  | { op: 'card'; front: string; back: string }
  | { op: 'end'; summary: string };

export type ScriptOp = BoardOp | ControlOp;

export type Segment =
  | { kind: 'say'; text: string }
  | { kind: 'op'; op: ScriptOp }
  /** Строка с `@`, которую не удалось понять: на доску не идёт, модели — замечание. */
  | { kind: 'bad'; line: string; why: string };

const MARKS: readonly MarkKind[] = ['circle', 'underline', 'highlight', 'box', 'cross'];
/** Действия, у которых дальше JSON: он может прийти и в несколько строк. */
const JSON_OPS = new Set(['plot', 'chart', 'scheme', 'table', 'task']);
const MAX_JSON_LINES = 40;

function numbers(value: unknown): number[] {
  return Array.isArray(value) ? value.map(Number).filter((n) => Number.isFinite(n)) : [];
}

function pair(value: unknown): [number, number] | undefined {
  const [a, b] = numbers(value);
  return a !== undefined && b !== undefined && a < b ? [a, b] : undefined;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
}

function optional(value: unknown): string | undefined {
  return text(value) || undefined;
}

function plotSpec(raw: Record<string, unknown>): PlotSpec {
  const fn = (Array.isArray(raw.fn) ? raw.fn : raw.fn ? [raw.fn] : [])
    .map((f) => (typeof f === 'string' ? { f } : (f as { f?: unknown; label?: unknown; dash?: unknown })))
    .map((f) => ({ f: text(f.f), label: optional((f as { label?: unknown }).label), dash: (f as { dash?: unknown }).dash === true }))
    .filter((f) => f.f);
  const points = (Array.isArray(raw.points) ? raw.points : [])
    .map((p) => (Array.isArray(p) ? { x: Number(p[0]), y: Number(p[1]), label: optional(p[2]) } : { x: Number((p as { x?: unknown }).x), y: Number((p as { y?: unknown }).y), label: optional((p as { label?: unknown }).label) }))
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (fn.length === 0 && points.length === 0) throw new Error('у графика нет ни функции, ни точек');
  const area = raw.area as { from?: unknown; to?: unknown } | undefined;
  return {
    title: optional(raw.title),
    fn,
    points,
    x: pair(raw.x),
    y: pair(raw.y),
    xLabel: optional(raw.xLabel),
    yLabel: optional(raw.yLabel),
    ...(area && Number.isFinite(Number(area.from)) && Number.isFinite(Number(area.to)) ? { area: { from: Number(area.from), to: Number(area.to) } } : {}),
  };
}

function chartSpec(raw: Record<string, unknown>): ChartSpec {
  const values = numbers(raw.values);
  if (values.length === 0) throw new Error('у диаграммы нет чисел');
  const type = text(raw.type);
  return {
    type: type === 'hist' || type === 'line' || type === 'pie' || type === 'dots' ? type : 'bar',
    title: optional(raw.title),
    labels: Array.isArray(raw.labels) ? raw.labels.map(text) : undefined,
    values,
    xLabel: optional(raw.xLabel),
    yLabel: optional(raw.yLabel),
    accent: numbers(raw.accent),
  };
}

function schemeSpec(raw: Record<string, unknown>): SchemeSpec {
  const nodes = (Array.isArray(raw.nodes) ? raw.nodes : [])
    .map((n) =>
      Array.isArray(n)
        ? { id: text(n[0]), text: text(n[1]) || text(n[0]), accent: n[2] === true }
        : { id: text((n as { id?: unknown }).id), text: text((n as { text?: unknown }).text), accent: (n as { accent?: unknown }).accent === true },
    )
    .filter((n) => n.id && n.text);
  if (nodes.length < 2) throw new Error('в схеме меньше двух узлов');
  const ids = new Set(nodes.map((n) => n.id));
  const edges = (Array.isArray(raw.edges) ? raw.edges : [])
    .map((e) =>
      Array.isArray(e)
        ? { from: text(e[0]), to: text(e[1]), text: optional(e[2]) }
        : { from: text((e as { from?: unknown }).from), to: text((e as { to?: unknown }).to), text: optional((e as { text?: unknown }).text) },
    )
    .filter((e) => ids.has(e.from) && ids.has(e.to));
  return { title: optional(raw.title), nodes, edges, dir: raw.dir === 'TB' ? 'TB' : 'LR' };
}

function taskSpec(raw: Record<string, unknown>): TaskSpec {
  const spec: TaskSpec = {
    text: text(raw.text),
    answer: text(raw.answer),
    compute: optional(raw.compute),
    unit: optional(raw.unit),
    hint: optional(raw.hint),
  };
  if (!spec.text) throw new Error('у задачи нет условия');
  if (!spec.answer && !spec.compute) throw new Error('у задачи нет эталона');
  return spec;
}

/** Одна строка с `@` → действие. Непонятная — ошибка словами: их прочтёт модель. */
export function parseOp(name: string, rest: string): ScriptOp {
  const body = rest.trim();
  const parts = body.split('|').map((s) => s.trim());
  const need = (value: string | undefined, what: string): string => {
    if (!value) throw new Error(what);
    return value;
  };
  if (JSON_OPS.has(name)) {
    const raw = JSON.parse(body) as Record<string, unknown>;
    if (name === 'plot') return { op: 'plot', spec: plotSpec(raw) };
    if (name === 'chart') return { op: 'chart', spec: chartSpec(raw) };
    if (name === 'scheme') return { op: 'scheme', spec: schemeSpec(raw) };
    if (name === 'task') return { op: 'task', spec: taskSpec(raw) };
    const rows = (Array.isArray(raw.rows) ? raw.rows : []).filter(Array.isArray).map((r) => (r as unknown[]).map(text));
    if (rows.length === 0) throw new Error('в таблице нет строк');
    return { op: 'table', head: Array.isArray(raw.head) ? raw.head.map(text) : [], rows };
  }
  switch (name) {
    case 'page':
      return { op: 'page', title: body };
    case 'write':
      return { op: 'write', text: need(body, 'пустая запись') };
    case 'math':
      return { op: 'math', tex: need(body.replace(/^\$+|\$+$/gu, '').trim(), 'пустая формула') };
    case 'turn':
      return { op: 'turn', text: body };
    case 'term':
      return { op: 'term', term: need(parts[0], 'пустой термин'), reading: parts.length > 2 ? (parts[1] ?? '') : '', meaning: parts.slice(parts.length > 2 ? 2 : 1).join(' | ') };
    case 'fix':
      return { op: 'fix', wrong: need(parts[0], 'нечего исправлять'), right: need(parts[1], 'нет верного варианта'), why: parts[2] ?? '' };
    case 'quiz':
      return { op: 'quiz', key: need(body, 'нет ключа вопроса') };
    case 'answer':
      return { op: 'answer', value: need(body, 'пустой ответ') };
    case 'grade': {
      const verdict = parts[0];
      if (verdict !== 'correct' && verdict !== 'partial' && verdict !== 'wrong') throw new Error(`непонятный вердикт «${parts[0] ?? ''}»`);
      return { op: 'grade', verdict, why: parts.slice(1).join(' | ') };
    }
    case 'spot': {
      const line = Number.parseInt(body, 10);
      if (!(line >= 1)) throw new Error('нет номера строки ученика');
      const mark = /ошиб|невер|не так|wrong|error|mistake/iu.test(body) ? 'wrong' : /верн|правильн|right|correct/iu.test(body) ? 'right' : undefined;
      return { op: 'spot', line, ...(mark ? { mark } : {}) };
    }
    case 'step':
      return { op: 'step', id: need(body, 'нет имени шага') };
    case 'card':
      return { op: 'card', front: need(parts[0], 'пустая карточка'), back: need(parts[1], 'у карточки нет ответа') };
    case 'end':
      return { op: 'end', summary: body };
    default: {
      if ((MARKS as readonly string[]).includes(name)) return { op: 'mark', kind: name as MarkKind, target: body };
      throw new Error(`нет такого действия: @${name}`);
    }
  }
}

/** Разметка и формулы, которые модель всё-таки оставила в речи: вслух они бормочутся. */
export function speakable(line: string): string {
  return line
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/\$+([^$]*)\$+/gu, '$1')
    .replace(/[*_`#>]+/gu, '')
    .replace(/^\s*[-•]\s+/u, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Конец фразы, за которым уже что-то есть: точка внутри «3.14» и «т. е.» фразу не рвёт. */
const SENTENCE_END = /[.!?…]+["»”)]*(?=\s+["«“(]?[\p{Lu}\p{Lo}\d@—–-])/gu;

/** Разбить речь на фразы; хвост без конца возвращается отдельно. */
export function splitSentences(line: string): { done: string[]; rest: string } {
  const done: string[] = [];
  let from = 0;
  SENTENCE_END.lastIndex = 0;
  for (let m = SENTENCE_END.exec(line); m; m = SENTENCE_END.exec(line)) {
    const end = m.index + m[0].length;
    const sentence = line.slice(from, end).trim();
    if (/(^|\s)\p{L}\.$/u.test(sentence) || /\s(?:т|др|пр|см|рис|стр|руб|шек)\.$/iu.test(sentence)) continue;
    if (sentence) done.push(sentence);
    from = end;
  }
  return { done, rest: line.slice(from) };
}

export class ScriptReader {
  private line = '';
  /** Сколько речи из текущей строки уже отдано. */
  private said = 0;
  private json: { name: string; body: string; lines: number } | null = null;
  private code: { lang: string; lines: string[] } | null = null;

  constructor(private readonly emit: (segment: Segment) => void) {}

  push(chunk: string): void {
    this.line += chunk;
    for (let end = this.line.indexOf('\n'); end >= 0; end = this.line.indexOf('\n')) {
      const line = this.line.slice(0, end).replace(/\r$/u, '');
      this.line = this.line.slice(end + 1);
      this.take(line);
      this.said = 0;
    }
    // Незаконченная строка речи: законченные фразы уже можно говорить.
    if (this.json || this.code || /^\s*(@|```|$)/u.test(this.line)) return;
    const { done, rest } = splitSentences(this.line.slice(this.said));
    if (done.length === 0) return;
    for (const sentence of done) this.say(sentence);
    this.said = this.line.length - rest.length;
  }

  finish(): void {
    if (this.line) this.take(this.line);
    this.line = '';
    this.said = 0;
    if (this.code) this.closeCode();
    if (this.json) {
      this.emit({ kind: 'bad', line: `@${this.json.name}`, why: 'запись оборвалась' });
      this.json = null;
    }
  }

  private say(raw: string): void {
    const clean = speakable(raw);
    if (/[\p{L}\d]/u.test(clean)) this.emit({ kind: 'say', text: clean });
  }

  private closeCode(): void {
    const { lang, lines } = this.code ?? { lang: '', lines: [] };
    this.code = null;
    const code = lines.join('\n').replace(/\s+$/u, '');
    if (code.trim()) this.emit({ kind: 'op', op: { op: 'code', lang: lang || 'python', code } });
  }

  private op(name: string, body: string): void {
    try {
      this.emit({ kind: 'op', op: parseOp(name, body) });
    } catch (error) {
      this.emit({ kind: 'bad', line: `@${name} ${body}`.slice(0, 200), why: error instanceof Error ? error.message : String(error) });
    }
  }

  private take(line: string): void {
    if (this.code) {
      if (/^\s*(@end|```)\s*$/u.test(line)) this.closeCode();
      else this.code.lines.push(line);
      return;
    }
    if (this.json) {
      this.json.body += `\n${line}`;
      this.json.lines += 1;
      this.tryJson();
      return;
    }
    if (/^\s*```/u.test(line)) return;
    const found = /^\s*@([a-z_]+)\b[:]?\s*(.*)$/u.exec(line);
    if (!found) {
      const { done, rest } = splitSentences(line.slice(this.said));
      for (const sentence of done) this.say(sentence);
      this.say(rest);
      return;
    }
    const name = found[1] ?? '';
    const body = found[2] ?? '';
    if (name === 'code') {
      this.code = { lang: body.trim().toLowerCase(), lines: [] };
      return;
    }
    if (JSON_OPS.has(name)) {
      this.json = { name, body, lines: 1 };
      this.tryJson();
      return;
    }
    this.op(name, body);
  }

  /** JSON закрылся — действие готово; нет — ждём следующую строку, но не бесконечно. */
  private tryJson(): void {
    if (!this.json) return;
    const { name, body, lines } = this.json;
    try {
      JSON.parse(body);
    } catch {
      if (lines < MAX_JSON_LINES && !bracesClosed(body)) return;
    }
    this.json = null;
    this.op(name, body);
  }
}

/** Скобки сошлись, а JSON не читается — ждать нечего, это ошибка записи. */
function bracesClosed(body: string): boolean {
  let depth = 0;
  let inString = false;
  let seen = false;
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (inString) {
      if (c === '\\') i += 1;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{' || c === '[') {
      depth += 1;
      seen = true;
    } else if (c === '}' || c === ']') depth -= 1;
  }
  return !seen ? body.trim().length > 0 : depth <= 0;
}

/** Весь ответ разом — для проверок и для мозга без потока. */
export function readScript(reply: string): Segment[] {
  const out: Segment[] = [];
  const reader = new ScriptReader((s) => out.push(s));
  reader.push(reply);
  reader.finish();
  return out;
}
