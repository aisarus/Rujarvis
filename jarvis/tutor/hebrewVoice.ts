/**
 * Голос на иврите: Piper «noa» и ReNikud, который читает текст без огласовок.
 *
 * Обычные голоса Piper здесь не помогут: espeak-ng угадывает иврит неверно.
 * Обе модели (CC BY 4.0) считает onnxruntime-web в отдельном потоке: WASM не
 * спорит за имя onnxruntime.dll с той, что привёз sherpa-onnx-node.
 */

import { existsSync } from 'node:fs';
import { mkdir, rename } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import { сверитьСумму } from '../voice/gpuWhisper';
import { downloadFile, type ModelInstallProgress } from '../voice/modelArchive';
import { tidied, type SayOptions, type Speech, type TutorVoice } from './voice';

const PACK = 'piper-he_IL-noa-medium';
const NOA = 'https://huggingface.co/thewh1teagle/piper-he-noa/resolve/23f8e06909e9a1e562a50f99df63e3785451379a';
const RENIKUD = 'https://huggingface.co/renikud/renikud/resolve/a59c632c8cbac0f8c63f298cad77ef3a3a2547c9';

const FILES = [
  { file: 'noa.onnx.json', url: `${NOA}/he_IL-noa-medium.onnx.json`, bytes: 5_048, sha256: '109a7a2a0739061510f318d987e81c27ba81ca57c9303444298f712f71b1082c' },
  { file: 'renikud.onnx', url: `${RENIKUD}/model.onnx`, bytes: 20_620_594, sha256: '8b881a3a8f00283d86c6d1feea44d37e09c1ea6609a4de7d820d937e7f3dbbca' },
  { file: 'noa.onnx', url: `${NOA}/he_IL-noa-medium.onnx`, bytes: 77_056_101, sha256: '83b18c0b8fad6ac00fcea5c5bdf3c1fdbec182f9eadad9f97bc423ab4e22be7d' },
] as const;

export const HEBREW_VOICE_BYTES = FILES.reduce((n, f) => n + f.bytes, 0);

export function hebrewVoiceInstalled(installRoot: string): boolean {
  return FILES.every((f) => existsSync(path.join(installRoot, PACK, f.file)));
}

export async function installHebrewVoice(installRoot: string, onProgress?: (p: ModelInstallProgress) => void): Promise<void> {
  const root = path.join(installRoot, PACK);
  await mkdir(root, { recursive: true });
  let before = 0;
  for (const f of FILES) {
    const target = path.join(root, f.file);
    if (!existsSync(target)) {
      const partial = `${target}.partial`;
      await downloadFile({ url: f.url, expectedBytes: f.bytes, onProgress: (p) => onProgress?.({ ...p, ratio: (before + (p.ratio ?? 0) * f.bytes) / HEBREW_VOICE_BYTES }) }, partial);
      await сверитьСумму(partial, f.sha256, 'голос на иврите');
      await rename(partial, target);
    }
    before += f.bytes;
  }
}

