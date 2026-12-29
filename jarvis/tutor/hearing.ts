/**
 * Слух урока: маленькие модели через sherpa-onnx, на процессоре, каждая в
 * отдельном процессе.
 *
 * GigaAM v4 понимает русский и английский вперемешку, сам ставит знаки и пишет
 * числа цифрами; иврит слышит zipformer от ivrit.ai. Видеокарта им не нужна:
 * Whisper на карте, занятой игрой, отвечал через 1,2–6,7 с, эти на забитом
 * процессоре — через 0,2–0,5.
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { installArchive, type ModelInstallProgress } from '../voice/modelArchive';
import { EAR_RATE } from './ears';
import { startEngine, type Engine } from './engine';
import { installPack, packBytes, type PackFile } from './pack';
import type { SpeechLanguage } from './types';

/** Услышанное и уверенность в нём: средний логарифм вероятности, ноль — уверен полностью. */
export interface Said {
  text: string;
  sure: number;
}

export interface EarModel {
  pack: string;
  languages: readonly SpeechLanguage[];
  bytes: number;
  files: { encoder: string; decoder: string; joiner: string; tokens: string };
  /** Код, который заводит `recognizer` и `recognize(samples)`. */
  engine: string;
  install(installRoot: string, onProgress?: (p: ModelInstallProgress) => void): Promise<unknown>;
}

const GIGA = 'sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28';
const GIGA_BYTES = 166_999_918;

