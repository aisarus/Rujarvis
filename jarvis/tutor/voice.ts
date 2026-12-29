/**
 * Голос репетитора: Supertonic 3 через sherpa-onnx, в отдельном процессе.
 *
 * Он живее Piper, которым говорит Джарвис, но впятеро тяжелее, поэтому
 * движок здесь настоящий (sherpa-onnx-node), а не WASM. Слабому компьютеру он
 * не по силам: скорость меряется на каждой фразе, и если синтез не успевает
 * за речью, урок продолжает голос Piper.
 *
 * Версия sherpa-onnx-node закреплена на 1.13: начиная с 2.0 из неё убран
 * espeak-ng, и голоса Piper с ней не говорят.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { installArchive, type ModelInstallProgress } from '../voice/modelArchive';
import { decodeWav, encodeWav16 } from '../voice/wav';
import { startEngine, type Engine } from './engine';
import { isOpener, spokenKey } from './openers';
import type { SpeechLanguage } from './types';

const PACK = 'sherpa-onnx-supertonic-3-tts-int8-2026-05-11';
export const HEBREW_PACK = 'piper-he_IL-noa-medium';
export const LIVE_VOICE = {
  id: PACK,
  url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${PACK}.tar.bz2`,
  bytes: 128_774_318,
  sha256: '82fa96f91c4ef8abaae3a14a3f4153facf88bed821d1f7331cec2700f432c427',
} as const;

const FILES = { durationPredictor: 'duration_predictor.int8.onnx', textEncoder: 'text_encoder.int8.onnx', vectorEstimator: 'vector_estimator.int8.onnx', vocoder: 'vocoder.int8.onnx', ttsJson: 'tts.json', unicodeIndexer: 'unicode_indexer.bin', voiceStyle: 'voice.bin' };

export function liveVoiceInstalled(installRoot: string): boolean {
  return Object.values(FILES).every((f) => existsSync(path.join(installRoot, PACK, f)));
}

export function installLiveVoice(installRoot: string, onProgress?: (p: ModelInstallProgress) => void, signal?: AbortSignal): Promise<string> {
  return installArchive({
    url: LIVE_VOICE.url,
    installRoot,
    rootDirName: PACK,
    expectedBytes: LIVE_VOICE.bytes,
    sha256: LIVE_VOICE.sha256,
    isInstalled: async () => liveVoiceInstalled(installRoot),
    onProgress,
    signal,
  });
}

export interface Speech {
  samples: Float32Array;
  sampleRate: number;
}

export interface SayOptions {
  language: SpeechLanguage;
  /** 1 — обычный темп. */
  speed?: number;
  /** Первая фраза ответа: важнее успеть, чем отшлифовать. */
  hurry?: boolean;
  voice?: number;
  /** Раньше всего, что уже ждёт голоса. */
  next?: boolean;
  /** Сохранить запись: понадобится ещё не раз. */
  keep?: boolean;
}

export interface TutorVoice {
  say(text: string, options: SayOptions): Promise<Speech>;
  /** Умеет хранить записи и говорить разными голосами: частые начала фраз стоит озвучить заранее. */
  readonly keeps?: boolean;
  /** Бросить всё, что ещё не прозвучало: ученик заговорил. */
  drop(): void;
  dispose(): void;
}

/** На трёх шагах Whisper не узнаёт 43% букв, на четырёх 6%, на двенадцати 5%: меньше четырёх нельзя. */
const STEPS = { quick: 4, fine: 5 };
const EDGE_START_S = 0.03;
const EDGE_END_S = 0.2;
const LOUDNESS = 0.085;
const PEAK = 0.95;

/**
 * Фраза без пустых краёв и ровной громкости. Supertonic оставляет по трети
 * секунды тишины с обеих сторон, а громкость у него пляшет в три раза от
 * фразы к фразе: в уроке это лишнее ожидание и крик посреди разговора.
 */
