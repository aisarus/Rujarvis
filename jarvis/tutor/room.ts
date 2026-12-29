/**
 * Комната: сводит урок, голос, уши и страницу.
 *
 * Страница проигрывает ленту хода по порядку и сообщает, что прозвучало;
 * всё остальное — кого слушать, когда замолчать, что отправить модели —
 * решается здесь, и проверяется без окна.
 */

import { matchVoiceControl } from '../voice/interrupts';
import { EchoGuard } from '../voice/echo';
import { findWakeWord } from '../voice/wakeWord';
import { EAR_FRAME, EAR_RATE, Ears } from './ears';
import { Leak, loudness } from './leak';
import type { Lesson, StudentTurn } from './lesson';
import { isOpener, OPENERS } from './openers';
import { roomCommand, type RoomCommand } from './roomCommands';
import { voiceChanged } from './prompt';
import type { SpeechDetector } from './vad';
import type { RoomEvent, SheetArea, SheetChange, SheetLook, SpeechLanguage } from './types';
import { headAndTail, joined, speechRuns, withoutStress, type Speech, type TutorVoice } from './voice';
import { isFemaleVoice } from './voiceNames';

export type RoomMessage =
  | RoomEvent
  /** `more` — первая фраза пришла не вся; `share` — какая это доля её текста. */
  | { type: 'audio'; turn: number; n: number; samples: Float32Array; sampleRate: number; share?: number; more?: boolean }
  | { type: 'silent'; turn: number; n: number }
  /** «Так…», пока модель думает: звучит в ленте, но не часть разговора. */
  | { type: 'murmur'; turn: number; n: number; text: string; samples: Float32Array; sampleRate: number }
  /** Придержать голос, вернуть его, оборвать совсем. */
  | { type: 'hush' }
  | { type: 'unhush' }
  | { type: 'cut' }
  /** Голос сменился: ещё не звучавшее придёт заново. */
  | { type: 'recast' }
  | { type: 'listening'; on: boolean }
  /** `command` — слово управления комнатой: думать над ним репетитор не будет. */
  | { type: 'heard'; text: string; command?: boolean }
  | { type: 'paused'; on: boolean }
  | { type: 'pace'; speed: number };

export interface RoomDeps {
  lesson(emit: (event: RoomEvent) => void): Lesson;
  voice: TutorVoice | null;
  /** Место в `TUTOR_VOICES`. */
  voiceNumber?: number;
  language: SpeechLanguage;
  /** 16 кГц → текст. */
  transcribe?(samples: Float32Array, stale?: AbortSignal): Promise<string>;
  turnEnd?(samples: Float32Array): Promise<number | null>;
  detector?: SpeechDetector;
  send(message: RoomMessage): void;
  snapshot(): Promise<SheetLook | null>;
  /** «Джарвис, стоп» — и его собственной работе: на уроке он сам команд не слышит. */
  toJarvis?(text: string): void;
  log?(line: string): void;
  now?(): number;
}

const PACES = [0.75, 0.87, 1, 1.12, 1.25];
/** Модель молчит столько после фразы ученика — репетитор подаёт голос. Раньше нельзя: ответ, готовый к 2,5–2,8 с, ждал бы конца «Так…». */
const MURMUR_MS = 2_800;
/** Ни одно не должно звучать как «верно» или «неверно»: ответ ещё не готов. Короткие: ответ ждёт их конца. */
export const MURMURS: Record<SpeechLanguage, readonly string[]> = {
  ru: ['Так…', 'Сейчас…'],
  en: ['So…', 'Well…'],
  he: ['רגע…', 'אז ככה…'],
};
/** Место в ленте перед первой строкой хода. */
const MURMUR_N = -1;
/** Тише этого — шум цифровой тишины, а не голос. */
const SOUND = 0.002;
/** Он договорил, а «стоп» был уже на языке. */
const JUST_SPOKE_MS = 1_000;
/** Перо отпущено, но рука ещё над доской. */
const PEN_REST_MS = 1_200;

