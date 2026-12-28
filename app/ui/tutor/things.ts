/**
 * Вещи ученика на листе: надписи, фигуры, таблицы, картинки.
 *
 * Слой держит выделение, перетаскивание и набор текста. Само содержимое листа
 * живёт у доски: сюда оно приходит через `render`, обратно уходит `commit`.
 */

import type { InkStroke, SheetThing } from '../../../jarvis/tutor/types';
import { drawShape, INK } from './drawings';
import { SHEET, strokeBox } from './ink';
import { cleanHtml, withoutStyle } from './rich';
import { T } from './words';

export type Tool = 'select' | 'pen' | 'marker' | 'eraser' | 'text' | 'line' | 'arrow' | 'rect' | 'ellipse';
export type Shape = 'line' | 'arrow' | 'rect' | 'ellipse';

export interface State {
  ink: InkStroke[];
  things: SheetThing[];
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ThingHost {
  state(): State;
  /** Показать, но в историю не писать: вещь ещё тянут или текст ещё набирают. */
  preview(next: State): void;
  /** Записать; `before` — к чему вернёт «Отменить». */
  commit(next: State, before: State): void;
  point(e: { clientX: number; clientY: number }): { x: number; y: number };
  picture(id: string): string | undefined;
  /** Поменялось выделение, инструмент или набор — лента показывает другое. */
  changed(): void;
}

type Edge = 'nw' | 'ne' | 'sw' | 'se' | 'e' | 'w' | 'start' | 'end';
type TextThing = Extract<SheetThing, { kind: 'text' | 'table' }>;
type ShapeThing = Extract<SheetThing, { kind: 'shape' }>;

type Drag =
  | { kind: 'move'; from: State; x: number; y: number; moved: boolean; again: boolean }
  | { kind: 'resize'; from: State; edge: Edge; thing: SheetThing }
  | { kind: 'band'; x: number; y: number }
  | { kind: 'create'; from: State; x: number; y: number; id: string };

const HIT = 14;
const PALE: Record<string, string> = { print: '"Golos Text", "Noto Sans Hebrew", sans-serif', hand: 'var(--hand)', code: '"Cascadia Code", Consolas, monospace' };

let made = 0;
export const newId = (): string => `${Date.now().toString(36)}${(made += 1).toString(36)}`;

const isText = (t: SheetThing | undefined): t is TextThing => t?.kind === 'text' || t?.kind === 'table';
const isLine = (t: SheetThing): t is ShapeThing => t.kind === 'shape' && (t.shape === 'line' || t.shape === 'arrow');

export class ThingLayer {
  private tool: Tool = 'select';
  color: string = INK.green;
  readonly selected = new Set<string>();
  private strokes = new Set<InkStroke>();
  private readonly nodes = new Map<string, { thing: SheetThing; el: HTMLElement }>();
  private readonly frame: HTMLElement;
  private readonly band: HTMLElement;
  private drag: Drag | null = null;
  private pointer: number | null = null;
  private edit: { id: string; before: State; el: HTMLElement } | null = null;
  private clipboard: State = { ink: [], things: [] };
  private pasted = 0;

  constructor(
    private readonly sheet: HTMLElement,
    private readonly root: HTMLElement,
    private readonly host: ThingHost,
  ) {
    this.frame = document.createElement('div');
    this.frame.className = 'grips';
    this.band = document.createElement('div');
    this.band.className = 'band';
    this.band.hidden = true;
    sheet.append(this.frame, this.band);
    sheet.addEventListener('pointerdown', (e) => this.down(e));
    sheet.addEventListener('pointermove', (e) => this.move(e));
    for (const end of ['pointerup', 'pointercancel'] as const) sheet.addEventListener(end, (e) => this.up(e));
    sheet.addEventListener('dblclick', (e) => this.double(e));
    root.addEventListener('input', () => this.typed());
    root.addEventListener('keydown', (e) => this.key(e));
    root.addEventListener('paste', (e) => this.pasteText(e));
    document.addEventListener('selectionchange', () => this.edit && this.host.changed());
  }

  get current(): Tool {
    return this.tool;
  }

