/**
 * whisper.cpp для мака: готовая сборка conda-forge.
 *
 * Не Homebrew: готовое он отдаёт только macOS 15+ на чипе Apple, а на
 * остальных маках собирает из исходников час и дольше и при первой установке
 * просит пароль. Эта сборка рассчитана на macOS 11+; для чипа Apple — с Metal,
 * для Intel — на процессоре.
 */

import { execFile, spawnSync } from 'node:child_process';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { zstdDecompressSync } from 'node:zlib';
import tar, { type Headers as TarHeader } from 'tar-stream';

import { tr } from '../locale/language';
import { downloadFile, type ModelInstallProgress } from './modelArchive';

export type MacArch = 'arm64' | 'x64';

export interface MacPackage {
  url: string;
  bytes: number;
  sha256: string;
  /** Что взять из пакета: остальное (заголовки, примеры, чужие программы) не нужно. */
  files: string[];
}

const КАНАЛ = 'https://conda.anaconda.org/conda-forge';

const ПРОГРАММЫ = ['bin/whisper-server', 'bin/whisper-quantize'];
const БИБЛИОТЕКИ = ['libwhisper.1', 'libggml.1', 'libggml-base.1', 'libggml-cpu.1', 'libggml-blas.1'].map((имя) => `lib/${имя}.dylib`);

export const MAC_WHISPER_PACKAGES: Record<MacArch, MacPackage[]> = {
  arm64: [
    {
      url: `${КАНАЛ}/osx-arm64/whisper.cpp-1.9.6-h1dbca2a_0.conda`,
      bytes: 3_298_456,
      sha256: 'fe928f7fc9895a62f08d0e5adc08db260917b4a0849da4567c98a9c90aedca91',
      files: [...ПРОГРАММЫ, ...БИБЛИОТЕКИ, 'lib/libggml-metal.1.dylib'],
    },
    {
      url: `${КАНАЛ}/osx-arm64/libcxx-23.1.7-hc645fd0_0.conda`,
      bytes: 567_415,
      sha256: '16f8f5fff8f2c67b46309dff79388bcb0967790dca51204cf4e862bad80e0964',
      files: ['lib/libc++.1.dylib'],
    },
    {
      url: `${КАНАЛ}/osx-arm64/llvm-openmp-23.1.7-ha11b98b_0.conda`,
      bytes: 287_784,
      sha256: 'dab8d391ac3e5f1fcc4ed03fa6a15a44063a578a0fc8f6c8b914a506e987239b',
      files: ['lib/libomp.dylib'],
    },
  ],
  x64: [
    {
      url: `${КАНАЛ}/osx-64/whisper.cpp-1.9.6-he4e1564_0.conda`,
      bytes: 3_200_688,
      sha256: '46fb52310ae0f89e9849596ac0eb6703a1891125db668554e341b8c5113dc166',
      files: [...ПРОГРАММЫ, ...БИБЛИОТЕКИ],
    },
    {
      url: `${КАНАЛ}/osx-64/libcxx-23.1.7-h88b51c2_0.conda`,
      bytes: 561_967,
      sha256: '6c6399d61bc61263ef82a345d2672e3a03745d94d2d5dea3e3a1df2e3baae772',
      files: ['lib/libc++.1.dylib'],
    },
    {
      url: `${КАНАЛ}/osx-64/llvm-openmp-23.1.7-h6158462_0.conda`,
      bytes: 312_735,
      sha256: '127c799086f485fb6d742cd15d6c0645b490d5ceb49da0a007a6822578f38fc1',
      files: ['lib/libomp.dylib'],
    },
  ],
};

/** Чип, а не архитектура Node: на маке с чипом Apple бывает Node для Intel, и сборка без Metal была бы в разы медленнее. */
function чипМака(): string {
  if (process.platform !== 'darwin' || process.arch === 'arm64') return process.arch;
  return spawnSync('sysctl', ['-n', 'hw.optional.arm64'], { encoding: 'utf8' }).stdout?.trim() === '1' ? 'arm64' : 'x64';
}

export function macPackages(arch: string = чипМака()): MacPackage[] {
  return MAC_WHISPER_PACKAGES[arch === 'arm64' ? 'arm64' : 'x64'];
}

/** Сколько скачать, чтобы на маке встала программа. */
export function macWhisperBytes(arch?: string): number {
  return macPackages(arch).reduce((сумма, пакет) => сумма + пакет.bytes, 0);
}

/** Где лежит сервер внутри папки `runtime`. */
export function macServerPath(runtime: string): string {
  return path.join(runtime, 'bin', 'whisper-server');
}

interface СодержимоеПакета {
  файлы: Map<string, Buffer>;
  ссылки: Map<string, string>;
}