export const RU_EN_EARS: EarModel = {
  pack: GIGA,
  languages: ['ru', 'en'],
  bytes: GIGA_BYTES,
  files: { encoder: 'encoder.int8.onnx', decoder: 'decoder.onnx', joiner: 'joiner.onnx', tokens: 'tokens.txt' },
  engine: `
const recognizer = new sherpa.OfflineRecognizer({
  featConfig: { sampleRate: d.rate, featureDim: 64 },
  modelConfig: { ...model, modelType: 'nemo_transducer' },
  decodingMethod: 'greedy_search',
});
const recognize = (samples) => {
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate: d.rate, samples });
  recognizer.decode(stream);
  const r = recognizer.getResult(stream);
  return { text: r.text, probs: r.ys_log_probs };
};`,
  install: (installRoot, onProgress) =>
    installArchive({
      url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${GIGA}.tar.bz2`,
      installRoot,
      rootDirName: GIGA,
      expectedBytes: GIGA_BYTES,
      sha256: 'e4221f872c942dd8b552df3c855eb7a7a01ab11893a0aceae7578bef2b5b2b23',
      isInstalled: async () => earsInstalled(RU_EN_EARS, installRoot),
      onProgress,
    }),
};

const ZIPFORMER = 'zipformer2-66m-streaming-he';
const HEBREW_SITE = `https://huggingface.co/ivrit-ai/${ZIPFORMER}/resolve/ee769a2a13b887f91572eec349458bfb0fe79e7a/sherpa-onnx`;
const HEBREW_FILES: readonly PackFile[] = [
  { file: 'tokens.txt', url: `${HEBREW_SITE}/tokens.txt`, bytes: 17_086, sha256: 'e4ebb5e72a6aeef47437a55fa2308ebbedb7c51c557de7a89bf965c23ea9af4a' },
  { file: 'joiner.int8.onnx', url: `${HEBREW_SITE}/joiner.int8.onnx`, bytes: 771_805, sha256: '1d2c6d8e6dabc5eb52de52e95718e9bdfbffbfe7ead3808fb5ffd74e83bd9cae' },
  { file: 'decoder.int8.onnx', url: `${HEBREW_SITE}/decoder.int8.onnx`, bytes: 1_049_105, sha256: 'feb03e7c8aa761593a9284a6fa1e91259be3702de75f630062256c1a59c5a906' },
  { file: 'encoder.int8.onnx', url: `${HEBREW_SITE}/encoder.int8.onnx`, bytes: 70_478_964, sha256: '6c6febcb74a09435315a1d872a6539f6e7fc2c333533f14c74edc0e85c49ffcd' },
];

export const HEBREW_EARS: EarModel = {
  pack: ZIPFORMER,
  languages: ['he'],
  bytes: packBytes(HEBREW_FILES),
  files: { encoder: 'encoder.int8.onnx', decoder: 'decoder.int8.onnx', joiner: 'joiner.int8.onnx', tokens: 'tokens.txt' },
  // Потоковая: разбирает кусками по 1,28 с, и последний надо дотолкать тишиной.
  engine: `
const recognizer = new sherpa.OnlineRecognizer({
  featConfig: { sampleRate: d.rate, featureDim: 80 },
  modelConfig: { ...model, modelType: 'zipformer2' },
  decodingMethod: 'greedy_search',
});
const recognize = (samples) => {
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate: d.rate, samples });
  stream.acceptWaveform({ sampleRate: d.rate, samples: new Float32Array(d.rate * 1.5) });
  stream.inputFinished();
  while (recognizer.isReady(stream)) recognizer.decode(stream);
  const r = recognizer.getResult(stream);
  return { text: r.text, probs: r.ys_probs };
};`,
  install: (installRoot, onProgress) => installPack(path.join(installRoot, ZIPFORMER), HEBREW_FILES, 'слух на иврите', onProgress),
};

export function earsInstalled(model: EarModel, installRoot: string): boolean {
  return Object.values(model.files).every((f) => existsSync(path.join(installRoot, model.pack, f)));
}

const engineOf = (model: EarModel): string => `
const sherpa = require(d.sherpaPath);
const model = { transducer: { encoder: d.files.encoder, decoder: d.files.decoder, joiner: d.files.joiner }, tokens: d.files.tokens, numThreads: d.threads, provider: 'cpu', debug: false };
${model.engine}
const hear = (samples) => {
  const { text, probs } = recognize(samples);
  return { text: text.trim(), sure: probs && probs.length ? probs.reduce((a, b) => a + b, 0) / probs.length : -Infinity };
};
hear(new Float32Array(d.rate));
port.post({ ready: true });
const stale = new Set();
const queue = [];
let busy = false;
function next() {
  const job = queue.shift();
  if (!job) { busy = false; stale.clear(); return; }
  try {
    port.post(stale.has(job.id) ? { id: job.id, error: 'брошено' } : { id: job.id, said: hear(job.samples) });
  } catch (error) {
    port.post({ id: job.id, error: String(error && error.message || error) });
  }
  // «Брошено» приходит сообщением: ему нужен оборот цикла между фразами.
  setImmediate(next);
}
port.on((m) => {
  if (m.stale) { stale.add(m.stale); return; }
  queue.push(m);
  if (!busy) { busy = true; setImmediate(next); }
});
`;

/** Модель зависла: фразу отдаём запасному слуху. */
const PATIENCE_MS = 8_000;

export interface LessonHearingOptions {
  model: EarModel;
  installRoot: string;
  log?(line: string): void;
  /** Для теста: вместо модели. */
  start?(): Engine;
}

export class LessonHearing {
  private engine: Engine | null = null;
  private up: Promise<void> = Promise.resolve();
  private failures = 0;
  private next = 0;
  private readonly waiting = new Map<number, { resolve(said: Said): void; reject(e: Error): void }>();

  constructor(private readonly o: LessonHearingOptions) {}

  get model(): EarModel {
    return this.o.model;
  }

  /** Стоит и работает; после второго падения подряд — уже нет. */
  get able(): boolean {
    return this.failures < 2 && (this.o.start !== undefined || earsInstalled(this.o.model, this.o.installRoot));
  }

  warm(): void {
    if (this.engine || !this.able) return;
    const engine = (this.o.start ?? (() => this.start()))();
    this.engine = engine;
    let ready = (): void => undefined;
    let never = (_e: Error): void => undefined;
    this.up = new Promise((resolve, reject) => {
      ready = resolve;
      never = reject;
    });
    this.up.catch(() => undefined);
    engine.on('message', (m: { id?: number; said?: Said; error?: string; ready?: boolean }) => {
      if (m.ready) ready();
      if (m.id === undefined) return;
      const waiter = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (!m.said) waiter?.reject(new Error(m.error ?? 'не распозналось'));
      else {
        this.failures = 0;
        waiter?.resolve(m.said);
      }
    });
    engine.on('end', (why) => {
      never(new Error(why));
      this.engine = null;
      this.failures += 1;
      this.o.log?.(`слух урока упал: ${why}`);
      this.rejectAll(why);
    });
  }

  private start(): Engine {
    const find = typeof require === 'function' ? require : createRequire(import.meta.url);
    return startEngine(engineOf(this.o.model), {
      sherpaPath: find.resolve('sherpa-onnx-node'),
      files: Object.fromEntries(Object.entries(this.o.model.files).map(([k, f]) => [k, path.join(this.o.installRoot, this.o.model.pack, f)])),
      rate: EAR_RATE,
      threads: Math.max(1, Math.min(3, Math.floor(os.cpus().length / 4))),
    });
  }

  async hear(samples: Float32Array, stale?: AbortSignal): Promise<Said> {
    this.warm();
    await this.up;
    const { engine } = this;
    if (!engine) throw new Error('слух урока не работает');
    if (stale?.aborted) throw new Error('брошено');
    const id = (this.next += 1);
    return await new Promise<Said>((resolve, reject) => {
      const drop = (why: string): void => {
        if (!this.waiting.delete(id)) return;
        clearTimeout(timer);
        engine.post({ stale: id });
        reject(new Error(why));
      };
      const timer = setTimeout(() => drop('слух урока не ответил'), PATIENCE_MS);
      const done = <T>(settle: (value: T) => void) => (value: T): void => {
        clearTimeout(timer);
        settle(value);
      };
      this.waiting.set(id, { resolve: done(resolve), reject: done(reject) });
      stale?.addEventListener('abort', () => drop('брошено'), { once: true });
      engine.post({ id, samples });
    });
  }

  private rejectAll(why: string): void {
    for (const w of this.waiting.values()) w.reject(new Error(why));
    this.waiting.clear();
  }

  dispose(): void {
    this.engine?.stop();
    this.engine = null;
    this.failures = 2;
    this.rejectAll('брошено');
  }
}
