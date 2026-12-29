/**
 * Лист: раскладывает то, что пишет репетитор, под чернила ученика и вокруг них.
 *
 * Где чему стоять, решает этот файл, а не модель. У листа свои единицы
 * (`SHEET` в ширину), и окно только масштабирует его целиком — поэтому
 * написанное от руки остаётся на своём месте при любом размере окна.
 */

import type { BoardItem, BoardPage, SheetArea, SheetChange, SheetThing, Verdict } from '../../../jarvis/tutor/types';
import { animateDrawing, drawChart, drawMark, drawPlot, drawScheme, drawSign, INK, type Area } from './drawings';
import { formula, withMath } from './formula';
import { fillStroke, InkLayer, inkLines, segmentGap, SHEET, strokeBox } from './ink';
import { mathParts } from './mathText';
import { visualRows } from './rich';
import { newId, ThingLayer, type State } from './things';
import { T } from './words';

const CELL = 25;
const LEFT = 100;
const RIGHT = 950;
/** Под листом всегда есть чистое место: ученику есть где писать. */
const SPARE = 420;

export interface BoardEvents {
  onChoose(task: string, index: number): void;
  onPen(down: boolean): void;
  /** Ученик что-то поменял на листе. */
  onSheet(page: number, change: SheetChange): void;
  /** Другой инструмент, выделение или набор текста. */
  onTools(): void;
  onPages(current: number, titles: string[]): void;
}

interface Sheet extends BoardPage {
  past: State[];
  future: State[];
}

/** Запись ученика под своим номером: строка от руки, строка надписи, ряд таблицы, картинка. */
interface Mark {
  left: number;
  top: number;
  right: number;
  bottom: number;
  text: string;
}

const blank = (title = ''): Sheet => ({ title, items: [], ink: [], things: [], past: [], future: [] });
const HISTORY = 200;

export interface Drawn {
  y?: number;
  /** Где отмечена запись ученика. */
  box?: SheetArea;
  done: Promise<void>;
}

