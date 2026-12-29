/**
 * Главный процесс Rujarvis.
 *
 * Приложение живёт в трее: окна у него только служебные — настройки, события,
 * оверлеи. Первый запуск открывает онбординг; пока он не пройден, голос не
 * слушает — сначала человек выбирает язык и скачивает модели, потом Джарвис
 * начинает слушать.
 */

// Первым: папка Джарвиса из ключа ярлыка — до того, как кто-нибудь посчитает пути.
import './homeArg';

import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { app, desktopCapturer, dialog, Menu, nativeImage, shell, systemPreferences, Tray } from 'electron';

import { applyAppearance } from './look';
import { APP_ROOT, APP_USER_MODEL_ID } from './root';
import { setLanguage } from '../jarvis/locale/language';
import { jarvisPaths } from '../jarvis/setup/paths';
import { SettingsStore } from '../jarvis/setup/settings';
import { запроситьРазрешения, чегоНеХватает, type Система } from './macPermissions';
import { openSettingsWindow, sendUpdateState } from './settingsWindow';
import { lectureStateFile, parseLectureCommand, writeLectureState, type LectureCommand } from './lectureCommand';
import { finishLecture, lectureFinishing, lectureNow, lectureState, onLectureState } from './lectureMode';
import { configureStudy, showStudy, startRecordingsCleanup } from './study';
import { closeTutor, configureTutor, showTutor, tutorAvailable } from './tutor';
import { uiStrings } from './ui/strings';
import { startUpdateChecks, updateState } from './updater';
import { startJarvisVoiceBridge, startNotesBridge, type JarvisVoiceBridge, type NotesBridge } from './voiceBridge';

const PATHS = jarvisPaths();

app.setName('Rujarvis');
// Профиль Electron (кэш, localStorage окон) — внутри папки Джарвиса, а не в
// Roaming: всё приложение лежит в одном месте.
mkdirSync(PATHS.profile, { recursive: true });
app.setPath('userData', PATHS.profile);
app.setAppLogsPath(PATHS.logs);

if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID);

/**
 * Один экземпляр на машину.
 *
 * Второй подрался бы с первым за микрофон и горячие клавиши. Одного
 * `app.quit()` для этого мало: он не прерывает загрузку модуля, и
 * `whenReady` всё равно срабатывает. Замер 25.09.2026, второй запуск при
 * работающем первом: успел повесить свой значок в трее, дописать заголовок в
 * общий `jarvis.log` и открыть окно звука — то есть полез за микрофоном,
 * пока первый уже слушал. Остановило его только то, что профиль Electron был
 * занят (`Unable to move the cache: Отказано в доступе`), а это случайность,
 * а не защита. Поэтому ответ лока запоминается и проверяется ещё раз.
 */
const единственный = app.requestSingleInstanceLock();
if (!единственный) app.quit();

const settings = new SettingsStore(PATHS.settings);

// Язык главного процесса.
//
// Раньше его ставил только голосовой мост (`voiceBridge`), и до его подъёма —
// а на первом запуске он и не поднимается, пока не пройден онбординг, — всё,
// что главный процесс говорит через `tr()`, выходило по-русски даже в
// английском режиме. Видно это прямо в окне настроек: причина отказа при
// проверке своей модели приходит оттуда.
setLanguage(settings.get().language);
settings.subscribe((next) => setLanguage(next.language));

// Учёба: окно открывается из трея, с плашки и голосом.
configureStudy({ settings: () => settings.get(), paths: PATHS });
configureTutor({ settings: () => settings.get(), save: (patch) => void settings.update(patch), paths: PATHS });
// Звук лекций старше недели — прочь, если так в настройках: пара — 280 МБ.
startRecordingsCleanup();
// Мост — голосовой Джарвис целиком или конспектор без голоса (`edition`).
let bridge: JarvisVoiceBridge | NotesBridge | null = null;

