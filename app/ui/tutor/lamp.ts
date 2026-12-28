/**
 * Лампа — это и есть репетитор на экране: светит туда, о чём говорит,
 * поворачивается к ученику, когда его ход, и тускнеет, когда думает.
 */

export type LampMood = 'off' | 'speaking' | 'thinking' | 'listening' | 'hearing' | 'paused';

interface Spring {
  at: number;
  speed: number;
}

const NS = 'http://www.w3.org/2000/svg';

function node<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string>, parent: Element): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  parent.append(el);
  return el;
}

export class Lamp {
  mood: LampMood = 'off';
  private readonly x: Spring = { at: 0, speed: 0 };
  private readonly y: Spring = { at: 0, speed: 0 };
  private readonly angle: Spring = { at: 0.5, speed: 0 };
  /** 0 — смотрит на лист, 1 — на ученика. */
  private readonly face: Spring = { at: 0, speed: 0 };
  private readonly light: Spring = { at: 0, speed: 0 };
  private readonly fx: Spring = { at: 0, speed: 0 };
  private readonly fy: Spring = { at: 0, speed: 0 };
  private placed = false;
  private nodAt = -10_000;
  private droopAt = -10_000;
  private blinkAt = 3_000;
  private last = 0;
  private readonly arm1: SVGPathElement;
  private readonly arm2: SVGPathElement;
  private readonly joint: SVGCircleElement;
  private readonly head: SVGGElement;
  private readonly shade: SVGPathElement;
  private readonly shine: SVGPathElement;
  private readonly rim: SVGEllipseElement;
  private readonly bulb: SVGEllipseElement;
  private readonly halo: SVGEllipseElement;
  private readonly beam: SVGPolygonElement;
  private readonly clamp: SVGGElement;
  private readonly calm = window.matchMedia('(prefers-reduced-motion: reduce)');

  constructor(
    private readonly svg: SVGSVGElement,
    private readonly room: HTMLElement,
    private readonly viewport: HTMLElement,
    /** Ниже этого лампа не опускается: там слова репетитора. */
    private readonly words: HTMLElement,
    private readonly d: { focus(): { x: number; y: number }; level(): number; micLevel(): number },
  ) {
    const defs = node('defs', {}, svg);
    const glow = node('radialGradient', { id: 'bulb-glow' }, defs);
    node('stop', { offset: '0', 'stop-color': '#fff6da', 'stop-opacity': '1' }, glow);
    node('stop', { offset: '.35', 'stop-color': '#ffdf94', 'stop-opacity': '.65' }, glow);
    node('stop', { offset: '1', 'stop-color': '#ffcf70', 'stop-opacity': '0' }, glow);
    const enamel = node('linearGradient', { id: 'enamel', x1: '0', x2: '1' }, defs);
    node('stop', { offset: '0', 'stop-color': '#b97a12' }, enamel);
    node('stop', { offset: '.45', 'stop-color': '#f0b437' }, enamel);
    node('stop', { offset: '1', 'stop-color': '#a96c0d' }, enamel);
    const ray = node('linearGradient', { id: 'ray', gradientUnits: 'userSpaceOnUse' }, defs);
    node('stop', { offset: '0', 'stop-color': '#ffe3a3', 'stop-opacity': '.34' }, ray);
    node('stop', { offset: '1', 'stop-color': '#ffe3a3', 'stop-opacity': '0' }, ray);

    this.beam = node('polygon', { fill: 'url(#ray)' }, svg);
    this.arm1 = node('path', { class: 'arm' }, svg);
    this.arm2 = node('path', { class: 'arm' }, svg);
    this.joint = node('circle', { r: '7', class: 'joint' }, svg);
    this.clamp = node('g', {}, svg);
    node('rect', { x: '-17', y: '-8', width: '34', height: '22', rx: '4', class: 'clamp' }, this.clamp);
    node('circle', { cx: '0', cy: '14', r: '7', class: 'joint' }, this.clamp);
    this.head = node('g', {}, svg);
    this.halo = node('ellipse', { fill: 'url(#bulb-glow)' }, this.head);
    this.bulb = node('ellipse', { fill: '#fff3cd' }, this.head);
    this.shade = node('path', { fill: 'url(#enamel)' }, this.head);
    this.shine = node('path', { fill: 'none', stroke: 'rgba(255,255,255,.5)', 'stroke-width': '2.5', 'stroke-linecap': 'round' }, this.head);
    this.rim = node('ellipse', { fill: 'none', stroke: '#8d5a08', 'stroke-width': '2.5' }, this.head);
    requestAnimationFrame((t) => this.tick(t));
  }

