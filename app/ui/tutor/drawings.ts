/** Рисунки репетитора: графики, диаграммы, схемы — от руки, но по точным числам. */

import rough from 'roughjs';

import type { ChartSpec, SchemeSpec } from '../../../jarvis/tutor/script';
import type { PlotView, SheetThing, Verdict } from '../../../jarvis/tutor/types';

export const INK = { blue: '#1d3a9e', red: '#d02c37', green: '#1d7a52', pencil: '#5b6478', amber: '#c98a10' } as const;
const SVG = 'http://www.w3.org/2000/svg';
const CURVES = [INK.blue, INK.red, INK.green, INK.amber];

export function svg(width: number, height: number): SVGSVGElement {
  const el = document.createElementNS(SVG, 'svg');
  el.setAttribute('viewBox', `0 0 ${width} ${height}`);
  el.setAttribute('width', String(width));
  el.setAttribute('height', String(height));
  return el;
}

function label(parent: SVGElement, x: number, y: number, text: string, options: { size?: number; anchor?: 'start' | 'middle' | 'end'; color?: string; bold?: boolean } = {}): SVGTextElement {
  const el = document.createElementNS(SVG, 'text');
  el.setAttribute('x', String(x));
  el.setAttribute('y', String(y));
  el.setAttribute('font-size', String(options.size ?? 24));
  el.setAttribute('text-anchor', options.anchor ?? 'middle');
  el.setAttribute('fill', options.color ?? INK.pencil);
  if (options.bold) el.setAttribute('font-weight', '700');
  el.setAttribute('class', 'hand');
  el.textContent = text;
  parent.appendChild(el);
  return el;
}

function path(parent: SVGElement, d: string, stroke: string, width = 2.4, dash?: string): SVGPathElement {
  const el = document.createElementNS(SVG, 'path');
  el.setAttribute('d', d);
  el.setAttribute('fill', 'none');
  el.setAttribute('stroke', stroke);
  el.setAttribute('stroke-width', String(width));
  el.setAttribute('stroke-linecap', 'round');
  el.setAttribute('stroke-linejoin', 'round');
  if (dash) {
    el.setAttribute('stroke-dasharray', dash);
    el.dataset.dash = dash;
  }
  parent.appendChild(el);
  return el;
}

/** Круглый шаг делений: 1, 2, 5 × 10ⁿ. */
export function ticks(from: number, to: number, about = 6): number[] {
  const span = to - from;
  if (!(span > 0) || !Number.isFinite(span)) return [];
  const raw = span / about;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 5, 10].find((m) => m * power >= raw) ?? 10) * power;
  const out: number[] = [];
  for (let v = Math.ceil(from / step - 1e-9) * step; v <= to + step * 1e-6; v += step) out.push(Math.abs(v) < step * 1e-6 ? 0 : Number(v.toPrecision(10)));
  return out;
}

export function shown(value: number): string {
  if (value !== 0 && (Math.abs(value) >= 1e6 || Math.abs(value) < 1e-3)) return value.toExponential(1).replace('.', ',');
  return String(Number(value.toFixed(3))).replace('.', ',').replace('-', '−');
}

