/**
 * Уши урока: когда ученик договорил и когда он перебивает.
 *
 * Два разных вопроса. «Договорил ли» — не по одной тишине: думающий человек
 * молчит посреди фразы, и репетитор, который влез в паузу, хуже медленного.
 * Поэтому распознавание начинается на первой короткой тишине, а ответ уходит
 * тем раньше, чем законченнее выглядит сказанное. «Перебивает ли» — не по
 * громкости: на подозрении голос только придерживается и продолжает с того же
 * места, если это был кашель, «угу» или эхо из колонок.
 *
 * Чистая логика: звук приходит кусками по 512 отсчётов 16 кГц вместе с
 * ответом детектора речи, время считается по отсчётам.
 */

import { matchVoiceControl } from '../voice/interrupts';
import { roomCommand } from './roomCommands';

export const EAR_RATE = 16_000;
export const EAR_FRAME = 512;
const FRAME_MS = (EAR_FRAME / EAR_RATE) * 1000;

/** Детектор замечает речь на 0,14–0,31 с позже её начала, и перед первым словом распознаванию нужна тишина. */
const PRE_ROLL_MS = 560;
/** Поверх репетитора решаем дольше, и начало слова уходит дальше назад. */
const PRE_ROLL_OVER_MS = 800;
/** Слышны колонки — в запасе был бы голос репетитора: берём с первого куска, который громче колонок. */
const PRE_ROLL_LEAKY_MS = 1_600;
const LEAKY_GAP_MS = 320;
const LEAD_FRAMES = 3;
const START_MS = 90;
/** Столько речи подряд поверх репетитора — придержать его. */
const HUSH_MS = 220;
/** «Стоп» звучит короче придержки: команду в таком слове ищем, не трогая голос репетитора. */
const WORD_FROM_MS = 60;
const WORD_TAIL_FRAMES = 7;
const WORD_MS = 1_200;
/** Первая тишина, на которой фраза уходит в распознавание заранее. */
const PEEK_MS = 240;
const DONE_MS = 480;
const UNSURE_MS = 1_000;
/** Слух на иврите не ставит точек: конец фразы видно хуже, но ждать секунду после каждой незачем. */
const HEBREW_MS = 760;
const THINKING_MS = 2_300;
const MAX_PHRASE_MS = 60_000;
/** Звук колонок в комнате затихает не сразу после паузы. */
const ECHO_TAIL_MS = 260;
/** Перебивающий говорит и дальше, а эхо смолкает вместе с репетитором. */
const GOES_ON_MS = 160;
/** Проговоривший столько один — уже точно не эхо, даже если повторяет слова репетитора: о них и спрашивают. */
const ALONE_MS = 480;

export interface EarsDeps {
  /** `stale` — человек заговорил дальше, ответ уже не нужен. */
  transcribe(samples: Float32Array, stale?: AbortSignal): Promise<string>;
  /** Модель конца реплики: вероятность, что человек договорил; нечем — null. */
  turnEnd?(samples: Float32Array): Promise<number | null>;
  /** Говорит ли сейчас репетитор и ждёт ли он ответа на последней своей фразе. */
  tutor(): { speaking: boolean; asking: boolean };
  isEcho(text: string): boolean;
  /** Слышит ли микрофон колонки: подавление эха не справилось. */
  leaky?(): boolean;
  onListening(on: boolean): void;
  onHush(): void;
  onFalseAlarm(): void;
  /** Ученик водит пером: ход его, сколько бы ни молчал. */
  penBusy?(): boolean;
  onPhrase(text: string, info: { interrupted: boolean; samples: number; waitedMs: number }): void;
  log?(line: string): void;
}

const UNFINISHED = /(?:^|[\s,])(?:и|а|но|или|что|чтобы|если|когда|потому|потому что|то есть|значит|ну|это|эт|как|в|на|с|к|по|из|для|от|до|не|там|типа|короче|э+|эм+|м+|and|or|but|so|because|if|that|the|a|to|of|um+|uh+|like|ו|או|אבל|כי|אם|ש|של|את|אז)[\s,.…]*$/iu;
const BACKCHANNEL = /^(?:угу|ага|да|так|ну да|ну|понятно|ясно|понял|поняла|хорошо|ок|окей|м+|мгм|точно|логично|круто|yeah|yes|yep|uh[- ]?huh|mm+|ok(?:ay)?|right|i see|got it|כן|אוקיי|אה|הבנתי)(?:[\s,.!]+(?:угу|ага|да|понятно|ясно|хорошо))*[\s.!…]*$/iu;