/** Вариант «только конспекты»: ни слуха команд, ни голоса, ни рук на компьютере. */
function толькоКонспекты(): boolean {
  return settings.get().edition === 'notes';
}

/** Голосовой мост — у него есть сессия, немота и речь; у конспектора нет. */
function голос(): JarvisVoiceBridge | null {
  return bridge && 'session' in bridge ? bridge : null;
}
let starting: Promise<void> | null = null;
let tray: Tray | null = null;
let voiceError = '';

function iconPath(name: string): string {
  return path.join(APP_ROOT, 'resources', name);
}

/**
 * Настоящая система для модуля разрешений.
 *
 * Здесь только переходники к Электрону — вся логика и все решения лежат в
 * `macPermissions.ts`, где их можно проверить, не поднимая приложение.
 */
const СИСТЕМА: Система = {
  спроситьМикрофон: () => systemPreferences.askForMediaAccess('microphone'),
  довереныЛиМы: (спрашивать) => systemPreferences.isTrustedAccessibilityClient(спрашивать),
  состояниеЭкрана: () => systemPreferences.getMediaAccessStatus('screen'),
  // Отдельной просьбы про запись экрана у macOS нет: окно показывается на
  // первой попытке снять экран. Кадр 1×1 — нам нужен вопрос, а не картинка.
  тронутьЭкран: async () => {
    await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
  },
};

/**
 * Спросить разрешения до первой команды.
 *
 * Не после её провала: без «Универсального доступа» нажатия не падают, а
 * молча не доходят, и человек будет искать поломку в Джарвисе, которой нет.
 * Окна показывает система, и только один раз — промахнуться мимо этого раза
 * нельзя.
 */
async function askPermissions(): Promise<void> {
  if (process.platform !== 'darwin') return;
  try {
    const опрос = await запроситьРазрешения(СИСТЕМА, process.platform, !толькоКонспекты());
    console.log(
      `[main] разрешения macOS: микрофон ${опрос.микрофон}, ` +
        `универсальный доступ ${опрос.доступность}, запись экрана ${опрос.экран}`,
    );
    const беда = чегоНеХватает(опрос);
    if (беда) console.log(`[main] ${беда}`);
  } catch (error) {
    // Спросить не вышло — работаем дальше: система спросит сама на первой
    // операции, и это хуже, но не смертельно.
    console.error('[main] не удалось спросить разрешения macOS:', error);
  }
}

async function startVoice(): Promise<void> {
  if (bridge || starting) return starting ?? undefined;
  starting = (async () => {
    // Две попытки: однажды под xvfb окно звука не загрузилось с ERR_FAILED, а
    // со второго раза поднялось. Человеку не нужно ради этого лезть в трей.
    for (let attempt = 1; attempt <= 2 && !bridge; attempt += 1) {
      try {
        bridge = толькоКонспекты() ? await startNotesBridge({ settings }) : await startJarvisVoiceBridge({ settings });
        voiceError = '';
      } catch (error) {
        voiceError = error instanceof Error ? error.message : String(error);
        console.error(`[main] голос не запустился (попытка ${attempt}):`, error);
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 3_000));
      }
    }
    starting = null;
    refreshTray();
  })();
  return starting;
}

async function restartVoice(): Promise<void> {
  await starting;
  bridge?.dispose();
  bridge = null;
  await startVoice();
}

// Посреди лекции перезапуск и выход обрывали запись, а итог не дописывался
// вовсе (тестер 21.10.2026 обновился посреди пары). Брошенную лекцию теперь
// дописывает `recoverAbandonedLectures`, но оборвать запись случайно, щелчком в
// трее или сменой настройки, всё равно нельзя.

let перезапускПослеЛекции = false;