export class Room {
  readonly lesson: Lesson;
  /** Сколько прошло от конца фразы ученика до голоса репетитора, мс. */
  readonly delays: number[] = [];
  /** То же, но считая и «Так…». */
  readonly firstSounds: number[] = [];
  private soundedIn = 0;
  private readonly ears: Ears | null;
  private readonly echo = new EchoGuard({ windowMs: 25_000, keep: 6 });
  private readonly leak = new Leak();
  private speaking = false;
  /** Из колонок что-то звучит прямо сейчас: весть о начале фразы приходит позже её звука. */
  private sounding = false;
  private soundedAt = -Infinity;
  private asking = false;
  private paused = false;
  private pace = 2;
  private voiceNumber: number;
  /** Которым по счёту голосом озвучено: после смены прежние записи не нужны. */
  private cast = 0;
  /** Строки хода, которые уже начали звучать. */
  private begun = new Set<number>();
  /** Выбирают голос: урок замер, пробы голосов — не реплики ученика. */
  private choosing = false;
  private pausedByChoice = false;
  private inkDirty = false;
  private penAt = 0;
  private penDown = false;
  private muted = false;
  /** Идёт запись лекции: ни слушать, ни звучать нельзя. */
  private quiet = false;
  private saidAt: number | null = null;
  /** Ход, на который он отвечал: хвост того хода — ещё не ответ. */
  private saidIn = 0;
  /** Из чего сложилась задержка ответа: без этого «медленно» не починить. */
  private stages: string[] = [];
  private lastTurn: Array<{ n: number; text: string }> = [];
  private turn = 0;
  private closed = false;
  private murmurs: Array<{ text: string; speech: Speech }> = [];
  /** Что ещё озвучить впрок, пока говорит ученик. */
  private toLearn: string[] = [];
  /** Когда отзвучит первая фраза хода: до этого мига должна поспеть вторая. */
  private firstOver: number | null = null;
  private firstMs = 0;
  /** Тишина между первой фразой ответа и второй, мс. */
  readonly gaps: number[] = [];
  /** Ход, у которого уже есть звук. */
  private voiced = 0;
  private murmurTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly d: RoomDeps) {
    this.voiceNumber = d.voiceNumber ?? 0;
    this.lesson = d.lesson((event) => this.event(event));
    this.toLearn = this.allToLearn();
    const { transcribe, detector } = d;
    this.ears =
      transcribe && detector
        ? new Ears({
            transcribe,
            turnEnd: d.turnEnd,
            tutor: () => ({ speaking: this.speaking || this.sounding, asking: this.asking }),
            penBusy: () => this.penDown || this.now() - this.penAt < PEN_REST_MS,
            isEcho: (text) => this.echo.isOwnVoice(text),
            leaky: () => this.leak.audible,
            onListening: (on) => d.send({ type: 'listening', on }),
            onHush: () => {
              d.send({ type: 'hush' });
              d.log?.(`ученик поверх репетитора; колонки: ${this.leak.numbers}`);
            },
            onFalseAlarm: () => d.send({ type: 'unhush' }),
            onPhrase: (text, info) => {
              if (info.interrupted) this.leak.forget(Math.ceil(info.samples / EAR_FRAME));
              const began = this.now() - (info.samples / EAR_RATE) * 1000;
              void this.phrase(text, info.interrupted, info.waitedMs, info.interrupted || began - this.soundedAt < JUST_SPOKE_MS);
            },
            log: d.log,
          })
        : null;
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  /** Ученик закончил и ждёт: отсюда считается задержка ответа. */
  private waits(already = 0): void {
    this.saidAt = this.now() - already;
    this.saidIn = this.turn;
    this.stages = [];
  }

  private stage(name: string): void {
    if (this.saidAt !== null) this.stages.push(`${name} ${((this.now() - this.saidAt) / 1000).toFixed(1)}`);
  }

  // ——— От урока к странице ———

  private event(event: RoomEvent): void {
    if (this.closed) return;
    if (event.type === 'thinking') this.newTurn(event.turn);
    if (event.type !== 'say') {
      this.d.send(event);
      if (event.type === 'end-of-turn') void this.learn();
      return;
    }
    this.newTurn(event.turn);
    this.lastTurn.push({ n: event.n, text: event.text });
    if (this.lastTurn.length === 1) {
      this.stage('написано');
      this.firstMs = 0;
      this.firstOver = null;
    }
    this.d.send({ ...event, text: withoutStress(event.text) });
    void this.speak(event.turn, event.n, event.text);
  }

  private newTurn(turn: number): void {
    if (turn === this.turn) return;
    this.turn = turn;
    this.lastTurn = [];
    this.begun.clear();
  }

  private allToLearn(): string[] {
    return [...MURMURS[this.d.language], ...(this.d.voice?.keeps ? OPENERS[this.d.language] : [])];
  }

  /** Озвучить «Так…» и частые начала ответов заранее: в нужный миг синтез занял бы секунду. */
  private async learn(): Promise<void> {
    const { voice } = this.d;
    const { turn } = this;
    while (voice && !this.quiet && !this.closed && turn === this.turn && !this.ears?.listening) {
      const [text] = this.toLearn;
      if (text === undefined) return;
      const number = this.voiceNumber;
      try {
        const speech = await voice.say(text, { language: this.d.language, voice: number, keep: true });
        if (number !== this.voiceNumber || this.toLearn[0] !== text) continue;
        this.toLearn.shift();
        if (MURMURS[this.d.language].includes(text)) this.murmurs.push({ text, speech });
      } catch {
        // Перебили — доучит после следующего хода.
        return;
      }
    }
  }

  private murmur(): void {
    if (this.murmurTimer) clearTimeout(this.murmurTimer);
    const before = this.turn;
    this.murmurTimer = setTimeout(() => {
      const at = Math.floor(this.now() / 1000) % Math.max(1, this.murmurs.length);
      const pick = this.murmurs[at];
      if (!pick || this.closed || this.quiet || this.paused || this.turn !== before + 1 || this.voiced === this.turn) return;
      this.d.send({ type: 'murmur', turn: this.turn, n: MURMUR_N, text: pick.text, ...pick.speech });
    }, Math.max(0, MURMUR_MS - (this.saidAt === null ? 0 : this.now() - this.saidAt)));
  }

  private async speak(turn: number, n: number, text: string): Promise<void> {
    const { voice } = this.d;
    const { cast } = this;
    const stale = (): boolean => this.closed || turn !== this.turn || (cast !== this.cast && !this.begun.has(n));
    const silent = (): void => {
      this.voiced = turn;
      this.d.send({ type: 'silent', turn, n });
    };
    if (!voice || this.quiet) {
      silent();
      return;
    }
    try {
      const [opening, second] = this.lastTurn;
      const first = opening?.n === n;
      // Готовое начало короткое: вторая фраза должна поспеть к его концу.
      const soon = first || (second?.n === n && isOpener(opening?.text ?? ''));
      const whole = speechRuns(text, this.d.language);
      const runs = soon ? whole.flatMap((run, i) => (i === 0 ? (headAndTail(run.text) ?? [run.text]) : [run.text]).map((t) => ({ ...run, text: t }))) : whole;
      // В очередь голоса — всё сразу: иначе следующая фраза встанет между кусками этой.
      const spoken = runs.map((run) => voice.say(run.text, { language: run.language, speed: PACES[this.pace], hurry: soon, voice: this.voiceNumber }));
      for (const s of spoken) void s.catch(() => undefined);
      const parts: Speech[] = [];
      let sent = false;
      for (const [i, run] of runs.entries()) {
        try {
          const part = await (spoken[i] as Promise<Speech>);
          if (stale()) return;
          if (!soon) {
            parts.push(part);
            continue;
          }
          if (first && !sent) this.stage('озвучено');
          if (first) {
            const ms = (part.samples.length / part.sampleRate) * 1000;
            this.firstMs += ms;
            if (this.firstOver !== null) this.firstOver += ms;
          } else if (!sent && this.firstOver !== null) this.gaps.push(Math.max(0, this.now() - this.firstOver));
          sent = true;
          this.voiced = turn;
          this.d.send({ type: 'audio', turn, n, ...part, share: run.text.length / text.length, more: i < runs.length - 1 });
        } catch (error) {
          // Термин на иврите сказать нечем — фраза вокруг него всё равно звучит.
          if (run.language !== 'he' || runs.length === 1 || stale()) throw error;
          if (sent && i === runs.length - 1) silent();
        }
      }
      if (stale() || sent) return;
      const sound = joined(parts);
      if (sound) this.d.send({ type: 'audio', turn, n, ...sound });
      else silent();
    } catch (error) {
      if (stale()) return;
      this.d.log?.(`фраза не озвучилась: ${error instanceof Error ? error.message : String(error)}`);
      silent();
    }
  }

  get hears(): boolean {
    return this.ears !== null;
  }

  setQuiet(on: boolean): void {
    if (this.quiet === on) return;
    this.quiet = on;
    if (on) {
      this.ears?.reset();
      this.cut();
      this.lesson.interrupt();
    }
  }

  // ——— От страницы к уроку ———

  /** Кусок микрофона: 512 отсчётов, 16 кГц; `playing` — громкость колонок в этот же миг. */
  mic(frame: Float32Array, playing = 0): void {
    const own = this.leak.explains(loudness(frame), playing);
    this.sounding = playing > SOUND;
    if (this.sounding) this.soundedAt = this.now();
    if (!this.ears || !this.d.detector || this.muted || this.quiet || this.choosing || this.closed) return;
    this.ears.frame(frame, this.d.detector.speech(frame), own);
  }

  setMuted(on: boolean): void {
    this.muted = on;
    if (on) this.ears?.reset();
  }

  /** Окно выбора голоса открыто: урок ждёт. Закрыто — идёт с того же места. */
  setChoosing(on: boolean): void {
    if (this.choosing === on) return;
    this.choosing = on;
    if (on) {
      this.ears?.reset();
      this.pausedByChoice = !this.paused;
      this.pause(true);
      return;
    }
    if (this.pausedByChoice) this.pause(false);
    void this.learn();
  }

  get canChangeVoice(): boolean {
    return this.d.voice?.keeps === true;
  }

  async sample(n: number, text: string, language: SpeechLanguage): Promise<Speech | null> {
    return this.d.voice && this.canChangeVoice && !this.quiet ? this.d.voice.say(text, { language, voice: n, keep: true, next: true }) : null;
  }

  setVoice(n: number): void {
    if (n === this.voiceNumber) return;
    if (isFemaleVoice(n) !== isFemaleVoice(this.voiceNumber)) this.lesson.tell(voiceChanged(isFemaleVoice(n)));
    this.voiceNumber = n;
    this.murmurs = [];
    this.toLearn = this.allToLearn();
    this.cast += 1;
    this.d.send({ type: 'recast' });
    for (const l of this.lastTurn) if (!this.begun.has(l.n)) void this.speak(this.turn, l.n, l.text);
  }

  /** Страница дошла до строки ленты. */
  played(turn: number, n: number, kind: 'say' | 'draw', y?: number, box?: SheetArea): void {
    if (kind === 'say' && this.saidAt !== null && turn !== this.saidIn && this.soundedIn !== turn) {
      this.soundedIn = turn;
      this.firstSounds.push(this.now() - this.saidAt);
    }
    if (n === MURMUR_N) {
      for (const m of this.murmurs) this.echo.spoke(m.text);
      return;
    }
    this.lesson.played(turn, n, y, box);
    if (kind !== 'say') return;
    if (turn === this.turn) this.begun.add(n);
    const line = this.lastTurn.find((l) => l.n === n);
    if (line && turn === this.turn) {
      this.echo.spoke(withoutStress(line.text));
      this.asking = this.lastTurn.at(-1) === line && /[?？]\s*$/u.test(line.text);
    }
    if (this.saidAt !== null && turn !== this.saidIn) {
      const delay = this.now() - this.saidAt;
      this.delays.push(delay);
      this.firstOver = this.now() + this.firstMs;
      this.saidAt = null;
      this.d.log?.(`ответ зазвучал через ${(delay / 1000).toFixed(1)} с (${this.stages.join(', ')})`);
      this.stages = [];
    }
  }

  setSpeaking(on: boolean): void {
    this.speaking = on;
    if (!on) this.asking = false;
  }

  pen(down: boolean): void {
    this.penDown = down;
    this.penAt = this.now();
    if (down) this.inkDirty = true;
  }

  /** Ученик что-то поменял на листе. Пока он печатает там, тишина — это ещё не конец его хода. */
  sheet(page: number, change: SheetChange): void {
    this.inkDirty = true;
    this.penAt = this.now();
    this.lesson.sheet(page, change);
  }

  /** Набранное на клавиатуре. */
  async typed(text: string): Promise<void> {
    if (!text.trim()) return;
    const command = roomCommand(text);
    if (command === 'resume' ? this.paused : command) {
      await this.command(command as RoomCommand);
      return;
    }
    this.waits();
    await this.student({ text, typed: true });
  }

  /** «Проверь»: показать доску без слов. */
  async show(): Promise<void> {
    this.waits();
    this.inkDirty = true;
    await this.student({ text: '' });
  }

  choose(taskId: string, index: number): void {
    this.cut();
    this.waits();
    void this.lesson.choose(taskId, index);
  }

  async command(command: RoomCommand): Promise<void> {
    switch (command) {
      case 'stop':
        this.cut();
        this.lesson.interrupt();
        if (this.murmurTimer) clearTimeout(this.murmurTimer);
        this.saidAt = null;
        this.d.send({ type: 'end-of-turn', turn: this.turn, expects: 'answer' });
        return;
      case 'pause':
        this.pause(true);
        return;
      case 'resume':
        this.pause(false);
        return;
      case 'repeat':
        this.repeat();
        return;
      case 'slower':
      case 'faster':
        this.pace = Math.max(0, Math.min(PACES.length - 1, this.pace + (command === 'slower' ? -1 : 1)));
        this.d.send({ type: 'pace', speed: PACES[this.pace] ?? 1 });
        this.repeat();
        return;
      case 'hint':
        this.cut();
        this.waits();
        await this.lesson.hint();
        return;
      case 'confused':
        this.cut();
        this.waits();
        await this.lesson.confused();
        return;
      case 'end':
        this.cut();
        this.lesson.end();
    }
  }

  /** Сказать последние фразы ещё раз: модель для этого не нужна. */
  private repeat(): void {
    const lines = this.lastTurn.slice(-4);
    if (lines.length === 0) return;
    this.cut();
    // Строки получают новые места в ленте: старые страница уже проиграла.
    const from = 10_000 + Math.floor(this.now() % 1_000_000);
    this.lastTurn = lines.map((l, i) => ({ n: from + i, text: l.text }));
    for (const l of this.lastTurn) {
      this.d.send({ type: 'say', turn: this.turn, n: l.n, text: withoutStress(l.text) });
      void this.speak(this.turn, l.n, l.text);
    }
    this.d.send({ type: 'end-of-turn', turn: this.turn, expects: 'answer' });
  }

  private pause(on: boolean): void {
    if (this.paused === on) return;
    this.paused = on;
    this.d.send({ type: 'paused', on });
    this.d.send({ type: on ? 'hush' : 'unhush' });
  }

  private cut(): void {
    this.d.voice?.drop();
    this.speaking = false;
    this.d.send({ type: 'cut' });
    if (this.paused) this.pause(false);
  }

  private async phrase(text: string, interrupted: boolean, waitedMs: number, overTutor: boolean): Promise<void> {
    if (this.closed) return;
    if (matchVoiceControl(text) && findWakeWord(text)) this.d.toJarvis?.(text);
    const command = roomCommand(text, overTutor);
    // «Дальше» без паузы — это ученик торопит репетитора, а не снимает паузу.
    if (command === 'resume' ? this.paused : command) {
      this.d.send({ type: 'heard', text, command: true });
      await this.command(command as RoomCommand);
      return;
    }
    if (this.paused) {
      // На паузе слушаются только слова управления: человек говорит не с репетитором.
      if (!matchVoiceControl(text)) return;
    }
    if (interrupted) this.d.log?.('ученик перебил');
    this.waits(waitedMs);
    this.stage('расслышано');
    this.d.send({ type: 'heard', text });
    await this.student({ text });
  }

  private async student(turn: StudentTurn): Promise<void> {
    this.cut();
    this.lesson.interrupt();
    let board: SheetLook | undefined;
    if (this.inkDirty) {
      this.inkDirty = false;
      board = (await this.d.snapshot().catch(() => null)) ?? undefined;
    }
    if (!turn.text.trim() && !board) return;
    this.murmur();
    await this.lesson.student({ ...turn, board });
  }

  close(): void {
    this.closed = true;
    if (this.murmurTimer) clearTimeout(this.murmurTimer);
    this.ears?.reset();
    this.lesson.close();
    this.d.voice?.dispose();
  }
}