  nod(): void {
    this.nodAt = performance.now();
  }

  droop(): void {
    this.droopAt = performance.now();
  }

  private step(s: Spring, to: number, dt: number, stiff = 60, damp = 13): void {
    if (this.calm.matches || !this.placed) {
      s.at = to;
      s.speed = 0;
      return;
    }
    s.speed += ((to - s.at) * stiff - s.speed * damp) * dt;
    s.at += s.speed * dt;
  }

  private tick(now: number): void {
    requestAnimationFrame((t) => this.tick(t));
    if (document.hidden) return;
    const dt = Math.min(0.033, (now - this.last) / 1000 || 0.016);
    this.last = now;
    const rect = this.svg.getBoundingClientRect();
    if (rect.width === 0) return;
    const page = this.viewport.getBoundingClientRect();
    const raw = this.d.focus();
    // Свет не уходит за край листа, даже если строка прокручена.
    const focus = { x: Math.min(page.right - 40, Math.max(page.left + 40, raw.x)) - rect.left, y: Math.min(page.bottom - 50, Math.max(page.top + 40, raw.y)) - rect.top };
    this.step(this.fx, focus.x, dt, 40, 12);
    this.step(this.fy, focus.y, dt, 40, 12);

    const free = rect.right - page.right;
    const small = free < 160;
    const size = small ? 0.62 : Math.min(1.12, free / 280);
    const base = { x: rect.width - (small ? 26 : free * 0.2), y: (small ? page.top - 4 : (this.viewport.closest('main') as HTMLElement).getBoundingClientRect().top) - rect.top };
    const lowest = small ? Infinity : this.words.getBoundingClientRect().top - rect.top - 84 * size;
    const you = this.mood === 'listening' || this.mood === 'hearing';
    const sway = this.calm.matches ? 0 : Math.sin(now / 1700) * 3 + (this.mood === 'thinking' ? Math.sin(now / 420) * 5 : 0);
    const reach = { x: rect.width - (small ? 82 : free * (you ? 0.56 : 0.7)), y: Math.min(lowest, base.y + (small ? 74 : Math.min(230, Math.max(120, (this.fy.at - base.y) * 0.5 + 40)))) + sway };
    this.step(this.x, reach.x, dt);
    this.step(this.y, reach.y, dt);
    const at = { x: this.x.at, y: this.y.at };

    let aim = Math.atan2(this.fy.at - at.y, this.fx.at - at.x) - Math.PI / 2;
    if (you) aim = aim * 0.25;
    const nod = now - this.nodAt;
    if (nod < 900) aim += Math.sin((nod / 900) * Math.PI * 4) * 0.2 * (1 - nod / 900);
    const droop = now - this.droopAt;
    if (droop < 1600) aim += Math.sin((droop / 1600) * Math.PI) * 0.22;
    this.step(this.angle, aim, dt, 70, 12);
    this.step(this.face, you ? 1 : this.mood === 'thinking' ? 0.25 : 0, dt, 50, 12);

    if (now > this.blinkAt) this.blinkAt = now + 3_500 + Math.random() * 4_500;
    const blink = you && !this.calm.matches && this.blinkAt - now < 110;
    const want = { off: 0, paused: 0.25, thinking: 0.55 + (this.calm.matches ? 0 : Math.sin(now / 260) * 0.07), listening: 0.72, hearing: 0.78 + this.d.micLevel() * 0.35, speaking: 0.76 + this.d.level() * 0.4 }[this.mood];
    this.step(this.light, blink ? want * 0.35 : want, dt, this.mood === 'speaking' ? 190 : 70, this.mood === 'speaking' ? 24 : 15);
    this.placed = true;
    this.draw(base, at, size, page, rect);
  }