/** Настройки, которые читаются при запуске моста: посреди лекции — когда она кончится. */
function перезапуститьКогдаМожно(): void {
  if (lectureState() === 'off') {
    void restartVoice();
    return;
  }
  if (перезапускПослеЛекции) return;
  перезапускПослеЛекции = true;
  console.log('[main] настройки изменились посреди лекции — голос перезапущу, когда конспект закончится');
  const отписаться = onLectureState((state) => {
    if (state !== 'off') return;
    отписаться();
    перезапускПослеЛекции = false;
    void restartVoice();
  });
}

async function спроситьПроЛекцию(detail: string, buttons: string[], cancelId: number): Promise<number> {
  const t = uiStrings(settings.get().language);
  const { response } = await dialog.showMessageBox({ type: 'question', title: 'Rujarvis', message: t.lectureBusyTitle, detail, buttons, defaultId: 0, cancelId, noLink: true });
  return response;
}

async function перезапуститьИзТрея(): Promise<void> {
  if (lectureState() === 'on') {
    const t = uiStrings(settings.get().language);
    if ((await спроситьПроЛекцию(t.restartDuringLecture, [t.restartAnyway, t.dialogCancel], 1)) !== 0) return;
  }
  await restartVoice();
}

async function выйтиИзТрея(): Promise<void> {
  const состояние = lectureState();
  if (состояние !== 'on' && состояние !== 'finishing') {
    app.quit();
    return;
  }
  const t = uiStrings(settings.get().language);
  const идёт = состояние === 'on';
  const ответ = await спроситьПроЛекцию(
    идёт ? t.quitDuringLecture : t.quitWhileFinishing,
    [идёт ? t.quitFinishFirst : t.quitWaitFirst, t.quitNow, t.dialogCancel],
    2,
  );
  if (ответ === 2) return;
  if (ответ === 0) {
    const итог = (идёт ? finishLecture() : null) ?? lectureFinishing();
    console.log('[main] выход: дописываю итог лекции, потом выхожу');
    tray?.setToolTip(трейПодсказка(t.quitting));
    // Не дольше десяти минут: зависшая модель не должна держать выход вечно.
    await Promise.race([итог?.catch(() => undefined), new Promise((r) => setTimeout(r, 10 * 60_000))]);
  }
  app.quit();
}

function showSettings(page?: 'onboarding'): void {
  openSettingsWindow({
    settings,
    paths: PATHS,
    page,
    onFinished: () => {
      // Первые слова после «Начать».
      //
      // Раньше здесь была тишина: голос просто запускался, и человек
      // оставался со значком в трее. Как позвать и как остановить, он видел
      // один раз на последнем шаге мастера — и больше никогда.
      //
      // Говорится один раз, сразу после настройки, и учит ровно трём вещам:
      // имени, остановке и тому, как спросить остальное.
      // У конспектора голоса нет — и первых слов тоже.
      void restartVoice().then(() => {
        void голос()?.session.speak(
          uiStrings(settings.get().language).firstWords,
        );
      });
    },
    onSettingsChanged: (changed) => {
      // Язык, модель и место распознавания, папки читаются при запуске моста.
      // Облако — тоже: выключили его, а мост продолжал бы слать звук до
      // следующего перезапуска. Вариант — тем более: это другой мост.
      if (changed.some((key) => ['language', 'whisperModel', 'cloudSpeech', 'workspace', 'outputDir', 'claudeModel', 'localModelUrl', 'localModelName', 'edition'].includes(key))) {
        перезапуститьКогдаМожно();
      }
      refreshTray();
    },
  });
}

/**
 * Подсказка значка в трее.
 *
 * Windows берёт из неё 127 знаков и остальное молча отрезает. Причина отказа
 * бывает длиннее: «Ни одна модель распознавания не установлена в
 * C:\\Users\\…\\models\\whisper. Откройте настройки Джарвиса и скачайте
 * модель» — это 175 знаков вместе с «Rujarvis — голос не запустился: », и
 * обрезается ровно конец, то есть то, что надо сделать. Поэтому режем сами и
 * ставим многоточие: человек видит, что текст не весь, и идёт в меню, где
 * строка состояния целая.
 */
