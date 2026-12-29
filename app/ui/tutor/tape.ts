/**
 * Лента хода: речь и доска на одной дорожке.
 *
 * Строки играются по порядку. Рисунок начинается вместе со следующей фразой,
 * а не после неё; фраза ждёт свой звук; без звука строка стоит столько, сколько
 * её читать.
 */

import type { SheetArea } from '../../../jarvis/tutor/types';
import type { ToPage } from '../../tutorContract';
import type { Clip } from './sound';

export type TapeEntry = Extract<ToPage, { type: 'say' | 'draw' | 'page' }>;

type SayEntry = Extract<TapeEntry, { type: 'say' }>;

export interface TapeEvents {
  /** Нарисовать; `done` — когда перо освободится. */
  draw(entry: Exclude<TapeEntry, { type: 'say' }>): { y?: number; box?: SheetArea; done: Promise<void> };
  /** `aside` — «Так…» в раздумье: показать, но в разговор не записывать. */
  caption(text: string, ms: number, aside: boolean): void;
  play(clip: Clip): Promise<void>;
  played(turn: number, n: number, kind: 'say' | 'draw', y?: number, box?: SheetArea): void;
  speaking(on: boolean): void;
  /** Всё, что было в ходе, прозвучало и нарисовано: слово ученику. */
  over(): void;
}

const key = (turn: number, n: number): string => `${turn}:${n}`;

export class Tape {
  private queue: TapeEntry[] = [];
  private clips = new Map<string, { parts: Clip[]; whole: boolean }>();
  private arrived: (() => void) | null = null;
  private run = 0;
  private busy = false;
  private pen: Promise<void> = Promise.resolve();
  private speakingNow = false;
  private ended = false;
  private hushed = false;
  /** «Так…» на случай, если фразе ещё ждать голоса. */
  private asideNow: { entry: SayEntry; clip: Clip } | null = null;
  private sounding: string | null = null;
  private quietTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly events: TapeEvents,
    private readonly wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  push(entry: TapeEntry): void {
    this.ended = false;
    this.queue.push(entry);
    if (!this.busy) void this.loop();
  }

  /** Подать голос, пока ответа нет: раньше фразы, которая ждёт звука, и никогда — поверх уже звучащей. */
  aside(entry: SayEntry, clip: Clip): void {
    if (this.busy) {
      this.asideNow = { entry, clip };
      this.arrived?.();
      return;
    }
    this.push(entry);
    this.clip(entry.turn, entry.n, clip);
  }

  /** Звук фразы — целиком или кусками; `null` — больше не будет. */
  clip(turn: number, n: number, clip: (Clip & { share?: number; more?: boolean }) | null): void {
    const known = this.clips.get(key(turn, n)) ?? { parts: [], whole: false };
    if (clip) known.parts.push(clip);
    known.whole = !clip?.more;
    this.clips.set(key(turn, n), known);
    this.arrived?.();
  }

  /** Репетитор дописал ход: после последней строки ход у ученика. */
  end(): void {
    this.ended = true;
    if (!this.busy) this.finish();
  }

  private finish(): void {
    this.speaking(false);
    this.events.over();
  }

  /** Голос сменился: записи того, что ещё не звучало, придут заново. */
  recast(): void {
    this.asideNow = null;
    for (const id of [...this.clips.keys()]) if (id !== this.sounding) this.clips.delete(id);
  }

  setHushed(on: boolean): void {
    this.hushed = on;
    this.arrived?.();
  }

  cut(): void {
    this.run += 1;
    this.busy = false;
    this.queue = [];
    this.clips.clear();
    this.asideNow = null;
    this.sounding = null;
    this.pen = Promise.resolve();
    this.hushed = false;
    this.arrived?.();
    this.speaking(false);
  }

  private speaking(on: boolean): void {
    if (this.quietTimer) clearTimeout(this.quietTimer);
    this.quietTimer = null;
    if (on === this.speakingNow) return;
    this.speakingNow = on;
    this.events.speaking(on);
  }

  private async loop(): Promise<void> {
    this.busy = true;
    const run = this.run;
    const alive = (): boolean => run === this.run;
    for (let entry = this.queue.shift(); entry && alive(); entry = this.queue.shift()) {
      if (entry.type === 'say') await this.say(entry, alive);
      else {
        await this.pen;
        if (!alive()) return;
        const { y, box, done } = this.events.draw(entry);
        this.pen = done;
        this.events.played(entry.turn, entry.n, 'draw', y, box);
      }
    }
    if (!alive()) return;
    this.busy = false;
    // Хвост ещё пишется: короткая пауза между фразами — не конец хода.
    if (this.ended) this.finish();
    else this.quietTimer = setTimeout(() => this.speaking(false), 900);
  }

  private async say(entry: SayEntry, alive: () => boolean): Promise<void> {
    const id = key(entry.turn, entry.n);
    while (alive() && (this.hushed || !this.clips.has(id))) {
      const aside = this.hushed ? null : this.asideNow;
      if (aside) this.asideNow = null;
      if (aside) {
        this.clip(aside.entry.turn, aside.entry.n, aside.clip);
        await this.say(aside.entry, alive);
      } else await new Promise<void>((resolve) => (this.arrived = resolve));
    }
    if (!alive()) return;
    this.asideNow = null;
    this.sounding = id;
    const sound = this.clips.get(id) ?? { parts: [], whole: true };
    const [first] = sound.parts as Array<Clip & { share?: number }>;
    this.speaking(true);
    this.events.played(entry.turn, entry.n, 'say');
    const ms = first ? ((first.samples.length / first.sampleRate) * 1000) / (first.share || 1) : Math.max(1_100, entry.text.length * 58);
    this.events.caption(entry.text, ms, entry.n < 0);
    if (first) {
      while (alive()) {
        const part = sound.parts.shift();
        if (part) await this.events.play(part);
        else if (sound.whole) break;
        else await new Promise<void>((resolve) => (this.arrived = resolve));
      }
      if (alive()) this.clips.delete(id);
    } else for (let left = ms; left > 0 && alive(); left -= this.hushed ? 0 : 60) await this.wait(60);
  }
}
