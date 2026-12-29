/**
 * На какую macOS рассчитано всё, что поставил установщик:
 * `pnpm jarvis:minos-check -- 14.0`.
 *
 * У GitHub нет маков старше macOS 15, а у людей они есть. Поэтому вместо
 * запуска — чтение: каждая программа и библиотека для macOS хранит в заголовке
 * минимальную версию системы, и новее названной быть не должно.
 */
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs';
import path from 'node:path';

import { jarvisPaths } from '../../jarvis/setup/paths';

const MACHO_64 = 0xfeedfacf;
const FAT = 0xcafebabe;
const LC_VERSION_MIN_MACOSX = 0x24;
const LC_BUILD_VERSION = 0x32;
const PLATFORM_MACOS = 1;

/**
 * Пометка новее, чем нужно на деле. Библиотеке macOS отказывает не за неё, а за
 * нехватку системной функции, — у этих файлов функции сверены.
 */
const СВЕРЕНЫ: Record<string, string> = {
  // sherpa-onnx.node 1.13.8 для Intel: зовёт то же, что сборка для arm64 с пометкой 14.0.
  '73bd986df350a4dda71f081d898aa4bc6ef3f4e105c025b92a4e766360f07972': 'функции те же, что у сборки под 14.0',
};

/** Минимальная macOS одного среза: X.Y как число X*1000+Y; null — не для macOS или не сказано. */
function минимум(fd: number, начало: number): number | null {
  const шапка = Buffer.alloc(32);
  if (readSync(fd, шапка, 0, 32, начало) < 32 || шапка.readUInt32LE(0) !== MACHO_64) return null;
  const команды = Buffer.alloc(шапка.readUInt32LE(20));
  readSync(fd, команды, 0, команды.length, начало + 32);
  for (let i = 0, о = 0; i < шапка.readUInt32LE(16) && о + 8 <= команды.length; i++) {
    const вид = команды.readUInt32LE(о);
    if (вид === LC_BUILD_VERSION && команды.readUInt32LE(о + 8) !== PLATFORM_MACOS) return null;
    if (вид === LC_BUILD_VERSION || вид === LC_VERSION_MIN_MACOSX) {
      const v = команды.readUInt32LE(о + (вид === LC_BUILD_VERSION ? 12 : 8));
      return (v >>> 16) * 1000 + ((v >>> 8) & 0xff);
    }
    о += команды.readUInt32LE(о + 4);
  }
  return null;
}

function файла(файл: string): number | null {
  const fd = openSync(файл, 'r');
  try {
    const шапка = Buffer.alloc(8);
    if (readSync(fd, шапка, 0, 8, 0) < 8) return null;
    if (шапка.readUInt32BE(0) !== FAT) return минимум(fd, 0);
    // Та же подпись у классов Java; там на месте числа срезов — версия, и она больше.
    const срезов = шапка.readUInt32BE(4);
    if (срезов > 8) return null;
    const таблица = Buffer.alloc(срезов * 20);
    readSync(fd, таблица, 0, таблица.length, 8);
    const все = Array.from({ length: срезов }, (_, i) => минимум(fd, таблица.readUInt32BE(i * 20 + 8))).filter((v) => v !== null);
    return все.length ? Math.max(...все) : null;
  } finally {
    closeSync(fd);
  }
}

function* файлы(папка: string): Generator<string> {
  for (const запись of readdirSync(папка, { withFileTypes: true })) {
    const путь = path.join(папка, запись.name);
    if (запись.isDirectory()) yield* файлы(путь);
    else if (запись.isFile() && lstatSync(путь).size > 32) yield путь;
  }
}

const версия = (v: number): string => `${Math.floor(v / 1000)}.${v % 1000}`;

const [мажор = '14', минор = '0'] = (process.argv.slice(2).find((a) => /^\d/u.test(a)) ?? '14.0').split('.');
const предел = Number(мажор) * 1000 + Number(минор);
const корень = jarvisPaths().home;
const найдено = [...файлы(корень)].flatMap((файл) => {
  const v = файла(файл);
  return v === null ? [] : [{ файл: path.relative(корень, файл), v }];
});
найдено.sort((a, b) => b.v - a.v);
for (const { файл, v } of найдено.slice(0, 12)) console.log(`  macOS ${версия(v)}+  ${файл}`);
const новее = найдено.filter((н) => {
  if (н.v <= предел) return false;
  const почему = СВЕРЕНЫ[createHash('sha256').update(readFileSync(path.join(корень, н.файл))).digest('hex')];
  if (почему) console.log(`  можно: ${н.файл} — ${почему}`);
  return !почему;
});
console.log(`Всего программ и библиотек: ${найдено.length}, требуют macOS новее ${версия(предел)}: ${новее.length}`);
if (найдено.length === 0) {
  console.log('нечем мерить: не нашёл ни одной');
  process.exit(2);
}
process.exit(новее.length ? 1 : 0);
