/**
 * Слух урока: GigaAM v4 через sherpa-onnx, на процессоре, в отдельном потоке.
 *
 * Понимает русский и английский вперемешку, сам ставит знаки и пишет числа
 * цифрами. Видеокарта ему не нужна: Whisper на карте, занятой игрой, отвечал
 * через 1,2–4,7 с, этот на забитом процессоре — через 0,2–0,5.
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import { installArchive, type ModelInstallProgress } from '../voice/modelArchive';
import { EAR_RATE } from './ears';
import type { SpeechLanguage } from './types';

const PACK = 'sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28';
export const LESSON_EARS = {
  url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${PACK}.tar.bz2`,
  bytes: 166999918,
  sha256: 'e4221f872c942dd8b552df3c855eb7a7a01ab11893a0aceae7578bef2b5b2b23',
  languages: ['ru', 'en'] as readonly SpeechLanguage[],
} as const;

const FILES = { encoder: 'encoder.int8.onnx', decoder: 'decoder.onnx', joiner: 'joiner.onnx', tokens: 'tokens.txt' };

export function lessonEarsInstalled(installRoot: string): boolean {
  return Object.values(FILES).every((f) => existsSync(path.join(installRoot, PACK, f)));
}

export function installLessonEars(installRoot: string, onProgress?: (p: ModelInstallProgress) => void): Promise<string> {
  return installArchive({
    url: LESSON_EARS.url,
    installRoot,
    rootDirName: PACK,
    expectedBytes: LESSON_EARS.bytes,
    sha256: LESSON_EARS.sha256,
    isInstalled: async () => lessonEarsInstalled(installRoot),
    onProgress,
  });
}

const WORKER = `
const { parentPort, workerData: d } = require('node:worker_threads');
const sherpa = require(d.sherpaPath);
const recognizer = new sherpa.OfflineRecognizer({
  featConfig: { sampleRate: d.rate, featureDim: 64 },
  modelConfig: { transducer: { encoder: d.files.encoder, decoder: d.files.decoder, joiner: d.files.joiner }, tokens: d.files.tokens, modelType: 'nemo_transducer', numThreads: d.threads, provider: 'cpu', debug: false },
  decodingMethod: 'greedy_search',
});
const hear = (samples) => {
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate: d.rate, samples });
  recognizer.decode(stream);
  return recognizer.getResult(stream).text.trim();
};
hear(new Float32Array(d.rate));
parentPort.postMessage({ ready: true });
const stale = new Set();
const queue = [];
let busy = false;
function next() {
  const job = queue.shift();
  if (!job) { busy = false; stale.clear(); return; }
  try {
    parentPort.postMessage(stale.has(job.id) ? { id: job.id, error: 'брошено' } : { id: job.id, text: hear(job.samples) });
  } catch (error) {
    parentPort.postMessage({ id: job.id, error: String(error && error.message || error) });
  }
  // «Брошено» приходит сообщением: ему нужен оборот цикла между фразами.
  setImmediate(next);
}
parentPort.on('message', (m) => {
  if (m.stale) { stale.add(m.stale); return; }
  queue.push(m);
  if (!busy) { busy = true; setImmediate(next); }
});
`;

/** Модель зависла: фразу отдаём запасному слуху. */
const PATIENCE_MS = 8_000;

export interface LessonHearingOptions {
  installRoot: string;
  log?(line: string): void;
  /** Для теста: свой поток вместо модели. */
  start?(): Pick<Worker, 'on' | 'postMessage' | 'terminate' | 'unref'>;
}

export class LessonHearing {
  private worker: Pick<Worker, 'on' | 'postMessage' | 'terminate' | 'unref'> | null = null;
  private up: Promise<void> = Promise.resolve();
  private failures = 0;
  private next = 0;
  private readonly waiting = new Map<number, { resolve(text: string): void; reject(e: Error): void }>();

  constructor(private readonly o: LessonHearingOptions) {}

  /** Стоит и работает; после второго падения подряд — уже нет. */
  get able(): boolean {
    return this.failures < 2 && (this.o.start !== undefined || lessonEarsInstalled(this.o.installRoot));
  }

  warm(): void {
    if (this.worker || !this.able) return;
    const worker = (this.o.start ?? (() => this.start()))();
    this.worker = worker;
    let ready = (): void => undefined;
    let never = (_e: Error): void => undefined;
    this.up = new Promise((resolve, reject) => {
      ready = resolve;
      never = reject;
    });
    this.up.catch(() => undefined);
    worker.on('message', (m: { id?: number; text?: string; error?: string; ready?: boolean }) => {
      if (m.ready) ready();
      if (m.id === undefined) return;
      const waiter = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (m.text === undefined) waiter?.reject(new Error(m.error ?? 'не распозналось'));
      else {
        this.failures = 0;
        waiter?.resolve(m.text);
      }
    });
    const fail = (why: string): void => {
      never(new Error(why));
      if (this.worker !== worker) return;
      this.worker = null;
      this.failures += 1;
      this.o.log?.(`слух урока упал: ${why}`);
      this.rejectAll(why);
    };
    worker.on('error', (error) => fail(error.message));
    worker.on('exit', (code) => fail(`поток вышел с кодом ${code}`));
    worker.unref();
  }

  private start(): Worker {
    const find = typeof require === 'function' ? require : createRequire(import.meta.url);
    return new Worker(WORKER, {
      eval: true,
      workerData: {
        sherpaPath: find.resolve('sherpa-onnx-node'),
        files: Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, path.join(this.o.installRoot, PACK, f)])),
        rate: EAR_RATE,
        threads: Math.max(1, Math.min(3, Math.floor(os.cpus().length / 4))),
      },
    });
  }

  async hear(samples: Float32Array, stale?: AbortSignal): Promise<string> {
    this.warm();
    await this.up;
    const worker = this.worker;
    if (!worker) throw new Error('слух урока не работает');
    if (stale?.aborted) throw new Error('брошено');
    const id = (this.next += 1);
    return await new Promise<string>((resolve, reject) => {
      const drop = (why: string): void => {
        if (!this.waiting.delete(id)) return;
        clearTimeout(timer);
        worker.postMessage({ stale: id });
        reject(new Error(why));
      };
      const timer = setTimeout(() => drop('слух урока не ответил'), PATIENCE_MS);
      const done = <T>(settle: (value: T) => void) => (value: T): void => {
        clearTimeout(timer);
        settle(value);
      };
      this.waiting.set(id, { resolve: done(resolve), reject: done(reject) });
      stale?.addEventListener('abort', () => drop('брошено'), { once: true });
      // Копия: та же запись может понадобиться запасному слуху.
      worker.postMessage({ id, samples: samples.slice() });
    });
  }

  private rejectAll(why: string): void {
    for (const w of this.waiting.values()) w.reject(new Error(why));
    this.waiting.clear();
  }

  dispose(): void {
    const worker = this.worker;
    this.worker = null;
    this.failures = 2;
    void worker?.terminate();
    this.rejectAll('брошено');
  }
}
