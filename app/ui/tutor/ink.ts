/** Перо ученика: штрихи, ластик, строки для «посмотри на вторую строку». */

import { getStroke } from 'perfect-freehand';

import type { InkStroke } from '../../../jarvis/tutor/types';

/** Ширина листа в его собственных единицах: лист один и тот же в любом окне. */
export const SHEET = 1000;

export interface InkLine {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export function strokeBox(s: InkStroke): { x: number; y: number; w: number; h: number } {
  const { left, right, top, bottom } = box(s);
  return { x: left, y: top, w: right - left, h: bottom - top };
}

function box(s: InkStroke): InkLine {
  let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i + 2 < s.points.length; i += 3) {
    const x = (s.points[i] as number) * SHEET;
    const y = (s.points[i + 1] as number) * SHEET;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return { left, right, top, bottom };
}

/** Штрихи → строки: в строку идёт то, что по высоте стоит вровень. */
export function inkLines(strokes: readonly InkStroke[]): InkLine[] {
  const boxes = strokes.filter((s) => !s.marker).map(box).filter((b) => b.top < Infinity).sort((a, b) => a.top + a.bottom - b.top - b.bottom);
  const lines: InkLine[] = [];
  for (const b of boxes) {
    const middle = (b.top + b.bottom) / 2;
    const line = lines.find((l) => middle >= l.top - 6 && middle <= l.bottom + 6) ?? lines.find((l) => (l.top + l.bottom) / 2 >= b.top && (l.top + l.bottom) / 2 <= b.bottom && b.bottom - b.top < 110);
    if (!line) {
      lines.push({ ...b });
      continue;
    }
    line.left = Math.min(line.left, b.left);
    line.right = Math.max(line.right, b.right);
    // Высокая скобка или стрелка не должна склеить соседние строки.
    if (b.bottom - b.top < 70) {
      line.top = Math.min(line.top, b.top);
      line.bottom = Math.max(line.bottom, b.bottom);
    }
  }
  return lines.sort((a, b) => a.top - b.top);
}

export function strokePath(s: InkStroke, live = false): Path2D {
  const points: number[][] = [];
  for (let i = 0; i + 2 < s.points.length; i += 3) points.push([(s.points[i] as number) * SHEET, (s.points[i + 1] as number) * SHEET, s.points[i + 2] as number]);
  const outline = getStroke(points, { size: s.size, thinning: s.marker ? 0 : 0.55, smoothing: 0.55, streamline: 0.4, last: !live, simulatePressure: s.points[2] === 0.5 });
  const path = new Path2D();
  outline.forEach(([x, y], i) => {
    const [nx, ny] = outline[(i + 1) % outline.length] as [number, number];
    if (i === 0) path.moveTo(((x as number) + nx) / 2, ((y as number) + ny) / 2);
    else path.quadraticCurveTo(x as number, y as number, ((x as number) + nx) / 2, ((y as number) + ny) / 2);
  });
  path.closePath();
  return path;
}

export function fillStroke(c: CanvasRenderingContext2D, s: InkStroke, live = false, color = s.color): void {
  c.globalAlpha = s.marker ? 0.38 : 1;
  c.fillStyle = color;
  c.fill(strokePath(s, live));
  c.globalAlpha = 1;
}

type Point = [number, number];

function pointGap(p: Point, a: Point, b: Point): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const long = dx * dx + dy * dy;
  const t = long === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / long));
  return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]);
}

/** Расстояние между двумя отрезками; пересеклись — ноль. */
export function segmentGap(a: Point, b: Point, c: Point, d: Point): number {
  const side = (p: Point, q: Point, r: Point): number => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return 0;
  return Math.min(pointGap(a, c, d), pointGap(b, c, d), pointGap(c, a, b), pointGap(d, a, b));
}

/** Радиус ластика в единицах листа. */
const RUBBER = 18;

export function strokeTouched(s: InkStroke, from: Point, to: Point): boolean {
  const at = (i: number): Point => [(s.points[i] as number) * SHEET, (s.points[i + 1] as number) * SHEET];
  for (let i = 0; i + 2 < s.points.length; i += 3) if (segmentGap(at(Math.max(0, i - 3)), at(i), from, to) < RUBBER + s.size / 2) return true;
  return false;
}

export interface InkEvents {
  onPen(down: boolean): void;
  /** Чем сейчас водят по листу; ничем — перо молчит. */
  tool(): 'pen' | 'marker' | 'eraser' | null;
  /** Чернила поменялись; `before` — какими были до этого движения. */
  onChange(strokes: InkStroke[], before: InkStroke[]): void;
  /** Ластик прошёл отрезок листа: стёрлось ли что-нибудь, кроме чернил. */
  onErase(from: [number, number], to: [number, number], near: number): boolean;
}