/** Кодом-строкой: переживает сборку в один файл, как остальные потоки синтеза. */
const WORKER = `
const { parentPort, workerData: d } = require('node:worker_threads');
const fs = require('node:fs');
const ort = require(d.ortPath);
ort.env.wasm.numThreads = d.threads;
ort.env.logLevel = 'error';

// Словари ReNikud лежат в шапке ONNX (поле 14 верхнего уровня protobuf), а onnxruntime-web их не отдаёт.
function metadata(b) {
  let at = 0;
  const out = {};
  const varint = () => { let v = 0; let m = 1; for (;;) { const c = b[at++]; v += (c & 127) * m; if (c < 128) return v; m *= 128; } };
  while (at < b.length) {
    const tag = varint();
    const wire = tag & 7;
    if (wire === 0) { varint(); continue; }
    if (wire === 5) { at += 4; continue; }
    if (wire === 1) { at += 8; continue; }
    const end = varint() + at;
    if (Math.floor(tag / 8) === 14) {
      const pair = [];
      while (at < end) { const t = varint(); const l = varint(); pair[Math.floor(t / 8)] = b.toString('utf8', at, at + l); at += l; }
      out[pair[1]] = pair[2];
    }
    at = end;
  }
  return out;
}

const bytes = fs.readFileSync(d.g2p);
const meta = metadata(bytes);
const dict = Object.fromEntries(['vocab', 'consonant_vocab', 'vowel_vocab', 'letter_consonant_constraints', 'geresh_map'].map((k) => [k, JSON.parse(meta[k] || '{}')]));
const CLS = Number(meta.cls_token_id);
const SEP = Number(meta.sep_token_id);
const NONE = '\\u2205';
const config = JSON.parse(fs.readFileSync(d.config, 'utf8'));
const models = Promise.all([ort.InferenceSession.create(bytes), ort.InferenceSession.create(fs.readFileSync(d.voice))]);
models.then(() => parentPort.postMessage({ ready: true }), (e) => { throw e; });

const best = (row, among) => { let at = among[0]; for (const i of among) if (row[i] > row[at]) at = i; return at; };

/** Текст без огласовок → МФА с ударениями: правила сборки — как в renikud-onnx. */
async function phonemes(source) {
  const text = source.normalize('NFD').replace(/[\\u0591-\\u05c7]/gu, '').replace(/[\\u05f3\\u2019\\u0060\\u00b4]/gu, "'").replace(/[\\u05f4\\u201c\\u201d]/gu, '"');
  const letters = Array.from(text);
  const unknown = dict.vocab['[UNK]'] || 0;
  const ids = [CLS, ...letters.map((c) => dict.vocab[c] ?? dict.vocab[c.toLowerCase()] ?? unknown), SEP];
  const tensor = (v) => new ort.Tensor('int64', BigInt64Array.from(v, BigInt), [1, v.length]);
  const [g2p] = await models;
  const out = await g2p.run({ input_ids: tensor(ids), attention_mask: tensor(ids.map(() => 1)) });
  const table = (t) => { const w = t.dims[2]; return (i) => t.data.subarray((i + 1) * w, (i + 2) * w); };
  const consonants = table(out.consonant_logits);
  const vowels = table(out.vowel_logits);
  const stress = table(out.stress_logits);
  const all = (n) => Array.from({ length: n }, (_, i) => i);

  const stressed = new Set();
  for (let i = 0; i < letters.length; ) {
    if (/\\s/u.test(letters[i])) { i += 1; continue; }
    let top = i;
    while (i < letters.length && !/\\s/u.test(letters[i])) { if (stress(i)[1] > stress(top)[1]) top = i; i += 1; }
    stressed.add(top);
  }

  let ipa = '';
  letters.forEach((c, i) => {
    if (!/[\\u05d0-\\u05ea]/u.test(c)) { if (c !== "'" && c !== '"') ipa += c; return; }
    const row = consonants(i);
    let consonant = dict.consonant_vocab[best(row, dict.letter_consonant_constraints[c] || all(row.length))] || NONE;
    if (dict.geresh_map[c] && letters[i + 1] === "'") consonant = dict.geresh_map[c];
    const v = vowels(i);
    const vowel = dict.vowel_vocab[best(v, all(v.length))] || NONE;
    const mark = stressed.has(i) ? '\\u02c8' : '';
    const last = i + 1 >= letters.length || !/\\p{L}/u.test(letters[i + 1]);
    if (c === '\\u05d7' && last && vowel === 'a') ipa += mark + 'a\\u03c7';
    else ipa += (consonant === NONE ? '' : consonant) + mark + (vowel === NONE ? '' : vowel);
  });
  return ipa;
}

/** Piper ждёт пустышку после каждого знака, начало и конец фразы. */
function indices(ipa) {
  const map = config.phoneme_id_map;
  const pad = map['_'];
  const ids = [...map['^'], ...pad];
  for (const c of ipa.normalize('NFD')) if (map[c]) ids.push(...map[c], ...pad);
  return [...ids, ...map['$']];
}

async function speak({ text, speed }) {
  const ipa = await phonemes(text);
  const ids = indices(ipa);
  const [, tts] = await models;
  const { noise_scale, length_scale, noise_w } = config.inference;
  const out = await tts.run({
    input: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor('float32', Float32Array.from([noise_scale, length_scale / speed, noise_w]), [3]),
    sid: new ort.Tensor('int64', BigInt64Array.from([0n]), [1]),
  });
  return { samples: Float32Array.from(out.output.data), ipa };
}

let floor = 0;
let queue = Promise.resolve();
parentPort.on('message', (m) => {
  if (m.floor) { floor = m.floor; return; }
  queue = queue.then(async () => {
    if (m.id < floor) { parentPort.postMessage({ id: m.id, error: 'брошено' }); return; }
    try {
      const { samples, ipa } = await speak(m);
      parentPort.postMessage({ id: m.id, samples, ipa, sampleRate: config.audio.sample_rate }, [samples.buffer]);
    } catch (error) {
      parentPort.postMessage({ id: m.id, error: String((error && error.message) || error) });
    }
  });
});
`;

export class HebrewVoice implements TutorVoice {
  private worker: Worker | null = null;
  private next = 0;
  /** Последнее произношение, МФА — для проверки. */
  ipa = '';
  private readonly waiting = new Map<number, { resolve(s: Speech): void; reject(e: Error): void }>();

  constructor(private readonly installRoot: string) {}

  warm(): void {
    if (this.worker || !hebrewVoiceInstalled(this.installRoot)) return;
    const find = typeof require === 'function' ? require : createRequire(import.meta.url);
    const root = path.join(this.installRoot, PACK);
    const worker = new Worker(WORKER, {
      eval: true,
      workerData: { ortPath: find.resolve('onnxruntime-web'), threads: 4, g2p: path.join(root, 'renikud.onnx'), voice: path.join(root, 'noa.onnx'), config: path.join(root, 'noa.onnx.json') },
    });
    this.worker = worker;
    worker.on('message', (m: { id?: number; samples?: Float32Array; sampleRate?: number; ipa?: string; error?: string }) => {
      if (m.id === undefined) return;
      const waiter = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (!m.samples || !m.sampleRate) {
        waiter?.reject(new Error(m.error ?? 'синтез не удался'));
        return;
      }
      this.ipa = m.ipa ?? '';
      waiter?.resolve(tidied({ samples: m.samples, sampleRate: m.sampleRate }));
    });
    const fail = (why: string): void => {
      if (this.worker !== worker) return;
      this.worker = null;
      for (const w of this.waiting.values()) w.reject(new Error(why));
      this.waiting.clear();
    };
    worker.on('error', (error) => fail(error.message));
    worker.on('exit', (code) => fail(`поток вышел с кодом ${code}`));
    worker.unref();
  }

  say(text: string, options: SayOptions): Promise<Speech> {
    this.warm();
    const { worker } = this;
    if (!worker) return Promise.reject(new Error('голос на иврите не установлен'));
    const id = (this.next += 1);
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      worker.postMessage({ id, text, speed: options.speed ?? 1 });
    });
  }

  drop(): void {
    this.worker?.postMessage({ floor: this.next + 1 });
  }

  dispose(): void {
    const { worker } = this;
    this.worker = null;
    void worker?.terminate();
    for (const w of this.waiting.values()) w.reject(new Error('брошено'));
    this.waiting.clear();
  }
}
