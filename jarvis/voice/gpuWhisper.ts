/**
 * Распознавание на видеокарте: whisper.cpp с CUDA и свой сервер на этом
 * компьютере.
 *
 * ## Зачем
 *
 * Живой журнал 28.09.2026: Whisper base на процессоре — в один поток, иначе
 * сборка sherpa-onnx не грузится — слышал фразу 1,7–3,9 с и превращал «открой
 * блендер» в «от кольбландр». Владелец: «распознавание на локальной модели
 * ужасное». Клиент к серверу whisper.cpp в мосте был давно
 * (`app/gpuTranscriber.ts`), а самого сервера не было: его поднимал старый
 * лаунчер, которого больше нет.
 *
 * Здесь — установка (программа whisper.cpp с CUDA и модель) и запуск своего
 * сервера с записанным pid. Модель — small (решение владельца 28.09.2026): на
 * его голосе заметно точнее base и лёгкая для видеокарты на 4 ГБ.
 *
 * ## Чего здесь нет
 *
 * Сам ничего не качает: установка — отдельной командой (`pnpm jarvis:gpu-stt`).
 *
 * ## Windows и мак
 *
 * На Windows — готовая сборка whisper.cpp с CUDA (видеокарта NVIDIA). На маке
 * — готовая сборка с Metal (`macWhisper.ts`). Сервер, его протокол и модель
 * одни и те же — отличается только способ поставить программу. Без установки
 * мост остаётся на процессоре.
 */

import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import os from 'node:os';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { installMacWhisper, macServerPath } from './macWhisper';
import { downloadFile, type ModelInstallProgress } from './modelArchive';

/**
 * Сборка whisper.cpp с CUDA 12.4.
 *
 * Не 11.8, хотя та вдвое меньше: в её архиве нет cuBLAS (cublas64_11.dll), без
 * которой ggml-cuda.dll не грузится, и сервер молча считает на процессоре.
 * Замер на машине владельца 28.09.2026: «no GPU found», 14–20 с на фразу. В
 * сборке под 12.4 cuBLAS лежит рядом; драйвер нужен 525 или новее.
 */
export const GPU_WHISPER_RUNTIME = {
  url: 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2/whisper-cublas-12.4.0-bin-x64.zip',
  bytes: 670_611_449,
  sha256: '443110ddaad70d4290ab2e77179e31cf712035bbc4fad56bb4519a90c917b39c',
} as const;

/** small, квантованная в 8 бит: по качеству почти полная, а видеопамяти берёт меньше. */
export const GPU_WHISPER_MODEL = {
  name: 'small',
  file: 'ggml-small-q8_0.bin',
  url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q8_0.bin',
  bytes: 264_464_607,
  sha256: '49c8fb02b65e6049d5fa6c04f81f53b867b5ec9540406812c643f177317f779f',
} as const;

const SERVER_EXE = 'whisper-server.exe';

/** whisper.cpp, поставленный через Homebrew: Apple Silicon и Intel. */
const BREW_BIN = ['/opt/homebrew/bin', '/usr/local/bin'];

/** Свой сервер, а без него — от Homebrew: он остался от прежних установок. */
async function серверМака(dir: string, brew: readonly string[]): Promise<string | null> {
  for (const путь of [macServerPath(path.join(dir, 'runtime')), ...brew.map((папка) => path.join(папка, 'whisper-server'))]) {
    if ((await размер(путь)) >= 0) return путь;
  }
  return null;
}

export interface GpuWhisperFiles {
  server: string;
  model: string;
}

/** Папка распознавания на видеокарте внутри папки Джарвиса. */
export function gpuWhisperDir(jarvisHome: string): string {
  return path.join(jarvisHome, 'models', 'whisper-gpu');
}

async function размер(файл: string): Promise<number> {
  try {
    const о = await stat(файл);
    return о.isFile() ? о.size : -1;
  } catch {
    return -1;
  }
}