export class InkLayer {
  strokes: InkStroke[] = [];
  color = '#1d7a52';
  size = 5;
  markerColor = '#ffcf3d';
  private live: InkStroke | null = null;
  private pointer: number | null = null;
  private readonly context: CanvasRenderingContext2D;
  private scale = 1;
  private frame = 0;
  private before: InkStroke[] | null = null;
  private rubber: { at: [number, number]; rubbed: boolean } | null = null;

  constructor(
    private readonly sheet: HTMLElement,
    private readonly canvas: HTMLCanvasElement,
    private readonly events: InkEvents,
  ) {
    this.context = canvas.getContext('2d') as CanvasRenderingContext2D;
    sheet.addEventListener('pointerdown', (e) => this.down(e));
    sheet.addEventListener('pointermove', (e) => this.move(e));
    for (const end of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) sheet.addEventListener(end, (e) => this.up(e as PointerEvent));
  }

  /** Лист стал другого размера на экране или вырос вниз. */
  resize(height: number, scale: number): void {
    this.scale = scale;
    const ratio = Math.min(2, window.devicePixelRatio || 1) * scale;
    this.canvas.width = Math.ceil(SHEET * ratio);
    this.canvas.height = Math.ceil(height * ratio);
    this.canvas.style.width = `${SHEET}px`;
    this.canvas.style.height = `${height}px`;
    this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.paint();
  }

  load(strokes: InkStroke[]): void {
    this.strokes = strokes;
    this.paint();
  }

  get bottom(): number {
    return Math.max(0, ...this.strokes.map(box).map((l) => l.bottom));
  }

  private changed(before: InkStroke[]): void {
    this.paint();
    this.events.onChange(this.strokes, before);
  }

  private at(e: PointerEvent): [number, number, number] {
    const rect = this.sheet.getBoundingClientRect();
    return [(e.clientX - rect.left) / this.scale / SHEET, (e.clientY - rect.top) / this.scale / SHEET, e.pointerType === 'pen' ? Math.max(0.05, e.pressure) : 0.5];
  }

  private down(e: PointerEvent): void {
    // Палец листает, кнопки на листе нажимаются.
    const tool = this.events.tool();
    if (!tool || e.button !== 0 || e.pointerType === 'touch' || this.pointer !== null || (e.target as HTMLElement).closest('button, a, input')) return;
    e.preventDefault();
    this.pointer = e.pointerId;
    this.sheet.setPointerCapture(e.pointerId);
    this.events.onPen(true);
    if (tool === 'eraser') {
      this.before = [...this.strokes];
      this.erase(e);
      return;
    }
    this.live = tool === 'marker' ? { color: this.markerColor, size: 26, marker: true, points: this.at(e) } : { color: this.color, size: this.size, points: this.at(e) };
    this.paintSoon();
  }

  private move(e: PointerEvent): void {
    if (e.pointerId !== this.pointer) return;
    if (this.before) {
      this.erase(e);
      return;
    }
    if (!this.live) return;
    for (const c of e.getCoalescedEvents?.() ?? [e]) this.live.points.push(...this.at(c));
    this.paintSoon();
  }

  private up(e: PointerEvent): void {
    if (e.pointerId !== this.pointer) return;
    this.pointer = null;
    this.events.onPen(false);
    if (this.before) {
      const { before, rubber } = this;
      this.before = null;
      this.rubber = null;
      if (rubber?.rubbed) this.changed(before);
      return;
    }
    if (!this.live) return;
    const live = this.live;
    this.live = null;
    if (live.points.length === 3) live.points.push((live.points[0] as number) + 0.0012, live.points[1] as number, 0.5);
    const before = this.strokes;
    this.strokes = [...this.strokes, { ...live, points: live.points.map((v) => Math.round(v * 1e5) / 1e5) }];
    this.changed(before);
  }

  /** Между двумя вестями о мыши рука проходит сантиметры: стирает весь отрезок, а не его концы. */
  private erase(e: PointerEvent): void {
    const [x, y] = this.at(e);
    const to: [number, number] = [x * SHEET, y * SHEET];
    const rubber = (this.rubber ??= { at: to, rubbed: false });
    const from = rubber.at;
    rubber.at = to;
    const left = this.strokes.filter((s) => !strokeTouched(s, from, to));
    const gone = left.length < this.strokes.length;
    if (gone) {
      this.strokes = left;
      this.paint();
    }
    if (this.events.onErase(from, to, RUBBER) || gone) rubber.rubbed = true;
  }

  private paintSoon(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.paint();
    });
  }

  private paint(): void {
    const { context: c } = this;
    c.save();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    c.restore();
    for (const s of this.strokes) fillStroke(c, s);
    if (this.live) fillStroke(c, this.live, true);
  }
}