async function прочитать(архив: Buffer): Promise<СодержимоеПакета> {
  const файлы = new Map<string, Buffer>();
  const ссылки = new Map<string, string>();
  const extract = tar.extract();
  await new Promise<void>((resolve, reject) => {
    extract.on('entry', (header: TarHeader, stream, next) => {
      const куски: Buffer[] = [];
      stream.on('data', (кусок: Buffer) => куски.push(кусок));
      stream.on('error', reject);
      stream.on('end', () => {
        if (header.type === 'file') файлы.set(header.name, Buffer.concat(куски));
        else if (header.type === 'symlink' && header.linkname) ссылки.set(header.name, path.posix.join(path.posix.dirname(header.name), header.linkname));
        next();
      });
    });
    extract.on('finish', resolve);
    extract.on('error', reject);
    extract.end(zstdDecompressSync(архив));
  });
  return { файлы, ссылки };
}

/**
 * Выложить из содержимого пакета (`pkg-*.tar.zst`) названные файлы.
 *
 * Библиотеки в пакете — ссылки на файл с полной версией в имени; кладём сам
 * файл под именем ссылки, по которому его и ищет программа.
 */
export async function unpackMacPackage(архив: Buffer, нужны: readonly string[], куда: string): Promise<void> {
  const { файлы, ссылки } = await прочитать(архив);
  for (const имя of нужны) {
    let настоящий = имя;
    for (let шаг = 0; шаг < 5 && ссылки.has(настоящий); шаг++) настоящий = ссылки.get(настоящий) as string;
    const содержимое = файлы.get(настоящий);
    if (!содержимое) throw new Error(`в пакете whisper.cpp нет ${имя}`);
    const файл = path.join(куда, ...имя.split('/'));
    await mkdir(path.dirname(файл), { recursive: true });
    await writeFile(файл, содержимое, { mode: 0o755 });
  }
}

/** Запускается ли программа на этой macOS: иначе человек узнал бы об этом на первой лекции. */
async function проверитьЗапуск(server: string): Promise<void> {
  try {
    await promisify(execFile)(server, ['--help'], { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
  } catch (error) {
    const причина = (error instanceof Error ? error.message : String(error)).trim().slice(0, 400);
    throw new Error(
      tr(`распознавание скачалось, но на этой macOS не запускается: ${причина}`, `recognition was downloaded but does not start on this macOS: ${причина}`),
    );
  }
}

export interface InstallMacWhisperOptions {
  /** Папка распознавания; программа встаёт в `<dir>/runtime`. */
  dir: string;
  arch?: string;
  onProgress?(progress: ModelInstallProgress): void;
  fetchImpl?: typeof fetch;
  /** `.conda` — это zip; распаковывает его системный tar. */
  unzip(zip: string, куда: string): Promise<void>;
  verify(файл: string, sha256: string, что: string): Promise<void>;
  /** Подменяется там, где программу для мака запустить нечем. */
  check?(server: string): Promise<void>;
}

export async function installMacWhisper(options: InstallMacWhisperOptions): Promise<void> {
  const { dir } = options;
  const пакеты = macPackages(options.arch);
  const всего = macWhisperBytes(options.arch);
  const runtime = path.join(dir, 'runtime');
  const перевалка = path.join(dir, 'runtime.unpacking');
  const zipПапка = path.join(dir, 'runtime.zip');
  await rm(перевалка, { recursive: true, force: true });

  let готово = 0;
  for (const пакет of пакеты) {
    const имя = path.posix.basename(new URL(пакет.url).pathname, '.conda');
    const zip = path.join(dir, `${имя}.partial`);
    await downloadFile(
      {
        url: пакет.url,
        expectedBytes: пакет.bytes,
        onProgress: (p) =>
          options.onProgress?.({ ...p, ratio: Math.min(1, (готово + (p.receivedBytes ?? 0)) / всего), receivedBytes: готово + (p.receivedBytes ?? 0), totalBytes: всего }),
        fetchImpl: options.fetchImpl,
      },
      zip,
    );
    await options.verify(zip, пакет.sha256, `программа ${имя}`);
    await rm(zipПапка, { recursive: true, force: true });
    await mkdir(zipПапка, { recursive: true });
    await options.unzip(zip, zipПапка);
    await unpackMacPackage(await readFile(path.join(zipПапка, `pkg-${имя}.tar.zst`)), пакет.files, перевалка);
    await rm(zipПапка, { recursive: true, force: true });
    await rm(zip, { force: true });
    готово += пакет.bytes;
  }

  await (options.check ?? проверитьЗапуск)(macServerPath(перевалка));
  await rm(runtime, { recursive: true, force: true });
  await rename(перевалка, runtime);
}
