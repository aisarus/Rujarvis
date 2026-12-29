/**
 * The missing link between the Jarvis core and the desktop.
 *
 * Everything under `jarvis/` was written to be driven by arguments, and
 * `createJarvis()` wires the real implementations together. What neither of
 * them can do is reach a microphone, a hotkey or a speaker — that needs
 * Electron, and this is the only file that touches all four.
 *
 * Responsibilities, and nothing beyond them:
 *   - own the hidden page that holds the microphone
 *   - turn recorded samples into text with the Russian recogniser
 *   - turn Jarvis's replies into Russian speech
 *   - put a global hotkey in front of the whole thing
 */

import { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, shell } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  VoiceSession,
  type AudioCapture,
  type SpeechPlayback,
  type Transcriber,
  type VoiceStatus,
} from '../jarvis/voice/session';
import { APP_ROOT } from './root';
import { failed, passed, type Gate } from '../jarvis/measure/gate';
import { listInstalledPrograms } from '../jarvis/apps/installed';
import { forceQuitMacApp, launchOnMac, listMacRunningApps, macAppName, quitAndWait } from '../jarvis/apps/macApps';
import {
  aliasTarget,
  matchAppLaunch,
  spokenCloseTarget,
  spokenTarget,
  windowAlias,
  windowCandidates,
} from '../jarvis/apps/launch';
import { readConfirmation, ждатьОтвета } from '../jarvis/voice/confirm';
import { chooseShortcut } from '../jarvis/apps/startMenu';
import { OUTPUT_SECTIONS, revealPath, sectionDir, tidyOutput } from '../jarvis/desktop/files';
import { describeArtifacts } from '../jarvis/files/artifacts';
import { JournalStore } from '../jarvis/memory/journalStore';
import type { EventKind } from '../jarvis/memory/journal';
import { matchVoiceControl } from '../jarvis/voice/interrupts';
import { fixMishearings } from '../jarvis/voice/mishearing';
import { isSilenceRequest, looksLikeChatter, meaningfulSpeech } from '../jarvis/voice/noise';
import {
  parseDirectCommandInPhrase,
  type DirectCommand,
  type НастройкаГолосом,
} from '../jarvis/control/commands';
import { reapAll } from '../jarvis/tasks/reaper';
import { dictationStep, type DictationEdit } from '../jarvis/control/dictationEdits';
import { chooseElement } from '../jarvis/control/elements';
import { cellCenter, subCellCenter } from '../jarvis/control/grid';
import { createDesktopDriver, desktopStamp } from '../jarvis/desktop/platform';
import { resolveDesktopMcpLaunch } from '../jarvis/desktop/launch';
import { writeDesktopMcpConfig as writeDesktopMcpConfigFile } from '../jarvis/desktop/mcpConfig';
import { GateBridge } from '../jarvis/risk/gateBridge';
import { prepareGate } from '../jarvis/risk/gateSetup';
import { applyWorkControl } from '../jarvis/dialogue/workControls';
import { EchoGuard } from '../jarvis/voice/echo';
import { StandingInstructions } from '../jarvis/backends/standingInstructions';
import { ProgressVoice } from '../jarvis/voice/progress';
import { UtteranceBuffer } from '../jarvis/voice/turn';
import { findWakeWord } from '../jarvis/voice/wakeWord';
import { spokenTaskEnd } from '../jarvis/voice/spokenResponse';
import { createJarvis, type Jarvis } from '../jarvis/createJarvis';
import { setLocalModel } from '../jarvis/backends/localModel';
import { FAST_MODEL } from '../jarvis/backends/claudeCode';
import { setLanguage, tr } from '../jarvis/locale/language';
import type { BackendFileChange } from '../jarvis/backends/types';
import { jarvisOutputDir, jarvisPaths } from '../jarvis/setup/paths';
import {
  DEFAULT_SETTINGS,
  SPEECH_SPEED_RANGE,
  SPEECH_VOLUME_RANGE,
  settingsNotesLanguage,
  type AppSettings,
  type SettingsStore,
} from '../jarvis/setup/settings';
import { installVoice, isVoiceInstalled, Speaker } from '../jarvis/voice/tts';
import { AUDIO_BRIDGE_CHANNELS, buildAudioBridgeHtml, LECTURE_PROCESSING } from './audioBridgePage';
import { cloudSpeechKey, createElevenLabsTranscriber } from './cloudTranscriber';
import { runLectureCommand, type LectureCommand } from './lectureCommand';
import {
  abandonLecture,
  feedLecture,
  finishLecture,
  LECTURE_FILE_EXTENSIONS,
  lectureActive,
  lectureFromFile,
  lectureState,
  latestNotesFile,
  onLectureFiled,
  onLectureState,
  openNotes,
  recoverAbandonedLectures,
  setLectureCourse,
  startLecture,
  type LectureStartOptions,
} from './lectureMode';
import { createFileDecoder } from './lectureFileDecode';
import { prepareStudyFor, setStudyHearing, showStudy } from './study';
import { hurry } from '../jarvis/tutor/priority';
import { setTutorHearing, showTutor, tutorAvailable } from './tutor';
import { setBrain } from '../jarvis/lecture/summarize';
import { displayMediaGrant } from './systemAudio';
import { enqueueDocument, watchInbox } from './documents';
import { DOCUMENT_EXTENSIONS, isDocument } from '../jarvis/documents/pipeline';
import { lectureHeardForJarvis } from '../jarvis/lecture/voiceGate';
import {
  createGpuTranscriber,
  isWhisperServerReady,
  waitForWhisperServer,
  WHISPER_SERVER_PORT,
  WHISPER_SERVER_URL,
} from './gpuTranscriber';
import { findGpuWhisper, GPU_WHISPER_MODEL, gpuWhisperDir, startGpuWhisper, type GpuWhisperServer } from '../jarvis/voice/gpuWhisper';
import { createSttProcess } from './sttProcess';
import { startLogFile } from './logFile';
import { createGridOverlay, type GridOverlay } from './gridOverlay';
import { createHelpOverlay, type HelpOverlay } from './helpOverlay';
import { createLogWindow, type LogWindow } from './logWindow';
import { obviousAside } from '../jarvis/dialogue/aside';
import { TalkBridge, type TalkUiRequest } from '../jarvis/dialogue/talkBridge';
import { UiHands } from '../jarvis/control/uiHands';
import { pickTalkAgent, TalkSession, talkUnavailableReason } from '../jarvis/dialogue/talkSession';
import { ЭХО_РАЗГОВОРА } from '../jarvis/dialogue/workDelta';
import { RunLogStore } from '../jarvis/observe/runLogStore';
import { Storyline } from '../jarvis/observe/storyline';
import { StartupTiming } from '../jarvis/observe/timing';
import { parseLiveEdit, нечегоПравить } from '../jarvis/live/edits';
import { адресСайта, известныйСайт, нажать, открытьСсылку, перейтиНаВкладку } from '../jarvis/control/browserCommands';
import { isLive, sendLive } from '../jarvis/desktop/blenderLive';
import { NoteStore } from '../jarvis/dialogue/noteStore';
import { describeLessons, lessonsFrom } from '../jarvis/memory/lessons';
import { PlanStore } from '../jarvis/agent/planStore';
import { planSummary, renderPlan } from '../jarvis/agent/plan';
import { SpeechQueue } from '../jarvis/voice/speechQueue';
import { notify } from './notify';
import { createStatusOverlay, type LectureSource, type OverlayStatus, type StatusOverlay } from './statusOverlay';
import { writeShowWork } from '../jarvis/desktop/showWork';

/** Ctrl+Space is what `jarvis:setup` tells the user to press. */
const PUSH_TO_TALK_ACCELERATOR = 'Control+Space';

/**
 * Заткнуть Джарвиса и выключить микрофон одной кнопкой.
 *
 * С модификатором, а не голая «M». Голая заняла бы букву во всей системе:
 * человек не смог бы написать «мама» ни в одном окне. Клавиша та самая, о
 * которой просили, — просто с Ctrl, как и кнопка разговора рядом.
 */
const MUTE_ACCELERATOR = 'Control+M';


/** How long the assistant keeps listening after its name. */
const AWAKE_WINDOW_MS = 60_000;

interface RecordedAudio {
  samples: Float32Array;
  sampleRate: number;
  /**
   * Почему запись закончилась: человек замолчал или упёрлись в потолок длины.
   * Во втором случае он ещё говорил, и мысль обрывается на полуслове.
   */
  closedBy?: 'silence' | 'length';
  /**
   * Какая доля куска была речью, а не тишиной.
   *
   * Whisper выдумывает субтитры именно на тишине. Кусок, в котором речи почти
   * не было, — не фраза, что бы распознаватель ни написал.
   */
  speechShare?: number;
}

/** Все пути приложения: см. `jarvis/setup/paths.ts`. */
const PATHS = jarvisPaths();

/** Настройки: задаются при запуске моста. */
let settingsRef: SettingsStore | null = null;

function settings(): AppSettings {
  return settingsRef?.get() ?? DEFAULT_SETTINGS;
}

export interface JarvisVoiceBridge {
  jarvis: Jarvis;
  session: VoiceSession;
  /** Открыть окно событий: что Джарвис услышал, решил и сделал. */
  showEvents(): void;
  /**
   * Немой режим: выключить и включить микрофон не с клавиатуры.
   *
   * Нужно не для удобства. Раньше выключить и включить можно было ТОЛЬКО
   * сочетанием Ctrl+M: в трее такого пункта не было, а голосом вернуть слух
   * нельзя по определению — он не слушает. Человек, который не может нажать
   * сочетание, оставался с глухим помощником до прихода того, кто может.
   */
  toggleMute(): boolean;
  /** Выключен ли микрофон сейчас и сколько секунд до возврата. */
  muteState(): { muted: boolean; secondsLeft: number };
  /** Конспект по ключам запуска (`lectureCommand.ts`); ответ — для журнала. */
  lectureCommand(команда: LectureCommand): Promise<string>;
  dispose(): void;
}

/**
 * Насколько замолкает микрофон.
 *
 * Немота теперь временная, и это главное. Постоянная немота — тупик: вернуть
 * слух можно было только клавиатурой, а человек с моторными нарушениями этого
 * сделать не может. Пять минут — достаточно, чтобы поговорить по телефону, и
 * мало, чтобы забыть.
 */
const MUTE_MINUTES = 5;

let active: JarvisVoiceBridge | null = null;

/**
 * Пассивная память: что Джарвис делал.
 *
 * Пишется здесь, а не агентом, и в этом весь смысл. Модель запоминает только
 * то, о чём подумала; журнал помнит всё, что случилось, — включая действия,
 * которые Джарвис выполнил сам, без всякого агента.
 */
let journal: JournalStore | null = null;

/**
 * Что Джарвис только что сказал вслух.
 *
 * Микрофон слышит колонки, и без этого ассистент выполнял собственные реплики
 * как команды — в журнале осталась запись «сделал: Открываю блендер».
 */
const echoGuard = new EchoGuard();

/**
 * Мышь и клавиатура для прямых команд.
 *
 * Тот же драйвер, что у агента, но вызывается напрямую: на Windows это
 * постоянный процесс PowerShell с построчным протоколом, на маке — вызовы
 * `osascript`. В обоих случаях нажатие стоит миллисекунды, а не полминуты
 * похода к модели.
 */
const desktop = createDesktopDriver();

/**
 * Руки для интерфейса — одни на прямые команды и на разговор: переключиться
 * на окно, вкладку или раздел, нажать, пройти меню, клавиши, приложение Claude.
 */
const руки = new UiHands({
  desktop,
  browserTab: (name) => перейтиНаВкладку(desktop, name),
  windowNames: (name) => windowCandidates(name),
  log: (line) => console.log(`[jarvis] ${line}`),
});

