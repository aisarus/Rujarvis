/**
 * Одна комната урока, без остального Джарвиса: `pnpm jarvis:lesson`.
 *
 * Пробовать урок рядом с установленным Джарвисом: курсы копируются из него в
 * свою папку (`JARVIS_HOME` или `.trial` рядом с кодом), модели берутся жёсткими
 * ссылками, в установленное не пишется ничего. Конспекты читаются из его же
 * хранилища. `--course=статистика`, `--course=английский` — с чего начать,
 * `--prepare` — только разложить файлы, `--hidden` — без окна, для проверки.
 */

import { copyFileSync, cpSync, existsSync, linkSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { app } from 'electron';

import { APP_ROOT } from '../app/root';
import { configureStudy } from '../app/study';
import { configureTutor, showTutor } from '../app/tutor';
import { setLanguage } from '../jarvis/locale/language';
import { jarvisPaths, type JarvisPaths } from '../jarvis/setup/paths';
import { SettingsStore } from '../jarvis/setup/settings';

const arg = (name: string): string | undefined => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

const installed = jarvisPaths({ ...process.env, JARVIS_HOME: undefined });
process.env.JARVIS_HOME = path.resolve(process.env.JARVIS_HOME?.trim() || path.join(APP_ROOT, '.trial'));
const own = jarvisPaths();

/** Удаление пробной папки не тронет установленное: жёсткая ссылка — не ярлык на папку. */
function linkTree(from: string, to: string): void {
  if (!existsSync(from)) return;
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) linkTree(source, target);
    else if (entry.isFile() && !existsSync(target)) {
      try {
        linkSync(source, target);
      } catch {
        copyFileSync(source, target);
      }
    }
  }
}

function prepare(from: JarvisPaths, to: JarvisPaths): void {
  mkdirSync(to.data, { recursive: true });
  if (!existsSync(to.settings) && existsSync(from.settings)) copyFileSync(from.settings, to.settings);
  const study = path.join(to.data, 'study');
  const courses = path.join(from.data, 'study');
  if (!existsSync(study) && existsSync(courses)) cpSync(courses, study, { recursive: true });
  for (const kind of ['voices', 'whisper', 'whisper-gpu', 'ears', 'vad']) linkTree(path.join(from.home, 'models', kind), path.join(to.home, 'models', kind));
}

app.setPath('userData', own.profile);

if (!app.requestSingleInstanceLock()) app.quit();
else {
  const settings = new SettingsStore(own.settings);
  const begin = (): void => showTutor({ kind: 'said', subject: arg('course') ?? '' });
  app.on('second-instance', begin);
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(() => {
    prepare(installed, own);
    if (process.argv.includes('--prepare')) {
      console.log(`готово: ${own.home}`);
      app.quit();
      return;
    }
    setLanguage(settings.get().language);
    configureStudy({ settings: () => settings.get(), paths: own });
    configureTutor({ settings: () => settings.get(), save: (patch) => void settings.update(patch), paths: own, hidden: process.argv.includes('--hidden') });
    begin();
  });
}
