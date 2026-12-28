/** Лента над листом: слева инструменты, посередине настройки того, что в руках или выделено. */

import type { ThingFont } from '../../../jarvis/tutor/types';
import type { Board } from './board';
import { INK } from './drawings';
import type { Tool } from './things';
import { T } from './words';

const COLORS: Array<[string, string]> = [
  [INK.green, T('Зелёный', 'Green')],
  ['#26324e', T('Чёрный', 'Black')],
  ['#7a3fb5', T('Фиолетовый', 'Purple')],
  [INK.blue, T('Синий', 'Blue')],
  [INK.red, T('Красный', 'Red')],
  ['#c56a00', T('Оранжевый', 'Orange')],
];
const MARKERS: Array<[string, string]> = [
  ['#ffcf3d', T('Жёлтый', 'Yellow')],
  ['#7fdc9a', T('Зелёный', 'Green')],
  ['#ff9ecb', T('Розовый', 'Pink')],
  ['#8fd0ff', T('Голубой', 'Blue')],
];
const PENS = [3, 5, 9];
const LINES = [2, 3, 6];
const SYMBOLS = [...'√∑∫∞π±×÷≈≠≤≥→⇒∈∩∪∅μσλαβΔθ°²³½', 'x̄', 'ȳ'];
const FONTS: Array<[ThingFont, string]> = [
  ['print', T('Печатный', 'Print')],
  ['hand', T('От руки', 'Handwritten')],
  ['code', T('Код', 'Code')],
];

const ICONS: Record<string, string> = {
  select: 'M6 3.5l12 9.2-5.6.7 3.2 6-2.4 1.2-3.1-6.1L6 18.6z',
  pen: 'M4 20l1.2-4.6L16.6 4a1.8 1.8 0 0 1 2.6 0l.8.8a1.8 1.8 0 0 1 0 2.6L8.6 18.8zM14.5 6.2l3.3 3.3',
  marker: 'M8 14.5L16.5 4.6a1.6 1.6 0 0 1 2.3-.1l1.5 1.4a1.6 1.6 0 0 1 .1 2.3L11.5 17.6zM8 14.5l3.5 3.1-1.6 1.9H5.5zM3.5 21.5h12',
  eraser: 'M8.5 19.5h11M4.6 14.9l8.8-8.8a2 2 0 0 1 2.8 0l3 3a2 2 0 0 1 0 2.8l-7.6 7.6h-3l-4-4a.5.5 0 0 1 0-.6zM9.5 10l5.5 5.5',
  text: 'M5 7V4.5h14V7M12 4.5v15M9 19.5h6',
  line: 'M5 19L19 5',
  arrow: 'M5 19L19 5M10.5 5H19v8.5',
  rect: 'M4 6h16v12H4z',
  ellipse: 'M3.5 12a8.5 6 0 1 0 17 0a8.5 6 0 1 0-17 0',
  table: 'M4 5h16v14H4zM4 9.7h16M4 14.4h16M9.3 5v14M14.7 5v14',
  picture: 'M4 5h16v14H4zM4 16l4.5-4.5 4 4 2.5-2.5L20 17.5M15.2 9.2h.1',
  undo: 'M8 5L4 9l4 4M4.5 9H14a5.5 5.5 0 0 1 0 11H9',
  redo: 'M16 5l4 4-4 4M19.5 9H10a5.5 5.5 0 0 0 0 11h5',
  remove: 'M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7M10.3 10.5v5.5M13.7 10.5v5.5',
  copy: 'M8.5 8.5h11v11h-11zM15.5 8.5v-4h-11v11h4',
  bullets: 'M9.5 6.5H20M9.5 12H20M9.5 17.5H20M5 6.5h.1M5 12h.1M5 17.5h.1',
  numbers: 'M10 6.5H20M10 12H20M10 17.5H20M4 5l1.5-.8v4.6M4 15.8c0-1.7 2.6-1.5 2.6 0 0 1-2.6 2-2.6 3h2.7',
  left: 'M4 6h16M4 10h10M4 14h16M4 18h10',
  center: 'M4 6h16M7 10h10M4 14h16M7 18h10',
  right: 'M4 6h16M10 10h10M4 14h16M10 18h10',
  fill: 'M4 6h16v12H4zM4 14l8-8M4 18L16 6M9 18L20 7M15 18l5-5',
};

export function iconButton(name: string, title: string, onClick: () => void, className = 'tool'): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.title = title;
  b.setAttribute('aria-label', title.replace(/\s*\([^)]*\)$/u, ''));
  b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name] ?? name}"/></svg>`;
  b.addEventListener('click', onClick);
  return b;
}

