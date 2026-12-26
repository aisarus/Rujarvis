import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import tar from 'tar-stream';
import { afterEach, describe, expect, it } from 'vitest';

import { installMacWhisper, MAC_WHISPER_PACKAGES, macServerPath, unpackMacPackage } from './macWhisper';

const папки: string[] = [];
afterEach(async () => {
  for (const папка of папки.splice(0)) await rm(папка, { recursive: true, force: true });
});

async function временная(): Promise<string> {
  const папка = await mkdtemp(path.join(tmpdir(), 'jarvis-mac-'));
  папки.push(папка);
  return папка;
}

/** Содержимое пакета conda: файлы и ссылки, сжатые zstd. */
async function пакет(файлы: Record<string, string>, ссылки: Record<string, string> = {}): Promise<Buffer> {
  const pack = tar.pack();
  for (const [name, текст] of Object.entries(файлы)) pack.entry({ name }, текст);
  for (const [name, linkname] of Object.entries(ссылки)) pack.entry({ name, type: 'symlink', linkname });
  pack.finalize();
  const куски: Buffer[] = [];
  for await (const кусок of pack) куски.push(кусок as Buffer);
  return zstdCompressSync(Buffer.concat(куски));
}

describe('whisper.cpp для мака', () => {
  it('библиотеку кладёт под именем, по которому её ищет программа, а лишнего не берёт', async () => {
    const куда = await временная();
    const архив = await пакет(
      { 'bin/whisper-server': 'сервер', 'bin/whisper-cli': 'лишнее', 'lib/libwhisper.1.9.6.dylib': 'библиотека' },
      { 'lib/libwhisper.1.dylib': 'libwhisper.1.9.6.dylib' },
    );
    await unpackMacPackage(архив, ['bin/whisper-server', 'lib/libwhisper.1.dylib'], куда);
    expect(await readFile(path.join(куда, 'lib', 'libwhisper.1.dylib'), 'utf8')).toBe('библиотека');
    expect(await readdir(path.join(куда, 'bin'))).toEqual(['whisper-server']);
  });

  it('нет нужного файла в пакете — отказ с его именем', async () => {
    await expect(unpackMacPackage(await пакет({ 'bin/x': '1' }), ['lib/libomp.dylib'], await временная())).rejects.toThrow('lib/libomp.dylib');
  });

  /** Вместо сети и tar: каждый «скачанный» пакет отдаёт все нужные файлы. */
  const подмены = (dir: string) => ({
    dir,
    arch: 'x64',
    fetchImpl: (async (url: string) => {
      const нужный = MAC_WHISPER_PACKAGES.x64.find((п) => п.url === url)!;
      return new Response(new Uint8Array(нужный.bytes));
    }) as unknown as typeof fetch,
    verify: async () => {},
    unzip: async (zip: string, куда: string) => {
      const имя = path.basename(zip, '.partial');
      const нужный = MAC_WHISPER_PACKAGES.x64.find((п) => п.url.endsWith(`${имя}.conda`))!;
      await writeFile(path.join(куда, `pkg-${имя}.tar.zst`), await пакет(Object.fromEntries(нужный.files.map((ф) => [ф, 'x']))));
    },
  });

  it('собирает программу из трёх пакетов, проверяет запуск и убирает за собой', async () => {
    const dir = await временная();
    const проверено: string[] = [];
    await installMacWhisper({ ...подмены(dir), check: async (server) => void проверено.push(server) });
    expect(проверено).toHaveLength(1);
    expect(existsSync(macServerPath(path.join(dir, 'runtime')))).toBe(true);
    expect((await readdir(path.join(dir, 'runtime', 'lib'))).sort()).toEqual(
      ['libc++.1.dylib', 'libggml-base.1.dylib', 'libggml-blas.1.dylib', 'libggml-cpu.1.dylib', 'libggml.1.dylib', 'libomp.dylib', 'libwhisper.1.dylib'],
    );
    expect(await readdir(dir)).toEqual(['runtime']);
  });

  it('на этой macOS не запускается — не считается поставленной, а прежняя цела', async () => {
    const dir = await временная();
    await mkdir(path.join(dir, 'runtime', 'bin'), { recursive: true });
    await writeFile(macServerPath(path.join(dir, 'runtime')), 'прежняя');
    await expect(installMacWhisper({ ...подмены(dir), check: async () => { throw new Error('dyld: Symbol not found'); } })).rejects.toThrow('dyld');
    expect(await readFile(macServerPath(path.join(dir, 'runtime')), 'utf8')).toBe('прежняя');
  });
});
