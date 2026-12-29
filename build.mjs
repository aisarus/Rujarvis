// Сборка Rujarvis: три бандла esbuild, без Vite и без веб-интерфейса.
//
//   dist/app/main.cjs            главный процесс Electron
//   dist/app/preload.cjs         мост окна настроек
//   dist/jarvis/desktop/mcp.cjs  MCP-сервер рабочего стола, разговора и хук
//                                красных линий (роль выбирается при запуске)
//
// Запуск: node build.mjs (или pnpm build). Занимает секунды.
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';

import esbuild from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: true,
  logLevel: 'warning',
  // `import.meta` в CJS пуст, и код это знает (см. inbetween.ts, driver.ts).
  logOverride: { 'empty-import-meta': 'silent' },
  // Нативное и тяжёлое не упаковывается: sherpa-onnx грузит WASM рядом с
  // собой, playwright тянет браузеры, electron даёт сама среда.
  external: ['electron', 'sherpa-onnx', 'sherpa-onnx-node', 'onnxruntime-web', 'playwright', 'playwright-core'],
};

await Promise.all([
  esbuild.build({ ...common, entryPoints: ['app/main.ts'], outfile: 'dist/app/main.cjs' }),
  esbuild.build({ ...common, entryPoints: ['app/preload.ts'], outfile: 'dist/app/preload.cjs' }),
  // Мост окна учёбы.
  esbuild.build({ ...common, entryPoints: ['app/studyPreload.ts'], outfile: 'dist/app/studyPreload.cjs' }),
  // Комната урока: мост и страница со своими шрифтами — папка целиком.
  esbuild.build({ ...common, entryPoints: ['app/tutorPreload.ts'], outfile: 'dist/app/tutorPreload.cjs' }),
  esbuild.build({
    entryPoints: ['app/ui/tutor/page.ts', 'app/ui/tutor/page.css'],
    outdir: 'dist/app/tutor',
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome138',
    minify: true,
    sourcemap: true,
    logLevel: 'warning',
    loader: { '.woff2': 'file', '.woff': 'empty', '.ttf': 'empty' },
    assetNames: 'fonts/[name]',
  }),
  esbuild.build({ ...common, entryPoints: ['scripts/qa/tutor-window-check.ts'], outfile: 'dist/qa/tutor-window-check.cjs' }),
  esbuild.build({ ...common, entryPoints: ['scripts/qa/tutor-engines-check.ts'], outfile: 'dist/qa/tutor-engines-check.cjs' }),
  esbuild.build({ ...common, entryPoints: ['scripts/tutor-room.ts'], outfile: 'dist/qa/tutor-room.cjs' }),
  esbuild.build({ ...common, entryPoints: ['jarvis/desktop/serve.ts'], outfile: 'dist/jarvis/desktop/mcp.cjs' }),
  // Приёмка: те же слои, тот же драйвер, но без микрофона (pnpm jarvis:qa).
  esbuild.build({ ...common, entryPoints: ['scripts/qa/acceptance.ts'], outfile: 'dist/qa/acceptance.cjs' }),
  // Замер списка окон на маке: ему нужно настоящее окно Электрона.
  esbuild.build({ ...common, entryPoints: ['scripts/qa/electron-window-check.ts'], outfile: 'dist/qa/window-check.cjs' }),
  esbuild.build({ ...common, entryPoints: ['scripts/qa/electron-cua-check.ts'], outfile: 'dist/qa/cua-check.cjs' }),
  // Онбординг настоящим окном мастера — на обеих системах, в CI.
  esbuild.build({ ...common, entryPoints: ['scripts/qa/onboarding-check.ts'], outfile: 'dist/qa/onboarding-check.cjs' }),
  // Микрофон из файла: что обработка звука Chromium делает с голосом из аудитории.
  esbuild.build({ ...common, entryPoints: ['scripts/qa/fake-mic-capture.ts'], outfile: 'dist/qa/fake-mic.cjs' }),
  // Конспект по файлу: mp3, m4a и видео раскрывает окно микрофона.
  esbuild.build({ ...common, entryPoints: ['scripts/qa/lecture-file-check.ts'], outfile: 'dist/qa/lecture-file-check.cjs' }),
  // Окно учёбы настоящим Электроном, скрытым.
  esbuild.build({ ...common, entryPoints: ['scripts/qa/study-window-check.ts'], outfile: 'dist/qa/study-window-check.cjs' }),
  // Правка курсов в окне учёбы: создать, языки, переименовать, удалить — на временном хранилище.
  esbuild.build({ ...common, entryPoints: ['scripts/qa/study-courses-check.ts'], outfile: 'dist/qa/study-courses-check.cjs' }),
  // «Упорядочить хранилище» настоящим окном — на копии хранилища.
  esbuild.build({ ...common, entryPoints: ['scripts/qa/tidy-check.ts'], outfile: 'dist/qa/tidy-check.cjs' }),
  // Вариант «только конспекты»: мост, плашка и окно звука, лекция с подставного микрофона.
  esbuild.build({ ...common, entryPoints: ['scripts/qa/notes-check.ts'], outfile: 'dist/qa/notes-check.cjs' }),
  // Звук компьютера на маке: петля через CoreAudio Tap, разрешение «Запись системного звука».
  esbuild.build({ ...common, entryPoints: ['scripts/qa/system-audio-check.ts'], outfile: 'dist/qa/system-audio-check.cjs' }),
  // Мастер «только конспекты» настоящим окном: установка агента, проверки, «Начать».
  esbuild.build({ ...common, entryPoints: ['scripts/qa/notes-onboarding-check.ts'], outfile: 'dist/qa/notes-onboarding-check.cjs' }),
  // Плашка сворачивается в панель задач и разворачивается — показывает окно, только для CI.
  esbuild.build({ ...common, entryPoints: ['scripts/qa/overlay-minimize-check.ts'], outfile: 'dist/qa/overlay-minimize-check.cjs' }),
]);

copyFileSync(path.join('app', 'ui', 'tutor', 'index.html'), path.join('dist', 'app', 'tutor', 'index.html'));

// Скрипт драйвера мыши и клавиатуры сервер ищет рядом с собой.
mkdirSync(path.join('dist', 'jarvis', 'desktop'), { recursive: true });
copyFileSync(
  path.join('jarvis', 'desktop', 'win32-driver.ps1'),
  path.join('dist', 'jarvis', 'desktop', 'win32-driver.ps1'),
);

/**
 * Рекурсивная копия без `fs.cpSync`.
 *
 * На Windows `cpSync` в Node 22 роняет процесс (0xC0000409, без сообщения) на
 * пути не латиницей — а папка здесь называется «питон». Поймано CI на
 * windows-latest; у человека это была бы установка, упавшая на сборке.
 */
function copyTree(from, to) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(source, target);
    else copyFileSync(source, target);
  }
}

// Скрипты Python для анимации — тоже рядом с сервером (`inbetween.ts`).
copyTree(path.join('jarvis', 'desktop', 'питон'), path.join('dist', 'jarvis', 'desktop', 'питон'));

console.log('[build] dist/app/main.cjs, dist/app/preload.cjs, dist/jarvis/desktop/mcp.cjs');