export function drawPlot(view: PlotView): SVGSVGElement {
  const width = 640;
  const height = 400;
  const pad = { left: 62, right: 26, top: view.title ? 48 : 22, bottom: 52 };
  const el = svg(width, height);
  const r = rough.svg(el);
  const [x0, x1] = view.x;
  const [y0, y1] = view.y;
  const X = (v: number): number => pad.left + ((v - x0) / (x1 - x0)) * (width - pad.left - pad.right);
  const Y = (v: number): number => height - pad.bottom - ((v - y0) / (y1 - y0)) * (height - pad.top - pad.bottom);
  const inside = (y: number): boolean => y >= y0 && y <= y1;
  if (view.title) label(el, width / 2, 28, view.title, { size: 27, color: INK.blue, bold: true });

  if (view.area && view.area.length > 1) {
    const clamp = (y: number): number => Math.min(y1, Math.max(y0, y));
    const base = Y(clamp(0));
    const points: Array<[number, number]> = [[X((view.area[0] as [number, number])[0]), base], ...view.area.map(([x, y]): [number, number] => [X(x), Y(clamp(y))]), [X((view.area.at(-1) as [number, number])[0]), base]];
    el.appendChild(r.polygon(points, { stroke: 'none', fill: 'rgba(29,58,158,.35)', fillStyle: 'hachure', hachureGap: 9, fillWeight: 1.4, roughness: 1.2 }));
  }

  const axisX = Y(Math.min(y1, Math.max(y0, 0)));
  const axisY = X(Math.min(x1, Math.max(x0, 0)));
  const axis = { stroke: INK.pencil, strokeWidth: 1.8, roughness: 0.8, bowing: 0.6 };
  el.appendChild(r.line(pad.left - 6, axisX, width - pad.right + 8, axisX, axis));
  el.appendChild(r.line(axisY, height - pad.bottom + 6, axisY, pad.top - 8, axis));
  path(el, `M${width - pad.right} ${axisX - 6}l9 6l-9 6`, INK.pencil, 1.8);
  path(el, `M${axisY - 6} ${pad.top}l6 -9l6 9`, INK.pencil, 1.8);
  for (const t of ticks(x0, x1, 7)) {
    if (Math.abs(X(t) - axisY) < 4) continue;
    path(el, `M${X(t)} ${axisX - 4}v8`, INK.pencil, 1.4);
    label(el, X(t), Math.min(height - pad.bottom + 28, axisX + 26), shown(t), { size: 20 });
  }
  for (const t of ticks(y0, y1, 5)) {
    if (Math.abs(Y(t) - axisX) < 4) continue;
    path(el, `M${axisY - 4} ${Y(t)}h8`, INK.pencil, 1.4);
    label(el, axisY - 9, Y(t) + 6, shown(t), { size: 20, anchor: 'end' });
  }
  if (view.xLabel) label(el, width - pad.right, axisX > height - pad.bottom - 30 ? height - 6 : axisX - 12, view.xLabel, { anchor: 'end', size: 22 });
  if (view.yLabel) label(el, axisY + 12, pad.top + 6, view.yLabel, { anchor: 'start', size: 22 });

  view.curves.forEach((curve, i) => {
    const color = CURVES[i % CURVES.length] as string;
    let d = '';
    let pen = false;
    let last: [number, number] | null = null;
    for (const [x, y] of curve.points) {
      if (y === null || !inside(y)) {
        pen = false;
        continue;
      }
      d += `${pen ? 'L' : 'M'}${X(x).toFixed(1)} ${Y(y).toFixed(1)}`;
      pen = true;
      last = [X(x), Y(y)];
    }
    if (d) path(el, d, color, 3, curve.dash ? '9 8' : undefined);
    if (curve.label && last) label(el, Math.min(last[0] - 6, width - 60), Math.max(pad.top + 4, last[1] - 14), curve.label, { color, anchor: 'end', size: 25, bold: true });
  });
  for (const p of view.points) {
    if (p.x < x0 || p.x > x1 || !inside(p.y)) continue;
    el.appendChild(r.circle(X(p.x), Y(p.y), 13, { stroke: INK.red, fill: INK.red, fillStyle: 'solid', roughness: 0.7 }));
    if (p.label) label(el, X(p.x) + 13, Y(p.y) - 11, p.label, { anchor: X(p.x) > width - 130 ? 'end' : 'start', color: INK.red, size: 23, bold: true });
  }
  return el;
}

export function drawChart(spec: ChartSpec): SVGSVGElement {
  return spec.type === 'pie' ? pie(spec) : bars(spec);
}