export class Ribbon {
  private open: 'shapes' | 'table' | 'symbols' | 'colors' | null = null;
  private shape: Tool = 'line';
  private align = 0;
  private drawn = '';

  constructor(
    private readonly root: HTMLElement,
    private readonly board: Board,
    private readonly onPicture: () => void,
  ) {
    // Нажатие на ленту не должно забирать курсор из надписи.
    root.addEventListener('pointerdown', (e) => {
      if (!(e.target instanceof HTMLSelectElement)) e.preventDefault();
    });
    document.addEventListener('pointerdown', (e) => {
      if (this.open && !(e.target as Element).closest('.pop, .has-pop')) this.show(null);
    });
    this.draw();
  }

  private show(what: Ribbon['open']): void {
    this.open = this.open === what ? null : what;
    this.draw();
  }

  use(tool: Tool): void {
    this.open = null;
    if (['line', 'arrow', 'rect', 'ellipse'].includes(tool)) this.shape = tool;
    this.board.things.use(tool);
    this.draw();
  }

  /** Перерисовать, если есть что менять: во время набора это зовут на каждое движение курсора. */
  draw(): void {
    const { things } = this.board;
    const chosen = things.chosen;
    const key = JSON.stringify([this.open, things.current, this.shape, things.editing, things.chosenStrokes, chosen, this.board.canUndo, this.board.canRedo, this.board.pen.color, this.board.pen.size, this.board.pen.markerColor, things.color, this.align, ...['bold', 'italic', 'underline', 'superscript', 'subscript', 'insertUnorderedList', 'insertOrderedList'].map((n) => things.isOn(n))]);
    if (key === this.drawn) return;
    this.drawn = key;

    const tools = group('tools');
    const tool = (name: Tool, title: string): void => {
      const b = iconButton(name, title, () => this.use(name));
      b.setAttribute('aria-pressed', String(things.current === name));
      tools.append(b);
    };
    tool('select', T('Выделить и двигать (V)', 'Select and move (V)'));
    tool('pen', T('Ручка (P)', 'Pen (P)'));
    tool('marker', T('Маркер (M)', 'Highlighter (M)'));
    tool('eraser', T('Ластик (E)', 'Eraser (E)'));
    tool('text', T('Надпись (T)', 'Text box (T)'));
    const shapes = iconButton(this.shape, T('Линии и фигуры', 'Lines and shapes'), () => this.show('shapes'), 'tool has-pop');
    shapes.setAttribute('aria-pressed', String(things.current === this.shape));
    shapes.setAttribute('aria-expanded', String(this.open === 'shapes'));
    tools.append(wrap(shapes, this.open === 'shapes' && this.shapes()));
    const table = iconButton('table', T('Вставить таблицу', 'Insert a table'), () => this.show('table'), 'tool has-pop');
    table.setAttribute('aria-expanded', String(this.open === 'table'));
    tools.append(wrap(table, this.open === 'table' && this.tableSize()));
    tools.append(iconButton('picture', T('Вставить картинку', 'Insert a picture'), this.onPicture));

    const options = group('options');
    const text = chosen.length > 0 && chosen.every((t) => t.kind === 'text' || t.kind === 'table');
    if (things.current === 'pen') options.append(this.swatches(COLORS, this.board.pen.color, (c) => (this.board.pen.color = c)), this.widths(PENS, this.board.pen.size, (n) => (this.board.pen.size = n)));
    else if (things.current === 'marker') options.append(this.swatches(MARKERS, this.board.pen.markerColor, (c) => (this.board.pen.markerColor = c)));
    else if (things.current === 'eraser') options.append(hint(T('Веди по штриху, чтобы стереть его', 'Drag over a stroke to erase it')));
    else if (things.current === 'text') options.append(this.swatches(COLORS, things.color, (c) => (things.color = c)), hint(T('Щёлкни на листе, где писать', 'Click on the sheet to type')));
    else if (things.current !== 'select') options.append(this.swatches(COLORS, things.color, (c) => (things.color = c)), hint(T('Протяни мышкой по листу', 'Drag on the sheet')));
    else if (text) this.textOptions(options);
    else if (chosen.length + things.chosenStrokes > 0) this.thingOptions(options);
    else options.append(hint(T('Щелчок выделяет, двойной по пустому месту начинает надпись', 'Click to select, double-click an empty spot to type')));

    const history = group('history');
    const undo = iconButton('undo', T('Отменить (Ctrl+Z)', 'Undo (Ctrl+Z)'), () => this.board.undo());
    undo.disabled = !this.board.canUndo;
    const redo = iconButton('redo', T('Вернуть (Ctrl+Y)', 'Redo (Ctrl+Y)'), () => this.board.redo());
    redo.disabled = !this.board.canRedo;
    history.append(undo, redo);
    this.root.replaceChildren(tools, options, history);
  }