  private draw(base: { x: number; y: number }, at: { x: number; y: number }, size: number, page: DOMRect, rect: DOMRect): void {
    const light = Math.max(0, this.light.at);
    const face = Math.max(0, Math.min(1, this.face.at));
    this.clamp.setAttribute('transform', `translate(${base.x} ${base.y}) scale(${size})`);
    const root = { x: base.x, y: base.y + 14 * size };
    const dx = at.x - root.x;
    const dy = at.y - root.y;
    const span = Math.max(1, Math.hypot(dx, dy));
    // Локоть уходит вправо: рука лампы сложена, как у настоящей.
    const bone = Math.max(span * 0.62, 78 * size);
    const lift = Math.sqrt(Math.max(0, bone * bone - (span / 2) ** 2));
    const elbow = { x: root.x + dx / 2 + (dy / span) * lift, y: root.y + dy / 2 - (dx / span) * lift };
    this.arm1.setAttribute('d', `M${root.x} ${root.y}L${elbow.x} ${elbow.y}`);
    this.arm2.setAttribute('d', `M${elbow.x} ${elbow.y}L${at.x} ${at.y}`);
    this.joint.setAttribute('cx', String(elbow.x));
    this.joint.setAttribute('cy', String(elbow.y));
    this.joint.setAttribute('r', String(6.5 * size));
    for (const a of [this.arm1, this.arm2]) a.setAttribute('stroke-width', String(7 * size));

    const long = 62 * (1 - face * 0.55);
    const wide = 41;
    const deep = 7 + face * 27;
    this.head.setAttribute('transform', `translate(${at.x} ${at.y}) rotate(${(this.angle.at * 180) / Math.PI}) scale(${size})`);
    this.shade.setAttribute('d', `M-11 -8C-11 -16 11 -16 11 -8L14 6C30 ${long * 0.35} ${wide} ${long * 0.62} ${wide} ${long}A${wide} ${deep} 0 0 1 ${-wide} ${long}C${-wide} ${long * 0.62} -30 ${long * 0.35} -14 6Z`);
    this.shine.setAttribute('d', `M-20 ${long * 0.44}C-28 ${long * 0.58} -31 ${long * 0.7} -32 ${long * 0.86}`);
    this.rim.setAttribute('cy', String(long));
    this.rim.setAttribute('rx', String(wide));
    this.rim.setAttribute('ry', String(deep));
    // Лицом к ученику видна лампочка внутри абажура, лицом к листу она спрятана за краем.
    if (face > 0.5 !== (this.head.lastElementChild === this.bulb)) {
      if (face > 0.5) this.head.append(this.halo, this.bulb);
      else this.head.prepend(this.halo, this.bulb);
    }
    this.rim.setAttribute('fill', face > 0.5 ? '#6b4508' : 'none');
    this.bulb.setAttribute('cy', String(long + (face > 0.5 ? 0 : 2)));
    this.bulb.setAttribute('rx', String(12 + face * 5));
    this.bulb.setAttribute('ry', String(9 + face * 8));
    this.bulb.setAttribute('opacity', String(0.25 + Math.min(1, light) * 0.75));
    this.halo.setAttribute('cy', String(long));
    this.halo.setAttribute('rx', String(66 + light * 46));
    this.halo.setAttribute('ry', String(50 + light * 40));
    this.halo.setAttribute('opacity', String(Math.min(1, light)));

    const a = this.angle.at + Math.PI / 2;
    const mouth = { x: at.x + Math.cos(a) * long * size, y: at.y + Math.sin(a) * long * size };
    const side = { x: -Math.sin(a) * wide * size, y: Math.cos(a) * wide * size };
    const far = 5.2;
    const out = { x: mouth.x + Math.cos(a) * 360, y: mouth.y + Math.sin(a) * 360 };
    this.beam.setAttribute('points', [[mouth.x + side.x, mouth.y + side.y], [mouth.x - side.x, mouth.y - side.y], [out.x - side.x * far, out.y - side.y * far], [out.x + side.x * far, out.y + side.y * far]].map((p) => p.join(',')).join(' '));
    this.beam.setAttribute('opacity', String(light * (1 - face)));
    const ray = this.svg.querySelector('#ray') as SVGLinearGradientElement;
    ray.setAttribute('x1', String(mouth.x));
    ray.setAttribute('y1', String(mouth.y));
    ray.setAttribute('x2', String(out.x));
    ray.setAttribute('y2', String(out.y));

    const s = this.room.style;
    s.setProperty('--fx', `${(this.fx.at + rect.left - page.left).toFixed(1)}px`);
    s.setProperty('--fy', `${(this.fy.at + rect.top - page.top).toFixed(1)}px`);
    s.setProperty('--light', light.toFixed(3));
  }
}
