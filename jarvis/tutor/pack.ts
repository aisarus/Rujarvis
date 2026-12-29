/** Модель из нескольких файлов: адреса закреплены на версии, каждый файл сверяется с суммой. */

import { existsSync } from 'node:fs';
import { mkdir, rename } from 'node:fs/promises';
import path from 'node:path';

import { сверитьСумму } from '../voice/gpuWhisper';
import { downloadFile, type ModelInstallProgress } from '../voice/modelArchive';

export interface PackFile {
  file: string;
  url: string;
  bytes: number;
  sha256: string;
}

export const packBytes = (files: readonly PackFile[]): number => files.reduce((n, f) => n + f.bytes, 0);

export const packInstalled = (root: string, files: readonly PackFile[]): boolean => files.every((f) => existsSync(path.join(root, f.file)));

export async function installPack(root: string, files: readonly PackFile[], what: string, onProgress?: (p: ModelInstallProgress) => void): Promise<void> {
  await mkdir(root, { recursive: true });
  const total = packBytes(files);
  let before = 0;
  for (const f of files) {
    const target = path.join(root, f.file);
    if (!existsSync(target)) {
      const partial = `${target}.partial`;
      await downloadFile({ url: f.url, expectedBytes: f.bytes, onProgress: (p) => onProgress?.({ ...p, ratio: (before + (p.ratio ?? 0) * f.bytes) / total }) }, partial);
      await сверитьСумму(partial, f.sha256, what);
      await rename(partial, target);
    }
    before += f.bytes;
  }
}