export function трейПодсказка(status: string, предел = 127): string {
  const полная = `Rujarvis — ${status}`;
  if (полная.length <= предел) return полная;
  const край = полная.slice(0, предел - 1);
  const пробел = край.lastIndexOf(' ');
  return `${(пробел > предел / 2 ? край.slice(0, пробел) : край).trimEnd()}…`;
}

function refreshTray(): void {
  if (!tray) return;
  const t = uiStrings(settings.get().language);
  const конспекты = толькоКонспекты();
  const status = bridge
    ? конспекты
      ? t.trayNotesReady
      : t.trayListening
    : voiceError
      ? `${t.trayVoiceFailed}: ${voiceError}`
      : t.trayNotListening;
  const немой = голос();
  // Новая версия — заметно, но молча: строкой в меню и в подсказке значка.
  const обновление = updateState().result;
  const есть = обновление?.state === 'available';
  tray.setToolTip(трейПодсказка(есть ? `${status} · ${t.trayUpdateShort}` : status));
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: status, enabled: false },
      ...(есть ? [{ label: t.trayUpdateAvailable, click: () => showSettings() }] : []),
      { type: 'separator' },
      { label: t.trayEvents, enabled: Boolean(bridge), click: () => bridge?.showEvents() },
      { label: t.trayStudy, click: () => showStudy() },
      ...(tutorAvailable() ? [{ label: t.trayTutor, click: () => showTutor() }] : []),
      // Микрофон — и мышью тоже.
      //
      // Выключался он только сочетанием Ctrl+M, а голосом вернуть слух нельзя
      // по определению: выключенный микрофон не слышит просьбы включиться.
      // Человек, которому сочетание недоступно, оставался с глухим
      // помощником до прихода того, кому доступно. У конспектора слуха вне
      // лекции нет — и выключать нечего.
      ...(конспекты
        ? []
        : [
            {
              label: немой?.muteState().muted ? t.trayMicOn : t.trayMicOff,
              enabled: Boolean(немой),
              click: () => {
                немой?.toggleMute();
                refreshTray();
              },
            },
          ]),
      { label: t.traySettings, click: () => showSettings() },
      // Настройку можно пройти заново.
      //
      // Мастер показывается, пока не выставлен `onboarded`, и другого входа в
      // него не было: чтобы посмотреть его снова, приходилось править
      // settings.json руками. Человек так и упёрся - жал ярлык и видел
      // вкладки. Флаг здесь не сбрасывается нарочно: если мастер закрыть на
      // середине, рабочее состояние остаётся прежним.
      { label: t.trayRunSetup, click: () => showSettings('onboarding') },
      { type: 'separator' },
      { label: t.trayUpdates, click: () => showSettings() },
      { label: t.trayOpenLog, click: () => void shell.openPath(PATHS.log) },
      { label: t.trayOpenData, click: () => void shell.openPath(PATHS.home) },
      { type: 'separator' },
      { label: конспекты ? t.trayRestartNotes : t.trayRestartVoice, click: () => void перезапуститьИзТрея() },
      { label: t.trayQuit, click: () => void выйтиИзТрея() },
    ]),
  );
}

/**
 * Ярлык нажали, когда Джарвис уже работает.
 *
 * Раньше это открывало настройки — окно с вкладками, которого человек не
 * просил. Дважды подряд он принял его за «вернулся старый сломанный
 * онбординг» и был прав в главном: окно появилось само и не о том.
 *
 * Джарвис живёт в трее. Значит ярлык показывает трей: там его состояние и
 * там же все действия, включая настройки и «пройти настройку заново».
 */
app.on('second-instance', (_event, argv) => {
  // Ключи конспекта — от бота: ни меню, ни окна, фокус не трогаем.
  const команда = parseLectureCommand(argv);
  if (команда) {
    void командаИзвне(команда);
    return;
  }
  if (tray && !tray.isDestroyed()) {
    tray.popUpContextMenu();
    return;
  }
  showSettings();
});