/** Запрос экрана от разговора: исполнить руками модели — с её ограничениями. */
async function экранДляРазговора(ui: TalkUiRequest): Promise<{ ok: boolean; text: string }> {
  try {
    switch (ui.action) {
      case 'screen':
        return { ok: true, text: await руки.screen() };
      case 'switch': {
        if (!ui.target) return { ok: false, text: 'Не сказано, куда переключиться.' };
        const итог = await руки.switchTo(ui.target, 'model');
        if (итог) return { ok: true, text: итог };
        const рядом = await руки.nearby();
        return { ok: false, text: `Не нашёл «${ui.target}».${рядом ? ` На экране: ${рядом}.` : ''} Посмотри screen_overview и возьми точное название.` };
      }
      case 'press':
        if (!ui.target) return { ok: false, text: 'Не сказано, что нажать.' };
        return { ok: true, text: await руки.press(ui.target, 'model', ui.window) };
      case 'menu':
        return { ok: true, text: await руки.menu(ui.path ?? [], 'model') };
      case 'keys':
        if (!ui.keys) return { ok: false, text: 'Не сказано, какие клавиши.' };
        return { ok: true, text: await руки.keys(ui.keys, 'model') };
      case 'type':
        if (!ui.text) return { ok: false, text: 'Не сказано, что напечатать.' };
        return { ok: true, text: await руки.type(ui.text, ui.target) };
      case 'site': {
        if (!ui.target?.trim()) return { ok: false, text: 'Не сказано, какой сайт.' };
        const адрес = адресСайта(ui.target);
        await shell.openExternal(адрес);
        return { ok: true, text: `открыл ${new URL(адрес).hostname}` };
      }
      case 'claude_send':
        if (!ui.text?.trim()) return { ok: false, text: 'Не сказано, что написать Claude.' };
        return { ok: true, text: await руки.claudeSend(ui.text.trim()) };
      case 'claude_waiting':
        return { ok: true, text: await руки.claudeWaiting() };
      case 'claude_session':
        if (!ui.target) return { ok: false, text: 'Не сказано, какую сессию.' };
        return { ok: true, text: await руки.claudeOpenSession(ui.target) };
      case 'claude_new':
        return { ok: true, text: await руки.claudeNewSession(ui.target) };
    }
  } catch (error) {
    return { ok: false, text: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Идёт ли диктовка.
 *
 * Пока идёт, услышанное печатается буква в букву и командами не считается:
 * продиктованное слово «вниз» должно попасть в текст, а не прокрутить
 * страницу. Состояние на уровне модуля, потому что переключают его прямые
 * команды, а читает обработчик речи.
 */
let dictating = false;
/**
 * Нужен ли пробел перед следующей фразой диктовки.
 *
 * Фраза печатается как распознана, без пробелов по краям, и две подряд
 * слипались: «как дела?Я дома». После правки («новая строка», «удали
 * слово», «исправь на») пробел уже не нужен: курсор стоит в начале строки
 * или после пробела.
 */
let пробелПередФразой = false;

/**
 * Сетка с номерами и последняя названная клетка.
 *
 * Клетку надо помнить, чтобы «точнее пять» знало, что уточнять: уточнение —
 * отдельная фраза, потому что «клик сорок пять пять» на слух складывается в
 * пятьдесят.
 */
let gridOverlay: GridOverlay | null = null;
let helpOverlay: HelpOverlay | null = null;
let logWindow: LogWindow | null = null;
let notes: NoteStore | null = null;
let plans: PlanStore | null = null;
/**
 * Разбор прогонов. Заводится всегда, даже если писать не выйдет.
 *
 * Пустышка вместо `null` не из лени: иначе каждое место записи обрастает
 * проверкой, а забытая проверка роняет работу ради журнала — то есть ровно
 * наоборот тому, ради чего он заведён.
 */
const runLogs = new Map<string, RunLogStore>();
/**
 * Показывать ли работу.
 *
 * По умолчанию да: человек просил видеть, что происходит. «Работай в фоне»
 * выключает это до следующего «показывай всё».
 */
let showWork = true;
/**
 * Немой режим: Ctrl+M.
 *
 * Не только останавливает захват, но и глушит уже записанное. Между нажатием
 * и остановкой микрофона успевает уехать последняя фраза — без этой проверки
 * она была бы разобрана и выполнена уже после того, как человек попросил
 * тишины.
 */
let muted = false;
/** Окно учёбы записывает ответ голосом — услышанное не команда. */
let учёбаЗаписывает = false;
/** Идёт урок: услышанное — репетитору, у него свои «стоп» и «повтори». */
let урокИдёт = false;
/** Окно микрофона: режим лекции переключает в нём порог речи. */
let окноЗвука: BrowserWindow | null = null;
/** Свой сервер распознавания на видеокарте: pid записан при запуске, гасится ровно он. */
let серверРаспознавания: GpuWhisperServer | null = null;
/**
 * Растёт на каждый запуск и остановку моста. Сервер поднимается в фоне, и
 * мост могут закрыть раньше, чем тот ответит: тогда поднявшийся сервер ничей,
 * и его надо погасить сразу, а не подключать к мёртвому мосту.
 */
let поколениеМоста = 0;
/**
 * Вопрос о разрешении, который ждёт ответа. Включая микрофон, Джарвис
 * повторяет его: человек мог выключить слух посреди вопроса и забыть, о чём
 * тот был.
 */
let открытыйВопрос: string | null = null;
let story: Storyline | null = null;
/** Джарвис целиком — чтобы закрыть его живые процессы при выходе. */
let jarvisRef: Jarvis | null = null;
/** Сколько времени агент тратит на разгон, прежде чем начать дело. */
let timing: StartupTiming | null = null;
let lastCell: number | null = null;
/**
 * Буфер мысли и накладка состояния — видимые из функций уровня модуля.
 *
 * Обе живут внутри start(), но нужны и прямым командам, которые разбираются
 * снаружи. Ссылки здесь — единственный способ дотянуться, не таща их через
 * каждый вызов; присваиваются один раз при запуске.
 */
let thoughtRef: UtteranceBuffer | null = null;
let overlayRef: StatusOverlay | null = null;
let talkRef: TalkSession | null = null;

/**
 * Шов для приёмки: подставить те же ссылки, что ставит запуск моста.
 *
 * Настройки голосом живут на ссылках уровня модуля, и заполняет их
 * `startJarvisVoiceBridge` — а он требует микрофон, модели и звуковое окно.
 * Без шва проверка упиралась в разбор фразы и обрывалась ровно там, где
 * начинается работа: изменилось ли значение, что услышал человек, и стало ли
 * окно шире. Именно в этом месте и нашлась потеря крупного режима.
 *
 * Приёмка возвращает `null` за собой, чтобы соседние случаи не наткнулись на
 * чужой склад настроек.
 */
export function привязатьНастройкиДляПриёмки(
  store: SettingsStore | null,
  overlay: StatusOverlay | null,
): void {
  settingsRef = store;
  overlayRef = overlay;
}
/** Как остановить мост разговора при выходе. */
let stopTalkBridge: (() => void) | null = null;
/**
 * Что писать в лог вместо сказанного.
 *
 * Лог уходит в файл, а файл — в сообщения об ошибках. Диктовка бывает
 * паролем, а речь, обращённая не к Джарвису, — чужим разговором в комнате.
 * Ни то, ни другое не нужно для разбора, и ни то, ни другое не должно лежать
 * на диске. Команды Джарвису остаются: без них лог не объясняет ничего.
 */
function unlogged(text: string): string {
  // «Всё» — осознанный выбор человека в настройках: так видно, что именно
  // распознано, когда Джарвис не слышит.
  if (settings().speechLogging === 'all') return text;
  return `(${text.length} знаков, текст не записан)`;
}

/**
 * Команда, обращённая к Джарвису, — в лог, если человек не выключил это.
 *
 * Без команд лог не объясняет ничего, поэтому по умолчанию они пишутся; но
 * «ничего из сказанного» — тоже законная настройка.
 */
function logged(text: string): string {
  if (settings().speechLogging === 'off') return `(${text.length} знаков, текст не записан)`;
  return text;
}

/** Как остановить мост вопросов хука красных линий. */
let stopGateBridge: (() => void) | null = null;

/**
 * Убрать обращение в начале — и только в начале.
 *
 * Имя внутри фразы это содержание, а не обращение. Сквозная проверка поймала
 * два случая разом: «переключись на джарвис» превращалось в пустоту, а
 * «напечатай джарвис молодец» — в «молодец». Оба потому, что имя вырезалось
 * откуда угодно и бралось то, что после него.
 */
/**
 * Поднять свой сервер распознавания на видеокарте, если он поставлен.
 *
 * Живой журнал 28.09.2026: base на процессоре — 1,7–3,9 с на фразу и каша
 * вместо команд. Не поставлено, не поднялся (нет CUDA, занят порт) — null, и
 * мост слушает процессором, как раньше: Джарвис не бывает глухим.
 */
async function поднятьРаспознаваниеНаВидеокарте(): Promise<string | null> {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return null;
  if (серверРаспознавания) return серверРаспознавания.endpoint;
  const files = await findGpuWhisper(gpuWhisperDir(PATHS.home)).catch(() => null);
  if (!files) return null;
  // Упавший прошлый запуск мог оставить свой сервер живым: процессы Windows не
  // уходят вместе с родителем. Порт тогда занят, и новый сервер не поднялся
  // бы — Джарвис молча ушёл бы на процессор. Отвечающий — берём.
  if (await isWhisperServerReady(WHISPER_SERVER_URL)) {
    console.log(`[jarvis:stt] на порту ${WHISPER_SERVER_PORT} уже отвечает сервер распознавания — пользуюсь им`);
    return WHISPER_SERVER_URL;
  }
  const начало = Date.now();
  const поколение = поколениеМоста;
  try {
    const сервер = await startGpuWhisper(files, {
      port: WHISPER_SERVER_PORT,
      isReady: isWhisperServerReady,
      // Первый запуск на машине владельца — 55 с под нагрузкой: CUDA собирает
      // ядра под видеокарту. Минуты не хватило бы впритык.
      readyMs: 180_000,
      log: (строка) => console.log(`[jarvis:stt] сервер: ${строка.slice(0, 200)}`),
    });
    // Мост закрыли, пока сервер поднимался: он ничей — гасим свой pid сразу.
    if (поколение !== поколениеМоста) {
      сервер.stop();
      return null;
    }
    серверРаспознавания = сервер;
    console.log(`[jarvis:stt] сервер распознавания поднят за ${Date.now() - начало} мс (pid ${сервер.pid})`);
    return сервер.endpoint;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[jarvis:stt] видеокарта: ${message} — распознаю на процессоре`);
    return null;
  }
}

function withoutLeadingName(text: string): string {
  const found = findWakeWord(text);
  if (!found || found.index !== 0) return text;
  return found.command || text;
}

function setDictation(on: boolean): void {
  dictating = on;
  пробелПередФразой = false;
  console.log(on ? '[jarvis] диктовка началась' : '[jarvis] диктовка окончена');
}

/** Окно микрофона в режиме лекции пишет сплошь и без шумоподавления. */
function звукЛекции(on: boolean, source: LectureSource = 'mic'): void {
  try {
    if (окноЗвука && !окноЗвука.isDestroyed()) {
      окноЗвука.webContents.send(AUDIO_BRIDGE_CHANNELS.lecture, { on, source, processing: LECTURE_PROCESSING });
    }
  } catch {
    // Окно микрофона могло упасть — конспект всё равно пишется.
  }
}

/**
 * Итог конспекта — ещё и уведомлением: строка на плашке живёт шесть секунд,
 * а итог приходит через минуту-другую, когда человек уже ушёл с пары.
 * Щелчок открывает конспект.
 */
function конспектГотов(текст: string): void {
  notify(tr('Конспект готов', 'Lecture notes ready'), текст, () => {
    const файл = latestNotesFile(настройкиЛекции());
    if (файл) void openNotes(файл, настройкиЛекции()).catch(() => undefined);
  });
}

function конспектНеВышел(текст: string): void {
  notify(tr('Конспект не собрался', 'Lecture notes failed'), текст);
}

/** Где лекции и на каком языке — одно для голоса, кнопки и файла. */
function настройкиЛекции(): LectureStartOptions {
  return {
    home: PATHS.home,
    // Пусто в настройках — лекция на языке интерфейса.
    lectureLanguage: settings().lectureLanguage || settings().language,
    notesLanguage: settingsNotesLanguage(settings()),
    notesStyle: settings().notesStyle,
    outputDir:
      settings().outputDir ||
      jarvisOutputDir(process.env, app.getPath('desktop'), settings().language === 'en' ? 'Jarvis' : 'Джарвис'),
    mainEndpoint: () => серверРаспознавания?.endpoint ?? (process.env.JARVIS_GPU_STT?.trim() || null),
    voice: settings().edition !== 'notes',
  };
}

/**
 * Файл → звук кусками: WAV — здесь, mp3, m4a и видео — окном микрофона.
 * Окно берётся в момент вызова: его пересоздают после падения.
 */
const раскрытьФайл = createFileDecoder(() => окноЗвука);

/**
 * Конспект или разбор по файлу; сообщает, как вышло. Файл не назван — окно
 * выбора. Звук и видео — конспект лекции, документ (PDF, Word, PowerPoint,
 * картинка, текст) — конвейер документов: «Из файла…» на плашке берёт и то,
 * и другое.
 */
async function конспектПоФайлу(file: string | null, сообщить: (текст: string) => Promise<void> | void): Promise<void> {
  let путь = file;
  if (!путь) {
    const выбор = await dialog.showOpenDialog({
      title: tr('Запись лекции или учебный документ', 'Lecture recording or study document'),
      properties: ['openFile'],
      filters: [
        { name: tr('Записи и документы', 'Recordings and documents'), extensions: [...LECTURE_FILE_EXTENSIONS, ...DOCUMENT_EXTENSIONS] },
        { name: tr('Документы', 'Documents'), extensions: DOCUMENT_EXTENSIONS },
        { name: tr('Звук и видео', 'Audio and video'), extensions: LECTURE_FILE_EXTENSIONS },
      ],
    });
    путь = выбор.canceled ? null : (выбор.filePaths[0] ?? null);
    if (!путь) return;
  }
  if (isDocument(путь)) {
    console.log(`[jarvis:docs] документ: ${path.basename(путь)}`);
    await сообщить(enqueueDocument(путь, документы(сообщить)));
    return;
  }
  console.log(`[jarvis:lecture] конспект по файлу: ${path.basename(путь)}`);
  await сообщить(tr(`Беру ${path.basename(путь)}. Когда будет готово — скажу.`, `Taking ${path.basename(путь)}. I will tell you when it is ready.`));
  const итог = await lectureFromFile(путь, {
    ...настройкиЛекции(),
    decode: раскрытьФайл,
    trash: (старый) => shell.trashItem(старый),
  });
  // Заголовок нейтральный: итог по файлу — и «готово», и «расшифровать нечем».
  notify(tr('Конспект по файлу', 'Notes from a file'), итог, () => {
    const файл = latestNotesFile(настройкиЛекции());
    if (файл) void openNotes(файл, настройкиЛекции()).catch(() => undefined);
  });
  await сообщить(итог);
}

/** Куда конвейер документов кладёт итог и как о нём сообщает. */
function документы(сообщить: (текст: string) => Promise<void> | void) {
  return {
    outputDir: () => настройкиЛекции().outputDir,
    notes: () => settingsNotesLanguage(settings()),
    say: (текст: string) => void сообщить(текст),
  };
}

/**
 * Самый свежий файл нужного вида в «Загрузках» за сутки — для «конспект по
 * последней записи» и «разбери последний документ».
 */
function последняяЗапись(расширения: readonly string[] = LECTURE_FILE_EXTENSIONS): string | null {
  const папка = app.getPath('downloads');
  const сутки = Date.now() - 24 * 60 * 60 * 1000;
  let лучший: { путь: string; когда: number } | null = null;
  try {
    for (const имя of readdirSync(папка)) {
      if (!расширения.includes(path.extname(имя).slice(1).toLowerCase())) continue;
      const путь = path.join(папка, имя);
      const когда = statSync(путь).mtimeMs;
      if (когда >= сутки && (!лучший || когда > лучший.когда)) лучший = { путь, когда };
    }
  } catch {
    return null;
  }
  return лучший?.путь ?? null;
}

/**
 * Начать или закончить конспект — голосом или кнопкой на плашке.
 *
 * Голос отвечает голосом, кнопка — строкой на плашке: в аудитории Джарвис
 * не должен заговорить. Итог — минута-другая модели, и ждать его здесь
 * нельзя: реплики разбираются по одной, и «стоп» простоял бы за ним.
 */
async function переключитьЛекцию(
  on: boolean,
  subject: string | undefined,
  сообщить: (текст: string) => Promise<void> | void,
  source: LectureSource = 'mic',
  извне = false,
): Promise<void> {
  if (on) {
    const ответ = await startLecture(subject, { ...настройкиЛекции(), source, openNotes: !извне });
    if (lectureActive()) звукЛекции(true, source);
    await сообщить(ответ);
    return;
  }
  const итог = finishLecture();
  if (!итог) {
    await сообщить(tr('Конспект сейчас не пишется.', 'No lecture notes are being taken.'));
    return;
  }
  звукЛекции(false);
  void итог
    .then((ответ) => {
      конспектГотов(ответ);
      return сообщить(ответ);
    })
    .catch((error: unknown) => {
      const причина = error instanceof Error ? error.message : String(error);
      console.error(`[jarvis:lecture] итог не дописан: ${причина}`);
      // Заметка без свойств лекции — значит, брошенная: её допишет запуск.
      const текст = tr(
        `Итог не собрался: ${причина}. Записанное на диске — попробую дописать при следующем запуске.`,
        `The summary failed: ${причина}. The recording is on disk; I will try to finish it on the next start.`,
      );
      конспектНеВышел(текст);
      return сообщить(текст);
    })
    .catch(() => undefined);
  await сообщить(tr('Дописываю итог. Когда будет готов — сообщу.', 'Writing the summary. I will let you know when it is ready.'));
}

/** Конспект по ключам запуска — тем же путём, что кнопка; Obsidian сам не открывается. */
function командаЛекции(команда: LectureCommand, сообщить: (текст: string) => Promise<void> | void): Promise<string> {
  return runLectureCommand(команда, {
    state: lectureState,
    toggle: (on, course, source) => переключитьЛекцию(on, course, сообщить, source, true),
    onState: (слушатель) => onLectureState((state) => слушатель(state)),
  });
}

/** Выполняет прямую команду. Молча: речь после каждого нажатия невыносима. */
/**
 * Что исполнителю прямых команд нужно от сессии на самом деле.
 *
 * Только сказать вслух и знать своё состояние. Целая `VoiceSession` тянет за
 * собой ядро, захват звука и распознаватель — и из-за этого исполнителя
 * нельзя было запустить на приёмке без микрофона. Узкий тип это развязывает:
 * слой проверяется тем же кодом, которым работает.
 */
export interface ГоворящаяСессия {
  speak(text: string): Promise<void> | void;
  readonly status: VoiceStatus;
}

export async function runDirectCommand(
  command: DirectCommand,
  session: ГоворящаяСессия,
): Promise<Gate> {
  try {
    switch (command.kind) {
      case 'key':
        // Вкладки бывают только в браузере — туда и жмём, а не в то, что впереди.
        // Живой прогон 26.09.2026: Ctrl+W ушёл в окно Claude, где человек
        // разговаривал, а вкладка в Edge осталась открытой.
        await нажать(desktop, command.keys, command.browser);
        break;
      case 'scroll':
        await desktop.scroll(command.amount);
        break;
      case 'openLink': {
        // Номер, а не сказанное: в журнал идёт число и надпись ссылки со
        // страницы, речь человека сюда не попадает.
        const номер = command.index;
        const ссылка = await открытьСсылку(desktop, номер);
        console.log(`[jarvis] открыл ссылку ${номер}: «${ссылка.name}» в (${ссылка.x}, ${ссылка.y})`);
        break;
      }
      case 'click':
        await desktop.click({ button: command.button, double: command.double });
        break;
      case 'type':
        await desktop.type(command.text);
        break;
      case 'focus': {
        // Вкладка в активном окне, окно на слух, псевдонимы программ, вкладка
        // браузера — всё в `UiHands.switchTo`. Раньше здесь был только поиск
        // по подстроке заголовка: «переключись на клад» не находило Claude.
        const итог = await руки.switchTo(command.title);
        if (!итог) {
          const рядом = await руки.nearby();
          throw new Error(
            `не нашёл ни окна, ни вкладки «${command.title}»` +
              (рядом === null ? '' : рядом ? `. На экране: ${рядом}` : '. На экране ни одного окна'),
          );
        }
        console.log(`[jarvis] ${итог}`);
        break;
      }
      case 'setting': {
        await применитьНастройку(command.what, command.direction, session);
        break;
      }
      case 'minimize': {
        // Тем же поиском, что «переключись на»: «эдж» — это Microsoft Edge.
        let свёрнуто: { title: string } | null = null;
        let почему = '';
        for (const candidate of windowCandidates(command.title)) {
          try {
            свёрнуто = await desktop.minimize(candidate);
            break;
          } catch (error) {
            почему = error instanceof Error ? error.message : String(error);
          }
        }
        if (!свёрнуто) throw new Error(`не свернул «${command.title}»${почему ? `: ${почему}` : ''}`);
        console.log(`[jarvis] свернул «${свёрнуто.title}»`);
        break;
      }
      case 'lecture': {
        await переключитьЛекцию(command.on, command.subject, (текст) => session.speak(текст));
        break;
      }
      case 'study': {
        showStudy();
        break;
      }
      case 'tutor': {
        showTutor({ kind: 'said', subject: command.subject ?? '' });
        break;
      }
      case 'claudeSend':
        console.log(`[jarvis] ${await руки.claudeSend(command.text)}`);
        break;
      case 'claudeWaiting':
        await session.speak(await руки.claudeWaiting());
        break;
      case 'claudeSession':
        console.log(`[jarvis] ${await руки.claudeOpenSession(command.name)}`);
        break;
      case 'claudeNew':
        console.log(`[jarvis] ${await руки.claudeNewSession(command.project)}`);
        break;
      case 'claudeInterrupt':
        console.log(`[jarvis] ${await руки.claudeInterrupt()}`);
        break;
      case 'claudeMode':
        console.log(`[jarvis] ${await руки.claudeMode(command.mode)}`);
        break;
      case 'lectureCourse': {
        await session.speak(await setLectureCourse(command.course));
        break;
      }
      case 'lectureFile': {
        const файл = последняяЗапись();
        if (!файл) {
          await session.speak(tr('В «Загрузках» нет записей за сутки.', 'No recordings in Downloads from the last day.'));
          break;
        }
        // Не ждём: расшифровка — минуты, а реплики разбираются по одной.
        void конспектПоФайлу(файл, (текст) => session.speak(текст)).catch((error: unknown) => {
          const причина = error instanceof Error ? error.message : String(error);
          console.error(`[jarvis:lecture] конспект по файлу не вышел: ${причина}`);
          const текст = tr(`Конспект по файлу не вышел: ${причина}`, `Notes from the file failed: ${причина}`);
          конспектНеВышел(текст);
          return session.speak(текст);
        });
        break;
      }
      case 'documentFile': {
        const файл = последняяЗапись(DOCUMENT_EXTENSIONS);
        if (!файл) {
          await session.speak(tr('В «Загрузках» нет документов за сутки.', 'No documents in Downloads from the last day.'));
          break;
        }
        await session.speak(enqueueDocument(файл, документы((текст) => session.speak(текст))));
        break;
      }
      case 'volume': {
        const { level } = await desktop.setVolume(command.level);
        console.log(`[jarvis] громкость системы: ${level}%`);
        await session.speak(tr(`Громкость ${level}.`, `Volume ${level}.`));
        break;
      }
      case 'openSite': {
        // В браузере по умолчанию — там, где у человека вход и закладки.
        const адрес = адресСайта(command.name);
        await shell.openExternal(адрес);
        // Имя сайта — сказанное человеком, и в адресе поиска оно тоже есть:
        // в журнал — только через logged, по его настройке.
        console.log(`[jarvis] открыл сайт «${logged(command.name)}»`);
        break;
      }
      case 'clickNamed': {
        // Не нашли или похоже несколько — не кликаем. Промах мимо названной
        // кнопки хуже отказа: он срабатывает, человек его не ждал.
        console.log(`[jarvis] ${await руки.press(command.query, 'person')}`);
        break;
      }
      case 'dictation':
        // Смена режима — единственное, о чём тут стоит сказать вслух: человек
        // должен знать, что дальше его слова пойдут в текст, а не в команды.
        setDictation(command.on);
        await session.speak(command.on ? tr('Диктуйте.', 'Go ahead, I am typing.') : tr('Записал.', 'Done typing.'));
        break;
      case 'grid':
        if (command.on) gridOverlay?.show();
        else gridOverlay?.hide();
        break;
      case 'repeat':
        // Пауза между повторами: без неё приложение не успевает обработать
        // поток нажатий и часть из них теряется.
        for (let index = 0; index < command.times; index += 1) {
          await runDirectCommand(command.command, session);
          if (index + 1 < command.times) await delay(40);
        }
        break;
      case 'help':
        // Команд около восьмидесяти, и та, о которой человек не знает, для
        // него не существует. Список строится из самих таблиц команд.
        if (command.on) {
          helpOverlay?.show();
          await session.speak(tr('Показал, что умею.', 'Here is what I can do.'));
        } else {
          helpOverlay?.hide();
        }
        break;
      case 'longSpeech':
        // Слушатель ждёт дольше и не рвёт мысль на глаголе просьбы. Держится
        // до конца одного сообщения — человек сказал «диктую» про него, а не
        // про весь вечер.
        if (thoughtRef) thoughtRef.listenLong = true;
        console.log('[jarvis] слушаю длинную мысль: пауза до пяти секунд');
        overlayRef?.note(session.status, 'Слушаю длинно — пауза до 5 секунд');
        await session.speak(tr('Слушаю. Говорите.', 'Listening. Go ahead.'));
        break;
      case 'mode':
        // Режим работы держится до следующего переключения: человек сказал
        // «в фоне» не на одну задачу, а потому что сейчас занят.
        showWork = command.show;
        console.log(`[jarvis] режим: ${showWork ? 'на виду' : 'в фоне'}`);
        // Режим — не только совет модели, но и правило для рук: MCP-сервер
        // отдельный процесс и читает его из файла перед каждым действием.
        // Если запись не вышла, человек услышит правду, а не «ухожу в фон».
        const режимЗаписан = writeShowWork(showWork);
        overlayRef?.note(session.status, showWork ? 'Работаю на виду' : 'Работаю в фоне');
        await session.speak(
          режимЗаписан
            ? showWork
              ? tr('Буду показывать.', 'I will work in view.')
              : tr('Ухожу в фон.', 'Working in the background.')
            : tr(
                'Не смог запомнить режим — окна могут открываться по-прежнему.',
                'Could not remember the mode — windows may still open.',
              ),
        );
        break;
      case 'where': {
        // План уже записан на диск. Спрашивать о нём агента значило бы ждать
        // полминуты ради строки, которая лежит в файле.
        await session.speak(planSummary(plans?.read() ?? null));
        break;
      }
      case 'log':
        // Отвечать голосом на «что ты делаешь» бессмысленно: рассказ о работе
        // — это десятки строк, и они уже написаны в окне.
        if (command.on) {
          logWindow?.open();
          await session.speak(tr('Показал.', 'Shown.'));
        } else {
          logWindow?.close();
        }
        break;
      case 'selfDestruct': {
        // Аварийный выключатель. «Стоп» — вежливая просьба, и зависший агент
        // её не слышит; здесь не спрашивают. Бьём только по своим детям: их
        // pid отмечены при запуске, и ничего чужого в списке быть не может.
        const итог = await reapAll();
        const сколько = итог.killed.length;
        console.log(`[jarvis] убейся: убито ${сколько}, не далось ${итог.failed.length}`);
        note('close', сколько > 0 ? `убил процессов: ${сколько}` : 'убивать было некого');
        await session.speak(сколько > 0 ? tr(`Убил ${сколько}.`, `Killed ${сколько}.`) : tr('Некого убивать.', 'Nothing to kill.'));
        break;
      }
      case 'forgetTalk':
        // Нить рвётся здесь, а не в самой сессии: просьба закрыть разговор не
        // должна зависеть от разговора, который закрывают.
        talkRef?.forget('Человек попросил начать заново');
        note('command', 'забыл нить разговора', ЭХО_РАЗГОВОРА);
        await session.speak(tr('Забыл. Начинаем заново.', 'Forgotten. Starting over.'));
        break;
      case 'dotaOverlay':
        // Окна ещё нет, и делать вид, что есть, нельзя: «показал» без
        // показанного — та самая болезнь, от которой лечится весь этот код.
        await session.speak(tr('Оверлей ещё не готов.', 'The overlay is not ready yet.'));
        break;
      case 'gridClick': {
        // Без сетки на экране «нажми 7» — клик в случайное место. Живой
        // журнал тестера 30.09.2026: «Нажми 7DM» кликнуло в клетку 7.
        if (!gridOverlay?.visible()) throw new Error('сетка не показана — сначала «сетка»');
        const layout = gridOverlay?.layout();
        const point = layout ? cellCenter(command.cell, layout) : null;
        if (!point) throw new Error(`клетки ${command.cell} нет в сетке`);
        lastCell = command.cell;
        await desktop.click({ x: Math.round(point.x), y: Math.round(point.y) });
        break;
      }
      case 'gridRefine': {
        // Уточнять нечего, пока не названа клетка.
        const layout = gridOverlay?.layout();
        if (lastCell === null || !layout) throw new Error('сначала назовите клетку');
        const point = subCellCenter(lastCell, command.sub, layout);
        if (!point) throw new Error(`доли ${command.sub} нет`);
        await desktop.click({ x: Math.round(point.x), y: Math.round(point.y) });
        break;
      }
    }
    note('command', describeDirect(command));
  } catch (error) {
    // Молчание уместно при успехе, но не при отказе: иначе человек думает,
    // что команда прошла, и продолжает говорить в пустоту.
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[jarvis] прямая команда не прошла: ${message}`);
    note('error', `не смог: ${describeDirect(command)}`);
    await session.speak(tr('Не получилось.', 'That did not work.'));
    return failed(message);
  }

  return passed();
}

/**
 * Поменять настройку голосом и сказать, что получилось.
 *
 * Сказать обязательно: человек не видит ни ползунка, ни галочки, и без ответа
 * не поймёт, услышали его или нет. Отвечаем НОВЫМ значением — «громкость
 * восемьдесят процентов», — а не «сделано»: иначе непонятно, куда пришли.
 *
 * На краю диапазона говорим прямо, что дальше некуда. Молчаливое упирание в
 * предел выглядит как сломанная команда, и человек повторяет её ещё трижды.
 */
async function применитьНастройку(
  what: НастройкаГолосом,
  direction: 'up' | 'down' | 'on' | 'off',
  session: ГоворящаяСессия,
): Promise<void> {
  const store = settingsRef;
  if (!store) throw new Error('настройки ещё не готовы');
  const было = store.get();

  if (what === 'mic') {
    // Включить голосом нельзя: выключенный микрофон не слышит. Зато он
    // включится сам через пять минут — тупика не будет.
    active?.toggleMute();
    return;
  }

  if (what === 'bigMode' || what === 'wakeAck') {
    const значение = direction === 'on';
    store.update({ [what]: значение } as Partial<AppSettings>);
    if (what === 'bigMode') overlayRef?.setBig(значение);
    const фразы: Record<'bigMode' | 'wakeAck', [string, string]> = {
      bigMode: [tr('Сделал крупнее.', 'Text is larger now.'), tr('Вернул обычный размер.', 'Back to normal size.')],
      wakeAck: [tr('Буду отзываться.', 'I will answer.'), tr('Не буду отзываться.', 'I will stay quiet.')],
    };
    await session.speak(фразы[what][значение ? 0 : 1]);
    return;
  }

  // Остались только числовые настройки. Сужаем явно: через три ранних
  // возврата TypeScript этого не выводит.
  const ключ: 'speechSpeed' | 'speechVolume' = what === 'speechSpeed' ? 'speechSpeed' : 'speechVolume';
  const предел = ключ === 'speechSpeed' ? SPEECH_SPEED_RANGE : SPEECH_VOLUME_RANGE;
  const шаг = direction === 'up' ? предел.step : -предел.step;
  const хотели = Math.round((было[ключ] + шаг) * 100) / 100;
  const стало = Math.min(предел.max, Math.max(предел.min, хотели));

  if (стало === было[ключ]) {
    await session.speak(
      what === 'speechSpeed'
        ? direction === 'up'
          ? tr('Быстрее уже не могу.', 'That is as fast as I go.')
          : tr('Медленнее уже не могу.', 'That is as slow as I go.')
        : direction === 'up'
          ? tr('Громче уже не могу.', 'That is as loud as I go.')
          : tr('Тише уже не могу.', 'That is as quiet as I go.'),
    );
    return;
  }

  store.update({ [ключ]: стало } as Partial<AppSettings>);

  if (what === 'speechSpeed') {
    const процент = Math.round(стало * 100);
    await session.speak(tr(`Скорость ${процент} процентов.`, `Speed ${процент} percent.`));
    return;
  }
  const процент = Math.round(стало * 100);
  await session.speak(tr(`Громкость ${процент} процентов.`, `Volume ${процент} percent.`));
}

/**
 * Ищет названный элемент в активном окне.
 *
 * Экспортирован для приёмки: «кликни по кнопке …» проверяется тем же
 * поиском, что у голоса, на обеих системах.
 */
/** Столько элементов бывает у окна, чьё содержимое ещё не выставлено. */
const ПОЧТИ_ПУСТОЕ_ДЕРЕВО = 12;

export async function findNamedElement(query: string) {
  let window = await desktop.elements();
  let found = chooseElement(query, window.elements);
  // Chromium строит дерево доступности лениво: первый запрос видит только
  // рамку окна — приёмка 30.09.2026, «сохранить» среди 5 элементов окна с
  // кнопкой. Почти пустое дерево и ничего не нашлось — спросить ещё раз.
  for (let попытка = 0; !found && window.elements.length < ПОЧТИ_ПУСТОЕ_ДЕРЕВО && попытка < 2; попытка += 1) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    window = await desktop.elements();
    found = chooseElement(query, window.elements);
  }
  console.log(
    `[jarvis] «${query}» среди ${window.elements.length} элементов «${window.title}»: ` +
      (found ? `${found.name || found.id}` : 'не найдено'),
  );
  return found;
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Короткий вид фразы для узкой строки индикатора. */
/**
 * Фраза для плашки состояния.
 *
 * Раньше резалась на 34 знака, и человек не мог понять, что именно Джарвис
 * расслышал: «Начни с того чтобы создать 3D-модель чебураш…» — а дальше могло
 * стоять что угодно. Он сказал прямо: «должна показывать полный, а не
 * обрезанный текст».
 *
 * Теперь режется только то, что не влезет никуда: плашка растёт под текст до
 * восьми строк, и предел здесь — страховка от выдумки распознавателя на
 * полстраницы, а не форматирование.
 */
function short(text: string, limit = 400): string {
  const clean = text.trim().replace(/\s+/gu, ' ');
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

/** Выполняет правку продиктованного. */
async function applyDictationEdit(edit: DictationEdit): Promise<void> {
  switch (edit.kind) {
    case 'key':
      await desktop.key(edit.keys);
      return;
    case 'keys':
      for (const key of edit.keys) await desktop.key(key);
      return;
    case 'replace':
      // Стереть последнее слово и напечатать новое: пробел перед словом
      // ctrl+backspace съедает вместе с ним, поэтому возвращаем его сами.
      await desktop.key('ctrl+backspace');
      await desktop.type(`${edit.text} `);
  }
}

function describeDirect(command: DirectCommand): string {
  switch (command.kind) {
    case 'setting': {
      const что: Record<НастройкаГолосом, string> = {
        speechVolume: 'громкость речи',
        speechSpeed: 'скорость речи',
        bigMode: 'крупный режим',
        wakeAck: 'отклик на имя',
        mic: 'микрофон',
      };
      const куда = { up: 'больше', down: 'меньше', on: 'включил', off: 'выключил' }[command.direction];
      return `${что[command.what]}: ${куда}`;
    }
    case 'key':
      return `нажал ${command.keys}`;
    case 'scroll':
      return command.amount < 0 ? 'прокрутил вниз' : 'прокрутил вверх';
    case 'click':
      return `кликнул ${command.button === 'right' ? 'правой' : 'левой'}${command.double ? ' дважды' : ''}`;
    case 'type':
      return `напечатал: ${command.text}`;
    case 'focus':
      return `переключился на ${command.title}`;
    case 'dictation':
      return command.on ? 'начал диктовку' : 'закончил диктовку';
    case 'clickNamed':
      return `кликнул по «${command.query}»`;
    case 'openLink':
      return command.index === -1 ? 'открыл последнюю ссылку' : `открыл ссылку ${command.index}`;
    case 'grid':
      return command.on ? 'показал сетку' : 'убрал сетку';
    case 'gridClick':
      return `кликнул в клетку ${command.cell}`;
    case 'gridRefine':
      return `уточнил до доли ${command.sub}`;
    case 'help':
      return command.on ? 'показал список команд' : 'убрал список команд';
    case 'log':
      return command.on ? 'показал окно работы' : 'убрал окно работы';
    case 'where':
      return 'сказал, на каком шаге';
    case 'mode':
      return command.show ? 'работаю на виду' : 'работаю в фоне';
    case 'selfDestruct':
      return 'убил процессы агента';
    case 'forgetTalk':
      return 'начал разговор заново';
    case 'dotaOverlay':
      return `оверлей: ${command.mode}`;
    case 'longSpeech':
      return 'слушаю длинно';
    case 'repeat':
      return `${describeDirect(command.command)} ${command.times} раз`;
    case 'minimize':
      return `свернул ${command.title}`;
    case 'lecture':
      return command.on ? 'начал конспект лекции' : 'закончил конспект лекции';
    case 'lectureCourse':
      return `курс лекции: ${command.course}`;
    case 'study':
      return 'открыл окно учёбы';
    case 'tutor':
      return command.subject ? `урок: ${command.subject}` : 'урок';
    case 'claudeSend':
      // Без текста: продиктованное в журнал не идёт (`speechLogging`).
      return 'написал Claude';
    case 'claudeWaiting':
      return 'кто ждёт в Claude';
    case 'claudeSession':
      return `сессия Claude «${command.name}»`;
    case 'claudeNew':
      return command.project ? `новая сессия Claude в «${command.project}»` : 'новая сессия Claude';
    case 'claudeInterrupt':
      return 'прервал ответ Claude';
    case 'claudeMode':
      return command.mode === 'code' ? 'Claude: Code' : 'Claude: Chat';
    case 'lectureFile':
      return 'конспект по последней записи';
    case 'documentFile':
      return 'разбор последнего документа';
    case 'volume':
      return `громкость ${command.level}%`;
    case 'openSite':
      return `открыл сайт ${command.name}`;
  }
}

/** Записать событие. Журнал не та вещь, ради которой стоит уронить ответ. */
function note(kind: EventKind, text: string, subject?: string): void {
  try {
    journal?.record({ kind, text, ...(subject ? { subject } : {}) });
  } catch (error) {
    console.error('[jarvis] не записал в журнал:', error);
  }
}

/**
 * Starts the assistant. Safe to call once the app is ready; calling it twice
 * returns the first bridge rather than fighting over the hotkey.
 */
/**
 * Что убрать, если запуск не доедет до конца.
 *
 * Окно звука открывается раньше распознавателя, а падает чаще всего именно
 * распознаватель — например, когда модель ещё не скачана. Замер 25.09.2026:
 * после двух попыток запуска (их ровно две, см. `main.ts`) в приложении
 * осталось два невидимых окна звука — три процесса отрисовки вместо одного,
 * — и ещё по паре на каждое «Перезапустить голос» из трея. Джарвис при этом
 * честно показывает «не слушаю».
 */
const незавершённое: Array<() => void> = [];

export async function startJarvisVoiceBridge(options: {
  settings: SettingsStore;
  onStatus?(status: VoiceStatus): void;
}): Promise<JarvisVoiceBridge> {
  if (active) return active;
  незавершённое.length = 0;
  try {
    return await поднятьМост(options);
  } catch (error) {
    while (незавершённое.length > 0) {
      try {
        незавершённое.pop()?.();
      } catch {
        // Уже мертво — и хорошо.
      }
    }
    throw error;
  }
}

/** Вариант «только конспекты»: мост без голоса. */
export interface NotesBridge {
  /** Окно журнала — тот же журнал, что у полного Джарвиса. */
  showEvents(): void;
  lectureCommand(команда: LectureCommand): Promise<string>;
  dispose(): void;
}

let конспектор: NotesBridge | null = null;

/**
 * Вариант «только конспекты» (`edition: 'notes'`).
 *
 * Из всего Джарвиса — то, что студенту нужно на паре и после неё: окно звука
 * (лекция с микрофона или из Zoom, раскрытие файла записи), конспект,
 * «Учёба», разбор документов и плашка с кнопками. Нет слуха команд, голоса,
 * агента и драйвера рабочего стола: микрофон берётся только на время лекции,
 * а на маке не нужны ни «Универсальный доступ», ни «Запись экрана» (первые
 * тестеры на маке, 26.10.2026).
 */
export async function startNotesBridge(options: { settings: SettingsStore }): Promise<NotesBridge> {
  if (конспектор) return конспектор;
  settingsRef = options.settings;
  setBrain(() => settings().brain);
  setLanguage(settings().language);
  const logPath = startLogFile(PATHS.log, [
    'вариант: только конспекты — без слуха команд, голоса и агента',
    `язык: ${settings().language}, язык лекций: ${settings().lectureLanguage || settings().language}`,
    `папка Джарвиса: ${PATHS.home}`,
    `платформа: ${process.platform} ${os.release()}, Electron ${process.versions.electron ?? '-'}`,
  ]);
  if (logPath) console.log(`[jarvis] логи пишутся в ${logPath}`);

  const audioWindow = await createAudioWindow();
  окноЗвука = audioWindow;
  поколениеМоста += 1;

  // Что показать на плашке: без голоса подсказка — про кнопку, а не про имя.
  const статус = (): OverlayStatus => {
    switch (lectureState()) {
      case 'on':
        return {
          indicator: 'listening',
          label: tr('Пишу лекцию', 'Recording the lecture'),
          awake: true,
          hint: tr('Закончить — «■ Закончить конспект»', 'To finish, press "■ Stop lecture notes"'),
        };
      case 'starting':
        return { indicator: 'transcribing', label: tr('Начинаю конспект…', 'Starting the notes…'), awake: true, hint: tr('Секунду', 'One moment') };
      case 'finishing':
        return { indicator: 'thinking', label: tr('Дописываю итог…', 'Writing the summary…'), awake: true, hint: tr('Минута-другая', 'A minute or two') };
      case 'importing':
        return { indicator: 'working', label: tr('Конспект по файлу', 'Notes from a file'), awake: true, hint: tr('Сообщу, когда будет готово', 'I will tell you when it is ready') };
      default:
        return { indicator: 'idle', label: tr('Конспектор', 'Note-taker'), awake: false, hint: tr('На паре нажмите «● Конспект»', 'In class, press "● Lecture notes"') };
    }
  };

  const overlay = createStatusOverlay({
    onLectureButton: (source) => {
      if (lectureState() === 'finishing' || lectureState() === 'starting') return;
      console.log(`[jarvis:lecture] кнопка на плашке: ${lectureActive() ? 'закончить' : 'начать'}`);
      void переключитьЛекцию(!lectureActive(), undefined, (текст) => overlay.note(статус(), текст), source ?? 'mic').catch((error: unknown) => {
        const причина = error instanceof Error ? error.message : String(error);
        console.error(`[jarvis:lecture] кнопка не сработала: ${причина}`);
        overlay.note(статус(), tr(`Конспект не запустился: ${причина}`, `Lecture notes did not start: ${причина}`));
      });
    },
    onCourse: (course) => {
      console.log(`[jarvis:lecture] курс на плашке: ${course || 'угадать'}`);
      void setLectureCourse(course)
        .then((текст) => overlay.note(статус(), текст))
        .catch((error: unknown) => console.error(`[jarvis:lecture] курс не сменился: ${error instanceof Error ? error.message : String(error)}`));
    },
    onStudy: () => showStudy(),
    onTutor: tutorAvailable() ? () => showTutor() : undefined,
    onOpenNotes: () => {
      const файл = latestNotesFile(настройкиЛекции());
      if (!файл) return false;
      void openNotes(файл, настройкиЛекции()).catch((error: unknown) =>
        console.error(`[jarvis:lecture] конспект не открылся: ${error instanceof Error ? error.message : String(error)}`),
      );
      return true;
    },
    onFile: (file) => {
      if (lectureState() !== 'off') return;
      void конспектПоФайлу(file, (текст) => overlay.note(статус(), текст)).catch((error: unknown) => {
        const причина = error instanceof Error ? error.message : String(error);
        console.error(`[jarvis:lecture] конспект по файлу не вышел: ${причина}`);
        const текст = tr(`Конспект по файлу не вышел: ${причина}`, `Notes from the file failed: ${причина}`);
        конспектНеВышел(текст);
        overlay.note(статус(), текст);
      });
    },
  });
  overlay.setBig(settings().bigMode);
  overlay.update(статус());
  overlayRef = overlay;
  logWindow = createLogWindow();

  onLectureFiled(prepareStudyFor);
  // Ответа голосом в «Учёбе» нет: слуха команд в этом варианте нет.
  setStudyHearing(null, null);
  const отписатьЛекцию = onLectureState((state, info) => {
    overlay.setLecture(state);
    overlay.setLectureInfo(info);
    overlay.update(статус());
  });
  const перестатьСмотретьВходящие = watchInbox(документы((текст) => overlay.note(статус(), текст)));
  const дописатьБрошенные = setTimeout(
    () =>
      void recoverAbandonedLectures(настройкиЛекции(), (текст) => {
        конспектГотов(текст);
        overlay.note(статус(), текст);
      }),
    60_000,
  );
  дописатьБрошенные.unref?.();
  // Плашку пересоздают после падения — состояние ей напоминается.
  const пульс = setInterval(() => overlay.update(статус()), 5_000);
  пульс.unref?.();

  ipcMain.on(
    AUDIO_BRIDGE_CHANNELS.lectureAudio,
    (_event, payload: { samples?: Float32Array; sampleRate?: number } | null) => {
      if (!payload?.samples || !payload.sampleRate || !lectureActive()) return;
      feedLecture(toFloat32(payload.samples), payload.sampleRate);
    },
  );
  ipcMain.on(AUDIO_BRIDGE_CHANNELS.lectureSource, (_event, payload: { ok?: boolean; error?: string } | null) => {
    if (payload?.ok) {
      console.log('[jarvis:lecture] звук компьютера взят — пишу лекцию из Zoom');
      return;
    }
    const причина = String(payload?.error ?? 'неизвестно').slice(0, 160);
    console.error(`[jarvis:lecture] звук компьютера не взят (${причина}) — пишу с микрофона`);
    if (lectureActive()) {
      overlay.note(статус(), tr(`Звук компьютера взять не вышло (${причина}). Пишу с микрофона.`, `Could not capture the computer sound (${причина}). Recording from the microphone.`));
    }
  });
  ipcMain.on(AUDIO_BRIDGE_CHANNELS.error, (_event, message: string) => {
    console.error(`[jarvis] аудио: ${message}`);
  });

  console.log('[jarvis] конспектор готов: кнопки на плашке, «Учёба», «Входящие»');
  конспектор = {
    showEvents: () => logWindow?.open(),
    lectureCommand: (команда) => командаЛекции(команда, (текст) => overlay.note(статус(), текст)),
    dispose: () => {
      ipcMain.removeAllListeners(AUDIO_BRIDGE_CHANNELS.lectureAudio);
      ipcMain.removeAllListeners(AUDIO_BRIDGE_CHANNELS.lectureSource);
      ipcMain.removeAllListeners(AUDIO_BRIDGE_CHANNELS.error);
      clearInterval(пульс);
      clearTimeout(дописатьБрошенные);
      отписатьЛекцию();
      перестатьСмотретьВходящие();
      abandonLecture();
      overlay.dispose();
      overlayRef = null;
      logWindow?.dispose();
      logWindow = null;
      поколениеМоста += 1;
      окноЗвука = null;
      if (!audioWindow.isDestroyed()) audioWindow.destroy();
      конспектор = null;
    },
  };
  return конспектор;
}

async function поднятьМост(options: {
  settings: SettingsStore;
  onStatus?(status: VoiceStatus): void;
}): Promise<JarvisVoiceBridge> {
  settingsRef = options.settings;
  setBrain(() => settings().brain);
  // Язык — до всего остального: с него начинается каждая сказанная фраза и
  // каждая таблица, которая выбирает ответ.
  setLanguage(settings().language);
  // Своя модель — до первого запуска агента: от неё зависит, куда пойдёт
  // Claude Code и нужен ли вход в аккаунт.
  const own = settings().localModelUrl && settings().localModelName
    ? { url: settings().localModelUrl, model: settings().localModelName }
    : null;
  setLocalModel(own);

  // Раньше всего остального: если что-то не поднимется, причина должна
  // остаться на диске, а не в закрытом окне консоли.
  const logPath = startLogFile(PATHS.log, [
    `язык: ${settings().language}, голос: ${settings().voiceId}, модель whisper: ${settings().whisperModel}, облако: ${settings().cloudSpeech ? 'включено' : 'выключено'}`,
    `речь в логе: ${settings().speechLogging}`,
    own ? `агент: своя модель ${own.model} на ${own.url}` : `агент: подписка${settings().claudeModel ? `, модель ${settings().claudeModel}` : ''}`,
    `папка Джарвиса: ${PATHS.home}`,
    `платформа: ${process.platform} ${os.release()}, Electron ${process.versions.electron ?? '-'}`,
  ]);
  if (logPath) console.log(`[jarvis] логи пишутся в ${logPath}`);

  // Руки — заранее и параллельно со всем остальным. Первая прямая команда
  // после запуска платила за запуск драйвера: в живом журнале 27.09.2026
  // «переключись на blender» — 2052 мс выполнения против 511–671 у следующих.
  const грелся = Date.now();
  void desktop.warm().then(
    () => console.log(`[jarvis] драйвер рабочего стола готов за ${Date.now() - грелся} мс`),
    (error: unknown) =>
      console.error(`[jarvis] драйвер рабочего стола не поднялся: ${error instanceof Error ? error.message : String(error)}`),
  );

  const audioWindow = await createAudioWindow();
  окноЗвука = audioWindow;
  незавершённое.push(() => {
    if (!audioWindow.isDestroyed()) audioWindow.destroy();
  });
  const recogniser = await createSttProcess({
    installRoot: PATHS.whisperModels,
    model: settings().whisperModel,
    language: settings().language,
  });
  незавершённое.push(() => recogniser.dispose());
  // Three recognisers, in order of preference, each falling back to the next.
  //
  // The graphics card first: measured at 425 ms per phrase here, which matches
  // the hosted service and costs nothing. The cloud second — only when it is
  // switched on in settings (`cloudSpeech`). The bundled CPU recogniser last,
  // so the assistant is never simply deaf.
  const cloudKey = cloudSpeechKey(settings().cloudSpeech);
  if (!settings().cloudSpeech && cloudSpeechKey(true)) {
    console.log('[jarvis:stt] ключ ElevenLabs в системе есть, но облако выключено в настройках — звук остаётся на этом компьютере');
  }
  if (settings().cloudSpeech && !cloudKey) {
    console.log('[jarvis:stt] облако включено в настройках, но ключа ELEVENLABS_API_KEY нет — распознаю на этом компьютере');
  }
  const cloud: Transcriber | null = cloudKey
    ? createElevenLabsTranscriber({ apiKey: cloudKey, language: settings().language, fallback: recogniser })
    : null;

  const сразу: Transcriber = cloud ?? recogniser;
  console.log(
    `[jarvis:stt] распознавание: ${
      cloud
        ? 'облако ElevenLabs Scribe (включено в настройках; звук уходит в интернет)'
        : `Whisper ${settings().whisperModel} на этом компьютере`
    }`,
  );

  // Видеокарта — в фоне, а слух — сразу.
  //
  // Замер на машине владельца 28.09.2026: свой сервер поднимается 18–55 с
  // (библиотека CUDA на полгигабайта и сборка ядер под видеокарту), а первая
  // фраза после — ещё 2–5 с. Ждать этого до начала слушания значило бы
  // минуту глухого Джарвиса после каждого запуска. Поэтому до готовности
  // слушает процессор, а готовый и прогретый сервер подменяет его на ходу.
  // Адрес чужого сервера в JARVIS_GPU_STT главнее своего.
  let наВидеокарте: Transcriber | null = null;
  const поколение = ++поколениеМоста;
  void (async () => {
    const начало = Date.now();
    const endpoint = process.env.JARVIS_GPU_STT?.trim()
      ? await waitForWhisperServer()
      : await поднятьРаспознаваниеНаВидеокарте();
    if (!endpoint || поколение !== поколениеМоста) return;
    const gpu = createGpuTranscriber({ endpoint, language: settings().language, fallback: сразу });
    // Прогрев секундой тишины: первая фраза иначе платит 2–5 с за разгон.
    await gpu.transcribe(new Float32Array(16_000), 16_000).catch(() => undefined);
    if (поколение !== поколениеМоста) return;
    наВидеокарте = gpu;
    console.log(
      `[jarvis:stt] распознавание: видеокарта (${
        серверРаспознавания ? `whisper.cpp ${GPU_WHISPER_MODEL.name}` : 'сервер whisper.cpp из JARVIS_GPU_STT'
      }) — готова за ${Math.round((Date.now() - начало) / 1000)} с`,
    );
  })();
  const engine: Transcriber = {
    transcribe: (samples, sampleRate) => (наВидеокарте ?? сразу).transcribe(samples, sampleRate),
  };

  // Every path into the session goes through here, so the room's noises are
  // filtered once rather than at each caller.
  const transcriber: Transcriber = {
    async transcribe(samples, sampleRate) {
      const { text } = await engine.transcribe(samples, sampleRate);

      // Исправление систематических ослышек — до любых разборов.
      //
      // Замерено прогоном синтезированных команд через настоящий
      // распознаватель: «блендер» он слышит как «блиндер», «громче» как
      // «Уромче», «хватит» как «Ватя». Ниже по течению это выглядело как
      // «Джарвис не понял команду».
      const corrected = fixMishearings(text);
      if (corrected !== text) console.log(`[jarvis] расслышал точнее: ${unlogged(text)} → ${unlogged(corrected)}`);

      const speech = meaningfulSpeech(corrected);
      if (!speech && text.trim()) console.log(`[jarvis] шум, пропускаю: ${unlogged(text)}`);
      return { text: speech ?? '' };
    },
  };

  const playback = createPlayback(audioWindow);
  const capture = createPushToTalkCapture(audioWindow);

  // Рабочая папка задач: из настроек, а если там пусто — папка результатов.
  // Агенту нужна какая-то папка, и папка результатов — единственная, про
  // которую человек точно знает.
  const workspace = settings().workspace || ensureOutputDir();
  console.log(`[jarvis] рабочая папка: ${workspace ?? 'не выбрана'}`);

  // Кого сейчас спрашивают. Пока здесь кто-то есть, следующая фраза — ответ,
  // а не команда.
  let awaitingAnswer: ((answer: 'yes' | 'no') => void) | null = null;

  // Незаконченная мысль человека. Пауза после фразы — часть фразы, пока он
  // может её продолжить.
  const thought = new UtteranceBuffer();
  thoughtRef = thought;
  let thoughtTimer: NodeJS.Timeout | null = null;

  function scheduleThought(): void {
    if (thoughtTimer) clearTimeout(thoughtTimer);

    thoughtTimer = setTimeout(() => {
      thoughtTimer = null;
      // Пока ждали, человек мог заговорить снова — тогда ждём дальше.
      if (!thought.isComplete()) {
        scheduleThought();
        return;
      }

      const whole = thought.take();
      if (!whole) return;

      console.log(`[jarvis] мысль целиком: ${logged(whole)}`);

      // Дальше решает разговор, а не таблица слов-примет.
      //
      // Здесь стояла угадайка: «а пока» значило вторую задачу, «туда же» —
      // поправку, вопрос отличался от не-вопроса знаком, а всё непонятое
      // падало в ящик правок с ответом «Учту». Человек спросил «ты понял что
      // надо делать?», получил «Учту» и тишину — и был прав, что возмутился.
      //
      // Слова остановки, «тишина» и прямые команды сюда не доходят: они
      // разобраны выше и обязаны срабатывать мгновенно. Всё остальное —
      // разговор, и он же решает, отвечать, поправлять, заводить работу или
      // гасить её.
      //
      // Цена названа заранее: ответ стоит три-пять секунд против мгновенного
      // «Учту». Человек выбрал это сам.

      // Вежливость и обрывки распознавателя в разговор не идут: три секунды
      // модели за «ага» — плохая сделка, и отвечать там нечего.
      const пустое = obviousAside(whole);
      if (пустое?.kind === 'ignore') {
        console.log(`[jarvis] мимо (${пустое.why}): ${unlogged(whole)}`);
        return;
      }

      note('command', `сказал: ${whole}`, ЭХО_РАЗГОВОРА);
      story?.heard(whole, Date.now());
      overlay.note(session.status, tr(`Слушаю: ${short(whole)}`, `Listening: ${short(whole)}`));

      // Ожидание должно быть видно.
      //
      // Ход разговора стоит около десяти секунд - замерено: 8,9 / 10,4 / 11,4
      // / 11,8 с. Всё это время плашка показывала последнее «Слушаю: …», и
      // молчание прибора неотличимо от поломки. Дословная жалоба человека:
      // «игнорирует мои команды». Ответ на неё - не ускорить ход, а перестать
      // молчать о нём.
      //
      // Полсекунды задержки: короткий ход (повтор фразы, обращение не к
      // Джарвису) успевает закончиться раньше, и «Думаю…» не мигает зря.
      const думаю = setTimeout(() => {
        overlay.note(session.status, tr('Думаю…', 'Thinking…'));
      }, 500);
      думаю.unref?.();

      void talk
        .hear(whole)
        .catch((error: unknown) => {
          console.error('[jarvis] разговор не справился:', error);
        })
        .finally(() => {
          clearTimeout(думаю);
          overlay.update(session.status);
        });
    }, Math.max(50, thought.msUntilComplete()));

    thoughtTimer.unref?.();
  }

  // Папка нужна и агенту внутри MCP-сервера, и нам здесь, когда придёт пора
  // сказать человеку, где лежит результат.
  const outputDir = ensureOutputDir();

  // Журнал открывается до ядра: первые же действия должны попасть в него, а
  // не пропасть, пока всё поднимается.
  journal = openJournal();

  // Ящик правок: сюда ложится сказанное во время работы, оттуда агент забирает
  // это инструментом check_notes. Старое чистим на старте — правка, сказанная
  // в прошлый запуск, к нынешней работе не относится.
  notes = new NoteStore(notesFile());
  notes.clear();
  console.log(`[jarvis] ящик правок: ${notesFile()}`);

  // Разбор прогонов: полный ход каждой задачи, по файлу на задачу. Ради
  // случая, когда работа сорвалась и нужно узнать, на чём именно — а не
  // услышать последнюю по счёту ошибку от того, кто взялся уже после срыва.
  console.log(`[jarvis] разбор прогонов: ${runsDir()}`);

  // План работы — тот же файл, что пишет агент. Старый не стираем: работа
  // могла прерваться перезапуском, и её надо продолжить, а не забыть.
  plans = new PlanStore(planFile());
  console.log(`[jarvis] план работы: ${planFile()}`);

  // Характер: постоянные указания человека, которые он правит сам. Файл
  // перечитывается на каждую задачу, поэтому правка действует сразу.
  const instructions = new StandingInstructions(
    path.join(path.dirname(journalFile()), 'характер.md'),
  );
  console.log(`[jarvis] характер: ${instructions.ensure()}`);

  // Красные линии на каждом инструменте агента, а не только на фразе: хук
  // спрашивает человека голосом о чувствительном действии прямо перед ним.
  const gate = prepareGate({
    appRoot: APP_ROOT,
    dataDir: path.dirname(journalFile()),
    outputDir,
    homeDir: jarvisHome(),
    language: settings().language,
  });
  if (gate.ok) {
    const gateBridge = new GateBridge(gate.bridgeDir);
    gateBridge.clear();
    stopGateBridge = gateBridge.serve((question) => {
      note('command', `спрашиваю: ${question.summary}`);
      return askForApproval(question.summary, session, (waiter) => {
        awaitingAnswer = waiter;
      });
    });
    console.log(`[jarvis] красные линии на инструментах: ${gate.settings}`);
  } else {
    console.log(`[jarvis] красные линии только на фразах, без оболочки у агента: ${gate.reason}`);
  }

  const jarvis = createJarvis({
    workspace,
    // Со своей моделью имя задаёт её сервер (ANTHROPIC_MODEL), а «opus» из
    // настроек подписки там ничего не значит.
    claudeModel: own ? undefined : settings().claudeModel || undefined,
    desktopMcpConfig: writeDesktopMcpConfig(outputDir),
    gateSettings: gate.ok ? gate.settings : undefined,
    gateConfig: gate.ok ? gate.config : undefined,
    homeDir: jarvisHome(),
    outputDir,
    recentActions: () => journal?.context() ?? [],
    // Чем занята работа прямо сейчас. Нужно, чтобы ответить на вопрос,
    // заданный во время работы: план лежит в файле, который пишет другой
    // процесс, и в состоянии мира его нет.
    // Составленный план сразу ложится в файл, который читает окно: человек
    // должен увидеть замысел, а не только услышать сводку.
    // Отказ записи не роняет работу: план уже лежит в памяти и по нему пойдут.
    // Теряется только окно, и молчать об этом нельзя — человек смотрит именно
    // туда и решит, что помощник плана не составил.
    savePlan: (план) => {
      if (plans && !plans.write(план)) {
        console.error('[jarvis] план не попал в файл — окно покажет прежний');
      }
    },
    workNow: () => {
      const план = plans?.read();
      if (!план) return [];
      return [
        'Прямо сейчас идёт работа. Вот её план и ход:',
        renderPlan(план),
      ];
    },
    instructions: () => instructions.read(),
    // Самонаращивающийся кусок промпта: неудача, записанная в журнал, сама
    // становится строкой следующего поручения. Ни обучения, ни денег.
    showWork: () => showWork,
    lessons: () =>
      describeLessons(
        lessonsFrom({ events: journal?.recent() ?? [], plans: [plans?.read() ?? null] }),
      ) ?? undefined,
    speak: (text) => { void playback.speak(text); },
    // Настоящая остановка, а не пустая реплика: см. stopSpeaking в ядре.
    stopSpeaking: () => { session.stopSpeaking(); },
    // Жёлтый — разговор. Человек попросил видеть разницу с одного взгляда.
    showIndicator: (what) => { session.showIndicator(what); },
    approve: (request) =>
      askForApproval(request.summary, session, (waiter) => {
        awaitingAnswer = waiter;
      }),
  });
  // Ссылка наружу: при выходе надо закрыть живые процессы агента.
  jarvisRef = jarvis;
  await jarvis.ready();

  // Голос проверяется и называется вслух в логе: дважды речь пропадала из-за
  // файла в месте, которое никто не печатал.
  const voiceReady = isVoiceInstalled(PATHS.voiceModels, settings().voiceId);
  console.log(`[jarvis] голос ${settings().voiceId} ${voiceReady ? 'готов' : 'НЕ НАЙДЕН'}: ${PATHS.voiceModels}`);
  // Язык сменили в настройках, а голос для него ещё не скачан: без этого
  // Джарвис понимал бы команды и молчал. Качаем в фоне — слушать можно сразу,
  // а говорить он начнёт, как только голос ляжет на диск.
  if (!voiceReady) {
    const voiceId = settings().voiceId;
    console.log(`[jarvis] скачиваю голос ${voiceId}`);
    void installVoice(PATHS.voiceModels, voiceId)
      .then(() => console.log(`[jarvis] голос ${voiceId} скачан`))
      .catch((error: unknown) => console.error(`[jarvis] голос ${voiceId} не скачался:`, error));
  }

  // Кнопка конспекта на плашке: в аудитории вслух не покомандуешь.
  const overlay = createStatusOverlay({
    onLectureButton: (source) => {
      // Пока поднимается или дописывается — нажатие ничего не делает: иначе
      // двойной щелчок заводил вторую лекцию.
      if (lectureState() === 'finishing' || lectureState() === 'starting') return;
      console.log(`[jarvis:lecture] кнопка на плашке: ${lectureActive() ? 'закончить' : 'начать'}`);
      void переключитьЛекцию(!lectureActive(), undefined, (текст) => overlay.note(session.status, текст), source ?? 'mic').catch(
        (error: unknown) => {
          const причина = error instanceof Error ? error.message : String(error);
          console.error(`[jarvis:lecture] кнопка не сработала: ${причина}`);
          overlay.note(session.status, tr(`Конспект не запустился: ${причина}`, `Lecture notes did not start: ${причина}`));
        },
      );
    },
    onCourse: (course) => {
      console.log(`[jarvis:lecture] курс на плашке: ${course || 'угадать'}`);
      void setLectureCourse(course)
        .then((текст) => overlay.note(session.status, текст))
        .catch((error: unknown) => console.error(`[jarvis:lecture] курс не сменился: ${error instanceof Error ? error.message : String(error)}`));
    },
    onStudy: () => showStudy(),
    onTutor: tutorAvailable() ? () => showTutor() : undefined,
    onOpenNotes: () => {
      const файл = latestNotesFile(настройкиЛекции());
      if (!файл) return false;
      void openNotes(файл, настройкиЛекции()).catch((error: unknown) =>
        console.error(`[jarvis:lecture] конспект не открылся: ${error instanceof Error ? error.message : String(error)}`),
      );
      return true;
    },
    onFile: (file) => {
      if (lectureState() !== 'off') return;
      void конспектПоФайлу(file, (текст) => overlay.note(session.status, текст)).catch((error: unknown) => {
        const причина = error instanceof Error ? error.message : String(error);
        console.error(`[jarvis:lecture] конспект по файлу не вышел: ${причина}`);
        const текст = tr(`Конспект по файлу не вышел: ${причина}`, `Notes from the file failed: ${причина}`);
        конспектНеВышел(текст);
        overlay.note(session.status, текст);
      });
    },
  });
  // Лекция легла в курс — вопросы, карточки и задачи к ней готовятся в фоне.
  onLectureFiled(prepareStudyFor);
  // Ответ голосом в окне учёбы — тем же слухом; пока окно пишет ответ,
  // услышанное не команда Джарвису.
  setStudyHearing(
    async (samples, sampleRate) => (await transcriber.transcribe(samples, sampleRate)).text,
    (on) => {
      учёбаЗаписывает = on;
      console.log(on ? '[jarvis:study] окно учёбы пишет ответ — команды не слушаю' : '[jarvis:study] ответ записан — слушаю команды');
    },
  );
  let спокойно = (): void => undefined;
  setTutorHearing({
    endpoint: () => серверРаспознавания?.endpoint ?? (process.env.JARVIS_GPU_STT?.trim() || null),
    transcribe: async (samples, sampleRate) => (await transcriber.transcribe(samples, sampleRate)).text,
    onLesson: (on) => {
      if (on === урокИдёт) return;
      урокИдёт = on;
      if (on) спокойно = hurry(серверРаспознавания?.pid);
      else спокойно();
      console.log(on ? '[jarvis:tutor] идёт урок — слушает репетитор' : '[jarvis:tutor] урок закрыт — слушаю команды');
    },
    control: (text) => {
      console.log(`[jarvis:tutor] слово управления Джарвису с урока: ${logged(text)}`);
      void session.acceptAmbientTranscript(text).catch((error: unknown) => console.error('[jarvis:tutor] слово управления не дошло:', error));
    },
  });
  const отписатьЛекцию = onLectureState((state, info) => {
    overlay.setLecture(state);
    overlay.setLectureInfo(info);
  });
  // «Входящие» в «Лекциях»: положенный туда документ разбирается сам.
  const перестатьСмотретьВходящие = watchInbox(документы((текст) => overlay.note(session.status, текст)));
  // Лекция, оборванная обновлением, перезапуском или выходом, дописывается
  // сама — через минуту, когда запуск уже не делит с ней машину.
  const дописатьБрошенные = setTimeout(
    () =>
      void recoverAbandonedLectures(настройкиЛекции(), (текст) => {
        конспектГотов(текст);
        overlay.note(session.status, текст);
      }),
    60_000,
  );
  дописатьБрошенные.unref?.();
  // Крупный режим — из настроек, и сразу: его могли включить голосом в прошлый
  // раз, и при запуске плашка обязана быть такой, какой её оставили.
  overlay.setBig(settings().bigMode);
  overlayRef = overlay;
  gridOverlay = createGridOverlay();
  helpOverlay = createHelpOverlay();
  logWindow = createLogWindow();

  const session = new VoiceSession({
    core: jarvis.core,
    capture,
    transcriber,
    playback,
    mode: 'always-listening',
    // A minute of open conversation after the name. Long enough to work
    // without repeating it, short enough that a mention on a video call does
    // not leave the microphone armed indefinitely.
    wakeWord: { awakeWindowMs: AWAKE_WINDOW_MS },
    acknowledgeWake: () => settings().wakeAck,
    onStatus: (status) => {
      // У «покоя» подпись пустая: в лог пошла бы строка без текста.
      if (status.label) console.log(`[jarvis] ${status.label}`);
      overlay.update(status);
      options.onStatus?.(status);
    },
    onTranscript: (text) => console.log(`[jarvis] услышал: ${logged(text)}`),
    onError: (message) => console.error(`[jarvis] ошибка: ${message}`),
  });

  // Ambient speech: the page decides where an utterance ends, the recogniser
  // turns it into text, and the session decides whether the wake word or a
  // control word makes it worth acting on.
  // Actions must not pile up either. Closing used to take fifteen seconds, so
  // repeated «закрой ...» stacked and each answer arrived attached to whatever
  // the user had said since. One at a time, and a repeat while it runs is the
  // same request said twice, not two requests.
  let actionInFlight: string | null = null;
  const runAction = async (label: string, action: () => Promise<void>): Promise<void> => {
    if (actionInFlight) {
      console.log(`[jarvis] уже выполняю «${actionInFlight}», пропускаю «${label}»`);
      return;
    }
    actionInFlight = label;
    try {
      await action();
    } finally {
      actionInFlight = null;
    }
  };

  /**
   * Разговор, идущий вторым потоком рядом с работой.
   *
   * Всё, что не разобрано выше как прямая команда, попадает сюда — и решает
   * человек в разговоре, а не таблица слов-примет. До 22.09.2026 решала
   * таблица: «а пока» значило вторую задачу, «туда же» — поправку, а вопрос
   * отличался от не-вопроса знаком. Человек сказал про это прямо, когда на
   * «ты понял что надо делать?» получил «Учту» и тишину.
   *
   * Руки у разговора — глаголы работы (через рабочий поток со всеми
   * разрешениями человека) и руки на экране (`руки`, с отказом модели в
   * покупке, отправке, Enter и перезаписи).
   */
  const talkBridgeDir = path.join(path.dirname(journalFile()), 'talk-bridge');
  const talk = new TalkSession({
    // Claude Code первым: у него живая сессия и прогрев. Codex — когда
    // Claude Code нет, иначе у человека с одним Codex разговора нет вовсе.
    agent: async () => pickTalkAgent(await jarvis.backends.availability()),
    // Чего не хватает — на фразу человека, а не одним словом при запуске.
    unavailable: async () => talkUnavailableReason(await jarvis.backends.availability()),
    // Дом Джарвиса, а не рабочая папка: разговору нечего делать в коде.
    cwd: jarvisHome(),
    // Разговор — на Sonnet (решение владельца 29.09.2026): ход на модели по
    // умолчанию шёл 5–10 секунд, а разговор решает, что делать, а не делает.
    // Своя модель на домашнем сервере имени «sonnet» не знает — там её имя.
    model: settings().localModelUrl ? undefined : FAST_MODEL,
    mcpConfig: writeTalkMcpConfig(talkBridgeDir),
    delta: { journalFile: journalFile(), planFile: planFile() },
    state: () => {
      const план = plans?.read() ?? null;
      return {
        work: план ? renderPlan(план).split('\n') : [],
        recent: journal?.context() ?? [],
        instructions: instructions.read(),
      };
    },
    // Через сессию, а не мимо неё: у ответа должен быть свой значок, а окно
    // слушания обязано открыться заново от конца фразы.
    speak: (text) => session.speak(text),
    log: (line) => console.log(`[jarvis] ${line}`),
  });
  talkRef = talk;

  // Подъём сессии — в момент запуска, когда никто не ждёт.
  //
  // Замер живой проверки: первая фраза за вечер 12,7 с, третья 5,8 с. Большая
  // часть разницы — не размышление, а подъём процесса CLI и его MCP-сервера.
  // Ход при этом не тратится: молчащий процесс стоит памяти, но не подписки.
  void talk.warm().catch((error: unknown) => {
    console.error('[jarvis] не удалось прогреть разговор:', error);
  });

  // Два глагола из пяти живут здесь: менеджер задач — в этом процессе, а
  // рычаги разговора — в чужом.
  const talkBridge = new TalkBridge(talkBridgeDir);
  // Просьба, пережившая перезапуск, — не память, а неожиданность.
  talkBridge.clear();
  stopTalkBridge = talkBridge.serve(async (request) => {
    // Руки на экране: разговор переключает, жмёт и ходит по меню сам.
    if (request.kind === 'ui') {
      if (!request.ui) return { ok: false, text: 'Пустая просьба к экрану.' };
      const ответ = await экранДляРазговора(request.ui);
      console.log(`[jarvis] разговор → экран ${request.ui.action}: ${ответ.ok ? 'да' : 'нет'} — ${short(ответ.text, 160)}`);
      if (ответ.ok && request.ui.action !== 'screen') note('command', `разговор: ${short(ответ.text, 120)}`);
      return ответ;
    }
    if (request.kind !== 'start') {
      const ответ = applyWorkControl(request.kind, jarvis.tasks);
      if (ответ.done) {
        note('command', `разговор ${ответ.done}`);
        console.log(`[jarvis] разговор ${ответ.done}`);
      }
      return { ok: ответ.ok, text: ответ.text };
    }

    const задача = request.text?.trim();
    if (!задача) return { ok: false, text: 'Не сказано, что делать.' };

    // Обычным путём, а не своим запуском: иначе потеряется маршрутизация,
    // имя задачи, перевод идущей работы в фон и — главное — разрешения.
    //
    // Но не через `acceptAmbientTranscript`: там фраза снова проходит проверку
    // «а работа ли это», и низкая уверенность разбора вернула бы «Не понял,
    // что именно сделать» на то, о чём разговор с человеком уже договорился.
    const быстро = request.quick === true;
    note('command', `разговор поручил${быстро ? ' (коротко)' : ''}: ${задача}`);
    console.log(`[jarvis] разговор поручил${быстро ? ' (коротко)' : ''}: ${задача}`);
    void session.work(задача, { fast: быстро }).catch((error: unknown) => {
      console.error('[jarvis] не удалось завести работу по просьбе разговора:', error);
    });
    return { ok: true, text: `Запускаю: ${short(задача)}` };
  });

  // Recognition is slower than speech arrives, so utterances must not queue.
  // Observed before this guard: a phrase waited 45 seconds behind a backlog of
  // room noise, by which time the user had given up and said it again. A
  // dropped noise costs nothing; a late answer costs the whole interaction.
  let recognising = false;

  /**
   * Очередь речи, а не замок на ней.
   *
   * Замок стоил дорого: пока распознавалась одна фраза, следующая
   * выбрасывалась. В журнале одной сессии — тридцать семь потерянных фраз, и
   * среди них середина «отправь привет в чатгпт», от которой осталось два
   * «отправь». Человек говорит слитно, а распознавание идёт секунду-две, и
   * ровно в этот промежуток попадает продолжение мысли.
   *
   * Очередь ограничена: если отстали на десяток фраз, старые уже не про то,
   * что происходит сейчас.
   */
  const pending: RecordedAudio[] = [];
  // Коротко нарочно: слово остановки не должно ждать за спиной старых фраз.
  const MAX_PENDING = 3;

  const drainSpeech = (): void => {
    if (recognising) return;
    const next = pending.shift();
    if (!next) return;
    recognising = true;
    void handleUtterance(next).finally(() => {
      recognising = false;
      // Следующая фраза ждала своей очереди, а не пропала.
      if (pending.length > 0) drainSpeech();
    });
  };

  // Звук лекции — сплошь, мимо слуха команд. Микрофон выключен — в запись
  // ложится тишина той же длины: выключенное не записывается, а минуты
  // расшифровки не съезжают относительно звука.
  ipcMain.on(
    AUDIO_BRIDGE_CHANNELS.lectureAudio,
    (_event, payload: { samples?: Float32Array; sampleRate?: number; source?: string } | null) => {
      if (!payload?.samples || !payload.sampleRate || !lectureActive()) return;
      const samples = toFloat32(payload.samples);
      // Выключенный микрофон глушит только микрофон: звук компьютера (Zoom) —
      // не голос человека у ноутбука.
      const глушить = muted && payload.source !== 'system';
      feedLecture(глушить ? new Float32Array(samples.length) : samples, payload.sampleRate);
    },
  );
  // Звук компьютера для лекции в Zoom: взят — тихо; не взят или оборвался —
  // окно звука уже перешло на микрофон, человеку сказать строкой на плашке.
  ipcMain.on(AUDIO_BRIDGE_CHANNELS.lectureSource, (_event, payload: { ok?: boolean; error?: string } | null) => {
    if (payload?.ok) {
      console.log('[jarvis:lecture] звук компьютера взят — пишу лекцию из Zoom');
      return;
    }
    const причина = String(payload?.error ?? 'неизвестно').slice(0, 160);
    console.error(`[jarvis:lecture] звук компьютера не взят (${причина}) — пишу с микрофона`);
    if (lectureActive()) {
      overlay.note(
        session.status,
        tr(`Звук компьютера взять не вышло (${причина}). Пишу с микрофона.`, `Could not capture the computer sound (${причина}). Recording from the microphone.`),
      );
    }
  });

  ipcMain.on(AUDIO_BRIDGE_CHANNELS.utterance, (_event, payload: RecordedAudio | null) => {
    if (!payload) return;

    pending.push(payload);
    if (pending.length > MAX_PENDING) {
      // Выбрасываем самое старое: оно уже не про текущий разговор.
      pending.shift();
      console.log('[jarvis] очередь речи переполнена, отбросил самую старую фразу');
    }
    drainSpeech();
  });

  /** Первая строка сообщения: остальное — стек, человеку он ни к чему. */
function первая_строка(текст: string): string {
  const перевод = String.fromCharCode(10);
  const возврат = String.fromCharCode(13);
  return текст.split(перевод)[0].split(возврат)[0].trim();
}

async function handleUtterance(payload: RecordedAudio): Promise<void> {
    // Немой режим — раньше всего, даже раньше распознавания: тратить на
    // выключенный микрофон секунду работы видеокарты незачем. Окно учёбы
    // пишет ответ голосом — то же: это ответ на вопрос, а не просьба.
    if (muted || учёбаЗаписывает || (урокИдёт && !lectureActive())) return;
    {
      try {
        const samples = toFloat32(payload.samples);
        // Лекция: звук аудитории идёт в конспект своим сплошным потоком
        // (`lectureAudio`), а сюда — только фразы. Дальше проходит лишь
        // управление, имя и прямые команды (`lectureHeardForJarvis`): каша
        // из аудитории — не разговор.
        const лекция = lectureActive();
        const started = Date.now();
        const { text } = await transcriber.transcribe(samples, payload.sampleRate);
        const распознано = Date.now();
        if (лекция && !lectureHeardForJarvis(text, session.status.awake, awaitingAnswer !== null)) return;
        const seconds = (samples.length / payload.sampleRate).toFixed(1);

        if (!text) return;
        // Ещё раз, уже после распознавания. Между входом сюда и готовым
        // текстом проходит полсекунды, и человек успевает нажать Ctrl+M —
        // замечено в логе: фраза, сказанная до нажатия, доезжала после него.
        if (muted) return;
        const cut = payload.closedBy === 'length' ? ', обрезано' : '';
        const share =
          typeof payload.speechShare === 'number'
            ? `, речи ${Math.round(payload.speechShare * 100)}%`
            : '';
        // Через unlogged, а не сырым: здесь ещё НЕИЗВЕСТНО, обращались ли к
        // Джарвису. Замеры (сколько думал, сколько речи, какая доля) приватности
        // не касаются и остаются всегда — именно по ним видно, слышит ли он.
        //
        // Живой прогон 26.09.2026: при настройке «только команды» в журнал
        // построчно писалась аудиокнига, игравшая в комнате, — «Анка
        // повернулась к ним спиной», «сказал Пашка». Это прямо запрещено:
        // не адресованная Джарвису речь пишется только по выбору «всё».
        // Сама команда никуда не девается — её печатает строка разбора ниже.
        console.log(
          `[jarvis] услышал за ${Date.now() - started} мс (${seconds} с речи${cut}${share}): ${unlogged(text)}`,
        );
        overlay.note(session.status, tr(`Услышал: ${short(text)}`, `Heard: ${short(text)}`));

        // Свой же голос из колонок. Слова перебивания сюда не попадают — они
        // должны доходить всегда.
        if (echoGuard.isOwnVoice(text)) {
          // Тоже через unlogged: опознание своего голоса — примета, а не
          // истина, и на промахе сюда попадёт речь человека.
          console.log(`[jarvis] это моя собственная фраза, пропускаю: ${unlogged(text)}`);
          overlay.note(session.status, tr('Это был мой голос', 'That was my own voice'));
          return;
        }

        // «Открой хром» is answered here rather than by the agent: a second
        // instead of minutes, and it either happens or says why.
        // Диктовка перехватывает раньше любых разборов: в режиме записи текста
        // нет команд, есть только слова человека.
        // Ответ на заданный вопрос — раньше диктовки: «да» и «нет» разбираются
        // прежде всего остального и не печатаются в текст. Но в диктовке —
        // только короткий ответ: «да» и «не» ищутся по всей фразе, и
        // продиктованное «Да, конечно, пришлю завтра» разрешало агенту
        // отправку (ревью 29.09.2026). Длинное — это текст, а вопрос ждёт.
        if (awaitingAnswer) {
          const answer = readConfirmation(text);
          const короткий = text.split(/\s+/u).filter(Boolean).length <= 3;
          if (answer !== 'unclear' && (!dictating || короткий)) {
            console.log(`[jarvis] ответ: ${answer === 'yes' ? 'да' : 'нет'}`);
            const waiter = awaitingAnswer;
            awaitingAnswer = null;
            waiter(answer);
            return;
          }
          if (!dictating) {
            console.log(`[jarvis] ответ не понят: ${logged(text)}`);
            await session.speak(tr('Не понял. Скажите «да» или «нет».', 'Sorry? Say yes or no.'));
            return;
          }
        }

        if (dictating) {
          // Остановка, конец, правка или текст — `dictationStep`, под тестом
          // красных линий: «стоп» в диктовке останавливает, а не печатается.
          const шаг = dictationStep(text);
          if (шаг.kind === 'control') {
            setDictation(false);
            note('command', 'закончил диктовку');
            console.log(`[jarvis] слово остановки в диктовке: ${logged(text)}`);
            await session.acceptAmbientTranscript(text);
            return;
          }
          if (шаг.kind === 'end') {
            setDictation(false);
            note('command', 'закончил диктовку');
            await session.speak(tr('Записал.', 'Done.'));
            return;
          }
          // Правка на ходу: диктовка без неё нерабочая. Список точных фраз
          // крошечный нарочно — всё остальное печатается буквами.
          if (шаг.kind === 'edit') {
            const edit = шаг.edit;
            console.log(`[jarvis] правка диктовки: ${unlogged(text)}`);
            try {
              await applyDictationEdit(edit);
            } catch (error) {
              console.error('[jarvis] правка не прошла:', error);
              await session.speak(tr('Не получилось.', 'That did not work.'));
            }
            пробелПередФразой = false;
            session.keepAwake();
            return;
          }

          console.log(`[jarvis] диктую: ${unlogged(text)}`);
          try {
            await desktop.type(пробелПередФразой ? ` ${text}` : text);
            пробелПередФразой = true;
          } catch (error) {
            console.error('[jarvis] не удалось напечатать:', error);
            await session.speak(tr('Не получилось напечатать.', 'Could not type that.'));
          }
          session.keepAwake();
          return;
        }

        const awake = session.status.awake;
        // Имя убирается всегда, даже когда его можно было не говорить.
        //
        // Разбуженный Джарвис слушает и без имени — но человек всё равно
        // говорит «Джарвис, переключись на Riot Client», так естественнее. До
        // 20.09.2026 в разбуженном состоянии имя оставалось в тексте, и мимо
        // проходило всё сразу: прямые команды, запуск программы, закрытие
        // окна. Каждая такая фраза уходила агенту — тридцать секунд вместо
        // трёхсот миллисекунд, а во время работы и вовсе становилась заметкой.
        // В журнале это выглядело как «не переключает вкладки, не работает
        // ничего», и так оно и было.
        const command = awake ? withoutLeadingName(text) : findWakeWord(text)?.command;

        // Разбуженный Джарвис слушает без имени и принимает за команду всё
        // подряд — включая разговор в комнате. Там, где имя прозвучало,
        // фильтровать нечего: человек обратился к нему намеренно.
        //
        // И нечего фильтровать, пока идёт разговор. Фильтр отсекает всё, что
        // начинается с «а», «нет», «это», — то есть ровно то, чем человек
        // продолжает начатое: «а теперь синюю», «нет, другую». Внутри
        // открытого разговора это не болтовня, а следующая реплика, и терять
        // её нельзя: человек сказал прямо — «просто говорить с ним нельзя, а
        // надо».
        // Пока разговор жив, «не команда» — неверный ответ.
        //
        // Этот фильтр отсекал всё, что начинается со «слушай», «а», «короче»,
        // — то есть ровно то, чем человек заговаривает. Раньше это спасало:
        // отвечать было некому, и такая фраза ушла бы агенту задачей. Теперь
        // есть разговор, и у него есть право промолчать; решать, была ли это
        // речь к нему, должен он, а не список первых слов.
        //
        // Запасной путь остаётся: если Claude Code не найден, сессия разговора
        // не поднимется, и фильтр снова станет нужен.
        const talking = talk.isAlive() || jarvis.core.hasOpenConversation();
        if (awake && command && !talking && looksLikeChatter(text)) {
          console.log(`[jarvis] разговор не со мной, пропускаю: ${unlogged(text)}`);
          // Человек должен видеть, что услышано и почему ничего не произошло —
          // иначе молчание выглядит поломкой.
          overlay.note(session.status, tr(`«${short(text)}» — не команда`, `"${short(text)}" is not a command`));
          return;
        }
        console.log(
          `[jarvis] разбор: awake=${awake} command=${command === null || command === undefined ? 'null' : JSON.stringify(logged(command))}` +
            ` close=${JSON.stringify(command ? spokenCloseTarget(command) : null)}` +
            ` open=${JSON.stringify(command ? spokenTarget(command) : null)}`,
        );
        // «Тишина» closes the listening window at once. It is handled before
        // the wake gate on purpose: telling an assistant to be quiet has to
        // work while it is awake, which is exactly when it is not listening
        // for its own name.
        if (isSilenceRequest(text)) {
          console.log('[jarvis] тишина — закрываю окно слушателя');
          session.sleep();
          return;
        }

        // Остановка идёт первой и без задержки.
        //
        // «Отмена» разбиралась как клавиша Escape и до отмены задачи не
        // доходила вовсе. А буфер склейки задержал бы «стоп» на две с
        // половиной секунды — ровно тогда, когда человек хочет прекратить
        // происходящее немедленно.
        if (command && matchVoiceControl(command)) {
          console.log(`[jarvis] слово остановки: ${logged(command)}`);
          thought.take();
          if (thoughtTimer) {
            clearTimeout(thoughtTimer);
            thoughtTimer = null;
          }
          await session.acceptAmbientTranscript(text);
          return;
        }

        // Прямые команды — раньше всего остального, что делает работу.
        //
        // «Прокрути вниз», «нажми Enter», «скопируй» не требуют размышления, а
        // через агента стоят полминуты каждая: он читает запрос, думает, зовёт
        // инструменты, отвечает. К моменту ответа человек сделал бы сам.
        // Совпадение с таблицей точное, поэтому «найди отчёт за март» сюда не
        // попадает и уходит агенту, как и должно.
        // И последним предложением после вступления: «Что ещё умеем?
        // Переключись на Edge» — живой лог 27.09.2026, раньше уходило агенту.
        let direct = command ? parseDirectCommandInPhrase(command) : null;

        // «Нажми …» и «переключись на …» могут честно не найтись. Тогда это не
        // ошибка, а повод посмотреть на экран: фраза уходит разговору, у
        // которого есть список на экране и руки (`UiHands`), — он выберет
        // похожее или переспросит. Раньше здесь писалось «отдаю агенту», а
        // команда всё равно выполнялась дальше и падала с «не нашёл».
        // Клетка сетки без сетки на экране — не клик вслепую, а незнакомая фраза.
        if ((direct?.kind === 'gridClick' || direct?.kind === 'gridRefine') && !gridOverlay?.visible()) {
          console.log('[jarvis] клетка без сетки на экране — не кликаю, отдаю разговору');
          direct = null;
        }

        if (direct?.kind === 'clickNamed' || direct?.kind === 'focus') {
          const цель = direct.kind === 'clickNamed' ? direct.query : direct.title;
          const названо = direct.kind;
          let итог: string | null = null;
          const искал = Date.now();
          try {
            итог = названо === 'clickNamed' ? await руки.press(цель, 'person') : await руки.switchTo(цель);
          } catch (error) {
            console.log(`[jarvis] «${logged(цель)}» напрямую не вышло: ${error instanceof Error ? error.message : String(error)}`);
          }
          if (итог) {
            console.log(`[jarvis] ${итог}`);
            note('command', итог);
            session.keepAwake();
            return;
          }
          console.log(`[jarvis] напрямую не нашлось за ${Date.now() - искал} мс — отдаю разговору, он видит экран`);
          direct = null;
        }

        if (direct) {
          const начато = Date.now();
          await runAction(describeDirect(direct), async () => {
            await runDirectCommand(direct, session);
          });
          // Путь «конец речи → действие»: к этому числу прибавляются 700 мс
          // тишины, после которых страница звука закрывает фразу. Цель — меньше
          // секунды на small; без замера по живым фразам спорить не о чем.
          const готово = Date.now();
          console.log(
            `[jarvis] прямая команда «${describeDirect(direct)}»: ${готово - started} мс после закрытия фразы ` +
              `(распознавание ${распознано - started}, разбор ${начато - распознано}, выполнение ${готово - начато})`,
          );
          session.keepAwake();
          return;
        }

        // Мелкая правка в открытом блендере — мимо агента.
        //
        // После прямых команд и только при живом окне. Раньше разбор шёл первым
        // и без проверки, и «прокрути вниз» становилось «сдвинь объект вниз»:
        // без блендера Джарвис отвечал «Блендер не открыт», а страница стояла.
        // Без живого окна фраза уходит дальше — агенту, который разберётся.
        const edit = isLive() ? parseLiveEdit(command ?? '') : null;
        if (edit) {
          // Промах по имени — не отказ, а повод посмотреть на сцену, как и с
          // кликом по названию выше. Живая правка знает только имена объектов;
          // агент умеет их перечислить и разобраться, что человек имел в виду.
          //
          // «Подходит несколько» сюда не относится: это честный вопрос
          // человеку, и подменять его догадкой агента нельзя.
          let промах = false;
          await runAction(edit.said, async () => {
            const answer = await sendLive(edit.code);
            if (!answer.ok) {
              const причина = answer.error ?? 'не вышло';
              if (нечегоПравить(причина)) {
                промах = true;
                return;
              }
              throw new Error(причина);
            }
            note('command', `правка: ${edit.said}`);
          });
          if (!промах) {
            session.keepAwake();
            return;
          }
          console.log(`[jarvis] живая правка не нашла объект по «${edit.said}» — отдаю агенту`);
        }

        // Closing is asked for as often as opening, and going through the
        // agent costs the same minutes for the same trivial action.
        const toClose = command ? spokenCloseTarget(command) : null;
        // Поиск отделён от закрытия нарочно. «Закрой вкладку PDFDIR» искало
        // среди запущенных ПРОГРАММ, не находило и обрывало фразу словами «не
        // вижу запущенного вкладку pdfdir» — а вкладка была, и закрыть её умеет
        // агент через браузер. Ненайденное теперь уходит дальше.
        const closeTarget = toClose ? await resolveCloseTarget(toClose) : null;
        if (toClose && !closeTarget) {
          console.log(`[jarvis] «${toClose}» среди запущенных не найдено — отдаю агенту`);
        }
        if (toClose && closeTarget) {
          // Принудительное закрытие теряет несохранённое, а имя процесса
          // подобрано по расслышанному слову — поэтому только с согласия.
          const confirm = (summary: string) =>
            askForApproval(summary, session, (waiter) => {
              awaitingAnswer = waiter;
            });
          // Не ждём здесь: фразы разбираются по одной, и ответ «да» встал бы
          // в очередь за этим же вопросом.
          void runAction(`закрыть ${toClose}`, () =>
            closeApplication(toClose, closeTarget, /убей/u.test(command ?? ''), session, confirm),
          ).catch((error: unknown) => {
            console.error('[jarvis] закрытие не удалось:', error);
          });
          session.keepAwake();
          return;
        }

        const launch = command ? matchAppLaunch(command) : null;
        if (launch) {
          await runAction(`открыть ${launch.spokenName}`, () =>
            launchApplication(launch.target, launch.spokenName, session));
          session.keepAwake();
          return;
        }

        // Not a known alias — but the Start menu lists everything installed,
        // so «открой лигу» can still be answered without a model.
        const wanted = command ? spokenTarget(command) : null;
        if (wanted) {
          // Search under the English name too when one is known. «Хром» on its
          // own sounds as close to "Dev Home" as to "Chrome", and the tie went
          // to whichever came first in the list.
          const searchable = [aliasTarget(wanted), wanted].filter(Boolean).join(' ');
          const found = chooseShortcut(searchable, await listStartMenuShortcuts(), (s) => s.name);
          // Такой программы нет, а сайт с таким именем есть: «открой гитхаб».
          // Живой журнал 29.09.2026: «Открой гидхаб» — «не нашёл среди
          // установленных». Программа важнее сайта, поэтому только когда её нет.
          const сайт = found ? null : известныйСайт(wanted);
          if (сайт) {
            await shell.openExternal(сайт);
            console.log(`[jarvis] программы «${logged(wanted)}» нет — открыл сайт ${new URL(сайт).hostname}`);
            session.keepAwake();
            return;
          }
          if (!found) {
            // Saying so beats sending a two-word request to the agent, which
            // costs minutes and, on this runtime, tends to report success for
            // something it never did.
            console.log(`[jarvis] «${wanted}» не нашёл среди установленных`);
            // «Не нашёл» по неполному списку — это «не знаю», а не «не стоит».
            // Записи магазина могли не приехать, а в них живут Dota 2 и всё
            // остальное из Store: сказать «нет такой» значит соврать.
            await session.speak(
              списокБылПолон()
                ? tr(`Не нашёл ${wanted}.`, `Could not find ${wanted}.`)
                : tr(
                    `Не нашёл ${wanted}, но список программ неполный — Windows не ответил про магазин.`,
                    `Could not find ${wanted}, but the program list is incomplete: Windows did not answer about the store.`,
                  ),
            );
            session.keepAwake();
            return;
          }
          {
            console.log(`[jarvis] «${wanted}» -> ${found.item.name}`);
            await launchApplication(found.item.target, wanted, session, found.item.kind);
            session.keepAwake();
          return;
          }
        }

        // Мысль целиком, а не первая её фраза. Человек говорит «у тебя в
        // картинках лежит красная сфера», потом «сделай её 3d модель» — это
        // одна задача, и вторая половина без первой бессмысленна.
        //
        // Копится только обращённое к Джарвису. Речь мимо него уходит дальше
        // как есть: там свой разбор имени, и складывать в журнал «окей, good
        // luck» как просьбу — значит засорять память тем, чего не просили.
        if (command) {
          // Запись, закрытая по потолку, а не по тишине, — это человек,
          // которого прервали на середине фразы. Сборщик дождётся хвоста.
          thought.push(text, { unfinished: payload.closedBy === 'length' });
          scheduleThought();
          return;
        }

        await session.acceptAmbientTranscript(text);
      } catch (error) {
        // «Не удалось распознать» здесь было неправдой и молчанием сразу.
        //
        // Этот catch обнимает ВЕСЬ разбор сказанного, а не только слух: сюда
        // попадают провалы живой правки Блендера, запуска программ, маршрута.
        // Живой прогон 26.09.2026: «Покрась сферу в зелёный» услышалось
        // отлично, правка в Блендере вернула «не нашёл, что править» — и
        // человек увидел в журнале «не удалось распознать», а вслух не услышал
        // НИЧЕГО. Для него команда просто не сработала, и он решил, что
        // Джарвис его не слышит.
        //
        // Теперь причина названа своим именем и произносится. Первая строка
        // ошибки для этого годится: «не нашёл, что править» — уже объяснение,
        // а не код.
        const целиком = error instanceof Error ? error.message : String(error);
        const причина = первая_строка(целиком);
        console.error(`[jarvis] не смог выполнить сказанное: ${причина}`, error);
        await session
          .speak(
            причина
              ? tr(`Не получилось: ${причина}`, `Did not work: ${причина}`)
              : tr('Не получилось это сделать.', 'That did not work.'),
          )
          .catch(() => {});
      }
    }
  }

  // Barge-in: the moment the user speaks over the assistant, it stops talking.
  ipcMain.on(AUDIO_BRIDGE_CHANNELS.speechStarted, () => {
    if (playback.isSpeaking()) {
      console.log('[jarvis] перебили — замолкаю');
      session.stopSpeaking();
    }
  });

  ipcMain.on(AUDIO_BRIDGE_CHANNELS.error, (_event, message: string) => {
    console.error(`[jarvis] аудио: ${message}`);
  });

  if (process.env.JARVIS_STT_SELFTEST === '1') {
    await runRecogniserSelfTest(transcriber);
  }

  // Nothing else tells the session that work ended, so without this the
  // indicator stays on «Работаю» forever and the answer is never spoken —
  // the assistant does the job and then says nothing about it.
  // Голос во время работы.
  //
  // Задача про блендер честно отрабатывает за две минуты, и всё это время
  // Джарвис молчал. Человек, прождав пятьдесят секунд, решил, что он сломался,
  // и сказал «спасибо» и «пока» — каждая фраза запустила новую задачу, а
  // готовый ответ пришёл в пустоту. Молчание длиннее полуминуты неотличимо от
  // поломки.
  const progress = new ProgressVoice();

  // Рассказ о работе — то же самое глазами, и без скупости голоса: строка на
  // каждый шаг, с именем файла и текстом команды.
  story = new Storyline({ onLine: (line) => logWindow?.append(line) });

  /**
   * Показывать работу, не дожидаясь вопроса.
   *
   * Двадцать секунд — граница, за которой задача перестаёт быть «секунду
   * подожди». Ровно с этого мгновения начинает говорить и голос; глазам
   * рассказ нужен не меньше, а спрашивать «что ты делаешь» каждый раз —
   * лишняя работа для человека.
   *
   * Один раз на задачу. Закрыл — значит не хотел: снова открывать посреди той
   * же работы было бы навязчивостью.
   */
  const AUTO_OPEN_AFTER_MS = 20_000;
  let autoOpenedFor: string | null = null;

  /**
   * Состояния шагов, которые уже показаны.
   *
   * План пишет другой процесс, и узнать о правке можно только заглянув в файл.
   * Пять секунд задержки здесь незаметны: шаг живёт минуты.
   */
  let shownSteps: string[] = [];

  function showPlanChanges(): void {
    const plan = plans?.read();
    if (!plan) {
      shownSteps = [];
      return;
    }

    const states = plan.steps.map((step) => step.state);
    for (let index = 0; index < states.length; index += 1) {
      const state = states[index];
      if (!state) continue;
      // «Ждёт» — не событие, а исходное положение вещей.
      if (state === 'ждёт' || shownSteps[index] === state) continue;
      const step = plan.steps[index];
      if (!step) continue;
      story?.planStep(
        index,
        states.length,
        step.note ? `${step.text} — ${step.note}` : step.text,
        state,
        Date.now(),
      );
    }
    shownSteps = states;
  }

  const progressTimer = setInterval(() => {
    showPlanChanges();

    const running = jarvis.tasks.foreground();
    if (!running) return;

    const since = running.startedAt ?? running.createdAt;
    if (autoOpenedFor !== running.id && Date.now() - since >= AUTO_OPEN_AFTER_MS) {
      autoOpenedFor = running.id;
      logWindow?.open();
    }

    // Перебивать себя и человека нельзя: доклад подождёт.
    if (playback.isSpeaking()) return;

    const line = progress.due();
    if (line) void session.speak(line);
  }, 5_000);
  progressTimer.unref?.();

  jarvis.tasks.subscribe(async (event) => {
    if (event.type === 'task-event') {
      runLogs.get(event.task.id)?.saw(event.event);
      progress.saw(event.event);
      story?.saw(event.event, Date.now());
      timing?.saw(event.event, Date.now());

      // Кто взялся за работу — в лог, а не только в окно.
      //
      // Этого не было, и цена оказалась высокой: когда блендер не открылся,
      // выяснить, что задачу вёл интерпретер со своим заблокированным
      // драйвером, а не Claude Code с инструментами Джарвиса, удалось только
      // по косвенным следам чужих подсистем. Одна строка избавляет от получаса
      // догадок.
      if (event.event.type === 'started') {
        console.log(
          `[jarvis] задачу ведёт ${event.event.backend}` +
            (event.event.sessionId ? ` (сессия ${event.event.sessionId.slice(0, 8)})` : ''),
        );
      }
      if (event.event.type === 'error') {
        console.log(`[jarvis] бэкенд ${event.event.backend} сорвался: ${event.event.message}`);
      }
      return;
    }
    if (event.type === 'task-created') {
      const log = new RunLogStore(runsDir());
      log.begin({
        title: event.task.title,
        prompt: event.task.request.utterance,
        cwd: event.task.request.cwd ?? '(папка не задана)',
        capabilities: event.task.request.capabilities,
        driver: desktopStamp(),
      });
      runLogs.set(event.task.id, log);
      progress.reset();
      // Новая глава: без неё лента сливается в один нечитаемый поток.
      story?.begin(event.task.title, Date.now());
      timing = new StartupTiming(Date.now());
      return;
    }
    if (event.type !== 'task-finished') return;
    progress.reset();

    session.taskFinished();

    const result = event.task.result;
    // Остановленную человеком — молча: «Остановил.» уже сказано на «стоп».
    const остановлена = event.task.state === 'cancelled';
    const answer = spokenTaskEnd(event.task.state, result);

    // Где лежит результат, знает не ответ модели, а диск. Модель однажды
    // сообщила, что картинка «в чате с Джарвисом», — такого места нет, и
    // человек остался без файла, который был уже сделан.
    const made = result?.ok
      ? describeArtifacts(await tidyAgentFiles(result.filesChanged ?? [], outputDir), { outputDir, workspace })
      : null;

    const spokenLocation =
      made && !answer.includes(path.basename(made.paths[0])) ? made.spoken : undefined;
    const full = [answer, spokenLocation].filter(Boolean).join(' ');

    // Итог — в журнал прогона, и только потом закрываем файл. Событие
    // завершения до подписчиков не доходит: менеджер обрывает поток на нём.
    const log = runLogs.get(event.task.id);
    if (result) log?.saw({ type: 'completed', backend: result.backend, result });
    const runFile = log?.current() ?? null;
    log?.end();
    runLogs.delete(event.task.id);

    const spent = timing?.report();
    if (spent) console.log(`[jarvis] разгон: ${spent}`);
    // Путь к разбору — рядом с итогом, чтобы не искать его потом по папке.
    if (runFile && !result?.ok) console.log(`[jarvis] разбор прогона: ${runFile}`);
    console.log(`[jarvis] задача «${event.task.title}» — ${event.task.state}: ${full}`);
    if (made) console.log(`[jarvis] файлы: ${made.paths.join(', ')}`);

    // Событие завершения до подписчиков не доходит — менеджер задач обрывает
    // поток на нём. А это ровно та строка, ради которой окно и открывали.
    if (result) {
      story?.saw({ type: 'completed', backend: result.backend, result }, Date.now());
    }
    for (const file of made?.paths ?? []) {
      story?.saw(
        { type: 'file-changed', backend: result?.backend ?? 'claude-code',
          change: { path: file, action: 'created' } },
        Date.now(),
      );
    }

    // В журнал — итог задачи и каждый файл отдельно. Именно про файл человек
    // спросит позже: «а где картинка», «покажи тот отчёт».
    // Причина неудачи, а не только её факт.
    //
    // Раньше в журнал уходило «не смог: <название>» — из такой записи не
    // следует ни одного действия. Уроки строятся именно из причины: «блендер не
    // отвечает на скрипт» меняет поведение, «не смог сделать сферу» — нет.
    const why = result?.ok ? '' : ` — ${result?.error ?? 'без объяснения'}`;
    // Остановленная — не ошибка: из ошибок журнала строятся уроки агенту, и
    // «не смог: … — Отменено» учило бы его неудаче, которой не было.
    if (остановлена) note('command', `остановил: ${event.task.title}`);
    else note(result?.ok ? 'result' : 'error', `${result?.ok ? 'сделал' : 'не смог'}: ${event.task.title}${why}`);
    for (const file of made?.paths ?? []) {
      note('file', `сделал ${path.basename(file)} — ${file}`);
    }
    if (full) void session.speak(full);

    // Куда лёг файл — вслух, а не только в проводник.
    //
    // Проводник открывается и выделяет файл, и для зрячего этого хватает. Тот,
    // кто на экран не смотрит — или не видит его, — узнавал о результате
    // ровно ничего: ответ агента говорит, ЧТО сделано, но не ГДЕ лежит.
    //
    // Называем папку, а не путь целиком: «C:\Users\…\Картинки» на слух
    // невыносимо и бесполезно.
    if (made?.paths?.length) {
      const файл = made.paths[0] as string;
      const раздел = path.basename(path.dirname(файл));
      const сколько = made.paths.length;
      const ещё =
        сколько > 1
          ? tr(` И ещё ${сколько - 1}, там же.`, ` And ${сколько - 1} more, in the same place.`)
          : '';
      void session.speak(
        tr(
          `Файл ${path.basename(файл)} лежит в папке ${раздел}.${ещё}`,
          `File ${path.basename(файл)} is in the ${раздел} folder.${ещё}`,
        ),
      );
    }

    // Правка, которую никто не забрал, — это не правка, а потерянная просьба.
    //
    // Живой случай: пока шла одна работа, человек сказал «сгенерируй картинку
    // ракеты». Фраза легла в ящик, агент за ней не пришёл — он был занят
    // другим, — и просьба исчезла совсем. В логе осталось только «правка на
    // ходу», а человек решил, что Джарвис не умеет делать картинки.
    //
    // Поэтому всё, что осталось в ящике к концу работы, становится следующей
    // задачей. Это может оказаться и правкой к только что сделанному — тогда
    // она продолжит ту же сессию и ляжет поверх сделанного, что и требовалось.
    // Берём ПОСЛЕДНЮЮ отложенную реплику, а не все разом.
    //
    // Склейка обернулась бедой в первый же вечер: «Джарвис» + «открой блендер и
    // сделай ракету» + «Джервис останови все» слиплись в одну задачу, и агент
    // получил приказ сделать и тут же остановить. Человек смотрел на пустой
    // экран и был прав, когда сказал, что всё это не работает.
    //
    // Последняя реплика — это то, чего человек хочет сейчас. Всё, что он
    // сказал раньше и что никто не забрал, он повторит, если оно ему нужно.
    const leftover = notes?.take() ?? [];
    // Индексом, а не .at(-1): библиотека типов этой сборки до ES2022 не дотягивает.
    const last = leftover[leftover.length - 1];
    if (last) {
      const whole = last.text;
      console.log(`[jarvis] беру отложенное: ${logged(whole)}`);
      note('command', `отложенное: ${whole}`);
      void session.acceptAmbientTranscript(whole).catch((error: unknown) => {
        console.error('[jarvis] не удалось передать отложенное:', error);
      });
    }

    // Сказать мало: человек просил показать. Проводник открывается на самом
    // файле и выделяет его, так что искать глазами ничего не нужно.
    if (made) void revealPath(made.paths[0]).catch(() => {});
  });

  audioWindow.webContents.send(AUDIO_BRIDGE_CHANNELS.startAmbient);

  registerPushToTalk(session);
  const немой = registerSelfMute(session, audioWindow, overlay, (value) => {
    muted = value;
  });

  // Warmed now, in the background, so «открой лигу» never pays for the scan.
  void listStartMenuShortcuts();

  // The wake window closes on a timer, and a timer fires no event — so the
  // pill went on saying «Слушаю без имени» long after Jarvis had fallen
  // asleep, and the user spoke to something that was no longer listening.
  // A second's heartbeat keeps what is shown true.
  const heartbeat = setInterval(() => {
    // Немой режим показывается постоянно, а не разовой подписью.
    //
    // Он и показывался — ровно одну секунду, после чего это же обновление
    // индикатора его затирало. Человек нажал Ctrl+M одиннадцать раз за вечер,
    // а потом написал «перестал регать вейк ворд»: помощник, который не
    // слышит, выглядел в точности как слушающий. Хуже этого в голосовом
    // помощнике нет ничего — человек говорит в пустоту и думает, что его
    // игнорируют.
    if (muted) {
      // Видно, что немота кончится, и когда.
      //
      // Подпись «Микрофон выключен — Ctrl+M» была подсказкой для того, кто
      // может нажать сочетание. Для остальных она означала «всё, конец».
      // Отсчёт говорит обратное: подожди, я вернусь сам.
      const { secondsLeft } = немой.state();
      const минут = Math.floor(secondsLeft / 60);
      const секунд = secondsLeft % 60;
      const сколько = минут > 0 ? `${минут}:${String(секунд).padStart(2, '0')}` : `${секунд} с`;
      overlay.note(
        session.status,
        tr(`Микрофон выключен, включу через ${сколько}`, `Microphone off, back in ${сколько}`),
      );
      return;
    }
    overlay.update(session.status);
  }, 1_000);
  heartbeat.unref?.();

  active = {
    jarvis,
    session,
    toggleMute: () => немой.toggle(),
    muteState: () => немой.state(),
    lectureCommand: (команда) => командаЛекции(команда, (текст) => overlay.note(session.status, текст)),
    showEvents: () => {
      logWindow?.open();
    },
    dispose: () => {
      globalShortcut.unregister(PUSH_TO_TALK_ACCELERATOR);
      globalShortcut.unregister(MUTE_ACCELERATOR);
      ipcMain.removeAllListeners(AUDIO_BRIDGE_CHANNELS.utterance);
      ipcMain.removeAllListeners(AUDIO_BRIDGE_CHANNELS.speechStarted);
      ipcMain.removeAllListeners(AUDIO_BRIDGE_CHANNELS.error);
      // Звук лекции — тоже: оставленный обработчик прежнего моста кормил бы
      // конспект вторым экземпляром каждого куска, и запись лекции, начатой
      // после перезапуска голоса, выходила вдвое длиннее (найдено 26.10.2026).
      ipcMain.removeAllListeners(AUDIO_BRIDGE_CHANNELS.lectureAudio);
      ipcMain.removeAllListeners(AUDIO_BRIDGE_CHANNELS.lectureSource);
      clearInterval(heartbeat);
      clearInterval(progressTimer);
      if (thoughtTimer) clearTimeout(thoughtTimer);
      overlay.dispose();
      gridOverlay?.dispose();
      gridOverlay = null;
      helpOverlay?.dispose();
      helpOverlay = null;
      logWindow?.dispose();
      logWindow = null;
      notes = null;
      plans = null;
      story = null;
      // Сервер распознавания — свой процесс: не погасить его значит держать
      // видеопамять и порт до перезагрузки, а следующий запуск моста не смог
      // бы поднять свой.
      поколениеМоста += 1;
      отписатьЛекцию();
      перестатьСмотретьВходящие();
      clearTimeout(дописатьБрошенные);
      setStudyHearing(null, null);
      учёбаЗаписывает = false;
      setTutorHearing(null);
      урокИдёт = false;
      abandonLecture();
      окноЗвука = null;
      серверРаспознавания?.stop();
      серверРаспознавания = null;
      // Сессия разговора — это процесс CLI со своим MCP-сервером. Не закрыть
      // его значит оставить его жить до перезагрузки.
      talkRef?.dispose();
      talkRef = null;
      stopTalkBridge?.();
      stopTalkBridge = null;
      stopGateBridge?.();
      stopGateBridge = null;
      recogniser.dispose();
      playback.dispose();
      if (!audioWindow.isDestroyed()) audioWindow.destroy();
      jarvisRef?.dispose();
      jarvisRef = null;
      active = null;
    },
  };
  return active;
}

/**
 * Runs the recogniser against the speech the model ships with.
 *
 * It answers one question a microphone cannot: whether recognition works at
 * all inside Electron. If this passes and live speech still fails, the fault
 * is in the samples, not the engine.
 */
async function runRecogniserSelfTest(transcriber: Transcriber): Promise<void> {
  const wav = path.join(
    PATHS.whisperModels,
    'sherpa-onnx-whisper-small',
    'test_wavs',
    '0.wav',
  );
  try {
    const buffer = readFileSync(wav);
    let offset = 12;
    while (offset < buffer.length - 8) {
      const id = buffer.toString('ascii', offset, offset + 4);
      const size = buffer.readUInt32LE(offset + 4);
      if (id === 'data') {
        const count = Math.floor(size / 2);
        const samples = new Float32Array(count);
        for (let i = 0; i < count; i += 1) {
          samples[i] = buffer.readInt16LE(offset + 8 + i * 2) / 32768;
        }
        const started = Date.now();
        const { text } = await transcriber.transcribe(samples, 16_000);
        console.log(
          `[jarvis] самопроверка распознавания за ${Date.now() - started} мс: ${JSON.stringify(text)}`,
        );
        return;
      }
      offset += 8 + size + (size % 2);
    }
    console.error('[jarvis] самопроверка: в файле нет звуковых данных');
  } catch (error) {
    console.error('[jarvis] самопроверка распознавания не прошла:', error);
  }
}

/**
 * Programs that must never be closed by voice.
 *
 * A misheard word should not be able to take down the shell, the assistant
 * itself, or anything Windows needs to keep running.
 */
const PROTECTED_PROCESSES = new Set([
  'system', 'idle', 'csrss', 'wininit', 'winlogon', 'services', 'lsass',
  'smss', 'svchost', 'dwm', 'explorer', 'electron', 'interpreter', 'fontdrvhost',
  'ctfmon', 'registry', 'memory compression',
]);

interface RunningProcess {
  name: string;
  pid: number;
}

/** Running programs, with window titles, as the shell reports them. */
async function listRunningProcesses(): Promise<RunningProcess[]> {
  // На маке `tasklist` нет — до 27.09.2026 список был пуст, и «закрой хром»
  // уходил агенту на минуты. Там программы переднего плана из System Events.
  if (process.platform === 'darwin') return listMacRunningApps();
  let output: string;
  try {
    // Without /v, and that is not a detail: measured on this machine,
    // `tasklist /v` takes 44 seconds against 0.55 without it. Window titles
    // helped matching a little and cost eighty times the time, so close
    // commands piled up and answers arrived attached to the wrong question.
    ({ stdout: output } = await run('tasklist', ['/fo', 'csv', '/nh'], {
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    }));
  } catch {
    return [];
  }

  const rows: RunningProcess[] = [];
  for (const line of output.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const fields = [...line.matchAll(/"([^"]*)"/gu)].map((match) => match[1] ?? '');
    if (fields.length < 2) continue;
    const name = (fields[0] ?? '').replace(/\.exe$/iu, '');
    const pid = Number.parseInt(fields[1] ?? '', 10);
    if (!name || !Number.isFinite(pid)) continue;
    if (PROTECTED_PROCESSES.has(name.toLowerCase())) continue;
    rows.push({ name, pid });
  }
  return rows;
}

/**
 * Какая запущенная программа отзывается на сказанное имя, или ничего.
 *
 * Отделено от самого закрытия, потому что от ответа зависит, кто ведёт фразу
 * дальше: закрывать программу или отдавать сказанное агенту. Ничего не гасит и
 * ни о чём не спрашивает — только смотрит.
 */
async function resolveCloseTarget(spoken: string): Promise<string | null> {
  // The alias is what bridges «хром» to the process called chrome: the
  // transliteration of the spoken word is "hrom", which matches nothing.
  // На маке процесс зовётся как программа («Google Chrome»), а не как её
  // файл: к имени из таблицы добавляется имя программы мака.
  const таблица = aliasTarget(spoken);
  const searchable = [windowAlias(spoken), таблица, таблица ? macAppName(таблица) : null, spoken]
    .filter(Boolean)
    .join(' ');

  const running = await listRunningProcesses();
  const describe = (process: RunningProcess) => process.name;

  let found = chooseShortcut(searchable, running, describe);

  if (!found) {
    // The name a person uses is the game; the process belongs to its
    // launcher. «Закрой лигу» found nothing because what actually runs is
    // "Riot Client.exe" — but the shortcut for League lives in a folder called
    // "Riot Games", and that folder name is the missing link between the two.
    const shortcut = chooseShortcut(searchable, await listStartMenuShortcuts(), (item) => item.name);
    if (shortcut) {
      const vendor = shortcut.item.folder ?? '';
      console.log(`[jarvis] «${spoken}» -> ярлык «${shortcut.item.name}» в «${vendor}»`);
      found = chooseShortcut(`${shortcut.item.name} ${vendor}`, running, describe);
    }
  }

  // Every window of that program, not just the one that matched: a browser is
  // several processes and closing one of them achieves nothing.
  return found ? found.item.name : null;
}

async function closeApplication(
  spoken: string,
  target: string,
  force: boolean,
  session: VoiceSession,
  confirm: (summary: string) => Promise<boolean>,
): Promise<void> {
  if (process.platform === 'darwin') {
    await closeOnMac(spoken, target, force, session, confirm);
    return;
  }
  const image = `${target}.exe`;

  const kill = async (hard: boolean): Promise<boolean> => {
    const args = ['/IM', image, '/T'];
    if (hard) args.push('/F');
    try {
      await run('taskkill', args, { windowsHide: true });
      return true;
    } catch {
      return false;
    }
  };

  const forceAllowed = () =>
    confirm(tr(`Закрою ${target} принудительно, несохранённое в нём пропадёт.`, `I will force-close ${target}; unsaved work in it will be lost.`));

  if (force) {
    if (!(await forceAllowed())) {
      note('close', `не стал закрывать ${spoken}`);
      await session.speak(tr('Не закрываю.', 'Leaving it open.'));
      return;
    }
    const killed = await kill(true);
    console.log(`[jarvis] ${killed ? 'убил' : 'не смог убить'} ${target}`);
    note(killed ? 'close' : 'error', `${killed ? 'закрыл' : 'не смог закрыть'} ${spoken}`);
    await session.speak(killed ? tr(`Закрыл ${spoken}.`, `Closed ${spoken}.`) : tr(`Не смог закрыть ${spoken}.`, `Could not close ${spoken}.`));
    return;
  }

  await kill(false);
  if (!(await isRunning(image))) {
    console.log(`[jarvis] закрыл ${target}`);
    note('close', `закрыл ${spoken}`);
    await session.speak(tr(`Закрыл ${spoken}.`, `Closed ${spoken}.`));
    return;
  }

  // Asking politely does not work on games and launchers — Steam ignores the
  // close request entirely. Making the user say a second, harsher sentence for
  // something they already asked for is not an assistant. So offer to
  // escalate, except where forcing would throw away unsaved work.
  if (HOLDS_UNSAVED_WORK.has(target.toLowerCase())) {
    console.log(`[jarvis] ${target} не закрылся; там может быть несохранённое`);
    note('error', `не закрыл ${spoken}: там несохранённое`);
    await session.speak(tr(`${spoken} не закрывается — там несохранённое. Скажите «убей ${spoken}».`, `${spoken} will not close — it has unsaved work. Say "kill ${spoken}".`));
    return;
  }

  if (!(await forceAllowed())) {
    note('close', `${spoken} не закрылся, принудительно не стал`);
    await session.speak(tr(`${spoken} не закрылся. Оставляю как есть.`, `${spoken} did not close. Leaving it as is.`));
    return;
  }
  const killed = await kill(true);
  console.log(`[jarvis] ${killed ? 'закрыл принудительно' : 'не смог закрыть'} ${target}`);
  note(killed ? 'close' : 'error', `${killed ? 'закрыл' : 'не смог закрыть'} ${spoken}`);
  await session.speak(killed ? tr(`Закрыл ${spoken}.`, `Closed ${spoken}.`) : tr(`Не смог закрыть ${spoken}.`, `Could not close ${spoken}.`));
}

/**
 * Закрыть программу на маке: штатный выход, как Cmd+Q; принудительно — только
 * по «убей» и с согласия.
 *
 * Не вышла после штатной просьбы — почти всегда спрашивает «Сохранить?».
 * Предлагать тут принудительное, как на Windows, значило бы подсунуть человеку
 * потерю несохранённого вопросом «да или нет».
 */
async function closeOnMac(
  spoken: string,
  target: string,
  force: boolean,
  session: VoiceSession,
  confirm: (summary: string) => Promise<boolean>,
): Promise<void> {
  if (force) {
    const можно = await confirm(
      tr(`Закрою ${target} принудительно, несохранённое в нём пропадёт.`, `I will force-close ${target}; unsaved work in it will be lost.`),
    );
    if (!можно) {
      note('close', `не стал закрывать ${spoken}`);
      await session.speak(tr('Не закрываю.', 'Leaving it open.'));
      return;
    }
    const убита = await forceQuitMacApp(target);
    console.log(`[jarvis] ${убита ? 'закрыл принудительно' : 'не нашёл, что закрыть:'} ${target}`);
    note(убита ? 'close' : 'error', `${убита ? 'закрыл' : 'не смог закрыть'} ${spoken}`);
    await session.speak(убита ? tr(`Закрыл ${spoken}.`, `Closed ${spoken}.`) : tr(`Не смог закрыть ${spoken}.`, `Could not close ${spoken}.`));
    return;
  }

  let вышла = false;
  try {
    вышла = await quitAndWait(target);
  } catch (error) {
    console.error(`[jarvis] не удалось попросить ${target} выйти:`, error);
  }
  if (вышла) {
    console.log(`[jarvis] закрыл ${target}`);
    note('close', `закрыл ${spoken}`);
    await session.speak(tr(`Закрыл ${spoken}.`, `Closed ${spoken}.`));
    return;
  }
  console.log(`[jarvis] ${target} не вышел после штатной просьбы`);
  note('error', `не закрыл ${spoken}: не вышел`);
  await session.speak(
    tr(
      `${spoken} не закрылся — наверное, спрашивает, сохранить ли. Скажите «убей ${spoken}», если не нужно.`,
      `${spoken} did not close — it is probably asking whether to save. Say "kill ${spoken}" if you do not need it.`,
    ),
  );
}

/** Programs where a forced close can lose work the user has not saved. */
const HOLDS_UNSAVED_WORK = new Set([
  'winword', 'excel', 'powerpnt', 'notepad', 'notepad++', 'code', 'devenv',
  'photoshop', 'illustrator', 'blender', 'obs64',
]);

/** A cheap check, without the window titles the slow listing gathers. */
async function isRunning(image: string): Promise<boolean> {
  try {
    const { stdout } = await run('tasklist', ['/fi', `IMAGENAME eq ${image}`, '/fo', 'csv', '/nh'], {
      windowsHide: true,
    });
    return stdout.toLowerCase().includes(image.toLowerCase());
  } catch {
    return false;
  }
}

interface Shortcut {
  name: string;
  /** A file to start, or a Store/PWA identifier to hand to the shell. */
  target: string;
  kind: 'path' | 'aumid' | 'url';
  /** Present for shortcuts: the publisher folder, which links a game to its launcher. */
  folder?: string;
}

/**
 * Every program the Start menu knows about.
 *
 * Read once and kept, because the list changes only when something is
 * installed and scanning hundreds of files on each utterance would add a delay
 * to the one path that is supposed to be instant.
 */
let shortcutCache: Shortcut[] | null = null;
// Полон ли список в кэше. Неполный не кэшируем: магазин мог не ответить
// один раз, и запирать половину правды до перезапуска приложения незачем.
let списокПолон = false;

async function listStartMenuShortcuts(): Promise<Shortcut[]> {
  if (shortcutCache) return shortcutCache;
  // Один обход на всех: у моста была своя копия, и когда она расходилась
  // с той, по которой идёт проверка, проверка тихо проверяла не то.
  const итог = await listInstalledPrograms();
  списокПолон = итог.полный;
  if (итог.полный) shortcutCache = итог.programs;
  return итог.programs;
}

/** Был ли последний прочитанный список полным. */
function списокБылПолон(): boolean {
  return списокПолон;
}

/**
 * Starts a program and says what happened.
 *
 * `start` is a cmd builtin, so it is invoked through cmd deliberately — and
 * with the arguments passed as an array, never interpolated into a string, so
 * nothing the user said can become part of the command.
 */
async function launchApplication(
  target: string,
  spokenName: string,
  session: VoiceSession,
  kind: 'path' | 'aumid' | 'url' = 'path',
): Promise<void> {
  const started = Date.now();
  try {
    // На маке — `open`, и он дожидается ответа: до 27.09.2026 здесь на маке
    // звался cmd.exe, и «открой хром» кончался «Не смог открыть».
    if (process.platform === 'darwin') await launchOnMac(target, kind);
    else await new Promise<void>((resolve, reject) => {
      // A Store app is not a file: it is started through the shell's apps
      // folder by its identifier.
      // Three shapes, three ways in: a Store app by its identifier, a game or
      // deep link by its URL, a plain program by its file.
      // A Store app is started by its identifier through the shell's apps
      // folder. Everything else — a file, or a deep link like
      // "steam://rungameid/570" — is what `start` already knows how to open.
      const [command, args] =
        kind === 'aumid'
          ? ['explorer.exe', [`shell:AppsFolder\\${target}`]]
          : ['cmd.exe', ['/c', 'start', '', target]];
      const child = spawn(command as string, args as string[], {
        detached: true,
        stdio: 'ignore',
        windowsVerbatimArguments: false,
      });
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    });
    console.log(`[jarvis] запустил ${target} за ${Date.now() - started} мс`);
    note('launch', `открыл ${spokenName}`);
    await session.speak(tr(`Открываю ${spokenName}.`, `Opening ${spokenName}.`));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[jarvis] не удалось запустить ${target}: ${message}`);
    note('error', `не смог открыть ${spokenName}`);
    await session.speak(tr(`Не смог открыть ${spokenName}.`, `Could not open ${spokenName}.`));
  }
}

/**
 * Конфиг MCP, дающий агенту экран, мышь и файлы.
 *
 * Сам конфиг собирает `jarvis/desktop/mcpConfig.ts` — тот же, что зовёт живая
 * проверка агента. Здесь только журнал: включено, выключено или почему нет.
 */
function writeDesktopMcpConfig(outputDir?: string): string | undefined {
  const итог = writeDesktopMcpConfigFile({
    appRoot: APP_ROOT,
    dataDir: path.dirname(journalFile()),
    outputDir,
    language: settings().language,
  });
  if (итог.ok) {
    console.log(`[jarvis] управление экраном включено: ${итог.server}`);
    return итог.file;
  }
  if ('missing' in итог) {
    console.log(`[jarvis] управление экраном выключено: не найден ${итог.missing}`);
  } else {
    console.error('[jarvis] не удалось подготовить управление экраном:', итог.error);
  }
  return undefined;
}

/**
 * Конфиг MCP для разговора: тот же сервер, другая роль.
 *
 * Отдельной сборки нет нарочно: сервер тот же, что у рабочего стола, и
 * обновляется вместе со сборкой приложения. Роль читается из окружения, и сервер в
 * ней регистрирует только пять глаголов разговора — рабочих инструментов в
 * этом процессе нет вовсе, а не «есть, но запрещены».
 */
function writeTalkMcpConfig(bridgeDir: string): string | undefined {
  const server = resolveDesktopMcpLaunch({ appRoot: APP_ROOT });
  if (!server.ok) {
    console.log(`[jarvis] разговор без рычагов: не найден ${server.missing}`);
    return undefined;
  }

  try {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'jarvis-talk-'));
    const file = path.join(dir, 'talk.json');
    writeFileSync(
      file,
      JSON.stringify({
        mcpServers: {
          'jarvis-talk': {
            type: 'stdio',
            command: server.launch.command,
            args: server.launch.args,
            env: {
              ...server.launch.env,
              JARVIS_MCP_ROLE: 'talk',
              JARVIS_TALK_BRIDGE: bridgeDir,
              JARVIS_JOURNAL: journalFile(),
              JARVIS_NOTES: notesFile(),
              JARVIS_PLAN: planFile(),
            },
          },
        },
      }),
      'utf8',
    );
    console.log(`[jarvis] рычаги разговора: ${file}`);
    return file;
  } catch (error) {
    console.error('[jarvis] не удалось подготовить рычаги разговора:', error);
    return undefined;
  }
}

/**
 * Папка ассистента на рабочем столе.
 *
 * Одна известная папка вместо временных каталогов: человек находит результат
 * сам, без объяснений, где искать. Путь вычисляется здесь, а не в файле
 * запуска, потому что имя папки кириллическое, а `.cmd` читается в кодировке
 * консоли и русский текст в нём превращается в мусор.
 */
/**
 * Где живёт журнал действий.
 *
 * Рядом с остальными данными и под тем же корнем: контейнер приложения
 * перенаправляет запись в Roaming, и файл, положенный «куда привычно», молча
 * уезжает в другое место — на этом здесь уже один раз потеряли голос.
 */
function journalFile(): string {
  return path.join(PATHS.data, 'journal.json');
}

/**
 * Папка, в которой Джарвис живёт целиком.
 *
 * На уровень выше данных: там же его исходники, сборка и пусковые скрипты.
 * Агент получает её на чтение, чтобы на вопрос о себе отвечать по своим
 * файлам, а не по догадкам.
 */
/** Ящик правок: общий файл голосового моста и MCP-сервера. */
function notesFile(): string {
  return path.join(path.dirname(journalFile()), 'notes.json');
}

/** План работы: общий файл агента и окна. */
function planFile(): string {
  return path.join(path.dirname(journalFile()), 'plan.json');
}

/**
 * Папка с разбором прогонов.
 *
 * Рядом с журналом действий, но отдельной папкой: там одна строка на событие
 * для человека, здесь — полный ход работы для разбора, по файлу на задачу.
 */
function runsDir(): string {
  return path.join(path.dirname(journalFile()), 'runs');
}

function jarvisHome(): string {
  return PATHS.home;
}

function openJournal(): JournalStore {
  const file = journalFile();
  console.log(`[jarvis] журнал действий: ${file}`);
  return new JournalStore(file);
}

function ensureOutputDir(): string | undefined {
  try {
    const dir =
      settings().outputDir ||
      jarvisOutputDir(process.env, app.getPath('desktop'), settings().language === 'en' ? 'Jarvis' : 'Джарвис');
    mkdirSync(dir, { recursive: true });
    // Разделы заводятся сразу: размеченная папка понятнее пустой, и агенту не
    // приходится гадать, куда класть — раздел уже существует.
    for (const section of OUTPUT_SECTIONS) {
      mkdirSync(sectionDir(dir, section), { recursive: true });
    }
    console.log(`[jarvis] папка для файлов: ${dir}`);
    return dir;
  } catch (error) {
    console.error('[jarvis] не удалось создать папку для файлов:', error);
    return undefined;
  }
}

/**
 * Раскладывает по разделам то, что агент бросил в корень папки результатов, и
 * возвращает изменения уже с новыми путями: назвать человеку надо то место,
 * где файл лежит сейчас, а не где его оставила модель.
 */
async function tidyAgentFiles(
  changes: readonly BackendFileChange[],
  outputDir: string | undefined,
): Promise<BackendFileChange[]> {
  if (!outputDir) return [...changes];
  try {
    const moves = await tidyOutput(
      outputDir,
      changes.filter((change) => change.action !== 'deleted').map((change) => change.path),
    );
    for (const [from, to] of moves) console.log(`[jarvis] разложил: ${from} → ${to}`);
    return changes.map((change) => ({ ...change, path: moves.get(change.path) ?? change.path }));
  } catch (error) {
    // Беспорядок в папке — не повод потерять ответ человеку.
    console.error('[jarvis] не удалось разложить файлы по разделам:', error);
    return [...changes];
  }
}

function toFloat32(samples: Float32Array | ArrayBuffer | number[]): Float32Array {
  if (samples instanceof Float32Array) return samples;
  if (samples instanceof ArrayBuffer) return new Float32Array(samples);
  return Float32Array.from(samples);
}

async function createAudioWindow(): Promise<BrowserWindow> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'jarvis-audio-'));
  const pagePath = path.join(dir, 'audio.html');
  writeFileSync(pagePath, buildAudioBridgeHtml(), 'utf8');

  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      sandbox: false,
    },
  });

  // The page is generated by this file and loaded from disk, so the only
  // request that can reach this handler is our own microphone request.
  window.webContents.session.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission === 'media' || permission === 'display-capture');
  });
  // Лекция в Zoom: звук компьютера — петлёй вывода (Windows; macOS с 14.2 —
  // `systemAudio.ts`). Картинку экрана окно звука тут же гасит, ему нужен
  // только звук. Где петли нет — отдаём экран без звука, и окно честно скажет,
  // что звука компьютера не получило, и перейдёт на микрофон.
  window.webContents.session.setDisplayMediaRequestHandler((_request, callback) => {
    desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } })
      .then((sources) => {
        const screen = sources[0];
        if (!screen) return callback({});
        callback(displayMediaGrant(screen));
      })
      .catch(() => callback({}));
  });

  // Почему здесь прибор, а не просто попытка ещё раз.
  //
  // Первая попытка запуска голоса падает с `ERR_FAILED (-2)` и поднимается со
  // второй - замерено 3 раза из 3 на Windows. Три секунды при каждом старте, а
  // причина неизвестна: `loadFile` отдаёт только код. Гадать дальше нечем,
  // поэтому окно само рассказывает, что именно не вышло: код, описание, адрес
  // и размер файла на диске в этот момент. Пустой файл, пропавший файл и отказ
  // в доступе - разные болезни, и лечатся они по-разному.
  window.webContents.on('did-fail-load', (_event, code, description, url, mainFrame) => {
    let size = -1;
    try {
      size = statSync(pagePath).size;
    } catch {
      size = -1;
    }
    console.error(
      `[voice] окно звука не загрузилось: код ${code} (${description}), адрес ${url}, ` +
        `главный кадр: ${mainFrame ? 'да' : 'нет'}, файл на диске: ${size} Б`,
    );
  });

  const ready = new Promise<void>((resolve) => {
    ipcMain.once(AUDIO_BRIDGE_CHANNELS.ready, () => resolve());
  });
  await window.loadFile(pagePath);
  await ready;
  return window;
}

/**
 * Один рот на двоих.
 *
 * Речь выстроена в очередь, и это не украшение. Окно звука на новую фразу
 * **обрывает** текущую: `player.pause()` в обработчике. Пока говорил один
 * поток, обрывать было нечего. Теперь говорят двое — работа и разговор, — и
 * без очереди человек слышал бы половину фразы и начало следующей.
 *
 * Очередь ждёт конца ЗВУЧАНИЯ, а не конца синтеза: окно присылает
 * «отзвучало» с меткой фразы. Заодно чинится давняя мелочь — окно слушания
 * отсчитывалось от конца синтеза, то есть открывалось, пока Джарвис ещё
 * говорил.
 *
 * «Тишина» и «стоп» очередь не тормозят, а **выбрасывают**: попросили
 * замолчать — значит и то, что ещё не прозвучало, уже не нужно.
 */
function createPlayback(audioWindow: BrowserWindow): SpeechPlayback & { dispose(): void } {
  let token = 0;
  // Прогретый синтезатор. Меняется вместе с голосом в настройках.
  let speaker: Speaker | null = null;
  const currentSpeaker = (): Speaker => {
    const voiceId = settings().voiceId;
    if (speaker?.voiceId !== voiceId) {
      speaker?.dispose();
      speaker = new Speaker(PATHS.voiceModels, voiceId);
    }
    return speaker;
  };
  /** Чем закончить фразу, которая звучит прямо сейчас. */
  let finish: ((forToken: number) => void) | null = null;
  /**
   * Сколько раз просили замолчать.
   *
   * Синтез длится заметно дольше нажатия, а `finish` появляется только ПОСЛЕ
   * него. Поэтому «стоп», сказанный во время синтеза, не отменял ничего:
   * `cut()` звал `finish?.()`, которого ещё нет, синтез спокойно доходил до
   * конца, и фраза звучала уже после просьбы замолчать. Остановка — красная
   * линия, она не может опаздывать на секунду.
   */
  let обрывов = 0;

  ipcMain.on(AUDIO_BRIDGE_CHANNELS.spoken, (_event, forToken: number) => {
    finish?.(forToken);
  });

  const playOnce = async (text: string): Promise<void> => {
    // Запоминается до синтеза: эхо возвращается, пока фраза ещё звучит.
    echoGuard.spoke(text);
    try {
      // Скорость — из настроек: её меняют голосом на ходу, поэтому читаем
      // при каждой фразе, а не запоминаем при запуске.
      const былоОбрывов = обрывов;
      const result = await currentSpeaker().say(text, settings().speechSpeed);
      // Пока синтезировали, могли попросить замолчать.
      if (обрывов !== былоОбрывов) return;
      if (audioWindow.isDestroyed()) return;

      token += 1;
      const mine = token;
      await new Promise<void>((resolve) => {
        // Срок — на случай, если окно не отзовётся вовсе: молчащая очередь
        // хуже наложившихся фраз, потому что она молчит навсегда.
        const timer = setTimeout(() => finish?.(mine), wavDurationMs(result.wav) + 3_000);
        timer.unref?.();
        finish = (forToken: number) => {
          if (forToken !== mine) return;
          clearTimeout(timer);
          finish = null;
          resolve();
        };
        audioWindow.webContents.send(AUDIO_BRIDGE_CHANNELS.speak, {
          token: mine,
          data: result.wav.toString('base64'),
          // Громкость едет вместе со звуком: её меняют голосом на ходу.
          volume: settings().speechVolume,
        });
      });
    } catch (error) {
      console.error('[jarvis] синтез речи не удался:', error);
    }
  };

  const queue = new SpeechQueue({
    say: playOnce,
    cut: () => {
      обрывов += 1;
      // Фраза, которую сейчас оборвут, обязана закончиться и здесь — иначе
      // очередь останется ждать «отзвучало», которого уже не будет.
      finish?.(token);
      if (!audioWindow.isDestroyed()) {
        audioWindow.webContents.send(AUDIO_BRIDGE_CHANNELS.stopSpeaking);
      }
    },
  });

  return {
    speak: (text: string) => queue.speak(text),
    stop: () => queue.stop(),
    isSpeaking: () => queue.isSpeaking(),
    dispose: () => {
      queue.stop();
      speaker?.dispose();
      speaker = null;
      ipcMain.removeAllListeners(AUDIO_BRIDGE_CHANNELS.spoken);
    },
  };
}

/**
 * Сколько звучит WAV, по его же заголовку.
 *
 * Нужно только как срок ожидания: если окно звука не отзовётся, очередь не
 * должна встать навсегда. Точность здесь не важна, поэтому и разбора никакого
 * нет — байты на скорость потока.
 */
function wavDurationMs(wav: Buffer): number {
  try {
    const byteRate = wav.readUInt32LE(28);
    if (!byteRate) return 10_000;
    const ms = ((wav.length - 44) / byteRate) * 1000;
    return Math.min(Math.max(ms, 500), 120_000);
  } catch {
    return 10_000;
  }
}

function createPushToTalkCapture(audioWindow: BrowserWindow): AudioCapture {
  let capturing = false;
  return {
    start() {
      capturing = true;
      audioWindow.webContents.send(AUDIO_BRIDGE_CHANNELS.startPush);
    },
    async stop() {
      if (!capturing) return null;
      capturing = false;
      const recorded = new Promise<RecordedAudio | null>((resolve) => {
        ipcMain.once(AUDIO_BRIDGE_CHANNELS.pushResult, (_event, payload: RecordedAudio | null) => {
          resolve(payload);
        });
      });
      audioWindow.webContents.send(AUDIO_BRIDGE_CHANNELS.stopPush);
      const payload = await recorded;
      if (!payload) return null;
      return { samples: toFloat32(payload.samples), sampleRate: payload.sampleRate };
    },
    isCapturing: () => capturing,
  };
}

/**
 * `globalShortcut` reports a press but never a release, so hold-to-talk is not
 * available through it. A press-to-start / press-to-stop toggle is, and it
 * drives the same two session methods.
 */
/**
 * Немой режим.
 *
 * Выключает и уши, и голос: микрофон перестаёт слушать, начатая фраза
 * обрывается на полуслове. Это то, что нужно, когда в комнате начался разговор
 * не с ним или пошла запись.
 *
 * Состояние обязано быть видно. Замолчавший помощник, выглядящий как
 * слушающий, — ловушка: человек говорит в пустоту и считает, что его
 * игнорируют.
 */
/** Управление немым режимом: кто угодно может вернуть слух. */
interface НемойРежим {
  /** Переключить. Возвращает новое состояние. */
  toggle(): boolean;
  state(): { muted: boolean; secondsLeft: number };
}

function registerSelfMute(
  session: VoiceSession,
  audioWindow: BrowserWindow,
  overlay: StatusOverlay,
  setMuted: (value: boolean) => void,
): НемойРежим {
  let muted = false;
  let вернуть: NodeJS.Timeout | null = null;
  let вернётсяВ = 0;

  const слушать = (): void => {
    try {
      audioWindow.webContents.send(AUDIO_BRIDGE_CHANNELS.startAmbient);
    } catch {
      // Окно захвата могло упасть — режим всё равно выключается.
    }
  };

  const включить = (сам: boolean): void => {
    muted = false;
    setMuted(false);
    if (вернуть) {
      clearTimeout(вернуть);
      вернуть = null;
    }
    вернётсяВ = 0;
    слушать();
    console.log(`[jarvis] немой режим выключен${сам ? ' (по времени)' : ''}`);
    overlay.note(session.status, tr('Слушаю снова', 'Listening again'));
    void session.speak(
      открытыйВопрос ? `${tr('Слушаю.', 'Listening.')} ${открытыйВопрос}` : tr('Слушаю.', 'Listening.'),
    );
  };

  const выключить = (): void => {
    muted = true;
    setMuted(true);
    вернётсяВ = Date.now() + MUTE_MINUTES * 60_000;

    // Немота возвращается сама.
    //
    // Раньше она была вечной, а выключалась только сочетанием клавиш — и это
    // тупик для того, кто до клавиатуры дотянуться не может. Таймер убирает
    // тупик совсем: что бы ни случилось, через пять минут Джарвис снова
    // слышит.
    if (вернуть) clearTimeout(вернуть);
    вернуть = setTimeout(() => включить(true), MUTE_MINUTES * 60_000);
    вернуть.unref?.();

    // Сказать надо ДО того, как замолчать, и дождаться.
    //
    // Первая попытка делала наоборот: фраза начиналась, и тут же `sleep()`
    // обрывал воспроизведение — человек не слышал ничего, то есть ровно то,
    // что и чинилось. Человек смотрит не на индикатор, а в свою работу, и за
    // вечер трижды решал, что Джарвис сломался, а тот просто не слышал.
    void (async () => {
      await session.speak(
        tr(
          `Микрофон выключен на ${MUTE_MINUTES} минут. Потом включу сам.`,
          `Microphone off for ${MUTE_MINUTES} minutes. I will switch it back on.`,
        ),
      );
      session.sleep();
      try {
        audioWindow.webContents.send(AUDIO_BRIDGE_CHANNELS.stopAmbient);
      } catch {
        // Окно захвата могло упасть — режим всё равно включается.
      }
      console.log('[jarvis] немой режим включён');
    })();
  };

  const toggle = (): boolean => {
    if (muted) включить(false);
    else выключить();
    return muted;
  };

  const registered = globalShortcut.register(MUTE_ACCELERATOR, toggle);
  if (!registered) {
    console.error(`[jarvis] не удалось занять ${MUTE_ACCELERATOR} — сочетание занято.`);
  } else {
    console.log(`[jarvis] ${MUTE_ACCELERATOR}: выключить и включить микрофон.`);
  }

  return {
    toggle,
    state: () => ({
      muted,
      secondsLeft: muted ? Math.max(0, Math.ceil((вернётсяВ - Date.now()) / 1000)) : 0,
    }),
  };
}

function registerPushToTalk(session: VoiceSession): void {
  let listening = false;

  const registered = globalShortcut.register(PUSH_TO_TALK_ACCELERATOR, () => {
    void (async () => {
      if (!listening) {
        listening = true;
        await session.pressPushToTalk();
        return;
      }
      listening = false;
      const turn = await session.releasePushToTalk();
      if (turn) console.log(`[jarvis] ход: ${turn.kind}`);
    })();
  });

  if (!registered) {
    console.error(
      `[jarvis] не удалось занять ${PUSH_TO_TALK_ACCELERATOR} — сочетание уже занято другой программой.`,
    );
    return;
  }
  console.log(`[jarvis] ${PUSH_TO_TALK_ACCELERATOR}: нажмите, говорите, нажмите ещё раз.`);
}

/**
 * Asks permission out loud and listens for the answer.
 *
 * A dialog with buttons was the wrong shape for this assistant: the person it
 * is built for may have no hand free for the mouse, and a confirmation they
 * cannot give is a task that never runs.
 *
 * Silence is refusal. Waiting forever would strand the task, and assuming
 * consent from a missing answer is exactly what a confirmation exists to
 * prevent.
 */
async function askForApproval(
  summary: string,
  session: VoiceSession,
  hold: (waiter: ((answer: 'yes' | 'no') => void) | null) => void,
): Promise<boolean> {
  const question = `${summary} ${tr('Разрешаете?', 'Allow it?')}`;
  console.log(`[jarvis] спрашиваю разрешение: ${summary}`);

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const закрыть = (): void => {
      settled = true;
      перестатьЖдать();
      hold(null);
      if (открытыйВопрос === question) открытыйВопрос = null;
    };
    const finish = (answer: 'yes' | 'no') => {
      if (settled) return;
      закрыть();
      session.keepAwake();
      resolve(answer === 'yes');
    };

    // 45 секунд, в которые Джарвис слышит: выключенный микрофон — не молчание.
    const перестатьЖдать = ждатьОтвета({
      ждатьМс: 45_000,
      слышу: () => !muted,
      истекло: () => {
        if (settled) return;
        закрыть();
        console.log('[jarvis] ответа не дождался — считаю отказом');
        void session.speak(tr('Не дождался ответа, отменяю.', 'No answer, cancelling.'));
        resolve(false);
      },
    });

    открытыйВопрос = question;
    hold(finish);
    session.keepAwake();
    void session.speak(question);
  });
}

app.on('will-quit', () => {
  active?.dispose();
  // Живые сессии агента — отдельные процессы, и сами они не уйдут.
  jarvisRef?.dispose();
});
