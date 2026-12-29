import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { findGpuWhisper, findLectureModel, installLectureModel, LECTURE_MODELS, lectureModelFor, otherLectureModels, serverArgs, serverEnv, serverThreads, sha256, startGpuWhisper } from './gpuWhisper';

const папки: string[] = [];
afterEach(async () => {
  for (const папка of папки.splice(0)) await rm(папка, { recursive: true, force: true });
});

async function временная(): Promise<string> {
  const папка = await mkdtemp(path.join(tmpdir(), 'jarvis-gpu-'));
  папки.push(папка);
  return папка;
}

async function свободныйПорт(): Promise<number> {
  return new Promise((resolve, reject) => {
    const сервер = createServer();
    сервер.once('error', reject);
    сервер.listen(0, '127.0.0.1', () => {
      const адрес = сервер.address();
      сервер.close(() => resolve(typeof адрес === 'object' && адрес ? адрес.port : 0));
    });
  });
}

const отвечает = async (endpoint: string): Promise<boolean> => {
  try {
    return (await fetch(`${endpoint}/`)).ok;
  } catch {
    return false;
  }
};

describe('установленное распознавание на видеокарте', () => {
  // Раскладка Windows; платформа — явно, иначе на маке CI тест искал бы маковскую.
  it('находит сервер во вложенной папке архива и модель нужного размера', async () => {
    const dir = await временная();
    await mkdir(path.join(dir, 'runtime', 'Release'), { recursive: true });
    await writeFile(path.join(dir, 'runtime', 'Release', 'whisper-server.exe'), '');
    const модель = { file: 'ggml-small-q8_0.bin', bytes: 5 };
    expect(await findGpuWhisper(dir, модель, 'win32')).toBeNull();

    await writeFile(path.join(dir, модель.file), '1234');
    expect(await findGpuWhisper(dir, модель, 'win32')).toBeNull();

    await writeFile(path.join(dir, модель.file), '12345');
    expect(await findGpuWhisper(dir, модель, 'win32')).toEqual({
      server: path.join(dir, 'runtime', 'Release', 'whisper-server.exe'),
      model: path.join(dir, модель.file),
    });
  });

  it('мак: свой сервер раньше оставшегося от Homebrew; Homebrew — если своего нет', async () => {
    const dir = await временная();
    const brew = path.join(dir, 'brew');
    const модель = { file: 'm.bin', bytes: 1 };
    await writeFile(path.join(dir, модель.file), '1');
    expect(await findGpuWhisper(dir, модель, 'darwin', [brew])).toBeNull();
    await mkdir(brew);
    await writeFile(path.join(brew, 'whisper-server'), '');
    expect((await findGpuWhisper(dir, модель, 'darwin', [brew]))?.server).toBe(path.join(brew, 'whisper-server'));
    await mkdir(path.join(dir, 'runtime', 'bin'), { recursive: true });
    await writeFile(path.join(dir, 'runtime', 'bin', 'whisper-server'), '');
    expect((await findGpuWhisper(dir, модель, 'darwin', [brew]))?.server).toBe(path.join(dir, 'runtime', 'bin', 'whisper-server'));
  });

  it('потоки: на видеокарте четыре, мак на Intel — по физическому ядру, не больше восьми', () => {
    expect(serverThreads({ platform: 'win32', arch: 'x64', cpus: 16 })).toBe(4);
    expect(serverThreads({ platform: 'darwin', arch: 'arm64', cpus: 8 })).toBe(4);
    // MacBook Pro 2019: i7 — 6 ядер (12 логических), i9 — 8 (16).
    expect(serverThreads({ platform: 'darwin', arch: 'x64', cpus: 12 })).toBe(6);
    expect(serverThreads({ platform: 'darwin', arch: 'x64', cpus: 16 })).toBe(8);
    expect(serverThreads({ platform: 'darwin', arch: 'x64', cpus: 4 })).toBe(4);
    expect(serverArgs({ server: 's', model: 'm.bin' }, 1, { platform: 'darwin', arch: 'x64', cpus: 12 })).toEqual(expect.arrayContaining(['-t', '6']));
  });

  it('сервер слушает только этот компьютер', () => {
    const args = serverArgs({ server: 'whisper-server.exe', model: 'm.bin' }, 8178);
    expect(args).toEqual(expect.arrayContaining(['--host', '127.0.0.1', '--port', '8178', '-m', 'm.bin']));
  });

  it('модель — именем файла, а не путём: путь с «Алексей» сервер на не-русской Windows не откроет', () => {
    // Живой журнал тестера 20.10.2026: whisper-server получает argv в
    // кодировке ANSI, кириллица в имени пользователя становится «???????»,
    // модель не открывается, сервер падает (0xC0000409).
    const модель = path.join('C:', 'Users', 'Алексей', 'AppData', 'Local', 'Rujarvis', 'models', 'whisper-gpu', 'ggml-ivrit-turbo-q5_0.bin');
    const args = serverArgs({ server: 'whisper-server.exe', model: модель }, 8179);
    expect(args).toEqual(expect.arrayContaining(['-m', 'ggml-ivrit-turbo-q5_0.bin']));
    expect(args.join(' ')).not.toContain('Алексей');
  });

  it('контрольная сумма — sha256 содержимого', async () => {
    const dir = await временная();
    const файл = path.join(dir, 'x.bin');
    await writeFile(файл, 'abc');
    expect(await sha256(файл)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('запуск своего сервера', () => {
  it('дожидается ответа, знает свой pid и гасит ровно его', async () => {
    const port = await свободныйПорт();
    const код = `require('http').createServer((q, r) => r.end('ok')).listen(${port}, '127.0.0.1')`;
    const сервер = await startGpuWhisper(
      { server: process.execPath, model: 'не нужна' },
      { port, isReady: отвечает, readyMs: 15_000, command: { file: process.execPath, args: ['-e', код] } },
    );
    try {
      expect(сервер.endpoint).toBe(`http://127.0.0.1:${port}`);
      expect(сервер.pid).toBeGreaterThan(0);
      expect(await отвечает(сервер.endpoint)).toBe(true);
    } finally {
      сервер.stop();
    }
    // Погашен свой процесс — порт больше не отвечает.
    let ещёЖив = true;
    for (let i = 0; i < 30 && ещёЖив; i += 1) {
      ещёЖив = await отвечает(сервер.endpoint);
      if (ещёЖив) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(ещёЖив).toBe(false);
  });

  it('что с видеокартой — в журнал при запуске, а не на каждый запрос (журнал 29.09.2026)', async () => {
    const port = await свободныйПорт();
    const код = [
      "console.error('ggml_cuda_init: found 1 CUDA devices');",
      `require('http').createServer((q, r) => { console.error('system_info: CUDA : ARCHS = 860'); r.end('ok'); }).listen(${port}, '127.0.0.1');`,
    ].join(' ');
    const журнал: string[] = [];
    const сервер = await startGpuWhisper(
      { server: process.execPath, model: 'не нужна' },
      { port, isReady: отвечает, readyMs: 15_000, log: (строка) => журнал.push(строка), command: { file: process.execPath, args: ['-e', код] } },
    );
    try {
      const при_запуске = журнал.length;
      expect(журнал.some((с) => с.includes('found 1 CUDA devices'))).toBe(true);
      for (let i = 0; i < 3; i += 1) await fetch(`${сервер.endpoint}/`);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(журнал.length).toBe(при_запуске);
    } finally {
      сервер.stop();
    }
  });

  it('упавший до готовности сервер — ошибка с кодом выхода, а не вечное ожидание', async () => {
    const port = await свободныйПорт();
    await expect(
      startGpuWhisper(
        { server: process.execPath, model: 'не нужна' },
        {
          port,
          isReady: отвечает,
          readyMs: 15_000,
          command: { file: process.execPath, args: ['-e', "console.error('ggml_cuda_init: no CUDA devices'); process.exit(3)"] },
        },
      ),
    ).rejects.toThrow(/вышел с кодом 3.*no CUDA devices/u);
  });

  it('видеочип не завёлся — сервер поднимается на процессоре, и это видно в журнале', async () => {
    const port = await свободныйПорт();
    const журнал: string[] = [];
    const сервер = await startGpuWhisper(
      { server: process.execPath, model: 'не нужна' },
      {
        port,
        isReady: отвечает,
        readyMs: 15_000,
        log: (строка) => журнал.push(строка),
        command: { file: process.execPath, args: ['-e', "console.error('failed to allocate Metal buffer'); process.exit(134)"] },
        commandWithoutGpu: { file: process.execPath, args: ['-e', `require('http').createServer((q, r) => r.end('ok')).listen(${port}, '127.0.0.1')`] },
      },
    );
    try {
      expect(await отвечает(сервер.endpoint)).toBe(true);
      expect(журнал.some((с) => /на процессоре.*вышел с кодом 134/u.test(с))).toBe(true);
    } finally {
      сервер.stop();
    }
  });

  it('CoreGraphics подключается только на маке', () => {
    expect(serverEnv('darwin').DYLD_INSERT_LIBRARIES).toContain('CoreGraphics');
    expect(serverEnv('win32')).toBe(process.env);
  });
});

describe('модель для лекций', () => {
  const иврит = LECTURE_MODELS.byLanguage.he as NonNullable<(typeof LECTURE_MODELS.byLanguage)['he']>;
  const общая = LECTURE_MODELS.general.file;

  it('своя модель — только у языка, для которого она есть; остальным — общая', () => {
    expect(lectureModelFor('he')).toBe(иврит);
    expect(lectureModelFor('ru')).toBe(LECTURE_MODELS.general);
    expect(lectureModelFor('en')).toBe(LECTURE_MODELS.general);
  });

  it('находит свою, затем несжатую свою, затем общую; недокачанная — не модель', async () => {
    const dir = await временная();
    expect(await findLectureModel(dir, 'ru')).toBeNull();
    await writeFile(path.join(dir, `${общая}.partial`), 'x');
    expect(await findLectureModel(dir, 'ru')).toBeNull();
    await writeFile(path.join(dir, общая), 'x');
    expect(await findLectureModel(dir, 'ru')).toBe(path.join(dir, общая));
    // Своей для иврита нет — общая лучше, чем small.
    expect(await findLectureModel(dir, 'he')).toBe(path.join(dir, общая));
    await writeFile(path.join(dir, иврит.quantize?.unquantizedFile ?? ''), 'x');
    expect(await findLectureModel(dir, 'he')).toBe(path.join(dir, иврит.quantize?.unquantizedFile ?? ''));
    await writeFile(path.join(dir, иврит.file), 'x');
    expect(await findLectureModel(dir, 'he')).toBe(path.join(dir, иврит.file));
    // Своя модель иврита русскому не достаётся.
    expect(await findLectureModel(dir, 'ru')).toBe(path.join(dir, общая));
  });

  it('курс на английском при одной ивритской модели: чужую не берёт — общего сервера ждёт, а журнал знает почему', async () => {
    // Так у владельца: установщик с -LectureLanguage he ставит только ivrit.ai.
    const dir = await временная();
    await writeFile(path.join(dir, иврит.file), 'x');
    expect(await findLectureModel(dir, 'he')).toBe(path.join(dir, иврит.file));
    expect(await findLectureModel(dir, 'en')).toBeNull();
    expect(await otherLectureModels(dir, 'en')).toEqual(['he']);
    expect(await otherLectureModels(dir, 'he')).toEqual([]);
    // Поставили общую — английский курс слушает её, а не ивритскую.
    await writeFile(path.join(dir, общая), 'x');
    expect(await findLectureModel(dir, 'en')).toBe(path.join(dir, общая));
  });

  it('поставленную не качает заново; без распознавания на видеокарте — говорит, что поставить', async () => {
    const dir = await временная();
    const ничего = (): never => {
      throw new Error('качать не должен');
    };
    await expect(installLectureModel({ dir, language: 'en', fetchImpl: ничего as never })).rejects.toThrow(/pnpm jarvis:gpu-stt/u);
    await writeFile(path.join(dir, общая), 'x');
    expect(await installLectureModel({ dir, language: 'en', fetchImpl: ничего as never })).toBe(path.join(dir, общая));
  });
});