function pie(spec: ChartSpec): SVGSVGElement {
  const el = svg(560, 320);
  const r = rough.svg(el);
  const total = spec.values.reduce((a, b) => a + Math.max(0, b), 0) || 1;
  if (spec.title) label(el, 280, 28, spec.title, { size: 27, color: INK.blue, bold: true });
  const fills = ['rgba(29,58,158,.5)', 'rgba(208,44,55,.45)', 'rgba(29,122,82,.45)', 'rgba(201,138,16,.5)', 'rgba(91,100,120,.45)'];
  let at = -Math.PI / 2;
  spec.values.forEach((value, i) => {
    const to = at + (Math.max(0, value) / total) * Math.PI * 2;
    el.appendChild(r.arc(160, 178, 230, 230, at, to, true, { stroke: INK.blue, strokeWidth: 1.8, fill: fills[i % fills.length], fillStyle: spec.accent?.includes(i) ? 'cross-hatch' : 'hachure', hachureAngle: 20 + i * 37, roughness: 1 }));
    el.appendChild(r.rectangle(310, 70 + i * 34, 20, 20, { stroke: INK.blue, fill: fills[i % fills.length], fillStyle: 'hachure', hachureAngle: 20 + i * 37, roughness: 0.8 }));
    label(el, 342, 88 + i * 34, `${spec.labels?.[i] ?? ''}  ${shown((value / total) * 100)}%`, { anchor: 'start', size: 23 });
    at = to;
  });
  return el;
}

function bars(spec: ChartSpec): SVGSVGElement {
  const count = spec.values.length;
  const width = Math.min(860, Math.max(420, 110 + count * 74));
  const height = 360;
  const pad = { left: 66, right: 20, top: spec.title ? 50 : 24, bottom: spec.xLabel ? 80 : 54 };
  const el = svg(width, height);
  const r = rough.svg(el);
  const high = Math.max(0, ...spec.values);
  const low = Math.min(0, ...spec.values);
  const span = (high - low || 1) * 1.12;
  const Y = (v: number): number => height - pad.bottom - ((v - low) / span) * (height - pad.top - pad.bottom);
  const slot = (width - pad.left - pad.right) / Math.max(1, count);
  const at = (i: number): number => pad.left + slot * (i + 0.5);
  if (spec.title) label(el, width / 2, 28, spec.title, { size: 27, color: INK.blue, bold: true });
  for (const t of ticks(low, low + span, 4)) {
    path(el, `M${pad.left} ${Y(t)}H${width - pad.right}`, 'rgba(91,100,120,.28)', 1);
    label(el, pad.left - 10, Y(t) + 6, shown(t), { anchor: 'end', size: 20 });
  }
  if (spec.type === 'line') {
    path(el, spec.values.map((v, i) => `${i ? 'L' : 'M'}${at(i)} ${Y(v)}`).join(''), INK.blue, 3);
  }
  spec.values.forEach((v, i) => {
    const accent = spec.accent?.includes(i);
    const color = accent ? INK.red : INK.blue;
    if (spec.type === 'line') el.appendChild(r.circle(at(i), Y(v), 11, { stroke: color, fill: color, fillStyle: 'solid', roughness: 0.6 }));
    else if (spec.type === 'dots') for (let k = 0; k < Math.min(40, Math.round(v)); k += 1) el.appendChild(r.circle(at(i), Y(low) - 9 - k * Math.min(17, (Y(low) - pad.top) / Math.max(1, high)), 12, { stroke: color, fill: color, fillStyle: 'solid', roughness: 0.6 }));
    else {
      const gap = spec.type === 'hist' ? 0 : slot * 0.2;
      const top = Math.min(Y(v), Y(0));
      el.appendChild(r.rectangle(at(i) - slot / 2 + gap, top, slot - gap * 2, Math.max(2, Math.abs(Y(v) - Y(0))), { stroke: color, strokeWidth: 1.9, fill: accent ? 'rgba(208,44,55,.5)' : 'rgba(29,58,158,.42)', fillStyle: 'hachure', hachureGap: 8, hachureAngle: accent ? -41 : 41, roughness: 1.1 }));
      label(el, at(i), top - 9, shown(v), { size: 22, color, bold: accent });
    }
    const name = spec.labels?.[i];
    if (name) label(el, at(i), height - pad.bottom + 28, name.length > 14 ? `${name.slice(0, 13)}…` : name, { size: Math.min(22, (slot / Math.max(4, Math.min(14, name.length))) * 2.1) });
  });
  el.appendChild(r.line(pad.left - 4, Y(0), width - pad.right, Y(0), { stroke: INK.pencil, strokeWidth: 1.8, roughness: 0.7 }));
  if (spec.xLabel) label(el, (pad.left + width) / 2, height - 14, spec.xLabel, { size: 23 });
  if (spec.yLabel) label(el, 10, pad.top - 8, spec.yLabel, { size: 22, anchor: 'start' });
  return el;
}