  private swatches(list: Array<[string, string]>, now: string, pick: (color: string) => void): HTMLElement {
    const box = group('swatches');
    for (const [color, name] of list) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.title = name;
      b.setAttribute('aria-label', name);
      b.setAttribute('aria-pressed', String(color === now));
      b.style.setProperty('--c', color);
      b.addEventListener('click', () => {
        pick(color);
        this.open = null;
        this.draw();
      });
      box.append(b);
    }
    return box;
  }

  private widths(list: number[], now: number, pick: (n: number) => void): HTMLElement {
    const box = group('widths');
    const names = [T('Тонко', 'Thin'), T('Средне', 'Medium'), T('Толсто', 'Thick')];
    list.forEach((n, i) => {
      const b = iconButton('M4 15C8 7 15 18 20 9', names[i] as string, () => {
        pick(n);
        this.draw();
      });
      (b.querySelector('path') as SVGPathElement).style.strokeWidth = String([1.4, 2.8, 4.8][i]);
      b.setAttribute('aria-pressed', String(n === now));
      box.append(b);
    });
    return box;
  }

  private textOptions(box: HTMLElement): void {
    const { things } = this.board;
    const [first] = things.chosen;
    if (first?.kind !== 'text' && first?.kind !== 'table') return;
    const font = document.createElement('select');
    font.title = T('Шрифт', 'Font');
    for (const [id, name] of FONTS) font.add(new Option(name, id, false, id === first.font));
    font.addEventListener('change', () => things.change((t) => (t.kind === 'text' || t.kind === 'table' ? { ...t, font: font.value as ThingFont } : t)));
    const letter = (label: string, title: string, command: string, className: string): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `tool letter ${className}`;
      b.innerHTML = label;
      b.title = title;
      b.setAttribute('aria-label', title.replace(/\s*\([^)]*\)$/u, ''));
      b.setAttribute('aria-pressed', String(things.isOn(command)));
      b.addEventListener('click', () => things.command(command));
      return b;
    };
    const smaller = letterButton('A−', T('Мельче', 'Smaller'), () => things.setSize(-3));
    const bigger = letterButton('A+', T('Крупнее', 'Bigger'), () => things.setSize(3));
    const color = document.createElement('button');
    color.type = 'button';
    color.className = 'tool has-pop';
    color.title = T('Цвет текста', 'Text colour');
    color.setAttribute('aria-label', color.title);
    color.innerHTML = `<span class="ink-dot" style="--c:${first.color}"></span>`;
    color.addEventListener('click', () => this.show('colors'));
    const symbols = letterButton('√x', T('Символы', 'Symbols'), () => this.show('symbols'));
    symbols.classList.add('has-pop');
    const aligns: Array<[string, string]> = [
      ['left', 'justifyLeft'],
      ['center', 'justifyCenter'],
      ['right', 'justifyRight'],
    ];
    const align = iconButton((aligns[this.align] as [string, string])[0], T('Выравнивание', 'Alignment'), () => {
      this.align = (this.align + 1) % 3;
      things.command((aligns[this.align] as [string, string])[1]);
      this.draw();
    });
    const pop = group('swatches');
    pop.append(...this.swatches(COLORS, first.color, (c) => things.setColor(c)).childNodes);
    const table = first.kind === 'table';
    font.className = 'extra';
    if (!table) box.append(font);
    box.append(
      smaller,
      bigger,
      letter('<b>Ж</b>', T('Жирный (Ctrl+B)', 'Bold (Ctrl+B)'), 'bold', ''),
      ...(table
        ? []
        : [
            letter('<i>К</i>', T('Курсив (Ctrl+I)', 'Italic (Ctrl+I)'), 'italic', ''),
            letter('<u>Ч</u>', T('Подчёркнутый (Ctrl+U)', 'Underline (Ctrl+U)'), 'underline', 'extra'),
            letter('x<sup>2</sup>', T('Степень', 'Superscript'), 'superscript', ''),
            letter('x<sub>i</sub>', T('Индекс', 'Subscript'), 'subscript', ''),
          ]),
      wrap(color, this.open === 'colors' && pop),
      wrap(symbols, this.open === 'symbols' && this.symbols()),
    );
    const list = iconButton('bullets', T('Список', 'Bulleted list'), () => things.command('insertUnorderedList'));
    list.setAttribute('aria-pressed', String(things.isOn('insertUnorderedList')));
    const numbered = iconButton('numbers', T('Нумерованный список', 'Numbered list'), () => things.command('insertOrderedList'));
    numbered.setAttribute('aria-pressed', String(things.isOn('insertOrderedList')));
    numbered.classList.add('extra');
    align.classList.add('extra');
    if (!table) box.append(list, numbered);
    box.append(align);
    if (table) {
      box.append(
        letterButton(T('+ ряд', '+ row'), T('Добавить ряд', 'Add a row'), () => things.grid('row+')),
        letterButton(T('− ряд', '− row'), T('Убрать ряд', 'Remove a row'), () => things.grid('row-')),
        letterButton(T('+ стб', '+ col'), T('Добавить столбец', 'Add a column'), () => things.grid('column+')),
        letterButton(T('− стб', '− col'), T('Убрать столбец', 'Remove a column'), () => things.grid('column-')),
      );
    }
    this.common(box);
  }

  private thingOptions(box: HTMLElement): void {
    const { things } = this.board;
    const shape = things.chosen.find((t) => t.kind === 'shape');
    if (shape || things.chosenStrokes > 0) box.append(this.swatches(COLORS, shape?.kind === 'shape' ? shape.color : '', (c) => things.setColor(c)));
    if (shape?.kind === 'shape') {
      box.append(this.widths(LINES, shape.width, (width) => things.change((t) => (t.kind === 'shape' ? { ...t, width } : t))));
      if (shape.shape === 'rect' || shape.shape === 'ellipse') {
        const fill = iconButton('fill', T('Заштриховать', 'Hatch'), () => things.change((t) => (t.kind === 'shape' ? { ...t, fill: !shape.fill } : t)));
        fill.setAttribute('aria-pressed', String(shape.fill));
        box.append(fill);
      }
    }
    this.common(box);
  }

  private common(box: HTMLElement): void {
    const { things } = this.board;
    box.append(iconButton('copy', T('Сделать копию (Ctrl+D)', 'Duplicate (Ctrl+D)'), () => things.duplicate()), iconButton('remove', T('Удалить (Delete)', 'Delete (Delete)'), () => things.remove()));
  }

  private shapes(): HTMLElement {
    const pop = group('');
    for (const [name, title] of [['line', T('Линия', 'Line')], ['arrow', T('Стрелка', 'Arrow')], ['rect', T('Прямоугольник', 'Rectangle')], ['ellipse', T('Овал', 'Ellipse')]] as Array<[Tool, string]>) pop.append(iconButton(name, title, () => this.use(name)));
    return pop;
  }

  private tableSize(): HTMLElement {
    const pop = group('table-size');
    const words = document.createElement('span');
    const cells: HTMLButtonElement[] = [];
    const light = (rows: number, columns: number): void => {
      cells.forEach((c, i) => c.classList.toggle('on', Math.floor(i / 6) < rows && i % 6 < columns));
      words.textContent = `${columns} × ${rows}`;
    };
    for (let i = 0; i < 36; i += 1) {
      const [rows, columns] = [Math.floor(i / 6) + 1, (i % 6) + 1];
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('aria-label', T(`${columns} столбцов, ${rows} рядов`, `${columns} columns, ${rows} rows`));
      b.addEventListener('pointerenter', () => light(rows, columns));
      b.addEventListener('focus', () => light(rows, columns));
      b.addEventListener('click', () => {
        this.open = null;
        this.board.addTable(rows, columns);
        this.draw();
      });
      cells.push(b);
      pop.append(b);
    }
    pop.append(words);
    light(3, 3);
    return pop;
  }

  private symbols(): HTMLElement {
    const pop = group('symbols');
    for (const s of SYMBOLS) pop.append(letterButton(s, s, () => this.board.things.command('insertText', s)));
    return pop;
  }
}

function group(name: string): HTMLElement {
  const el = document.createElement('div');
  el.className = `group ${name}`;
  return el;
}

function wrap(b: HTMLElement, pop: HTMLElement | false): HTMLElement {
  const el = document.createElement('span');
  el.className = 'holder';
  el.append(b);
  if (pop) {
    pop.classList.add('pop');
    el.append(pop);
  }
  return el;
}

function letterButton(label: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'tool letter';
  b.textContent = label;
  b.title = title;
  b.setAttribute('aria-label', title);
  b.addEventListener('click', onClick);
  return b;
}

function hint(text: string): HTMLElement {
  const el = document.createElement('span');
  el.className = 'tip';
  el.textContent = text;
  return el;
}