/** Насколько законченной выглядит фраза — по тексту. */
export function looksFinished(text: string): 'yes' | 'unsure' | 'no' {
  const clean = text.trim();
  if (/(?:…|\.\.\.|[,—–-])$/u.test(clean) || UNFINISHED.test(clean.replace(/[.!?]+$/u, ''))) return 'no';
  if (/[.!?]$/u.test(clean) || matchVoiceControl(clean) !== null) return 'yes';
  return 'unsure';
}

export function isBackchannel(text: string): boolean {
  return BACKCHANNEL.test(text.trim());
}

/** Whisper на тишине и шуме пишет одно и то же из субтитров. */
const PHANTOM = /субтитр|редактор|корректор|продолжение следует|спасибо за (?:просмотр|внимание)|подпис(?:ывай|ка|ь)|amara\.org|dimatorzok|thank(?:s| you) for watching|^you\.?$|תודה (?:רבה )?שצפיתם|כתוביות/iu;

/** Услышанное без пометок шума; осмысленного нет — пустая строка. Цифры остаются: «22,86» — это ответ. */
export function heardText(raw: string): string {
  const text = raw.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|♪+/gu, ' ').replace(/\s+/gu, ' ').trim();
  if (!/[\p{L}\d]/u.test(text) || PHANTOM.test(text)) return '';
  return text;
}

function joined(frames: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(frames.length * EAR_FRAME);
  frames.forEach((f, i) => out.set(f, i * EAR_FRAME));
  return out;
}

export class Ears {
  private pre: Array<{ samples: Float32Array; foreign: boolean }> = [];
  private phrase: Float32Array[] = [];
  private open = false;
  private voiced = 0;
  /** Сколько речи набралось в коротком слове поверх репетитора и сколько кусков после него. */
  private wordMs = 0;
  private afterWord = 0;
  private silence = 0;
  /** Репетитор придержан, решаем — перебили его или показалось. */
  private hushed = false;
  private overTutor = false;
  private hushedFor = 0;
  /** Сколько речи слышно уже в тишине, когда репетитор придержан. */
  private wentOn = 0;
  private peek: { version: number; text: string | null; end: number | null; voicedAt: number; stale: AbortController } | null = null;
  private version = 0;

  constructor(private readonly d: EarsDeps) {}

  get listening(): boolean {
    return this.open;
  }

  /** `own` — кусок объясняется тем, что играет из колонок. */
  frame(samples: Float32Array, speech: boolean, own = false): void {
    if (!this.open) {
      this.pre.push({ samples, foreign: speech && !own });
      while (this.pre.length * FRAME_MS > PRE_ROLL_LEAKY_MS) this.pre.shift();
      this.voiced = !speech ? 0 : own ? Math.max(0, this.voiced - FRAME_MS / 2) : this.voiced + FRAME_MS;
      const tutor = this.d.tutor();
      if (this.voiced < (tutor.speaking ? HUSH_MS : START_MS)) {
        // Конец слова — по чужому голосу, а не по детектору: тот держит «речь» ещё полсекунды тишины.
        if (speech && !own) {
          this.wordMs = Math.max(this.wordMs, this.voiced);
          this.afterWord = 0;
        } else if (this.wordMs > 0 && ++this.afterWord === WORD_TAIL_FRAMES) {
          if (tutor.speaking && this.wordMs >= WORD_FROM_MS) void this.word();
          this.wordMs = 0;
        }
        return;
      }
      this.wordMs = 0;
      this.open = true;
      this.overTutor = tutor.speaking;
      this.silence = 0;
      const back = !tutor.speaking ? PRE_ROLL_MS : this.d.leaky?.() ? this.foreignFor() : PRE_ROLL_OVER_MS;
      this.phrase = this.pre.slice(-Math.floor(back / FRAME_MS)).map((p) => p.samples);
      this.pre = [];
      if (tutor.speaking) {
        this.hushed = true;
        this.d.onHush();
      }
      this.d.onListening(true);
      return;
    }

    this.phrase.push(samples);
    if (this.hushed) {
      this.hushedFor += FRAME_MS;
      if (speech && this.hushedFor > ECHO_TAIL_MS) this.wentOn += FRAME_MS;
    }
    if (speech) {
      this.voiced += FRAME_MS;
      this.silence = 0;
      // Заговорил снова — заранее распознанное устарело.
      if (this.peek && this.voiced - this.peek.voicedAt > FRAME_MS * 2) this.forget();
      if (this.phrase.length * FRAME_MS >= MAX_PHRASE_MS) this.finish('длинная фраза');
      return;
    }
    this.silence += FRAME_MS;
    if (this.silence >= PEEK_MS && !this.peek) this.look();
    if (this.peek?.text && !this.hushed && this.d.penBusy?.()) return;
    if (this.peek && this.peek.text !== null && this.silence >= this.patience(this.peek.text, this.peek.end)) this.finish();
  }