/** Схема: узлы по слоям — чем дальше от начала, тем дальше по ходу стрелок. */
export function drawScheme(spec: SchemeSpec): SVGSVGElement {
  const nodes = spec.nodes.slice(0, 14);
  const known = new Set(nodes.map((n) => n.id));
  const edges = spec.edges.filter((e) => known.has(e.from) && known.has(e.to) && e.from !== e.to);
  const layer = new Map(nodes.map((n) => [n.id, 0]));
  // Столько проходов, сколько узлов: круг не раскрутит слои до бесконечности.
  for (let i = 1; i < nodes.length; i += 1) for (const e of edges) if ((layer.get(e.to) ?? 0) <= (layer.get(e.from) ?? 0) && (layer.get(e.from) ?? 0) + 1 < nodes.length) layer.set(e.to, (layer.get(e.from) ?? 0) + 1);
  const used = [...new Set(nodes.map((n) => layer.get(n.id) ?? 0))].sort((a, b) => a - b);
  const rows = used.map((l) => nodes.filter((n) => layer.get(n.id) === l));
  const wrap = (text: string): string[] => {
    const lines: string[] = [];
    for (const word of text.split(/\s+/u)) {
      const last = lines.at(-1);
      if (last !== undefined && `${last} ${word}`.length <= 17) lines[lines.length - 1] = `${last} ${word}`;
      else lines.push(word);
    }
    return lines.slice(0, 4);
  };
  const size = new Map(nodes.map((n) => {
    const lines = wrap(n.text);
    return [n.id, { lines, w: Math.max(74, Math.max(...lines.map((l) => l.length)) * 11.5 + 30), h: lines.length * 27 + 20 }] as const;
  }));
  const across = spec.dir === 'LR' || (spec.dir === undefined && rows.length <= 4 && rows.every((row) => row.length <= 3));
  const gap = { along: edges.some((e) => e.text) ? 92 : 58, side: 26 };
  const of = (id: string): { lines: string[]; w: number; h: number } => size.get(id) as { lines: string[]; w: number; h: number };
  const thick = rows.map((row) => Math.max(...row.map((n) => (across ? of(n.id).w : of(n.id).h))));
  const long = rows.map((row) => row.reduce((sum, n) => sum + (across ? of(n.id).h : of(n.id).w) + gap.side, -gap.side));
  const side = Math.max(...long);
  const along = thick.reduce((a, b) => a + b + gap.along, -gap.along);
  const top = spec.title ? 44 : 10;
  const width = (across ? along : side) + 20;
  const height = (across ? side : along) + top + 14;
  const el = svg(width, height);
  const r = rough.svg(el);
  if (spec.title) label(el, width / 2, 28, spec.title, { size: 27, color: INK.blue, bold: true });
  const place = new Map<string, { x: number; y: number }>();
  let offset = 0;
  rows.forEach((row, i) => {
    let s = (side - (long[i] as number)) / 2;
    for (const n of row) {
      const box = of(n.id);
      const middle = offset + (thick[i] as number) / 2;
      place.set(n.id, across ? { x: 10 + middle, y: top + s + box.h / 2 } : { x: 10 + s + box.w / 2, y: top + middle });
      s += (across ? box.h : box.w) + gap.side;
    }
    offset += (thick[i] as number) + gap.along;
  });
  for (const e of edges) {
    const a = place.get(e.from) as { x: number; y: number };
    const b = place.get(e.to) as { x: number; y: number };
    const from = edgeOf(a, b, of(e.from));
    const to = edgeOf(b, a, of(e.to), 7);
    const bend = { x: (from.x + to.x) / 2 - (to.y - from.y) * 0.08, y: (from.y + to.y) / 2 + (to.x - from.x) * 0.08 };
    path(el, `M${from.x} ${from.y}Q${bend.x} ${bend.y} ${to.x} ${to.y}`, INK.pencil, 2.2);
    const angle = Math.atan2(to.y - bend.y, to.x - bend.x);
    path(el, `M${to.x - 12 * Math.cos(angle - 0.45)} ${to.y - 12 * Math.sin(angle - 0.45)}L${to.x} ${to.y}L${to.x - 12 * Math.cos(angle + 0.45)} ${to.y - 12 * Math.sin(angle + 0.45)}`, INK.pencil, 2.2);
    if (e.text) label(el, bend.x, bend.y - 7, e.text, { size: 20, color: INK.red });
  }
  for (const n of nodes) {
    const at = place.get(n.id) as { x: number; y: number };
    const { w, h, lines } = of(n.id);
    el.appendChild(r.rectangle(at.x - w / 2, at.y - h / 2, w, h, { stroke: n.accent ? INK.red : INK.blue, strokeWidth: 2.1, roughness: 1.1, fill: n.accent ? 'rgba(208,44,55,.1)' : 'rgba(255,255,255,.75)', fillStyle: 'solid' }));
    lines.forEach((line, i) => label(el, at.x, at.y - h / 2 + 29 + i * 27, line, { color: n.accent ? INK.red : INK.blue, size: 25 }));
  }
  return el;
}