  get editing(): boolean {
    return this.edit !== null;
  }

  get chosen(): SheetThing[] {
    const ids = this.edit ? new Set([this.edit.id]) : this.selected;
    return this.host.state().things.filter((t) => ids.has(t.id));
  }

  get chosenStrokes(): number {
    return this.strokes.size;
  }

  use(tool: Tool): void {
    this.finishEdit();
    this.tool = tool;
    this.sheet.dataset.tool = tool;
    if (tool !== 'select') this.clearSelection();
    this.host.changed();
  }

  // ——— Показ ———

  /** Привести лист к состоянию. Надпись, которую сейчас набирают, не трогаем: курсор слетит. */
  render(state: State): void {
    const alive = new Set<string>();
    for (const thing of state.things) {
      alive.add(thing.id);
      const had = this.nodes.get(thing.id);
      if (had?.thing === thing || (this.edit?.id === thing.id && had)) {
        if (had) had.thing = thing;
        if (had && this.edit?.id === thing.id) this.place(had.el, thing);
        continue;
      }
      const el = this.build(thing);
      if (had) had.el.replaceWith(el);
      else this.root.append(el);
      this.nodes.set(thing.id, { thing, el });
    }
    for (const [id, { el }] of this.nodes) {
      if (alive.has(id)) continue;
      el.remove();
      this.nodes.delete(id);
      this.selected.delete(id);
      if (this.edit?.id === id) this.edit = null;
    }
    const ink = new Set(state.ink);
    for (const s of this.strokes) if (!ink.has(s)) this.strokes.delete(s);
    this.grips();
  }

  element(id: string): HTMLElement | undefined {
    return this.nodes.get(id)?.el;
  }

  /** Место вещи с настоящей высотой: у текста её знает только страница. */
  box(thing: SheetThing): Box {
    const el = this.nodes.get(thing.id)?.el;
    if (isText(thing)) return { x: thing.x, y: thing.y, w: Math.max(thing.w, el?.offsetWidth ?? 0), h: el?.offsetHeight ?? thing.h };
    return { x: Math.min(thing.x, thing.x + thing.w), y: Math.min(thing.y, thing.y + thing.h), w: Math.abs(thing.w), h: Math.abs(thing.h) };
  }

  get bottom(): number {
    return Math.max(0, ...this.host.state().things.map((t) => this.box(t)).map((b) => b.y + b.h));
  }

  private place(el: HTMLElement, thing: SheetThing): void {
    el.style.left = `${thing.x}px`;
    el.style.top = `${thing.y}px`;
    if (!isText(thing)) return;
    el.style.width = `${thing.w}px`;
    el.style.fontSize = `${thing.size}px`;
    el.style.color = thing.color;
    el.style.fontFamily = PALE[thing.font] as string;
  }

  private build(thing: SheetThing): HTMLElement {
    const el = document.createElement('div');
    el.className = `thing ${thing.kind}-thing`;
    el.dataset.thing = thing.id;
    if (thing.kind === 'text') {
      el.innerHTML = cleanHtml(thing.html);
      el.dir = 'auto';
      this.place(el, thing);
      return el;
    }
    if (thing.kind === 'table') {
      const table = document.createElement('table');
      for (const row of thing.cells) {
        const tr = table.insertRow();
        for (const html of row) {
          const td = tr.insertCell();
          td.innerHTML = cleanHtml(html);
          td.dir = 'auto';
        }
      }
      el.append(table);
      this.place(el, thing);
      return el;
    }
    const box = this.box(thing);
    el.style.left = `${box.x}px`;
    el.style.top = `${box.y}px`;
    el.style.width = `${box.w}px`;
    el.style.height = `${box.h}px`;
    if (thing.kind === 'image') {
      const img = document.createElement('img');
      img.src = this.host.picture(thing.picture) ?? '';
      img.alt = '';
      img.draggable = false;
      el.append(img);
    } else el.append(drawShape(thing));
    return el;
  }

  // ——— Выделение ———

  clearSelection(): void {
    if (this.selected.size + this.strokes.size === 0) return;
    this.selected.clear();
    this.strokes.clear();
    this.grips();
    this.host.changed();
  }