  private async word(): Promise<void> {
    const audio = joined(this.pre.slice(-Math.floor(WORD_MS / FRAME_MS)).map((p) => p.samples));
    const text = heardText(await this.d.transcribe(audio).catch(() => ''));
    if (!this.open && roomCommand(text, true) !== null) this.d.onPhrase(text, { interrupted: true, samples: audio.length, waitedMs: WORD_TAIL_FRAMES * FRAME_MS });
  }

  /** Сколько миллисекунд назад поверх колонок заговорил кто-то ещё. */
  private foreignFor(): number {
    let first = this.pre.length - 1;
    for (let i = first; i >= 0 && (first - i) * FRAME_MS <= LEAKY_GAP_MS; i -= 1) if (this.pre[i]?.foreign) first = i;
    return (this.pre.length - first + LEAD_FRAMES) * FRAME_MS;
  }

  /** Брошенное распознавание освобождает очередь: иначе следующее ждёт его до двух секунд. */
  private forget(): void {
    if (this.peek?.text === null) this.peek.stale.abort();
    this.peek = null;
  }

  /** Сколько тишины ждать после такой фразы. */
  private patience(text: string, end: number | null): number {
    if (!text) return PEEK_MS;
    const looks = looksFinished(text);
    if (matchVoiceControl(text) !== null) return PEEK_MS;
    if (looks === 'no') return end !== null && end > 0.85 ? UNSURE_MS : THINKING_MS;
    if (end !== null) {
      if (end >= 0.6) return DONE_MS;
      return end < 0.25 ? THINKING_MS * 0.7 : UNSURE_MS;
    }
    if (looks === 'yes') return DONE_MS * 1.25;
    return /\p{Script=Hebrew}/u.test(text) ? HEBREW_MS : UNSURE_MS;
  }

  private look(): void {
    const version = ++this.version;
    const peek = { version, text: null as string | null, end: null as number | null, voicedAt: this.voiced, stale: new AbortController() };
    this.peek = peek;
    const audio = this.sound();
    const end = this.d.turnEnd ? this.d.turnEnd(audio).catch(() => null) : Promise.resolve(null);
    void Promise.all([this.d.transcribe(audio, peek.stale.signal), end])
      .then(([text, probability]) => {
        if (this.peek !== peek) return;
        peek.text = heardText(text);
        peek.end = probability;
        // Придержали репетитора зря — вернуть его сразу, не дожидаясь конца тишины.
        if (this.hushed && this.isNothing(peek.text)) this.finish();
      })
      .catch((error: unknown) => {
        if (this.peek !== peek) return;
        this.d.log?.(`не расслышал: ${error instanceof Error ? error.message : String(error)}`);
        peek.text = '';
      });
  }

  private isNothing(text: string): boolean {
    if (!text) return true;
    if (matchVoiceControl(text) !== null) return false;
    if (!this.overTutor) return false;
    if ((this.wentOn < ALONE_MS && this.d.isEcho(text)) || (this.d.leaky?.() && this.wentOn < GOES_ON_MS)) return true;
    return !this.d.tutor().asking && isBackchannel(text);
  }

  private sound(): Float32Array {
    return joined(this.phrase);
  }

  private finish(why?: string): void {
    const text = this.peek?.text ?? null;
    const samples = this.phrase.length * EAR_FRAME;
    const { hushed, overTutor, silence } = this;
    const audio = text === null ? this.sound() : null;
    const nothing = text !== null && this.isNothing(text);
    this.reset();
    if (audio) {
      // Фраза упёрлась в предел раньше тишины: распознаётся как есть.
      this.d.log?.(why ?? 'фраза закрыта без распознанного');
      void this.d.transcribe(audio).then((raw) => {
        const heard = heardText(raw);
        if (heard) this.d.onPhrase(heard, { interrupted: overTutor, samples, waitedMs: silence });
        else if (hushed) this.d.onFalseAlarm();
      }, () => hushed && this.d.onFalseAlarm());
      return;
    }
    if (nothing || !text) {
      if (hushed) this.d.onFalseAlarm();
      return;
    }
    this.d.onPhrase(text, { interrupted: overTutor, samples, waitedMs: silence });
  }

  reset(): void {
    if (this.open) this.d.onListening(false);
    this.open = false;
    this.hushed = false;
    this.overTutor = false;
    this.hushedFor = 0;
    this.wentOn = 0;
    this.voiced = 0;
    this.wordMs = 0;
    this.silence = 0;
    this.phrase = [];
    this.pre = [];
    this.forget();
  }
}