function edgeOf(from: { x: number; y: number }, to: { x: number; y: number }, box: { w: number; h: number }, gap = 3): { x: number; y: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const scale = Math.min(Math.abs(dx) < 0.01 ? Infinity : (box.w / 2 + gap) / Math.abs(dx), Math.abs(dy) < 0.01 ? Infinity : (box.h / 2 + gap) / Math.abs(dy));
  return { x: from.x + dx * scale, y: from.y + dy * scale };
}

export type MarkShape = 'circle' | 'underline' | 'highlight' | 'box' | 'cross';

/** Пометка вокруг прямоугольника — в координатах листа. */
export interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

const MARK_INK: Record<MarkShape, string> = { circle: INK.amber, box: INK.amber, underline: INK.blue, highlight: INK.amber, cross: INK.red };

/** Красным отмечена только ошибка. `rows` — строки текста: подчёркивается каждая, а не край всего абзаца. */
export function drawMark(shape: MarkShape, rows: readonly Area[], color: string = MARK_INK[shape]): SVGSVGElement {
  const m = 16;
  const [x, y] = [Math.min(...rows.map((r) => r.x)), Math.min(...rows.map((r) => r.y))];
  const box: Area = { x, y, w: Math.max(...rows.map((r) => r.x + r.w)) - x, h: Math.max(...rows.map((r) => r.y + r.h)) - y };
  const el = svg(box.w + m * 2, box.h + m * 2);
  el.style.left = `${box.x - m}px`;
  el.style.top = `${box.y - m}px`;
  el.classList.add('mark', shape);
  const r = rough.svg(el);
  const pen = { stroke: color, strokeWidth: 2.8, roughness: 1.5, bowing: 1.4 };
  const { w, h } = box;
  if (shape === 'circle') el.appendChild(r.ellipse(m + w / 2, m + h / 2, w + 22, h + 16, pen));
  else if (shape === 'box') el.appendChild(r.rectangle(m - 7, m - 4, w + 14, h + 8, pen));
  else if (shape === 'underline' || shape === 'highlight') {
    for (const row of rows) {
      const [left, top] = [m + row.x - x, m + row.y - y];
      if (shape === 'underline') el.appendChild(r.line(left - 3, top + row.h + 3, left + row.w + 3, top + row.h + 2, pen));
      else path(el, `M${left - 2} ${top + row.h * 0.55}H${left + row.w + 2}`, 'rgba(255,205,60,.55)', Math.max(14, row.h * 0.72));
    }
  }
  else {
    el.appendChild(r.line(m, m + 2, m + w, m + h - 2, pen));
    el.appendChild(r.line(m + w, m + 2, m, m + h - 2, pen));
  }
  return el;
}