/** Где лежит сервер: архив кладёт его во вложенную папку (Release/), и не всегда в одну и ту же. */
async function найтиСервер(корень: string, глубина = 3): Promise<string | null> {
  let записи;
  try {
    записи = await readdir(корень, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const запись of записи) {
    if (запись.isFile() && запись.name.toLowerCase() === SERVER_EXE) return path.join(корень, запись.name);
  }
  if (глубина === 0) return null;
  for (const запись of записи) {
    if (!запись.isDirectory()) continue;
    const найдено = await найтиСервер(path.join(корень, запись.name), глубина - 1);
    if (найдено) return найдено;
  }
  return null;
}

/**
 * Стоит ли сборка, с которой видеокарта правда заработает: сервер и cuBLAS
 * рядом с ним. Сборка 11.8 без cuBLAS — не стоит: её заменяем.
 */
async function сборкаСCublas(runtime: string): Promise<boolean> {
  const server = await найтиСервер(runtime);
  if (!server) return false;
  try {
    return (await readdir(path.dirname(server))).some((имя) => /^cublas64_\d+\.dll$/iu.test(имя));
  } catch {
    return false;
  }
}

/** Что уже стоит: сервер и модель нужного размера — или null. */
export async function findGpuWhisper(
  dir: string,
  model: { file: string; bytes: number } = GPU_WHISPER_MODEL,
  platform: NodeJS.Platform = process.platform,
  brew: readonly string[] = BREW_BIN,
): Promise<GpuWhisperFiles | null> {
  const server = platform === 'darwin' ? await серверМака(dir, brew) : await найтиСервер(path.join(dir, 'runtime'));
  const модель = path.join(dir, model.file);
  if (!server || (await размер(модель)) !== model.bytes) return null;
  return { server, model: модель };
}

export async function sha256(файл: string): Promise<string> {
  const хеш = createHash('sha256');
  for await (const кусок of createReadStream(файл)) хеш.update(кусок as Buffer);
  return хеш.digest('hex');
}

/** Скачанное — то самое, а не подменённое или битое. Не то — стираем, чтобы не докачивать к порче. */
export async function сверитьСумму(файл: string, ждём: string, что: string): Promise<void> {
  const есть = await sha256(файл);
  if (есть !== ждём) {
    await rm(файл, { force: true });
    throw new Error(`${что}: контрольная сумма не сошлась (${есть.slice(0, 12)}… вместо ${ждём.slice(0, 12)}…), файл стёрт`);
  }
}

/**
 * Распаковать zip встроенным tar системы: в Windows (System32, с 2018 года) и
 * в macOS это bsdtar. Полный путь — потому что в PATH рядом часто стоит GNU
 * tar, а он zip не понимает.
 */
export async function распаковатьZip(zip: string, куда: string): Promise<void> {
  const tar = process.platform === 'darwin' ? '/usr/bin/tar' : path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
  await promisify(execFile)(tar, ['-xf', zip, '-C', куда], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
}

export interface InstallGpuWhisperOptions {
  dir: string;
  onProgress?(что: 'программа' | 'модель', progress: ModelInstallProgress): void;
  fetchImpl?: typeof fetch;
}

/** Поставить программу и модель; уже стоящее не качается заново. */
export async function installGpuWhisper(options: InstallGpuWhisperOptions): Promise<GpuWhisperFiles> {
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    throw new Error('Распознавание на видеокарте ставится на Windows (CUDA) и на маке (Metal); на этой системе — нет.');
  }
  const { dir } = options;
  await mkdir(dir, { recursive: true });

  if (process.platform === 'darwin' && !(await серверМака(dir, BREW_BIN))) {
    await installMacWhisper({
      dir,
      onProgress: (p) => options.onProgress?.('программа', p),
      fetchImpl: options.fetchImpl,
      unzip: распаковатьZip,
      verify: сверитьСумму,
    });
  }

  const runtime = path.join(dir, 'runtime');
  if (process.platform === 'win32' && !(await сборкаСCublas(runtime))) {
    const zip = path.join(dir, 'whisper-runtime.zip.partial');
    await downloadFile(
      {
        url: GPU_WHISPER_RUNTIME.url,
        expectedBytes: GPU_WHISPER_RUNTIME.bytes,
        onProgress: (p) => options.onProgress?.('программа', p),
        fetchImpl: options.fetchImpl,
      },
      zip,
    );
    await сверитьСумму(zip, GPU_WHISPER_RUNTIME.sha256, 'программа whisper.cpp');
    // Распаковка в сторону и переименование: оборванная распаковка не должна
    // выглядеть установленной (так уже было с моделями процессора).
    const перевалка = path.join(dir, 'runtime.unpacking');
    await rm(перевалка, { recursive: true, force: true });
    await mkdir(перевалка, { recursive: true });
    await распаковатьZip(zip, перевалка);
    if (!(await найтиСервер(перевалка))) throw new Error(`в архиве whisper.cpp нет ${SERVER_EXE}`);
    await rm(runtime, { recursive: true, force: true });
    await rename(перевалка, runtime);
    await rm(zip, { force: true });
  }

  const модель = path.join(dir, GPU_WHISPER_MODEL.file);
  if ((await размер(модель)) !== GPU_WHISPER_MODEL.bytes) {
    const partial = `${модель}.partial`;
    await downloadFile(
      {
        url: GPU_WHISPER_MODEL.url,
        expectedBytes: GPU_WHISPER_MODEL.bytes,
        onProgress: (p) => options.onProgress?.('модель', p),
        fetchImpl: options.fetchImpl,
      },
      partial,
    );
    await сверитьСумму(partial, GPU_WHISPER_MODEL.sha256, `модель ${GPU_WHISPER_MODEL.file}`);
    await rename(partial, модель);
  }

  const files = await findGpuWhisper(dir);
  if (!files) throw new Error(`после установки не нашёл whisper-server или модель в ${dir}`);
  return files;
}

/** Аргументы сервера: только этот компьютер, язык — в каждом запросе. */
/**
 * Модель — именем файла: сервер запускается из её папки (см. startGpuWhisper).
 *
 * whisper-server на Windows получает аргументы в кодировке ANSI. Путь с
 * буквами вне неё — «C:\Users\Алексей\…» на Windows с ивритской или
 * английской системной кодировкой — доходит знаками вопроса, модель не
 * открывается, сервер падает (журнал тестера 20.10.2026). Имена моделей —
 * латиницей всегда, а папку передаёт сама система, без перекодировки.
 */
export function serverArgs(files: GpuWhisperFiles, port: number, machine: { platform: NodeJS.Platform; arch: string; cpus: number } = { platform: process.platform, arch: process.arch, cpus: os.cpus().length }): string[] {
  return ['-m', path.basename(files.model), '--host', '127.0.0.1', '--port', String(port), '-t', String(serverThreads(machine))];
}

/**
 * Сколько потоков дать распознаванию.
 *
 * С видеокартой (CUDA, Metal) считает она, и четырёх потоков хватает. Мак на
 * Intel считает процессором: его сборка whisper.cpp — без Metal, и на четырёх потоках виртуальный Intel раннера распознавал
 * минуту речи за полторы (замер 26.10.2026). Там — по физическому ядру на
 * поток (у MacBook Pro 2019 их шесть или восемь), но не больше восьми: дальше
 * ядра делят память и только мешают друг другу.
 */
export function serverThreads(machine: { platform: NodeJS.Platform; arch: string; cpus: number }): number {
  if (machine.platform !== 'darwin' || machine.arch !== 'x64') return 4;
  return Math.min(8, Math.max(4, Math.floor(machine.cpus / 2)));
}

export interface GpuWhisperServer {
  endpoint: string;
  pid: number;
  /** Погасить ровно свой процесс — по pid, записанному при запуске. */
  stop(): void;
}

export interface StartGpuWhisperOptions {
  port: number;
  isReady(endpoint: string): Promise<boolean>;
  readyMs?: number;
  log?(line: string): void;
  /** Подмена команды — только для проверок, где настоящего сервера нет. */
  command?: { file: string; args: string[] };
  /** То же для второй попытки, без видеочипа. */
  commandWithoutGpu?: { file: string; args: string[] };
}

/**
 * Без CoreGraphics macOS может не отдать программе видеочип, а сборка
 * conda-forge с ним не связана: сервер падает на первом же куске модели, будто
 * кончилась память.
 */
export function serverEnv(platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  if (platform !== 'darwin') return process.env;
  return { ...process.env, DYLD_INSERT_LIBRARIES: '/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics' };
}

class СерверВышел extends Error {}

/**
 * Поднять сервер и дождаться, пока он ответит.
 *
 * Вышел до готовности — ошибка с хвостом его вывода, а не молчаливое «нет
 * видеокарты»: причина (нет CUDA, занят порт, битая модель) должна дойти до
 * журнала.
 */
export async function startGpuWhisper(files: GpuWhisperFiles, options: StartGpuWhisperOptions): Promise<GpuWhisperServer> {
  const args = serverArgs(files, options.port);
  const безЧипа = options.commandWithoutGpu ?? (process.platform === 'darwin' && !options.command ? { file: files.server, args: [...args, '--no-gpu'] } : null);
  try {
    return await запустить(options.command ?? { file: files.server, args }, files, options);
  } catch (error) {
    if (!безЧипа || !(error instanceof СерверВышел)) throw error;
    options.log?.(`с видеочипом не поднялся, пробую на процессоре: ${error.message}`);
    return await запустить(безЧипа, files, options);
  }
}

async function запустить(команда: { file: string; args: string[] }, files: GpuWhisperFiles, options: StartGpuWhisperOptions): Promise<GpuWhisperServer> {
  const child = spawn(команда.file, команда.args, {
    env: serverEnv(),
    // Папка модели: в аргументах только её имя (serverArgs). Библиотеки сервера
    // Windows ищет рядом с самим сервером, папка запуска им не мешает.
    cwd: options.command ? path.dirname(команда.file) : path.dirname(files.model),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const хвост: string[] = [];
  // Сервер печатает system_info на каждый запрос, и в нём есть «CUDA»: живой
  // журнал 29.09.2026 — строка на каждую фразу. Что с видеокартой, важно при
  // запуске; дальше — только хвост на случай падения.
  let готов = false;
  const читать = (кусок: Buffer): void => {
    for (const строка of кусок.toString('utf8').split(/\r?\n/u)) {
      const чистая = строка.trim();
      if (!чистая) continue;
      хвост.push(чистая);
      if (хвост.length > 8) хвост.shift();
      // Видеокарта найдена или нет — первое, что нужно знать о таком сервере.
      if (!готов && /cuda|gpu|metal/iu.test(чистая)) options.log?.(чистая);
    }
  };
  child.stdout?.on('data', читать);
  child.stderr?.on('data', читать);

  let вышел: number | null = null;
  let ошибкаЗапуска: Error | null = null;
  child.on('exit', (code) => {
    вышел = code ?? -1;
  });
  child.on('error', (error) => {
    ошибкаЗапуска = error;
  });

  const endpoint = `http://127.0.0.1:${options.port}`;
  const stop = (): void => {
    if (вышел === null) child.kill();
  };
  const срок = Date.now() + (options.readyMs ?? 60_000);
  while (Date.now() < срок) {
    if (ошибкаЗапуска) throw new Error(`сервер распознавания не запустился: ${(ошибкаЗапуска as Error).message}`);
    if (вышел !== null) throw new СерверВышел(`сервер распознавания вышел с кодом ${вышел}: ${хвост.join(' | ')}`);
    if (await options.isReady(endpoint)) {
      if (child.pid === undefined) throw new Error('сервер распознавания запущен без pid');
      готов = true;
      return { endpoint, pid: child.pid, stop };
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  stop();
  throw new Error(`сервер распознавания не ответил за ${Math.round((options.readyMs ?? 60_000) / 1000)} с: ${хвост.join(' | ')}`);
}

/* ------------------------------------------------------ модели для лекций --- */

/**
 * Модель для конспекта лекций — крупнее той, что слушает команды.
 *
 * small отвечает за полсекунды, и командам этого хватает. Лекции нужна
 * точность, а не скорость: лектор далеко, говорит подолгу, а ошибка в слове
 * переходит в конспект. Поэтому у лекции свой сервер со своей моделью.
 *
 * По умолчанию — large-v3-turbo в q5_0 из репозитория whisper.cpp (574 МБ,
 * MIT). Языку, у которого есть своя дообученная модель, — она: для иврита это
 * ivrit.ai (Apache-2.0), на записях университетских лекций 14% ошибок в
 * словах против 35% у small (замер 29.09.2026, docs/jarvis/lecture-notes.md).
 * Она выложена только в f16 (1,6 ГБ) и сжимается у самого человека утилитой
 * whisper-quantize из той же сборки.
 */
export interface LectureModelSource {
  url: string;
  bytes: number;
  sha256: string;
  /** Готовая к работе модель. */
  file: string;
  /** Модель выложена несжатой: сжать до этого формата, а не нашлось чем — оставить как есть под `unquantizedFile`. */
  quantize?: { type: 'q5_0'; unquantizedFile: string };
}

export const LECTURE_MODELS: { general: LectureModelSource; byLanguage: Record<string, LectureModelSource> } = {
  general: {
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin',
    bytes: 574_041_195,
    sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
    file: 'ggml-large-v3-turbo-q5_0.bin',
  },
  byLanguage: {
    he: {
      url: 'https://huggingface.co/ivrit-ai/whisper-large-v3-turbo-ggml/resolve/main/ggml-model.bin',
      bytes: 1_624_555_275,
      sha256: 'c8090411113357097bfafc2b8e228ec1639fa7f5fe4ecb5d054ac0ccef8641b1',
      file: 'ggml-ivrit-turbo-q5_0.bin',
      quantize: { type: 'q5_0', unquantizedFile: 'ggml-ivrit-turbo-f16.bin' },
    },
  },
};

/** Какую модель ставить для лекций на этом языке. */
export function lectureModelFor(language: string): LectureModelSource {
  return LECTURE_MODELS.byLanguage[language] ?? LECTURE_MODELS.general;
}

/** Стоит ли эта модель для лекций: готовый файл или несжатый исходник. */
export async function installedLectureModel(dir: string, source: LectureModelSource): Promise<string | null> {
  return готоваяМодель(dir, source);
}

async function готоваяМодель(dir: string, source: LectureModelSource): Promise<string | null> {
  for (const имя of [source.file, source.quantize?.unquantizedFile]) {
    if (!имя) continue;
    const файл = path.join(dir, имя);
    if ((await размер(файл)) > 0) return файл;
  }
  return null;
}

/**
 * Модель для лекций на этом языке, если поставлена: своя для языка, иначе
 * общая. Недокачанная (`.partial`) — не модель.
 */
export async function findLectureModel(dir: string, language: string): Promise<string | null> {
  const своя = LECTURE_MODELS.byLanguage[language];
  return (своя ? await готоваяМодель(dir, своя) : null) ?? (await готоваяМодель(dir, LECTURE_MODELS.general));
}

/**
 * Для каких ещё языков поставлена своя модель для лекций. Лекции на этом
 * языке она не достаётся (ивритская на английской лекции пишет мусор), но
 * журналу стоит сказать, почему слушает не она.
 */
export async function otherLectureModels(dir: string, language: string): Promise<string[]> {
  const out: string[] = [];
  for (const [язык, source] of Object.entries(LECTURE_MODELS.byLanguage)) {
    if (язык !== language && (await готоваяМодель(dir, source))) out.push(язык);
  }
  return out;
}

/** Где взять whisper-quantize: он лежит рядом с сервером. */
async function найтиQuantize(files: GpuWhisperFiles): Promise<string | null> {
  const имя = process.platform === 'win32' ? 'whisper-quantize.exe' : 'whisper-quantize';
  const рядом = path.join(path.dirname(files.server), имя);
  return (await размер(рядом)) >= 0 ? рядом : null;
}

/**
 * Поставить модель для лекций на этом языке: скачать, сверить; выложенную
 * несжатой — сжать и исходник стереть.
 *
 * Нужна уже поставленная программа (`installGpuWhisper`): её сервер слушает
 * лекцию, её утилита сжимает. Нечем сжать — модель остаётся несжатой:
 * работает так же, только берёт больше памяти.
 */
export async function installLectureModel(options: InstallGpuWhisperOptions & { language: string }): Promise<string> {
  const { dir } = options;
  const source = lectureModelFor(options.language);
  const уже = await готоваяМодель(dir, source);
  if (уже) return уже;
  const files = await findGpuWhisper(dir);
  if (!files) throw new Error('сначала распознавание на видеокарте: pnpm jarvis:gpu-stt');

  const скачанный = path.join(dir, `${source.quantize?.unquantizedFile ?? source.file}.partial`);
  await downloadFile(
    {
      url: source.url,
      expectedBytes: source.bytes,
      onProgress: (p) => options.onProgress?.('модель', p),
      fetchImpl: options.fetchImpl,
    },
    скачанный,
  );
  await сверитьСумму(скачанный, source.sha256, `модель для лекций ${path.basename(source.file)}`);

  if (!source.quantize) {
    const готовый = path.join(dir, source.file);
    await rename(скачанный, готовый);
    return готовый;
  }
  const quantize = await найтиQuantize(files);
  if (quantize) {
    const готовый = path.join(dir, source.file);
    options.onProgress?.('модель', { stage: 'extracting', message: `сжимаю до ${source.quantize.type}` });
    const сжатый = `${готовый}.partial`;
    // Та же беда с кодировкой, что у сервера (serverArgs): файлы — именами, из их папки.
    await promisify(execFile)(quantize, [path.basename(скачанный), path.basename(сжатый), source.quantize.type], {
      cwd: dir,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    if ((await размер(сжатый)) <= 0) throw new Error('whisper-quantize не записал сжатую модель');
    await rename(сжатый, готовый);
    await rm(скачанный, { force: true });
    return готовый;
  }
  const несжатый = path.join(dir, source.quantize.unquantizedFile);
  await rename(скачанный, несжатый);
  return несжатый;
}