  selectAll(): void {
    const { things, ink } = this.host.state();
    for (const t of things) this.selected.add(t.id);
    this.strokes = new Set(ink);
    this.grips();
    this.host.changed();
  }

  private bounds(): Box | null {
    const boxes = [...this.chosen.map((t) => this.box(t)), ...[...this.strokes].map(strokeBox)];
    if (boxes.length === 0) return null;
    const x = Math.min(...boxes.map((b) => b.x));
    const y = Math.min(...boxes.map((b) => b.y));
    return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
  }

  private grips(): void {
    const box = this.bounds();
    this.frame.replaceChildren();
    this.frame.hidden = !box;
    if (!box) return;
    const only = this.strokes.size === 0 && this.chosen.length === 1 ? this.chosen[0] : undefined;
    const pad = only && !isText(only) ? 0 : 5;
    Object.assign(this.frame.style, { left: `${box.x - pad}px`, top: `${box.y - pad}px`, width: `${box.w + pad * 2}px`, height: `${box.h + pad * 2}px` });
    this.frame.classList.toggle('for-line', Boolean(only && isLine(only)));
    this.frame.classList.toggle('typing', this.edit !== null);
    if (!only) return;
    const edges: Edge[] = isLine(only) ? ['start', 'end'] : isText(only) ? ['w', 'e'] : ['nw', 'ne', 'sw', 'se'];
    for (const edge of edges) {
      const grip = document.createElement('i');
      grip.dataset.edge = edge;
      const left = edge === 'start' ? (only.w < 0 ? 100 : 0) : edge === 'end' ? (only.w < 0 ? 0 : 100) : edge.endsWith('w') ? 0 : 100;
      const top = edge === 'start' ? (only.h < 0 ? 100 : 0) : edge === 'end' ? (only.h < 0 ? 0 : 100) : edge.startsWith('n') ? 0 : edge.startsWith('s') ? 100 : 50;
      grip.style.left = `${left}%`;
      grip.style.top = `${top}%`;
      this.frame.append(grip);
    }
  }

  private hit(e: PointerEvent | MouseEvent): SheetThing | InkStroke | null {
    const id = (e.target as Element).closest<HTMLElement>('[data-thing]')?.dataset.thing;
    const { things, ink } = this.host.state();
    const thing = things.find((t) => t.id === id);
    if (thing) return thing;
    const { x, y } = this.host.point(e);
    for (const s of [...ink].reverse()) {
      const b = strokeBox(s);
      if (x < b.x - HIT || x > b.x + b.w + HIT || y < b.y - HIT || y > b.y + b.h + HIT) continue;
      for (let i = 0; i + 2 < s.points.length; i += 3) if (Math.hypot((s.points[i] as number) * SHEET - x, (s.points[i + 1] as number) * SHEET - y) < HIT) return s;
    }
    return null;
  }

  // ——— Мышь ———

  private down(e: PointerEvent): void {
    if (e.button !== 0 || this.pointer !== null) return;
    const target = e.target as Element;
    if (target.closest('button, a, input')) return;
    if (this.edit?.el.contains(target)) return;
    const grip = target.closest<HTMLElement>('[data-edge]');
    if (this.tool === 'pen' || this.tool === 'marker' || this.tool === 'eraser') {
      this.finishEdit();
      return;
    }
    // Палец в пустом месте листает лист, а не выделяет.
    const wasEditing = this.edit !== null;
    const at = this.host.point(e);
    if (grip) {
      const thing = this.chosen[0] as SheetThing;
      this.finishEdit();
      this.drag = { kind: 'resize', from: this.host.state(), edge: grip.dataset.edge as Edge, thing: this.host.state().things.find((t) => t.id === thing.id) ?? thing };
    } else {
      this.finishEdit();
      const found = this.hit(e);
      if (this.tool === 'text') {
        e.preventDefault();
        if (found && 'kind' in found && isText(found)) this.startEdit(found.id, e);
        else this.addText(at.x, at.y);
        return;
      }
      if (this.tool !== 'select') this.create(this.tool, at);
      else if (found) this.grab(found, at, e.shiftKey);
      else {
        if (!e.shiftKey) this.clearSelection();
        if (wasEditing || e.pointerType === 'touch') return;
        this.drag = { kind: 'band', ...at };
      }
    }
    e.preventDefault();
    this.pointer = e.pointerId;
    this.sheet.setPointerCapture(e.pointerId);
  }

