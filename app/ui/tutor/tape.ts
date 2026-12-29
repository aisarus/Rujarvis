/**
 * Лента хода: речь и доска на одной дорожке.
 *
 * Строки играются по порядку. Рисунок начинается вместе со следующей фразой,
 * а не после неё; фраза ждёт свой звук; без звука строка стоит столько, сколько
 * её читать.
 */

import type { ToPage } from '../../tutorContract';
import type { Clip } from './sound';

export type TapeEntry = Extract<ToPage, { type: 'say' | 'draw' | 'page' | 'spot' }>;

export interface TapeEvents {
  /** Нарисовать; `done` — когда перо освободится. */
  draw(entry: Exclude<TapeEntry, { type: 'say' }>): { y?: number; done: Promise<void> };
  /** `aside` — «Так…» в раздумье: показать, но в разговор не записывать. */
  caption(text: string, ms: number, aside: boolean): void;
  play(clip: Clip): Promise<void>;
  played(turn: number, n: number, kind: 'say' | 'draw', y?: number): void;
  speaking(on: boolean): void;
  /** Всё, что было в ходе, прозвучало и нарисовано: слово ученику. */
  over(): void;
}

const key = (turn: number, n: number): string => `${turn}:${n}`;

export class Tape {
  private queue: TapeEntry[] = [];
  private clips = new Map<string, Clip | null>();
  private arrived: (() => void) | null = null;
  private run = 0;
  private busy = false;
  private pen: Promise<void> = Promise.resolve();
  private speakingNow = false;
  private ended = false;
  private hushed = false;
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

  clip(turn: number, n: number, clip: Clip | null): void {
    this.clips.set(key(turn, n), clip);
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

  setHushed(on: boolean): void {
    this.hushed = on;
  }

  cut(): void {
    this.run += 1;
    this.busy = false;
    this.queue = [];
    this.clips.clear();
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
        const { y, done } = this.events.draw(entry);
        this.pen = done;
        this.events.played(entry.turn, entry.n, 'draw', y);
      }
    }
    if (!alive()) return;
    this.busy = false;
    // Хвост ещё пишется: короткая пауза между фразами — не конец хода.
    if (this.ended) this.finish();
    else this.quietTimer = setTimeout(() => this.speaking(false), 900);
  }

  private async say(entry: Extract<TapeEntry, { type: 'say' }>, alive: () => boolean): Promise<void> {
    const id = key(entry.turn, entry.n);
    while (alive() && !this.clips.has(id)) await new Promise<void>((resolve) => (this.arrived = resolve));
    if (!alive()) return;
    const clip = this.clips.get(id) ?? null;
    this.clips.delete(id);
    this.speaking(true);
    this.events.played(entry.turn, entry.n, 'say');
    const ms = clip ? (clip.samples.length / clip.sampleRate) * 1000 : Math.max(1_100, entry.text.length * 58);
    this.events.caption(entry.text, ms, entry.n < 0);
    if (clip) await this.events.play(clip);
    else for (let left = ms; left > 0 && alive(); left -= this.hushed ? 0 : 60) await this.wait(60);
  }
}