/** Галочка, крестик или волна «почти». */
export function drawSign(verdict: Verdict, scale = 1): SVGSVGElement {
  const el = svg(74, 62);
  el.setAttribute('width', String(74 * scale));
  el.setAttribute('height', String(62 * scale));
  path(el, verdict === 'correct' ? 'M8 34C15 40 21 48 26 56C34 36 48 16 68 5' : verdict === 'wrong' ? 'M12 10C28 24 46 40 62 54M61 8C46 22 28 40 11 55' : 'M8 36C18 22 28 22 37 34S56 46 66 30', verdict === 'correct' ? INK.green : verdict === 'wrong' ? INK.red : INK.amber, 6);
  return el;
}

/** Фигура ученика — той же рукой, что и рисунки репетитора. Невидимая толстая обводка ловит мышь. */
export function drawShape(t: Extract<SheetThing, { kind: 'shape' }>): SVGSVGElement {
  const [w, h] = [Math.abs(t.w), Math.abs(t.h)];
  // Нулевая сторона — у ровной линии — выключает рисование всего SVG.
  const el = svg(Math.max(1, w), Math.max(1, h));
  el.classList.add('shape');
  const r = rough.svg(el);
  const seed = ([...t.id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 2_147_483_647, 7) || 1) as number;
  const pen = { stroke: t.color, strokeWidth: t.width, roughness: 0.9, bowing: 0.8, seed, ...(t.fill ? { fill: t.color, fillStyle: 'hachure', hachureGap: 9, fillWeight: 1.1 } : {}) };
  const line = t.shape === 'line' || t.shape === 'arrow';
  const [x1, y1, x2, y2] = [t.w < 0 ? w : 0, t.h < 0 ? h : 0, t.w < 0 ? 0 : w, t.h < 0 ? 0 : h];
  if (t.shape === 'rect') el.appendChild(r.rectangle(0, 0, w, h, pen));
  else if (t.shape === 'ellipse') el.appendChild(r.ellipse(w / 2, h / 2, w, h, pen));
  else {
    el.appendChild(r.line(x1, y1, x2, y2, pen));
    if (t.shape === 'arrow') {
      const turn = Math.atan2(y2 - y1, x2 - x1);
      const tip = Math.min(26, 12 + t.width * 2.4);
      for (const a of [2.65, -2.65]) el.appendChild(r.line(x2, y2, x2 + Math.cos(turn + a) * tip, y2 + Math.sin(turn + a) * tip, pen));
    }
  }
  const grab = path(el, line ? `M${x1} ${y1}L${x2} ${y2}` : t.shape === 'rect' ? `M0 0H${w}V${h}H0Z` : `M0 ${h / 2}A${w / 2} ${h / 2} 0 1 0 ${w} ${h / 2}A${w / 2} ${h / 2} 0 1 0 0 ${h / 2}Z`, 'transparent', 22);
  grab.classList.add('grab');
  if (t.fill) grab.setAttribute('fill', 'transparent');
  return el;
}

/** Линии рисунка появляются по очереди, как под пером. Сколько это займёт, мс. */
export function animateDrawing(el: SVGSVGElement, total: number): number {
  const strokes = [...el.querySelectorAll<SVGPathElement>('path')];
  const lengths = strokes.map((s) => (s.getAttribute('fill') && s.getAttribute('fill') !== 'none' && s.getAttribute('stroke') === 'none' ? 0 : s.getTotalLength()));
  const sum = lengths.reduce((a, b) => a + Math.sqrt(b), 0) || 1;
  let at = 0;
  strokes.forEach((s, i) => {
    const length = lengths[i] as number;
    const time = Math.max(40, (Math.sqrt(length) / sum) * total);
    if (length === 0 || s.dataset.dash) s.animate([{ opacity: 0 }, { opacity: 1 }], { duration: Math.max(200, time), delay: at, fill: 'backwards' });
    else s.animate([{ strokeDasharray: `${length}`, strokeDashoffset: `${length}` }, { strokeDasharray: `${length}`, strokeDashoffset: '0' }], { duration: time, delay: at, fill: 'backwards', easing: 'ease-in-out' });
    at += time;
  });
  [...el.querySelectorAll('text')].forEach((t, i, all) => t.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, delay: (at * i) / Math.max(1, all.length), fill: 'backwards' }));
  return at + 200;
}
