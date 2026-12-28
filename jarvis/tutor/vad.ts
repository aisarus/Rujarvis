/** Детектор речи Silero: отличает голос от стука, вентилятора и клавиатуры. */

import { existsSync } from 'node:fs';
import { mkdir, rename, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import { сверитьСумму } from '../voice/gpuWhisper';
import { downloadFile } from '../voice/modelArchive';
import { EAR_FRAME, EAR_RATE } from './ears';

const MODEL = {
  file: 'silero_vad.onnx',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',
  bytes: 643_854,
  sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6',
} as const;

interface SherpaVad {
  acceptWaveform(samples: Float32Array): void;
  isDetected(): boolean;
  isEmpty(): boolean;
  pop(): void;
  reset(): void;
}

export interface SpeechDetector {
  /** Есть ли речь в куске из 512 отсчётов 16 кГц. */
  speech(frame: Float32Array): boolean;
}

export function vadInstalled(dir: string): boolean {
  return existsSync(path.join(dir, MODEL.file));
}

export async function installVad(dir: string): Promise<void> {
  if (vadInstalled(dir)) return;
  await mkdir(dir, { recursive: true });
  const partial = path.join(dir, `${MODEL.file}.partial`);
  await downloadFile({ url: MODEL.url, expectedBytes: MODEL.bytes }, partial);
  await сверитьСумму(partial, MODEL.sha256, 'детектор речи Silero');
  if ((await stat(partial)).size !== MODEL.bytes) throw new Error('детектор речи скачался не целиком');
  await rename(partial, path.join(dir, MODEL.file));
}

export function createDetector(dir: string): SpeechDetector {
  const find = typeof require === 'function' ? require : createRequire(import.meta.url);
  const { Vad } = find('sherpa-onnx-node') as { Vad: new (config: unknown, seconds: number) => SherpaVad };
  const vad = new Vad(
    {
      sileroVad: { model: path.join(dir, MODEL.file), threshold: 0.5, minSpeechDuration: 0.06, minSilenceDuration: 0.1, windowSize: EAR_FRAME, maxSpeechDuration: 60 },
      sampleRate: EAR_RATE,
      numThreads: 1,
      debug: false,
      provider: 'cpu',
    },
    30,
  );
  return {
    speech(frame) {
      vad.acceptWaveform(frame);
      // Отрезки речи собирает `Ears`; здесь они только копились бы в памяти.
      while (!vad.isEmpty()) vad.pop();
      return vad.isDetected();
    },
  };
}