// На маке повторный запуск из Finder второго процесса не создаёт: система
// будит уже запущенный, и `second-instance` не приходит. Живой отзыв тестера
// 30.09.2026: «двойным кликом на иконку ничего не открывается». Значка в доке
// у Джарвиса нет (`LSUIElement`), так что «activate» — это именно повторный
// запуск: показать настройки. Кроме первых секунд: «activate» приходит и при
// самом первом запуске, и тогда окно выскакивало бы при каждом входе в систему.
const запущен = Date.now();
app.on('activate', () => {
  if (process.platform === 'darwin' && единственный && tray && Date.now() - запущен > 5000) showSettings();
});

// Закрытое окно настроек не значит «выйти»: Джарвис продолжает слушать из трея.
app.on('window-all-closed', () => {});

app.on('will-quit', () => {
  closeTutor();
  bridge?.dispose();
  bridge = null;
  // Второй экземпляр выходит сразу — его «off» затёр бы идущую лекцию первого.
  if (единственный) записатьСостояниеЛекции('off');
});

/** `data/lecture-state.json` — что сейчас с конспектом; читает Зум-бот. */
function записатьСостояниеЛекции(state = lectureState()): void {
  const сейчас = state === 'off' ? null : lectureNow();
  writeLectureState(lectureStateFile(PATHS.data), { state, source: сейчас?.source ?? null, course: сейчас?.course ?? null, notesFile: сейчас?.notesFile ?? null });
}

/** Ключи `--lecture=…` (`lectureCommand.ts`): выполнить, когда мост поднят. */
async function командаИзвне(команда: LectureCommand | { error: string }): Promise<void> {
  if ('error' in команда) {
    console.error(`[main] ключ конспекта не понят: ${команда.error}`);
    return;
  }
  const что = команда.action === 'start' ? `начать, звук: ${команда.source}${команда.course ? `, курс: ${команда.course}` : ''}` : 'закончить';
  if (!settings.get().onboarded) {
    console.log(`[main] ключ конспекта (${что}) до конца настройки — пропускаю`);
    return;
  }
  await startVoice();
  if (!bridge) {
    console.error(`[main] ключ конспекта (${что}): Джарвис не поднялся — ${voiceError}`);
    return;
  }
  const ответ = await bridge.lectureCommand(команда).catch((error: unknown) => `не вышло: ${error instanceof Error ? error.message : String(error)}`);
  console.log(`[main] ключ конспекта (${что}): ${ответ}`);
}

const командаЗапуска = parseLectureCommand(process.argv);

void app.whenReady().then(async () => {
  // Второй экземпляр сюда доходить не должен: ни значка, ни микрофона.
  if (!единственный) return;

  записатьСостояниеЛекции();
  onLectureState((state) => записатьСостояниеЛекции(state));

  // Вид и тема — до первого окна: плашка и настройки открываются уже в них.
  applyAppearance(settings.get());

  const image = nativeImage.createFromPath(iconPath(process.platform === 'win32' ? 'tray.ico' : 'tray.png'));
  tray = new Tray(image);
  tray.on('click', () => showSettings());
  refreshTray();
  // Обновления проверяются и до конца настройки: тестер с поломкой на первом
  // шаге должен получить исправление, не проходя мастер.
  startUpdateChecks({
    paths: PATHS,
    settings: () => settings.get(),
    onChange: () => {
      refreshTray();
      sendUpdateState();
    },
  });

  if (!settings.get().onboarded) {
    showSettings('onboarding');
    if (командаЗапуска) void командаИзвне(командаЗапуска);
    // Разрешения спрашиваем и здесь: мастер ведёт человека по шагам, и окна
    // системы должны появиться рядом с ними, а не через неделю, когда он
    // впервые скажет «нажми кнопку».
    await askPermissions();
    return;
  }
  await askPermissions();
  await startVoice();
  if (командаЗапуска) await командаИзвне(командаЗапуска);
});