export function tidied({ samples, sampleRate }: Speech): Speech {
  const frame = Math.max(1, Math.round(sampleRate * 0.02));
  const power: number[] = [];
  for (let at = 0; at < samples.length; at += frame) {
    const end = Math.min(samples.length, at + frame);
    let sum = 0;
    for (let i = at; i < end; i += 1) sum += (samples[i] as number) ** 2;
    power.push(Math.sqrt(sum / (end - at)));
  }
  const top = power.reduce((a, b) => Math.max(a, b), 0);
  if (top < 1e-4) return { samples, sampleRate };
  const heard = (p: number): boolean => p > top * 0.05;
  const from = Math.max(0, power.findIndex(heard) * frame - Math.round(EDGE_START_S * sampleRate));
  const to = Math.min(samples.length, (power.findLastIndex(heard) + 1) * frame + Math.round(EDGE_END_S * sampleRate));
  const voiced = power.filter((p) => p > top * 0.15);
  const loudness = Math.sqrt(voiced.reduce((a, p) => a + p * p, 0) / voiced.length);
  const out = samples.slice(from, to);
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  const gain = Math.min(LOUDNESS / loudness, PEAK / peak);
  for (let i = 0; i < out.length; i += 1) out[i] = (out[i] as number) * gain;
  return { samples: out, sampleRate };
}

/** Кодом-строкой: переживает сборку в один файл, как поток синтеза в `voice/tts.ts`. */
const ENGINE = `
const sherpa = require(d.sherpaPath);
const tts = new sherpa.OfflineTts({ model: { supertonic: d.files, numThreads: d.threads, debug: false, provider: 'cpu' }, maxNumSentences: 1 });
port.post({ ready: true });
let floor = 0;
const queue = [];
let busy = false;
function next() {
  const job = queue.shift();
  if (!job) { busy = false; return; }
  busy = true;
  if (job.id < floor) { port.post({ id: job.id, dropped: true }); setImmediate(next); return; }
  const started = Date.now();
  try {
    const generationConfig = new sherpa.GenerationConfig({ sid: job.sid, speed: job.speed, numSteps: job.steps, silenceScale: 0.2, extra: { lang: job.lang } });
    // Electron запрещает внешнюю память в буферах: без этого ключа падает с «External buffers are not allowed».
    const out = tts.generate({ text: job.text, sid: job.sid, speed: job.speed, enableExternalBuffer: false, generationConfig });
    const samples = new Float32Array(out.samples);
    port.post({ id: job.id, samples, sampleRate: out.sampleRate, ms: Date.now() - started });
  } catch (error) {
    port.post({ id: job.id, error: String(error && error.message || error) });
  }
  port.rest(next);
}
port.on((m) => {
  if (m.floor) { floor = m.floor; return; }
  if (m.next) queue.unshift(m); else queue.push(m);
  if (!busy) { busy = true; setImmediate(next); }
});
`;

/** Начало ответа дольше этого — в журнал: видно, очередь держала или сам синтез. */
const LONG_MS = 3000;

/** Синтез медленнее этой доли длительности речи — компьютер не тянет. */
const TOO_SLOW = 0.95;

export interface LiveVoiceOptions {
  installRoot: string;
  /** Чем говорить, если живой голос не поспевает или сломался. */
  fallback?: TutorVoice;
  hebrew?: TutorVoice;
  log?(line: string): void;
}

export class LiveVoice implements TutorVoice {
  private engine: Engine | null = null;
  private next = 0;
  private slow = 0;
  private broken = false;
  private falls = 0;
  private rough = false;
  private readonly kept = new Map<string, Speech>();
  private readonly waiting = new Map<number, { resolve(s: Speech): void; reject(e: Error): void; long: boolean; first: boolean; since: number }>();

  constructor(private readonly o: LiveVoiceOptions) {}