const HEBREW = /\p{Script=Hebrew}/u;
const still = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function tag<K extends keyof HTMLElementTagNameMap>(name: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(name);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** Рукописная строка: слова отдельно, чтобы появлялись под пером. */
function handLine(text: string, className = ''): HTMLElement {
  const line = tag('div', `line ${className}`);
  line.dir = 'auto';
  for (const part of mathParts(text)) {
    if (part.math) {
      const f = formula(part.text, false);
      f.classList.add('word');
      line.append(f);
      continue;
    }
    for (const word of part.text.split(/(\s+)/u)) {
      if (!word) continue;
      if (/^\s+$/u.test(word)) line.append(' ');
      else {
        const el = tag('span', HEBREW.test(word) ? 'word he' : 'word');
        // В рукописном шрифте нет приставного ударения: ставим его над буквой сами.
        for (const bit of word.split(/(\p{L}\u0301)/u)) if (bit) el.append(bit.endsWith('\u0301') ? tag('span', 'stressed', bit[0]) : bit);
        line.append(el);
      }
    }
  }
  return line;
}

/** Слова проявляются одно за другим в сторону письма. Сколько это займёт, мс. */
function writeOut(root: HTMLElement, pace = 46): number {
  const words = [...root.querySelectorAll<HTMLElement>('.word')];
  const size = words.reduce((n, w) => n + (w.textContent?.length ?? 1) + 1, 0) || 1;
  const letter = Math.min(pace, 2_600 / size);
  let at = 0;
  for (const w of words) {
    const time = Math.max(70, (w.textContent?.length ?? 1) * letter);
    const hidden = w.classList.contains('he') ? 'inset(-30% -10% -30% 110%)' : 'inset(-30% 110% -30% -10%)';
    w.animate([{ clipPath: hidden }, { clipPath: 'inset(-30% -10% -30% -10%)' }], { duration: time, delay: at, fill: 'backwards', easing: 'linear' });
    at += time + letter;
  }
  return at;
}

export class Board {
  private pages: Sheet[] = [blank()];
  private readonly pictures = new Map<string, string>();
  private current = 0;
  private scale = 1;
  private height = 700;
  private readonly ink: InkLayer;
  readonly things: ThingLayer;
  private readonly layer: HTMLElement;
  private readonly numbers: HTMLElement;
  private readonly heading: HTMLElement;
  /** Куда светить: точка на листе. */
  private focus = { x: 420, y: 120 };
  private animations: Animation[] = [];
  private writing = false;
  private wroteAt = -10_000;
  /** Вещи листа до того, как по ним пошёл ластик. */
  private rubbed: SheetThing[] | null = null;

  constructor(
    private readonly viewport: HTMLElement,
    private readonly frame: HTMLElement,
    private readonly sheet: HTMLElement,
    canvas: HTMLCanvasElement,
    private readonly events: BoardEvents,
  ) {
    this.heading = tag('div', 'page-title');
    this.layer = tag('div', 'layer');
    this.numbers = tag('div', 'numbers');
    const things = tag('div', 'things');
    sheet.prepend(this.heading, this.layer, things, this.numbers);
    this.things = new ThingLayer(sheet, things, {
      state: () => ({ ink: this.page.ink, things: this.page.things }),
      preview: (next) => this.settle(next),
      commit: (next, before) => this.commit(next, before),
      point: (e) => this.pointAt(e),
      picture: (id) => this.pictures.get(id),
      changed: () => events.onTools(),
    });
    this.ink = new InkLayer(sheet, canvas, {
      tool: () => {
        const t = this.things.current;
        return t === 'pen' || t === 'marker' || t === 'eraser' ? t : null;
      },
      onPen: (down) => {
        this.writing = down;
        this.wroteAt = performance.now();
        events.onPen(down);
      },
      onChange: (ink, before) => {
        const [x, y] = ink.at(-1)?.points.slice(-3) ?? [];
        if (x !== undefined && y !== undefined) this.focus = { x: x * SHEET, y: y * SHEET };
        this.commit({ ink, things: this.page.things }, { ink: before, things: this.rubbed ?? this.page.things });
        this.rubbed = null;
      },
      onErase: (from, to, near) => this.rub(from, to, near),
    });
    this.things.use('pen');
    new ResizeObserver(() => requestAnimationFrame(() => this.fit())).observe(viewport);
    this.fit();
  }

  private get page(): Sheet {
    return this.pages[this.current] as Sheet;
  }

  get pen(): InkLayer {
    return this.ink;
  }

  /** Есть ли на листе что-то от ученика. */
  get hasWork(): boolean {
    return this.page.ink.length + this.page.things.length > 0;
  }

  // ——— Записи ученика и их история ———

  private settle(next: State): void {
    this.page.ink = next.ink;
    this.page.things = next.things;
    this.ink.load(next.ink);
    this.things.render(next);
    this.number();
    this.drawSpots();
    this.grow();
    this.tellSheet();
  }

  /** Ластик стирает и нарисованные фигуры; текст, таблицы и картинки он не трогает. */
  private rub(from: [number, number], to: [number, number], near: number): boolean {
    const left = this.page.things.filter((t) => t.kind !== 'shape' || !touches(outline(t), from, to, near + t.width / 2));
    if (left.length === this.page.things.length) return false;
    this.rubbed ??= this.page.things;
    this.page.things = left;
    this.things.render(this.page);
    return true;
  }

  private commit(next: State, before: State): void {
    const { page } = this;
    page.past.push(before);
    if (page.past.length > HISTORY) page.past.shift();
    page.future = [];
    this.settle(next);
    this.events.onTools();
  }

  get canUndo(): boolean {
    return this.page.past.length > 0;
  }

  get canRedo(): boolean {
    return this.page.future.length > 0;
  }

  undo(): void {
    this.travel(this.page.past, this.page.future);
  }

  redo(): void {
    this.travel(this.page.future, this.page.past);
  }

  private travel(from: State[], to: State[]): void {
    this.things.finishEdit();
    const next = from.pop();
    if (!next) return;
    to.push({ ink: this.page.ink, things: this.page.things });
    this.settle(next);
    this.events.onTools();
  }

  private tellSheet(): void {
    const { title, ink, things } = this.page;
    this.events.onSheet(this.current, { title, ink, things });
  }

  /** Свободное место для вставки — под тем, что видно, но не поверх записей. */
  private spare(): { x: number; y: number } {
    const seen = (this.viewport.scrollTop + this.viewport.clientHeight * 0.12) / this.scale;
    return { x: LEFT + 5, y: Math.max(seen, this.freeRow() + 8) };
  }

  addText(html = ''): void {
    const { x, y } = this.spare();
    this.things.addText(x, y + 16, html);
    this.scrollTo(y - 40, y + 160);
  }

  addTable(rows: number, columns: number): void {
    const { x, y } = this.spare();
    const id = newId();
    this.things.add({ id, kind: 'table', x, y, w: Math.min(RIGHT - LEFT, columns * 130), h: rows * 42, cells: Array.from({ length: rows }, () => Array.from({ length: columns }, () => '')), size: 22, color: this.things.color, font: 'print' });
    this.things.startEdit(id);
    this.scrollTo(y - 40, y + rows * 42 + 80);
  }

  addPicture(id: string, src: string, width: number, height: number, at?: { x: number; y: number }): void {
    this.pictures.set(id, src);
    const { x, y } = at ?? this.spare();
    const w = Math.min(640, width, RIGHT - x);
    const thing: SheetThing = { id: newId(), kind: 'image', picture: id, x, y, w, h: (height * w) / width };
    this.things.add(thing);
    this.scrollTo(y - 40, y + thing.h + 60);
  }

  /** Чистый лист по просьбе ученика; дальше на нём пишет и репетитор. */
  addSheet(): void {
    this.things.finishEdit();
    const last = this.pages.at(-1) as Sheet;
    if (last.items.length + last.ink.length + last.things.length > 0) this.pages.push(blank());
    this.show(this.pages.length - 1);
    this.tellSheet();
  }

  /** Всё, что ученик оставил на листе, по порядку сверху вниз. */
  private marks(): Mark[] {
    const base = this.sheet.getBoundingClientRect();
    const own = (r: { left: number; top: number; right: number; bottom: number }): Omit<Mark, 'text'> => ({ left: (r.left - base.left) / this.scale, top: (r.top - base.top) / this.scale, right: (r.right - base.left) / this.scale, bottom: (r.bottom - base.top) / this.scale });
    const out: Mark[] = inkLines(this.page.ink).map((l) => ({ ...l, text: 'от руки, см. снимок' }));
    for (const t of this.page.things) {
      const el = this.things.element(t.id);
      if (!el || t.kind === 'shape') continue;
      if (t.kind === 'text') for (const r of visualRows(el)) out.push({ ...own(r.rect), text: `напечатано: ${r.text}` });
      else if (t.kind === 'table') {
        for (const tr of el.querySelectorAll('tr')) {
          const cells = [...tr.cells].map((c) => visualRows(c).map((r) => r.text).join(' '));
          if (cells.some(Boolean)) out.push({ ...own(tr.getBoundingClientRect()), text: `ряд таблицы: ${cells.map((c) => c || '—').join(' | ')}` });
        }
      } else out.push({ left: t.x, top: t.y, right: t.x + t.w, bottom: t.y + t.h, text: 'вставленная картинка, см. снимок' });
    }
    return out.sort((a, b) => (Math.abs(a.top - b.top) < 12 ? a.left - b.left : a.top - b.top));
  }

  /** Точка, куда смотрит лампа, — в координатах окна. */
  focusPoint(): { x: number; y: number } {
    const rect = this.sheet.getBoundingClientRect();
    return { x: rect.left + this.focus.x * this.scale, y: rect.top + this.focus.y * this.scale };
  }

  pointAt(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.sheet.getBoundingClientRect();
    return { x: (e.clientX - r.left) / this.scale, y: (e.clientY - r.top) / this.scale };
  }

  // ——— Страницы ———

  load(pages: BoardPage[], pictures: Record<string, string>): void {
    this.things.finishEdit();
    for (const [id, src] of Object.entries(pictures)) this.pictures.set(id, src);
    this.pages = pages.length ? pages.map((p) => ({ ...blank(p.title), items: [...p.items], ink: p.ink, things: p.things })) : [blank()];
    this.show(this.pages.length - 1);
    const last = this.page.items.at(-1);
    if (last) this.lookAt(this.layer.querySelector(`[data-item="${last.id}"]`));
  }

  show(index: number): void {
    if (!this.pages[index]) return;
    this.finishAnimations();
    this.things.finishEdit();
    this.things.clearSelection();
    this.current = index;
    this.layer.replaceChildren();
    this.numbers.replaceChildren();
    this.heading.textContent = this.page.title;
    this.heading.dir = 'auto';
    for (const item of this.page.items) this.put(item, item.y);
    this.ink.load(this.page.ink);
    this.things.render(this.page);
    this.number();
    this.drawSpots();
    this.grow();
    this.viewport.scrollTop = 0;
    // Шрифт надписи мог ещё не приехать: с ним строки другой ширины.
    void document.fonts.ready.then(() => this.number());
    this.events.onTools();
    this.tellPages();
  }

  private tellPages(): void {
    this.events.onPages(this.current, this.pages.map((p, i) => p.title || T(`Лист ${i + 1}`, `Sheet ${i + 1}`)));
  }

  /** Новый лист. Пустой первый не плодим — он и становится новым. */
  newPage(title: string): Drawn {
    this.toLast();
    if (this.page.items.length + this.page.ink.length + this.page.things.length === 0) this.page.title = title;
    else this.pages.push(blank(title));
    this.show(this.pages.length - 1);
    this.focus = { x: 380, y: 70 };
    this.heading.replaceChildren(...handLine(title).childNodes);
    const time = still() ? 0 : writeOut(this.heading, 40);
    return { done: wait(time * 0.6) };
  }

  private toLast(): void {
    if (this.current !== this.pages.length - 1) this.show(this.pages.length - 1);
  }

  // ——— Что рисует репетитор ———

  draw(item: BoardItem): Drawn {
    this.toLast();
    if (item.op.op === 'spot') return this.spot(item, item.op);
    // Место для пометки меряется по листу: карточка, которая ещё приземляется, увела бы черту вверх.
    if (item.op.op === 'mark') this.finishAnimations();
    const el = this.put(item);
    if (!el) return { done: Promise.resolve() };
    const y = el instanceof HTMLElement ? el.offsetTop : undefined;
    if (y !== undefined) item.y = y;
    this.page.items.push(item);
    this.grow();
    this.lookAt(el);
    this.reveal(el);
    if (still()) return { y, done: Promise.resolve() };
    const before = new Set(document.getAnimations());
    const time = this.animate(el, item);
    this.animations = document.getAnimations().filter((a) => !before.has(a));
    return { y, done: wait(time) };
  }

  /** Ученик заговорил: недописанное дописывается сразу. */
  finishAnimations(): void {
    for (const a of this.animations) a.finish();
    this.animations = [];
  }

  private animate(el: HTMLElement | SVGSVGElement, item: BoardItem): number {
    switch (item.op.op) {
      case 'mark':
        return animateDrawing(el as SVGSVGElement, 480);
      case 'plot':
      case 'chart':
      case 'scheme':
        return animateDrawing(el.querySelector('svg') as SVGSVGElement, 1_700);
      case 'math': {
        const inner = el.querySelector('.katex-html') ?? el;
        const time = Math.min(1_900, 350 + item.op.tex.length * 32);
        inner.animate([{ clipPath: 'inset(-30% 104% -30% -4%)' }, { clipPath: 'inset(-30% -4% -30% -4%)' }], { duration: time, easing: 'linear' });
        return time;
      }
      case 'task':
        el.animate([{ opacity: 0, transform: 'translateY(-26px) rotate(-1.6deg)' }, { opacity: 1, transform: 'rotate(var(--tilt, 0deg))' }], { duration: 420, easing: 'cubic-bezier(.2,.9,.3,1.15)' });
        return 420;
      case 'table':
      case 'code':
        el.animate([{ clipPath: 'inset(0 0 100% 0)' }, { clipPath: 'inset(0 0 -5% 0)' }], { duration: 900, easing: 'ease-out' });
        return 900;
      default:
        return writeOut(el as HTMLElement);
    }
  }

  /** Отметить нечего — `null`: черта наугад сбивает хуже, чем её отсутствие. */
  private put(item: BoardItem, y?: number): HTMLElement | SVGSVGElement | null {
    const op = item.op;
    if (op.op === 'spot') return null;
    if (op.op === 'mark') {
      const rows = this.locate(op.target);
      if (!rows) return null;
      const mark = drawMark(op.kind, rows);
      mark.dataset.item = item.id;
      this.layer.append(mark);
      return mark;
    }
    const el = this.build(item);
    el.classList.add('item');
    el.dataset.item = item.id;
    el.style.left = `${LEFT}px`;
    el.style.maxWidth = `${RIGHT - LEFT}px`;
    el.style.top = `${y ?? this.freeRow()}px`;
    this.layer.append(el);
    return el;
  }

  private build(item: BoardItem): HTMLElement {
    const op = item.op;
    switch (op.op) {
      case 'write':
        return handLine(op.text);
      case 'math':
        return formula(op.tex, true);
      case 'plot':
      case 'chart':
      case 'scheme': {
        const el = tag('div', 'drawing');
        el.append(op.op === 'plot' ? drawPlot(op.view) : op.op === 'chart' ? drawChart(op.spec) : drawScheme(op.spec));
        return el;
      }
      case 'table': {
        const el = tag('table', 'table');
        el.dir = [...op.head, ...op.rows.flat()].some((c) => HEBREW.test(c)) && ![...op.head, ...op.rows.flat()].some((c) => /\p{Script=Cyrillic}/u.test(c)) ? 'rtl' : 'ltr';
        const row = (cells: string[], name: 'th' | 'td'): HTMLElement => {
          const tr = tag('tr');
          for (const c of cells) {
            const cell = tag(name);
            cell.append(...handLine(c).childNodes);
            cell.dir = 'auto';
            tr.append(cell);
          }
          return tr;
        };
        if (op.head.length) el.append(row(op.head, 'th'));
        for (const r of op.rows) el.append(row(r, 'td'));
        return el;
      }
      case 'term': {
        const el = tag('div', 'term');
        const word = handLine(op.term, 'term-word');
        el.append(word);
        if (op.reading) el.append(handLine(op.reading, 'term-reading'));
        if (op.meaning) el.append(handLine(op.meaning, 'term-meaning'));
        return el;
      }
      case 'code': {
        const el = tag('pre', 'code');
        el.dir = 'ltr';
        el.append(tag('code', '', op.code));
        return el;
      }
      case 'fix': {
        const el = tag('div', 'fix');
        const wrong = handLine(op.wrong, 'fix-wrong');
        const right = handLine(op.right, 'fix-right');
        el.append(wrong, right);
        if (op.why) el.append(handLine(op.why, 'fix-why'));
        return el;
      }
      case 'turn':
        return handLine(op.text || T('Теперь ты', 'Your turn'), 'your-turn');
      case 'task':
        return this.task(op);
      default:
        return tag('div');
    }
  }

  private task(op: Extract<BoardItem['op'], { op: 'task' }>): HTMLElement {
    const { card } = op;
    const el = tag('div', `task ${card.kind}`);
    if (HEBREW.test(card.text)) el.dir = 'rtl';
    el.dataset.task = card.id;
    el.append(withMath(tag('div', 'task-text'), card.text));
    if (card.translation) el.append(withMath(tag('div', 'task-translation'), card.translation));
    if (card.options) {
      const list = tag('div', 'choices-list');
      card.options.forEach((o, i) => {
        const b = tag('button', 'option');
        b.type = 'button';
        b.dataset.index = String(i);
        b.append(tag('span', 'option-no', String(i + 1)));
        const words = tag('span', 'option-text');
        words.append(withMath(tag('span'), o.text, true));
        if (o.translation && o.translation !== o.text) words.append(withMath(tag('small'), o.translation, true));
        b.append(words);
        b.addEventListener('click', () => {
          if (!el.classList.contains('correct')) this.events.onChoose(card.id, i);
        });
        list.append(b);
      });
      el.append(list);
    } else if (card.unit) el.append(tag('div', 'task-unit', T(`Ответ в единицах: ${card.unit}`, `Answer in: ${card.unit}`)));
    el.append(tag('div', 'stamp'));
    if (op.verdict) this.stamp(el, op.verdict, op.given ?? '', undefined, false);
    return el;
  }

  /** Отметка красной ручкой: верно, почти, неверно. */
  verdict(task: string, verdict: Verdict | null, given: string, why?: string): void {
    for (const p of this.pages) for (const i of p.items) if (i.op.op === 'task' && i.op.card.id === task) Object.assign(i.op, { verdict: verdict ?? undefined, given });
    const el = this.layer.querySelector<HTMLElement>(`[data-task="${CSS.escape(task)}"]`);
    if (!el) return;
    if (verdict) this.stamp(el, verdict, given, why, !still());
    else {
      el.classList.remove('correct', 'partial', 'wrong');
      el.querySelector('.stamp')?.replaceChildren();
      el.querySelector('.task-why')?.remove();
    }
  }

  private stamp(el: HTMLElement, verdict: Verdict, given: string, why: string | undefined, lively: boolean): void {
    el.classList.remove('correct', 'partial', 'wrong');
    el.classList.add(verdict);
    const place = el.querySelector('.stamp') as HTMLElement;
    const sign = drawSign(verdict);
    sign.setAttribute('role', 'img');
    sign.setAttribute('aria-label', verdict === 'correct' ? T('верно', 'correct') : verdict === 'wrong' ? T('неверно', 'wrong') : T('почти', 'almost'));
    place.replaceChildren(sign);
    const option = el.querySelector(`.option[data-index="${Number(given) - 1}"]`);
    if (option) {
      option.classList.remove('is-correct', 'is-wrong');
      option.classList.add(verdict === 'correct' ? 'is-correct' : 'is-wrong');
    } else if (given && given.length < 40) place.append(tag('span', 'given', given));
    let note = el.querySelector<HTMLElement>('.task-why');
    note?.remove();
    if (why && verdict !== 'correct') {
      const under = el.offsetTop + el.offsetHeight;
      note = withMath(el.appendChild(tag('div', 'task-why')), why);
      // Ниже уже что-то написано: пояснение легло бы поверх, а вслух оно и так прозвучит.
      if (this.occupied(under, el.offsetTop + el.offsetHeight, el)) note.remove();
    }
    if (lively) {
      animateDrawing(sign, 420);
      if (verdict === 'wrong') el.animate([{ translate: '0' }, { translate: '-7px' }, { translate: '6px' }, { translate: '-3px' }, { translate: '0' }], { duration: 360 });
      this.lookAt(el);
    }
    this.grow();
  }

  private occupied(from: number, to: number, except: HTMLElement): boolean {
    const crosses = (top: number, bottom: number): boolean => top < to && bottom > from;
    const { ink, things } = this.page;
    return (
      [...this.layer.querySelectorAll<HTMLElement>('.item')].some((i) => i !== except && crosses(i.offsetTop, i.offsetTop + i.offsetHeight)) ||
      ink.map(strokeBox).some((b) => crosses(b.y, b.y + b.h)) ||
      things.map((t) => this.things.box(t)).some((b) => crosses(b.y, b.y + b.h))
    );
  }

  /** Отметить строку ученика: верную галочкой, ошибку красным кружком. */
  private spot(item: BoardItem, op: Extract<BoardItem['op'], { op: 'spot' }>): Drawn {
    const found = this.marks()[op.line - 1];
    if (!found) return { done: Promise.resolve() };
    const box: SheetArea = [found.left, found.top, found.right - found.left, found.bottom - found.top];
    op.box = box;
    this.page.items.push(item);
    this.drawSpots();
    this.focus = { x: (found.left + found.right) / 2, y: (found.top + found.bottom) / 2 };
    this.scrollTo(found.top - 60, found.bottom + 60);
    const mark = this.layer.querySelector<SVGSVGElement>(`.spot[data-item="${item.id}"]`);
    return { box, done: still() || !mark ? Promise.resolve() : wait(animateDrawing(mark, 600)) };
  }

  /** Отметка живёт, пока под ней есть запись и поверх не поставили новую. */
  private drawSpots(): void {
    const marks = this.marks();
    const live = new Set<string>();
    const taken: SheetArea[] = [];
    for (const { id, op } of [...this.page.items].reverse()) {
      if (op.op !== 'spot' || !op.box) continue;
      const box = op.box;
      if (taken.some((t) => overlap(t, box)) || !marks.some((m) => overlap([m.left, m.top, m.right - m.left, m.bottom - m.top], box))) continue;
      taken.push(box);
      live.add(id);
      if (this.layer.querySelector(`.spot[data-item="${id}"]`)) continue;
      const [x, y, w, h] = box;
      const el = op.mark === 'right' ? drawSign('correct', 0.6) : drawMark('circle', [{ x, y, w, h }], op.mark === 'wrong' ? INK.red : INK.blue);
      if (op.mark === 'right') {
        el.style.left = `${Math.min(SHEET - 60, x + w + 14)}px`;
        el.style.top = `${y + h / 2 - 22}px`;
      }
      el.classList.add('mark', 'spot');
      el.dataset.item = id;
      this.layer.append(el);
    }
    this.layer.querySelectorAll<SVGSVGElement>('.spot').forEach((s) => live.has(s.dataset.item ?? '') || s.remove());
  }

  /** Последнее место, где на листе стоит этот текст, по строкам. */
  private locate(target: string): Area[] | null {
    const plain = (s: string): string => s.replace(/[\s\u200b$\\{}]/gu, '').replace(/[−–]/gu, '-').toLowerCase();
    const items = [...this.layer.querySelectorAll<HTMLElement>('.item')].reverse();
    const wanted = new Set([plain(target), plain(target.replace(/\\[a-zA-Z]+/gu, '')), plain(target).replace(/^[«"“'.,:;!?]+|[»"”'.,:;!?]+$/gu, '')].filter(Boolean));
    for (const want of wanted) {
      for (const item of items) {
        const root = item.querySelector<HTMLElement>('.katex-html') ?? item;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let text = '';
        const map: Array<{ node: Text; at: number }> = [];
        for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
          for (let i = 0; i < node.data.length; i += 1) {
            const c = plain(node.data[i] as string);
            if (!c) continue;
            text += c;
            map.push({ node, at: i });
          }
        }
        const at = text.lastIndexOf(want);
        if (at >= 0) {
          const range = document.createRange();
          const first = map[at] as { node: Text; at: number };
          const last = map[at + want.length - 1] as { node: Text; at: number };
          range.setStart(first.node, first.at);
          range.setEnd(last.node, last.at + 1);
          // Дробь и степень — это много кусочков на разной высоте: их держит общая рамка.
          return root === item ? textRows([...range.getClientRects()].map((r) => this.onSheet(r))) : [this.onSheet(range.getBoundingClientRect())];
        }
        if (item.dataset.plain && plain(item.dataset.plain).includes(want)) return [this.onSheet(root.getBoundingClientRect())];
      }
    }
    return null;
  }

  private onSheet(r: DOMRect): { x: number; y: number; w: number; h: number } {
    const base = this.sheet.getBoundingClientRect();
    return { x: (r.left - base.left) / this.scale, y: (r.top - base.top) / this.scale, w: r.width / this.scale, h: r.height / this.scale };
  }

  // ——— Место на листе ———

  private itemsBottom(): number {
    return Math.max(this.page.title ? CELL * 3 : CELL, ...[...this.layer.querySelectorAll<HTMLElement>('.item')].map((el) => el.offsetTop + el.offsetHeight));
  }

  private freeRow(): number {
    const bottom = Math.max(this.itemsBottom(), this.ink.bottom, this.things.bottom);
    return Math.ceil((bottom + 12) / CELL) * CELL;
  }

  private grow(): void {
    const need = Math.max(this.viewport.clientHeight / this.scale, Math.ceil((Math.max(this.itemsBottom(), this.ink.bottom, this.things.bottom) + SPARE) / CELL) * CELL);
    if (Math.abs(need - this.height) < 1) return;
    this.height = need;
    this.applySize();
  }

  private fit(): void {
    const width = this.viewport.clientWidth;
    if (width === 0) return;
    this.scale = Math.min(1.3, width / SHEET);
    this.height = 0;
    this.grow();
  }

  private applySize(): void {
    this.sheet.style.width = `${SHEET}px`;
    this.sheet.style.height = `${this.height}px`;
    this.sheet.style.transform = `scale(${this.scale})`;
    this.frame.style.width = `${SHEET * this.scale}px`;
    this.frame.style.height = `${this.height * this.scale}px`;
    this.ink.resize(this.height, this.scale);
  }

  private number(): void {
    this.numbers.replaceChildren(
      ...this.marks().map((l, i) => {
        const n = tag('span', 'line-no', String(i + 1));
        n.style.top = `${(l.top + l.bottom) / 2 - 13}px`;
        n.style.left = `${beside(l)}px`;
        return n;
      }),
    );
  }

  private lookAt(el: Element | null): void {
    if (!el) return;
    const r = this.onSheet(el.getBoundingClientRect());
    this.focus = { x: Math.min(SHEET - 80, r.x + Math.min(r.w, 520) / 2), y: r.y + r.h / 2 };
  }

  private reveal(el: HTMLElement | SVGSVGElement): void {
    const r = this.onSheet(el.getBoundingClientRect());
    this.scrollTo(r.y - 40, r.y + r.h + (el.classList.contains('task') ? 260 : 150));
  }

  private scrollTo(top: number, bottom: number): void {
    // Лист под пером не ездит: штрих ушёл бы в сторону.
    if (this.writing || performance.now() - this.wroteAt < 1_200) return;
    const view = this.viewport.clientHeight / this.scale;
    const now = this.viewport.scrollTop / this.scale;
    let to = now;
    if (bottom > now + view) to = Math.min(top, bottom - view);
    else if (top < now) to = Math.max(0, top);
    if (Math.abs(to - now) > 2) this.viewport.scrollTo({ top: to * this.scale, behavior: still() ? 'auto' : 'smooth' });
  }

  // ——— Снимок для репетитора ———

  /** Записи ученика: словами всё, что напечатано, и картинкой — если есть рукописное, фигуры или вставки. */
  async look(): Promise<{ png: Uint8Array | null; text: string } | null> {
    if (!this.hasWork) return null;
    const marks = this.marks();
    const drawn = this.page.ink.length > 0 || this.page.things.some((t) => t.kind === 'shape' || t.kind === 'image');
    return { text: marks.map((m, i) => `${i + 1}. ${m.text}`).join('\n'), png: drawn ? await Promise.race([this.snapshot(marks), wait(LOOK_MS).then(() => null)]) : null };
  }

  /** Крупно, с номерами и без тени от лампы; написанное репетитором бледнее. */
  private async snapshot(marks: Mark[]): Promise<Uint8Array | null> {
    const areas = [...this.page.things.map((t) => this.things.box(t)), ...this.page.ink.map(strokeBox)];
    const top = Math.max(0, Math.min(...areas.map((b) => b.y)) - 130);
    const bottom = Math.max(...areas.map((b) => b.y + b.h)) + 50;
    const height = bottom - top;
    const scale = Math.min(1.5, 1_560 / height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(SHEET * scale);
    canvas.height = Math.ceil(height * scale);
    // Без видеокарты: занятая игрой, она отдавала бы картинку секундами.
    const c = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
    c.fillStyle = '#fff';
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.setTransform(scale, 0, 0, scale, 0, -top * scale);
    for (const el of this.layer.querySelectorAll<HTMLElement>('.item')) {
      if (el.offsetTop > bottom || el.offsetTop + el.offsetHeight < top) continue;
      const drawing = el.querySelector('svg');
      if (drawing && el.classList.contains('drawing')) {
        await paintSvg(c, drawing, el.offsetLeft, el.offsetTop, 0.55);
        continue;
      }
      c.fillStyle = '#9aa1b3';
      c.font = '26px sans-serif';
      const task = el.querySelector<HTMLElement>('.task-text');
      const words = (el.dataset.plain ?? task?.innerText ?? el.innerText).replace(/\s+/gu, ' ').split(' ');
      let row = '';
      let y = el.offsetTop + 30;
      for (const w of words) {
        if (c.measureText(`${row} ${w}`).width > RIGHT - LEFT) {
          c.fillText(row, LEFT, y);
          row = w;
          y += 32;
        } else row = `${row} ${w}`.trim();
      }
      c.fillText(row, LEFT, y);
    }
    for (const t of this.page.things) {
      const el = this.things.element(t.id);
      const b = this.things.box(t);
      if (!el) continue;
      if (t.kind === 'image') await paintPicture(c, this.pictures.get(t.picture) ?? '', b.x, b.y, b.w, b.h);
      else if (t.kind === 'shape') await paintSvg(c, el.querySelector('svg') as SVGSVGElement, b.x, b.y, 1);
      else {
        c.fillStyle = '#111827';
        c.strokeStyle = '#7d8bab';
        for (const field of t.kind === 'table' ? el.querySelectorAll('td') : [el]) {
          if (t.kind === 'table') {
            const cell = this.onSheet(field.getBoundingClientRect());
            c.strokeRect(cell.x, cell.y, cell.w, cell.h);
          }
          for (const r of visualRows(field)) {
            const row = this.onSheet(new DOMRect(r.rect.left, r.rect.top, r.rect.right - r.rect.left, r.rect.bottom - r.rect.top));
            c.font = `${row.h * 0.72}px sans-serif`;
            c.fillText(r.text, row.x, row.y + row.h * 0.76, row.w + 20);
          }
        }
      }
    }
    for (const s of this.page.ink) fillStroke(c, s, false, s.marker ? s.color : '#111827');
    c.font = 'bold 24px sans-serif';
    c.fillStyle = '#d02c37';
    marks.forEach((m, i) => c.fillText(`${i + 1}.`, beside(m) - 6, (m.top + m.bottom) / 2 + 9));
    // `toBlob` ждёт, пока странице нечего делать, — до четырёх секунд.
    return Uint8Array.from(atob(canvas.toDataURL('image/png').split(',')[1] ?? ''), (ch) => ch.charCodeAt(0));
  }
}

const overlap = (a: SheetArea, b: SheetArea): boolean => {
  const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
  return w > 0 && h > Math.min(a[3], b[3]) * 0.4;
};

function textRows(rects: readonly Area[]): Area[] {
  const rows: Area[] = [];
  for (const r of rects) {
    if (r.w < 0.5) continue;
    const row = rows.find((o) => Math.min(o.y + o.h, r.y + r.h) - Math.max(o.y, r.y) > Math.min(o.h, r.h) * 0.5);
    if (!row) {
      rows.push({ ...r });
      continue;
    }
    const [right, bottom] = [Math.max(row.x + row.w, r.x + r.w), Math.max(row.y + row.h, r.y + r.h)];
    row.x = Math.min(row.x, r.x);
    row.y = Math.min(row.y, r.y);
    row.w = right - row.x;
    row.h = bottom - row.y;
  }
  return rows;
}

type Point = [number, number];

/** Контур фигуры ломаной — по нему её находит ластик. */
function outline(t: Extract<SheetThing, { kind: 'shape' }>): Point[] {
  const { x, y, w, h } = t;
  if (t.shape === 'line' || t.shape === 'arrow') return [[x, y], [x + w, y + h]];
  if (t.shape === 'rect') return [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]];
  return Array.from({ length: 33 }, (_, i): Point => [x + w / 2 + (Math.cos((i * Math.PI) / 16) * w) / 2, y + h / 2 + (Math.sin((i * Math.PI) / 16) * h) / 2]);
}

const touches = (line: readonly Point[], from: Point, to: Point, near: number): boolean => line.some((p, i) => i > 0 && segmentGap(line[i - 1] as Point, p, from, to) < near);

/** Не успела картинка — репетитор получит хотя бы напечатанное. */
const LOOK_MS = 4_000;

/** Номер стоит слева от записи, но не за краем листа. */
const beside = (m: Mark): number => (m.left < 175 ? 42 : m.left - 38);

/** Рисунок без лишнего поля: у фигур линия выходит за край на свою толщину. */
async function paintSvg(c: CanvasRenderingContext2D, source: SVGSVGElement, x: number, y: number, alpha: number): Promise<void> {
  const el = source.cloneNode(true) as SVGSVGElement;
  const pad = 14;
  const [w, h] = [Number(el.getAttribute('width')) + pad * 2, Number(el.getAttribute('height')) + pad * 2];
  el.setAttribute('viewBox', `${-pad} ${-pad} ${w} ${h}`);
  el.setAttribute('width', String(w));
  el.setAttribute('height', String(h));
  c.globalAlpha = alpha;
  await paintPicture(c, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(el))}`, x - pad, y - pad, w, h);
  c.globalAlpha = 1;
}

async function paintPicture(c: CanvasRenderingContext2D, src: string, x: number, y: number, w: number, h: number): Promise<void> {
  const image = new Image();
  image.src = src;
  await image.decode().then(
    () => c.drawImage(image, x, y, w, h),
    () => undefined,
  );
}

export function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