  private grab(found: SheetThing | InkStroke, at: { x: number; y: number }, more: boolean): void {
    const thing = 'kind' in found;
    const had = thing ? this.selected.has(found.id) : this.strokes.has(found);
    const again = had && this.selected.size + this.strokes.size === 1;
    if (!had && !more) {
      this.selected.clear();
      this.strokes.clear();
    }
    if (had && more) {
      if (thing) this.selected.delete(found.id);
      else this.strokes.delete(found);
    } else if (thing) this.selected.add(found.id);
    else this.strokes.add(found);
    this.grips();
    this.host.changed();
    this.drag = { kind: 'move', from: this.host.state(), ...at, moved: false, again };
  }

  private create(shape: Shape, at: { x: number; y: number }): void {
    const from = this.host.state();
    const thing: SheetThing = { id: newId(), kind: 'shape', shape, x: at.x, y: at.y, w: 0, h: 0, color: this.color, width: 3, fill: false };
    this.drag = { kind: 'create', from, ...at, id: thing.id };
    this.host.preview({ ...from, things: [...from.things, thing] });
  }

  private move(e: PointerEvent): void {
    if (e.pointerId !== this.pointer || !this.drag) return;
    const { drag } = this;
    const at = this.host.point(e);
    if (drag.kind === 'band') {
      const box = between(drag, at);
      Object.assign(this.band.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px` });
      this.band.hidden = false;
      return;
    }
    if (drag.kind === 'move') {
      const dx = at.x - drag.x;
      const dy = at.y - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      this.host.preview(this.shifted(drag.from, dx, dy));
      return;
    }
    const next = drag.kind === 'create' ? sized({ ...(this.host.state().things.at(-1) as SheetThing), x: drag.x, y: drag.y, w: 0, h: 0 }, 'end', at, e.shiftKey) : sized(drag.thing, drag.edge, at, e.shiftKey);
    this.host.preview({ ...drag.from, things: drag.kind === 'create' ? [...drag.from.things, next] : drag.from.things.map((t) => (t.id === next.id ? next : t)) });
  }

  private up(e: PointerEvent): void {
    if (e.pointerId !== this.pointer) return;
    // Последнее движение перед отпусканием браузер мог не прислать.
    if (e.type === 'pointerup') this.move(e);
    this.pointer = null;
    const { drag } = this;
    this.drag = null;
    if (!drag) return;
    if (drag.kind === 'band') {
      const at = this.host.point(e);
      const box = between(drag, at);
      this.band.hidden = true;
      if (box.w + box.h < 6) return;
      const { things, ink } = this.host.state();
      for (const t of things) if (crosses(box, this.box(t))) this.selected.add(t.id);
      for (const s of ink) if (crosses(box, strokeBox(s))) this.strokes.add(s);
      this.grips();
      this.host.changed();
      return;
    }
    if (drag.kind === 'move') {
      if (drag.moved) this.host.commit(this.host.state(), drag.from);
      else if (drag.again && isText(this.chosen[0])) this.startEdit((this.chosen[0] as TextThing).id, e);
      return;
    }
    let state = this.host.state();
    if (drag.kind === 'create') {
      const thing = state.things.at(-1) as SheetThing;
      // Щелчок без протяжки — фигура обычного размера.
      if (Math.hypot(thing.w, thing.h) < 8) state = { ...state, things: [...drag.from.things, { ...thing, w: 160, h: isLine(thing) ? 0 : 100 }] };
      this.tool = 'select';
      this.sheet.dataset.tool = 'select';
      this.selected.clear();
      this.selected.add(thing.id);
    }
    this.host.commit(state, drag.from);
  }

  private double(e: MouseEvent): void {
    if (this.tool !== 'select' || this.edit || (e.target as Element).closest('button, .task')) return;
    const found = this.hit(e);
    if (found && 'kind' in found && isText(found)) this.startEdit(found.id, e);
    else if (!found) {
      const at = this.host.point(e);
      this.addText(at.x, at.y);
    }
  }

  private shifted(from: State, dx: number, dy: number): State {
    const strokes = new Map<InkStroke, InkStroke>();
    const old = [...this.strokes];
    // Выделение держится на самих штрихах; сдвинутый штрих — уже другой объект.
    const base = old.every((s) => from.ink.includes(s)) ? old : from.ink.filter((_, i) => this.strokes.has(this.host.state().ink[i] as InkStroke));
    for (const s of base) strokes.set(s, { ...s, points: s.points.map((v, i) => (i % 3 === 0 ? v + dx / SHEET : i % 3 === 1 ? v + dy / SHEET : v)) });
    const next = {
      ink: from.ink.map((s) => strokes.get(s) ?? s),
      things: from.things.map((t) => (this.selected.has(t.id) ? { ...t, x: t.x + dx, y: Math.max(0, t.y + dy) } : t)),
    };
    this.strokes = new Set(strokes.values());
    return next;
  }

  // ——— Правка кнопками и клавишами ———

  nudge(dx: number, dy: number): void {
    if (this.selected.size + this.strokes.size === 0) return;
    const before = this.host.state();
    this.host.commit(this.shifted(before, dx, dy), before);
  }

  remove(): void {
    if (this.edit) {
      const { id, before } = this.edit;
      this.edit = null;
      const now = this.host.state();
      this.host.commit({ ...now, things: now.things.filter((t) => t.id !== id) }, before);
      return;
    }
    if (this.selected.size + this.strokes.size === 0) return;
    const before = this.host.state();
    this.host.commit({ ink: before.ink.filter((s) => !this.strokes.has(s)), things: before.things.filter((t) => !this.selected.has(t.id)) }, before);
    this.host.changed();
  }

  copy(): boolean {
    const { ink, things } = this.host.state();
    const next = { ink: ink.filter((s) => this.strokes.has(s)), things: things.filter((t) => this.selected.has(t.id)) };
    if (next.ink.length + next.things.length === 0) return false;
    this.clipboard = next;
    this.pasted = 0;
    return true;
  }

  get canPaste(): boolean {
    return this.clipboard.ink.length + this.clipboard.things.length > 0;
  }

  forgetCopied(): void {
    this.clipboard = { ink: [], things: [] };
  }

  paste(): void {
    if (!this.canPaste) return;
    const before = this.host.state();
    this.pasted += 1;
    const by = this.pasted * 25;
    const things = this.clipboard.things.map((t) => ({ ...t, id: newId(), x: t.x + by, y: t.y + by }));
    const ink = this.clipboard.ink.map((s) => ({ ...s, points: s.points.map((v, i) => (i % 3 === 2 ? v : v + by / SHEET)) }));
    this.tool = 'select';
    this.sheet.dataset.tool = 'select';
    this.selected.clear();
    for (const t of things) this.selected.add(t.id);
    this.strokes = new Set(ink);
    this.host.commit({ ink: [...before.ink, ...ink], things: [...before.things, ...things] }, before);
    this.host.changed();
  }

  duplicate(): void {
    const kept = this.clipboard;
    if (this.copy()) this.paste();
    this.clipboard = kept;
  }

  /** Поставить готовую вещь и выделить её. */
  add(thing: SheetThing): void {
    this.finishEdit();
    const before = this.host.state();
    this.tool = 'select';
    this.sheet.dataset.tool = 'select';
    this.selected.clear();
    this.strokes.clear();
    this.selected.add(thing.id);
    this.host.commit({ ...before, things: [...before.things, thing] }, before);
    this.host.changed();
  }

  // ——— Текст ———

  addText(x: number, y: number, html = ''): void {
    const before = this.host.state();
    const left = Math.min(SHEET - 160, Math.max(10, x));
    const thing: SheetThing = { id: newId(), kind: 'text', x: left, y: Math.max(0, y - 16), w: Math.min(430, SHEET - 20 - left), h: 34, html, size: 24, color: this.color, font: 'print' };
    this.tool = 'select';
    this.sheet.dataset.tool = 'select';
    this.host.preview({ ...before, things: [...before.things, thing] });
    this.startEdit(thing.id, undefined, before);
  }

  startEdit(id: string, at?: { clientX: number; clientY: number }, before?: State): void {
    const node = this.nodes.get(id);
    if (!node || !isText(node.thing)) return;
    this.finishEdit();
    this.selected.clear();
    this.strokes.clear();
    this.selected.add(id);
    this.edit = { id, before: before ?? this.host.state(), el: node.el };
    node.el.classList.add('editing');
    const fields = node.thing.kind === 'table' ? [...node.el.querySelectorAll<HTMLElement>('td')] : [node.el];
    for (const f of fields) f.contentEditable = 'true';
    const under = at ? (document.elementFromPoint(at.clientX, at.clientY)?.closest('td') as HTMLElement | null) : null;
    const field = under && node.el.contains(under) ? under : (fields[0] as HTMLElement);
    field.focus({ preventScroll: true });
    const caret = at ? document.caretRangeFromPoint(at.clientX, at.clientY) : null;
    const range = caret && field.contains(caret.startContainer) ? caret : document.createRange();
    if (range !== caret) {
      range.selectNodeContents(field);
      range.collapse(false);
    }
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
    this.grips();
    this.host.changed();
  }

  /** Набор закончен: пустая надпись исчезает, остальное уходит в историю одним шагом. */
  finishEdit(): void {
    const { edit } = this;
    if (!edit) return;
    this.typed(true);
    this.edit = null;
    edit.el.classList.remove('editing');
    for (const f of [edit.el, ...edit.el.querySelectorAll<HTMLElement>('td')]) f.removeAttribute('contenteditable');
    if (edit.el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    getSelection()?.removeAllRanges();
    const now = this.host.state();
    const thing = now.things.find((t) => t.id === edit.id);
    const empty = thing?.kind === 'text' && !edit.el.textContent?.trim();
    const next = empty ? { ...now, things: now.things.filter((t) => t.id !== edit.id) } : now;
    const same = edit.before.things.find((t) => t.id === edit.id);
    if ((empty && !same) || JSON.stringify(same) === JSON.stringify(thing)) this.host.preview(empty ? edit.before : next);
    else this.host.commit(next, edit.before);
    this.grips();
    this.host.changed();
  }

  /** Набранное — в состояние листа: закрытое посреди слова окно ничего не теряет. */
  private typed(final = false): void {
    const { edit } = this;
    const now = this.host.state();
    const thing = now.things.find((t) => t.id === edit?.id);
    if (!edit || !isText(thing)) return;
    const html = (el: HTMLElement): string => (final ? cleanHtml(el.innerHTML) : el.innerHTML);
    const next: SheetThing =
      thing.kind === 'text' ? { ...thing, html: html(edit.el), h: edit.el.offsetHeight } : { ...thing, cells: [...edit.el.querySelectorAll('tr')].map((tr) => [...tr.querySelectorAll('td')].map(html)), h: edit.el.offsetHeight };
    this.host.preview({ ...now, things: now.things.map((t) => (t.id === thing.id ? next : t)) });
  }

  private key(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.finishEdit();
      return;
    }
    const cell = (e.target as Element).closest('td');
    if (e.key === 'Tab' && cell && this.edit) {
      e.preventDefault();
      const cells = [...this.edit.el.querySelectorAll<HTMLElement>('td')];
      const next = cells[cells.indexOf(cell) + (e.shiftKey ? -1 : 1)];
      if (next) next.focus();
      else if (!e.shiftKey) this.grid('row+');
      return;
    }
    if (e.key === 'Tab' && this.edit) {
      e.preventDefault();
      document.execCommand('insertText', false, '    ');
    }
  }

  private pasteText(e: ClipboardEvent): void {
    if (!this.edit) return;
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.some((f) => f.type.startsWith('image/'))) return;
    e.preventDefault();
    e.stopPropagation();
    const html = e.clipboardData?.getData('text/html');
    if (html) document.execCommand('insertHTML', false, withoutStyle(cleanHtml(html), 'font-size'));
    else document.execCommand('insertText', false, e.clipboardData?.getData('text/plain') ?? '');
  }

  /** Есть ли внутри надписи выделенный кусок: тогда формат ему, иначе всей надписи. */
  private get part(): boolean {
    const s = getSelection();
    return Boolean(this.edit && s && !s.isCollapsed && s.anchorNode && this.edit.el.contains(s.anchorNode));
  }

  /** Жирный, список, выравнивание… Без набора — на всю надпись. */
  command(name: string, value?: string): void {
    document.execCommand('styleWithCSS', false, 'true');
    if (this.edit) {
      document.execCommand(name, false, value);
      this.typed();
      this.host.changed();
      return;
    }
    for (const t of this.chosen.filter(isText)) {
      this.startEdit(t.id);
      const fields = t.kind === 'table' ? [...(this.element(t.id)?.querySelectorAll('td') ?? [])] : [this.element(t.id) as HTMLElement];
      for (const f of fields) {
        f.focus({ preventScroll: true });
        getSelection()?.selectAllChildren(f);
        document.execCommand(name, false, value);
      }
      this.finishEdit();
    }
  }

  isOn(name: string): boolean {
    return this.edit !== null && document.queryCommandState(name);
  }

  setColor(color: string): void {
    this.color = color;
    if (this.part) {
      this.command('foreColor', color);
      return;
    }
    this.change((t) => (isText(t) ? recolored(t, color) : t.kind === 'shape' ? { ...t, color } : t), (s) => ({ ...s, color }));
  }

  setSize(by: number): void {
    if (this.part && this.edit) {
      const at = getSelection()?.focusNode;
      const el = at instanceof Element ? at : at?.parentElement;
      const px = Math.round(Math.min(96, Math.max(12, (Number.parseFloat(getComputedStyle(el ?? this.edit.el).fontSize) || 24) + by)));
      // Своего размера у команды нет, только семь ступеней: седьмую подменяем нужной.
      document.execCommand('styleWithCSS', false, 'true');
      document.execCommand('fontSize', false, '7');
      this.edit.el.querySelectorAll<HTMLElement>('[style*="xxx-large"]').forEach((s) => (s.style.fontSize = `${px}px`));
      this.typed();
      this.host.changed();
      return;
    }
    this.change((t) => (t.kind === 'text' ? { ...t, size: clampSize(t.size + by), html: withoutStyle(t.html, 'font-size') } : t.kind === 'table' ? { ...t, size: clampSize(t.size + by) } : t));
  }

  change(edit: (t: SheetThing) => SheetThing, stroke?: (s: InkStroke) => InkStroke): void {
    const open = this.edit;
    const before = this.host.state();
    const ids = new Set(this.chosen.map((t) => t.id));
    if (ids.size + this.strokes.size === 0) return;
    const swapped = new Map(stroke ? [...this.strokes].map((s) => [s, stroke(s)] as const) : []);
    const next = { ink: before.ink.map((s) => swapped.get(s) ?? s), things: before.things.map((t) => (ids.has(t.id) ? edit(t) : t)) };
    if (stroke) this.strokes = new Set([...this.strokes].map((s) => swapped.get(s) ?? s));
    if (open) {
      // Набор продолжается: стили меняются на месте, курсор остаётся.
      const thing = next.things.find((t) => t.id === open.id);
      this.host.preview(next);
      if (thing?.kind === 'text' && (before.things.find((t) => t.id === open.id) as TextThing & { html?: string }).html !== thing.html) open.el.innerHTML = thing.html;
      this.grips();
    } else this.host.commit(next, before);
    this.host.changed();
  }

  grid(what: 'row+' | 'row-' | 'column+' | 'column-'): void {
    const cell = this.edit ? (getSelection()?.anchorNode?.parentElement?.closest('td') ?? document.activeElement?.closest('td')) : null;
    const editing = this.edit?.id;
    const row = cell ? (cell.parentElement as HTMLTableRowElement).rowIndex : Infinity;
    const column = cell ? cell.cellIndex : Infinity;
    this.finishEdit();
    this.change((t) => {
      if (t.kind !== 'table') return t;
      const cells = t.cells.map((r) => [...r]);
      const wide = cells[0]?.length ?? 1;
      if (what === 'row+') cells.splice(Math.min(cells.length, row + 1), 0, Array.from({ length: wide }, () => ''));
      else if (what === 'row-' && cells.length > 1) cells.splice(Math.min(cells.length - 1, row), 1);
      else if (what === 'column+' && wide < 12) for (const r of cells) r.splice(Math.min(wide, column + 1), 0, '');
      else if (what === 'column-' && wide > 1) for (const r of cells) r.splice(Math.min(wide - 1, column), 1);
      return { ...t, cells };
    });
    if (!editing) return;
    this.startEdit(editing);
    const rows = [...(this.element(editing)?.querySelectorAll('tr') ?? [])];
    const target = rows[Math.min(rows.length - 1, what === 'row+' ? row + 1 : row === Infinity ? 0 : row)];
    target?.querySelectorAll<HTMLElement>('td')[what === 'column+' ? column + 1 : what === 'row+' ? 0 : Math.max(0, Math.min((target.cells.length ?? 1) - 1, column))]?.focus();
  }
}

const clampSize = (n: number): number => Math.min(96, Math.max(12, n));

function recolored(t: TextThing, color: string): TextThing {
  return t.kind === 'text' ? { ...t, color, html: withoutStyle(t.html, 'color') } : { ...t, color, cells: t.cells.map((r) => r.map((c) => withoutStyle(c, 'color'))) };
}

function between(a: { x: number; y: number }, b: { x: number; y: number }): Box {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

const crosses = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Вещь после того, как её край или конец потянули в точку. */
export function sized(thing: SheetThing, edge: Edge, at: { x: number; y: number }, even: boolean): SheetThing {
  if (thing.kind === 'shape' && (thing.shape === 'line' || thing.shape === 'arrow' || edge === 'end')) {
    const line = thing.shape === 'line' || thing.shape === 'arrow';
    const [fx, fy] = edge === 'start' ? [thing.x + thing.w, thing.y + thing.h] : [thing.x, thing.y];
    let dx = at.x - fx;
    let dy = at.y - fy;
    if (even && line) {
      const turn = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12);
      const long = Math.hypot(dx, dy);
      [dx, dy] = [Math.cos(turn) * long, Math.sin(turn) * long];
    } else if (even) {
      const side = Math.max(Math.abs(dx), Math.abs(dy));
      [dx, dy] = [Math.sign(dx || 1) * side, Math.sign(dy || 1) * side];
    }
    return edge === 'start' ? { ...thing, x: fx + dx, y: fy + dy, w: -dx, h: -dy } : { ...thing, w: dx, h: dy };
  }
  if (edge === 'e') return { ...thing, w: Math.max(60, at.x - thing.x) };
  if (edge === 'w') {
    const right = thing.x + thing.w;
    const x = Math.min(right - 60, at.x);
    return { ...thing, x, w: right - x };
  }
  const box = { x: Math.min(thing.x, thing.x + thing.w), y: Math.min(thing.y, thing.y + thing.h), w: Math.abs(thing.w), h: Math.abs(thing.h) };
  const fx = edge.endsWith('w') ? box.x + box.w : box.x;
  const fy = edge.startsWith('n') ? box.y + box.h : box.y;
  let w = Math.max(16, Math.abs(at.x - fx));
  let h = Math.max(16, Math.abs(at.y - fy));
  if (thing.kind === 'image' || even) {
    const k = Math.max(w / (box.w || 1), h / (box.h || 1));
    [w, h] = [box.w * k, box.h * k];
  }
  return { ...thing, x: edge.endsWith('w') ? fx - w : fx, y: edge.startsWith('n') ? fy - h : fy, w, h };
}

export const nameOf = (t: SheetThing): string =>
  t.kind === 'image' ? T('картинка', 'picture') : t.kind === 'shape' ? { line: T('линия', 'line'), arrow: T('стрелка', 'arrow'), rect: T('прямоугольник', 'rectangle'), ellipse: T('овал', 'ellipse') }[t.shape] : t.kind === 'table' ? T('таблица', 'table') : T('надпись', 'text');