  warm(): void {
    if (this.engine || this.broken) return;
    const root = path.join(this.o.installRoot, PACK);
    const find = typeof require === 'function' ? require : createRequire(import.meta.url);
    const engine = startEngine(ENGINE, {
      sherpaPath: find.resolve('sherpa-onnx-node'),
      files: Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, path.join(root, f)])),
      threads: Math.max(2, Math.min(6, Math.floor(os.cpus().length / 2))),
    });
    this.engine = engine;
    engine.on('message', (m: { id?: number; samples?: Float32Array; sampleRate?: number; ms?: number; error?: string; dropped?: boolean }) => {
      if (m.id === undefined) return;
      const waiter = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (!waiter) return;
      if (!m.samples || !m.sampleRate) {
        waiter.reject(new Error(m.dropped ? 'брошено' : (m.error ?? 'синтез не удался')));
        return;
      }
      const took = Date.now() - waiter.since;
      if (waiter.first && took > LONG_MS) this.o.log?.(`фраза ждала голоса ${(took / 1000).toFixed(1)} с, из них синтез ${((m.ms ?? 0) / 1000).toFixed(1)}`);
      if (waiter.long) this.judge((m.ms ?? 0) / 1000 / (m.samples.length / m.sampleRate));
      waiter.resolve(tidied({ samples: m.samples, sampleRate: m.sampleRate }));
    });
    engine.on('end', (why) => {
      this.engine = null;
      this.falls += 1;
      this.broken = this.falls > 1;
      this.o.log?.(`живой голос отказал: ${why}`);
      for (const w of this.waiting.values()) w.reject(new Error(why));
      this.waiting.clear();
    });
  }

  /** Не поспевает — сначала грубее синтез; и так не успел несколько фраз подряд — дальше говорит запасной голос. */
  private judge(ratio: number): void {
    this.slow = ratio > TOO_SLOW ? this.slow + 1 : 0;
    this.rough ||= this.slow >= 2;
    if (this.slow < 6 || !this.o.fallback) return;
    this.o.log?.(`живой голос не поспевает (${ratio.toFixed(2)} от длительности речи) — дальше говорит запасной`);
    this.broken = true;
  }

  async say(text: string, options: SayOptions): Promise<Speech> {
    // Иврита у Supertonic и обычных голосов нет.
    const hebrew = options.language === 'he';
    if (!hebrew && !this.keeps) return this.other(text, options);
    const file = this.keptFile(text, options);
    const ready = this.recall(file);
    if (ready) return ready;
    if (hebrew) {
      if (!this.o.hebrew) throw new Error('голоса на иврите нет');
      const speech = await this.o.hebrew.say(text, options);
      if (options.keep) this.remember(file, speech);
      return speech;
    }
    const pieces = breaths(text);
    if (pieces.length > 1) return joined(await Promise.all(pieces.map((p) => this.say(p, options)))) as Speech;
    this.warm();
    const { engine } = this;
    if (!engine) return this.other(text, options);
    const id = (this.next += 1);
    try {
      const speech = await new Promise<Speech>((resolve, reject) => {
        this.waiting.set(id, { resolve, reject, long: text.length > 30, first: options.hurry === true, since: Date.now() });
        engine.post({ id, next: options.next, text, sid: options.voice ?? 0, speed: 1.05 * (options.speed ?? 1), steps: options.hurry || this.rough ? STEPS.quick : STEPS.fine, lang: options.language });
      });
      if (options.keep) this.remember(file, speech);
      return speech;
    } catch (error) {
      if (error instanceof Error && error.message === 'брошено') throw error;
      return this.other(text, options);
    }
  }

  get keeps(): boolean {
    return !this.broken && liveVoiceInstalled(this.o.installRoot);
  }

  private keptFile(text: string, options: SayOptions): string {
    const key = [options.language, options.voice ?? 0, options.speed ?? 1, spokenKey(text)].join('|');
    return path.join(this.o.installRoot, options.language === 'he' ? HEBREW_PACK : PACK, 'said', `${createHash('sha1').update(key).digest('hex').slice(0, 16)}.wav`);
  }

  private recall(file: string): Speech | null {
    const known = this.kept.get(file);
    if (known) return known;
    if (!existsSync(file)) return null;
    try {
      const speech = decodeWav(readFileSync(file));
      this.kept.set(file, speech);
      return speech;
    } catch {
      // Файл оборван — озвучится заново.
      return null;
    }
  }

  private remember(file: string, speech: Speech): void {
    this.kept.set(file, speech);
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, encodeWav16(speech.samples, speech.sampleRate));
    } catch (error) {
      this.o.log?.(`запись фразы не сохранилась: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private other(text: string, options: SayOptions): Promise<Speech> {
    if (!this.o.fallback) return Promise.reject(new Error('говорить нечем'));
    return this.o.fallback.say(text, options);
  }

  drop(): void {
    this.engine?.post({ floor: this.next + 1 });
    this.o.fallback?.drop();
    this.o.hebrew?.drop();
  }

  dispose(): void {
    this.engine?.stop();
    this.engine = null;
    for (const w of this.waiting.values()) w.reject(new Error('брошено'));
    this.waiting.clear();
    this.o.fallback?.dispose();
    this.o.hebrew?.dispose();
  }
}

/** Куски разных голосов → один звук: у Piper и Supertonic разная частота. */
export function joined(parts: readonly Speech[]): Speech | null {
  if (parts.length <= 1) return parts[0] ?? null;
  const sampleRate = Math.max(...parts.map((p) => p.sampleRate));
  const gap = Math.round(sampleRate * 0.06);
  const pieces = parts.map((p) => (p.sampleRate === sampleRate ? p.samples : stretched(p.samples, sampleRate / p.sampleRate)));
  const out = new Float32Array(pieces.reduce((n, p) => n + p.length + gap, -gap));
  let at = 0;
  for (const piece of pieces) {
    out.set(piece, at);
    at += piece.length + gap;
  }
  return { samples: out, sampleRate };
}

function stretched(samples: Float32Array, ratio: number): Float32Array {
  const out = new Float32Array(Math.floor(samples.length * ratio));
  for (let i = 0; i < out.length; i += 1) {
    const at = i / ratio;
    const low = Math.floor(at);
    const a = samples[low] ?? 0;
    out[i] = a + ((samples[low + 1] ?? a) - a) * (at - low);
  }
  return out;
}

const BREATH = 80;

/**
 * Длинная фраза → куски по знакам, как на вдохах. Синтез не остановить на
 * полуслове: под нагрузкой фраза в 140 знаков держала его шесть секунд, и
 * столько же перебивший ждал ответа.
 */
export function breaths(text: string): string[] {
  const out: string[] = [];
  for (const piece of text.split(/(?<=[.!?…;:,])\s+|\s+(?=[—–]\s)/u)) {
    const last = out.at(-1);
    if (last !== undefined && (last.length + piece.length < BREATH || piece.length < 16)) out[out.length - 1] = `${last} ${piece}`;
    else out.push(piece);
  }
  return out;
}

/** Кусок фразы на одном языке: у иврита, латиницы и кириллицы голоса разные. */
export interface SpeechRun {
  text: string;
  language: SpeechLanguage;
}

/**
 * Фраза → куски по письменностям. Латиница внутри русской фразы остаётся с
 * ней: «формула с x» двумя голосами звучала бы заиканием.
 */
export function speechRuns(text: string, main: SpeechLanguage): SpeechRun[] {
  const runs: SpeechRun[] = [];
  const letters = { he: (text.match(/\p{Script=Hebrew}/gu) ?? []).length, ru: (text.match(/\p{Script=Cyrillic}/gu) ?? []).length, en: (text.match(/\p{Script=Latin}/gu) ?? []).length };
  const base: SpeechLanguage = letters.ru > 0 ? 'ru' : letters.en > 0 && letters.he === 0 ? 'en' : letters.he > 0 && letters.en === 0 ? 'he' : letters.en > 0 ? 'en' : main;
  for (const piece of text.split(/((?:\p{Script=Hebrew}[\p{M}'"׳״-]*)+(?:[\s,.!?-]+(?:\p{Script=Hebrew}[\p{M}'"׳״-]*)+)*[.!?]?)/u)) {
    if (!/[\p{L}\d]/u.test(piece)) {
      const last = runs.at(-1);
      if (last && last.language === base) last.text += piece;
      continue;
    }
    runs.push({ text: piece.trim(), language: /\p{Script=Hebrew}/u.test(piece) ? 'he' : base });
  }
  return runs.map((r) => ({ ...r, text: r.text.trim() })).filter((r) => r.text);
}

/** Начало первой фразы до запятой: оно зазвучит, пока озвучивается остальное. */
export function headAndTail(text: string): [string, string] | null {
  for (const m of text.matchAll(/[,;:](?=\s)|\s[—–](?=\s)/gu)) {
    const at = m.index + m[0].length;
    if (at < 9 && !isOpener(text.slice(0, at))) continue;
    if (at > 48 || text.length - at < 14) return null;
    return [text.slice(0, at).trim(), text.slice(at).trim()];
  }
  return null;
}

/** Для субтитров: ударение над гласной нужно голосу, а не глазу. */
export function withoutStress(text: string): string {
  return text.normalize('NFD').replace(/([аеёиоуыэюяАЕЁИОУЫЭЮЯ])́/gu, '$1').normalize('NFC');
}
