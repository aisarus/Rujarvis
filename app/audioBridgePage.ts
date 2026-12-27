/**
 * The page that owns the microphone.
 *
 * Electron only hands out `getUserMedia` inside a renderer, so the voice loop
 * needs one page even though nothing about it is visible. It stays hidden, it
 * is generated at runtime rather than shipped as an asset (nothing to copy in
 * the build), and it does exactly three things: capture, segment, play.
 *
 * Segmentation lives here on purpose. Shipping every 4096-sample buffer across
 * the IPC boundary so the main process can measure loudness would put a
 * process hop in the middle of a hot loop; deciding "this was an utterance"
 * next to the audio is both cheaper and simpler.
 */

export const AUDIO_BRIDGE_CHANNELS = {
  ready: 'jarvis-audio:ready',
  error: 'jarvis-audio:error',
  utterance: 'jarvis-audio:utterance',
  speechStarted: 'jarvis-audio:speech-started',
  pushResult: 'jarvis-audio:push-result',
  startAmbient: 'jarvis-audio:start-ambient',
  /** Режим лекции: сплошная запись и свой набор обработки звука. */
  lecture: 'jarvis-audio:lecture',
  /** Звук лекции — сплошь, по секунде, тишину тоже. */
  lectureAudio: 'jarvis-audio:lecture-audio',
  /** Звук компьютера для лекции в Zoom: взят или нет (и тогда — с микрофона). */
  lectureSource: 'jarvis-audio:lecture-source',
  /**
   * Раскрыть звук или видео — это умеет только Chromium. Либо файл целиком
   * (`path`), либо уже вырезанный кусок (`bytes`, см. mediaSlices.ts).
   */
  decodeFile: 'jarvis-audio:decode-file',
  /** Раскрытый звук — поминутно, одним каналом; последним — «готово» или ошибка. */
  decoded: 'jarvis-audio:decoded',
  stopAmbient: 'jarvis-audio:stop-ambient',
  startPush: 'jarvis-audio:start-push',
  stopPush: 'jarvis-audio:stop-push',
  speak: 'jarvis-audio:speak',
  stopSpeaking: 'jarvis-audio:stop-speaking',
  /**
   * Фраза отзвучала.
   *
   * Без этого «сказал» означало бы «синтезировал»: окно проигрывает звук само
   * и о конце не сообщает. Пока говорил один поток, это сходило с рук. Теперь
   * говорят двое — разговор и работа, — и вторая фраза обрывала бы первую на
   * полуслове.
   */
  spoken: 'jarvis-audio:spoken',
} as const;

/** 16 kHz is what the recogniser wants, so ask the browser for it directly. */
const TARGET_SAMPLE_RATE = 16_000;

/** Обработка звука Chromium: что включено для команд и что — для лекции. */
export interface AudioProcessing {
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
}

export const COMMAND_PROCESSING: AudioProcessing = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };

/**
 * Лекция — без шумо- и эхоподавления, с автоусилением.
 *
 * Замер «зала» 30.09.2026 (`pnpm jarvis:lecture-room`): та же лекция через
 * обработку Chromium, как для команд, — 8% ошибок распознавания против 2% у
 * сырого звука уже в тихой комнате. Шумоподавление настроено на голос в
 * полуметре и срезает далёкого лектора так, что вернуть нельзя. Автоусиление
 * безвредно (1%) и нужно: тихий лектор иначе тонет в пороге речи.
 */
export const LECTURE_PROCESSING: AudioProcessing = { echoCancellation: false, noiseSuppression: false, autoGainControl: true };

export function buildAudioBridgeHtml(): string {
  return `<!doctype html>
<html lang="ru">
<head><meta charset="utf-8"><title>Jarvis audio</title></head>
<body>
<script>
const { ipcRenderer } = require('electron');

const CH = ${JSON.stringify(AUDIO_BRIDGE_CHANNELS)};
const IS_MAC = ${JSON.stringify(process.platform === 'darwin')};
const TARGET_SAMPLE_RATE = ${TARGET_SAMPLE_RATE};

// Tuned by ear on a laptop mic: quiet enough to catch a normal speaking voice
// across a desk, loud enough that fan noise alone never opens an utterance.
// Raised after a live run: at 0.012 an ordinary room produced an utterance
// every few seconds, each costing ~10 s of recognition, and real speech ended
// up queued behind the noise.
const SPEECH_RMS = 0.022;
// Barge-in needs a clearly louder signal than mere speech detection. Echo
// cancellation removes most of the assistant's own voice from the microphone,
// but not all of it, and an assistant that interrupts itself is worse than one
// that cannot be interrupted.
const BARGE_IN_FACTOR = 2.5;
// Перебивание — это речь, а не любой громкий звук.
//
// Кусок звука здесь 256 мс, и раньше хватало одного громкого куска. Щелчок
// клавиши у микрофона ноутбука такой кусок перекрывает: Ctrl+M и Ctrl+Space
// обрывали Джарвиса на полуслове, и выключение микрофона съедало даже
// собственное «Микрофон выключен» (живой журнал 28.09.2026). Щелчок длится
// десятки миллисекунд, слог — сотню и больше: считаем, сколько кадров по 16 мс
// подряд было громче порога перебивания.
const BARGE_IN_MIN_MS = 120;
const BARGE_IN_FRAME_MS = 16;
const SILENCE_MS_TO_CLOSE = 700;
const MIN_SPEECH_MS = 400;
// Потолок длины записи.
//
// В него упираются три процента реплик — и это самые длинные: двадцать слов
// против пяти у обычных. Длинная просьба обрывалась ровно посередине:
// «Сделай вместо зеленой сферы мультяшную красивую разноцветную» уходило
// задачей, а «космическую ракету в стиле Бруно Симон» приезжало отдельно.
// Человек сказал об этом прямо: «длинные реплики тоже плохо регает».
//
// Лечится это не потолком, а склейкой: вместе с записью уходит причина её
// закрытия, и оборванная мысль ждёт продолжения (jarvis/voice/turn.ts).
// Поднимать потолок было бы хуже — запись закрывается по потолку как раз
// тогда, когда в комнате шум или музыка и тишины не наступает вовсе, и любая
// команда в этот момент ждала бы вдвое дольше.
const MAX_UTTERANCE_MS = 15000;
// Режим лекции: звук идёт в конспект СПЛОШЬ, отдельно от фраз для команд.
//
// Раньше лекция шла теми же фразами, что и команды, только с порогом мягче:
// тишина между фразами выбрасывалась, и минута в расшифровке расходилась с
// минутой в записи, а тихого лектора порог мог не пропустить вовсе. Теперь
// каждая секунда уходит в конспект, а фразы режутся по-прежнему — для команд
// («Джарвис, закончи конспект») и с прежним порогом: человек у ноутбука
// громче лектора, и лишние куски из аудитории слуху команд ни к чему.
//
// Обработку звука для лекции задаёт главный процесс: шумоподавление,
// настроенное на голос в полуметре, съедает далёкого лектора, и вернуть
// срезанное потом нельзя.
let lecture = false;
const commandProcessing = ${JSON.stringify(COMMAND_PROCESSING)};
let lectureProcessing = commandProcessing;
let lectureBlock = [];
let lectureSamples = 0;
// Откуда звук лекции: 'mic' — аудитория, 'system' — Zoom, голос лектора из
// колонок. Звук компьютера берётся отдельным конвейером: микрофон при этом
// остаётся в режиме команд — слушает «стоп» и «закончи конспект», но в запись
// не попадает.
let lectureSource = 'mic';
let systemStream = null;
let systemContext = null;
let systemProcessor = null;
let systemBlock = [];
let systemSamples = 0;

function speechThreshold() {
  return SPEECH_RMS;
}

function sendSystemBlock() {
  if (systemSamples === 0 || !systemContext) return;
  const out = new Float32Array(systemSamples);
  let at = 0;
  for (const part of systemBlock) { out.set(part, at); at += part.length; }
  systemBlock = [];
  systemSamples = 0;
  ipcRenderer.send(CH.lectureAudio, { sampleRate: systemContext.sampleRate, samples: out, source: 'system' });
}

function stopSystemCapture() {
  try {
    if (systemProcessor) { systemProcessor.onaudioprocess = null; systemProcessor.disconnect(); }
    if (systemStream) systemStream.getTracks().forEach(function (track) { track.onended = null; track.stop(); });
    if (systemContext) systemContext.close();
  } catch (error) {
    // Разобрать сломанный конвейер можно и с ошибкой.
  }
  systemStream = null;
  systemContext = null;
  systemProcessor = null;
  systemBlock = [];
  systemSamples = 0;
}

// Звук компьютера: getDisplayMedia с петлёй, которую отдаёт главный процесс
// (setDisplayMediaRequestHandler, audio: 'loopback'). Картинка экрана не нужна —
// её дорожку гасим сразу.
async function startSystemCapture() {
  stopSystemCapture();
  const got = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
  got.getVideoTracks().forEach(function (track) { track.stop(); });
  const tracks = got.getAudioTracks().filter(function (track) { return track.readyState === 'live'; });
  if (tracks.length === 0) {
    // macOS без разрешения отдаёт дорожку уже оконченной и молча: ни ошибки,
    // ни звука. Человеку — какое разрешение включить.
    const ended = got.getAudioTracks().length > 0;
    got.getTracks().forEach(function (track) { track.stop(); });
    throw new Error(ended && IS_MAC
      ? 'macOS не дала звук компьютера — включите Electron в «Системные настройки → Конфиденциальность и безопасность → Запись экрана и системного звука» и откройте Rujarvis заново'
      : 'система не отдала звук компьютера');
  }
  systemStream = got;
  systemContext = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
  const input = systemContext.createMediaStreamSource(new MediaStream(tracks));
  // Один вход: стерео сводится в моно самим узлом.
  systemProcessor = systemContext.createScriptProcessor(4096, 1, 1);
  systemProcessor.onaudioprocess = function (event) {
    if (!lecture || lectureSource !== 'system') return;
    const data = event.inputBuffer.getChannelData(0);
    const copy = new Float32Array(data.length);
    copy.set(data);
    systemBlock.push(copy);
    systemSamples += copy.length;
    if (systemSamples >= systemContext.sampleRate) sendSystemBlock();
  };
  input.connect(systemProcessor);
  const mute = systemContext.createGain();
  mute.gain.value = 0;
  systemProcessor.connect(mute);
  mute.connect(systemContext.destination);
  keepOutputAwake(systemContext);
  tracks.forEach(function (track) {
    track.onended = function () { fallBackToMicrophone('звук компьютера оборвался'); };
  });
}

// Звук компьютера взять не вышло или он оборвался — лекция не должна
// пропасть: дальше пишет микрофон (он слышит и колонки), а человеку сказано.
async function fallBackToMicrophone(reason) {
  if (!lecture || lectureSource !== 'system') return;
  sendSystemBlock();
  stopSystemCapture();
  lectureSource = 'mic';
  ipcRenderer.send(CH.lectureSource, { ok: false, error: reason });
  try {
    if (audioContext) await restartCapture('лекция с микрофона вместо звука компьютера');
    else await ensureCapture();
  } catch (error) {
    ipcRenderer.send(CH.error, String((error && error.message) || error));
  }
}

function sendLectureBlock() {
  if (lectureSamples === 0 || !audioContext) return;
  const out = new Float32Array(lectureSamples);
  let at = 0;
  for (const part of lectureBlock) { out.set(part, at); at += part.length; }
  lectureBlock = [];
  lectureSamples = 0;
  ipcRenderer.send(CH.lectureAudio, { sampleRate: audioContext.sampleRate, samples: out });
}

let audioContext = null;
let source = null;
let processor = null;
let stream = null;

let ambient = false;
let pushing = false;

let buffer = [];
let bufferedSamples = 0;
let speechSamples = 0;
let silenceSamples = 0;
let sawSpeech = false;
/** Сколько громких миллисекунд набралось подряд, пока перебивания не было. */
let bargeLoudMs = 0;
let bargeSent = false;

let player = null;
/** Метка фразы, которая звучит сейчас: по ней главный процесс узнаёт свою. */
let playerToken = null;
/** Чем закончить текущую фразу. Оборванная тоже обязана сказать «отзвучало». */
let playerDone = null;
let lastAudioAt = 0;
let restarting = false;

function samplesToMs(count) {
  return (count / audioContext.sampleRate) * 1000;
}

function msToSamples(ms) {
  return (ms / 1000) * audioContext.sampleRate;
}

function flatten() {
  const total = bufferedSamples;
  const out = new Float32Array(total);
  let offset = 0;
  for (const chunk of buffer) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function resetBuffer() {
  buffer = [];
  bufferedSamples = 0;
  speechSamples = 0;
  silenceSamples = 0;
  sawSpeech = false;
  bargeLoudMs = 0;
  bargeSent = false;
}

/** Сколько миллисекунд куска были громче порога — по кадрам BARGE_IN_FRAME_MS. */
function loudMs(input, threshold, sampleRate) {
  const frame = Math.max(1, Math.round((sampleRate * BARGE_IN_FRAME_MS) / 1000));
  let loudFrames = 0;
  for (let start = 0; start < input.length; start += frame) {
    const end = Math.min(input.length, start + frame);
    let sum = 0;
    for (let i = start; i < end; i += 1) sum += input[i] * input[i];
    if (Math.sqrt(sum / (end - start)) > threshold) loudFrames += 1;
  }
  return (loudFrames * frame * 1000) / sampleRate;
}

// closedBy говорит, почему запись закончилась: 'silence' — человек замолчал,
// 'length' — упёрлись в потолок, то есть он ещё говорил. Второе слышно только
// здесь, и раньше это знание выбрасывалось: мысль уходила задачей на середине
// фразы. Догадаться о том же по тексту нельзя — распознаватель не ставит даже
// точку в конце (проверено: ноль завершающих знаков на двадцати четырёх
// подряд идущих расшифровках).
//
// Обратных кавычек здесь быть не может: вся эта страница живёт внутри
// шаблонной строки, и одна такая кавычка обрывает её на середине.
function emit(channel, closedBy) {
  if (bufferedSamples === 0) {
    ipcRenderer.send(channel, null);
    resetBuffer();
    return;
  }
  // Electron's structured clone carries a Float32Array as-is, so the main
  // process gets samples it can hand straight to the recogniser.
  ipcRenderer.send(channel, {
    sampleRate: audioContext.sampleRate,
    samples: flatten(),
    closedBy: closedBy || 'silence',
    // Какая доля куска была речью, а не тишиной.
    //
    // Whisper обучен на субтитрах к видео и в тишине слышит их концовки:
    // «Субтитры делал DimaTorzok», «Смотрите продолжение в следующей серии».
    // Список таких фраз конечен, а Whisper нет. Настоящий признак не в словах,
    // а в звуке, и он известен только здесь.
    speechShare: bufferedSamples > 0 ? speechSamples / bufferedSamples : 0,
  });
  resetBuffer();
}

function onAudio(event) {
  lastAudioAt = Date.now();
  if (!ambient && !pushing && !lecture) return;

  const input = event.inputBuffer.getChannelData(0);
  const copy = new Float32Array(input.length);
  copy.set(input);

  if (lecture && lectureSource === 'mic') {
    lectureBlock.push(copy);
    lectureSamples += copy.length;
    // По секунде: не гонять через границу процессов каждые 256 мс.
    if (lectureSamples >= audioContext.sampleRate) sendLectureBlock();
  }
  if (!ambient && !pushing) return;

  let sum = 0;
  for (let i = 0; i < input.length; i += 1) sum += input[i] * input[i];
  const rms = Math.sqrt(sum / input.length);
  const loud = rms > speechThreshold();

  // Push-to-talk keeps everything between key down and key up: the user said
  // when to listen, so second-guessing them with a loudness gate only loses
  // the first syllable.
  if (pushing) {
    buffer.push(copy);
    bufferedSamples += copy.length;
    return;
  }

  // Interrupting is voice activity, not a word: waiting for "стоп" to be
  // recognised means waiting seconds, by which time the person has already
  // talked over the assistant. Speaking at all is the signal — но речь, а не
  // щелчок (см. BARGE_IN_MIN_MS). Громкий в целом кусок нужен, как и раньше:
  // так собственный голос из колонок не перебивает сам себя.
  if (!bargeSent) {
    const bargeThreshold = SPEECH_RMS * BARGE_IN_FACTOR;
    const loudHere = loudMs(input, bargeThreshold, audioContext.sampleRate);
    bargeLoudMs = loudHere > 0 ? bargeLoudMs + loudHere : 0;
    if (rms > bargeThreshold && bargeLoudMs >= BARGE_IN_MIN_MS) {
      ipcRenderer.send(CH.speechStarted);
      bargeSent = true;
    }
  }

  if (loud) {
    sawSpeech = true;
    speechSamples += copy.length;
    silenceSamples = 0;
  } else if (!sawSpeech) {
    // Nothing has been said yet — keep a short pre-roll so the opening
    // consonant survives, and drop the rest.
    buffer.push(copy);
    bufferedSamples += copy.length;
    while (bufferedSamples > msToSamples(300)) {
      const dropped = buffer.shift();
      bufferedSamples -= dropped.length;
    }
    return;
  } else {
    silenceSamples += copy.length;
  }

  buffer.push(copy);
  bufferedSamples += copy.length;

  const closedBySilence =
    sawSpeech &&
    samplesToMs(silenceSamples) >= SILENCE_MS_TO_CLOSE &&
    samplesToMs(speechSamples) >= MIN_SPEECH_MS;

  // Короткий всплеск — это не речь, и запирать им запись нельзя.
  //
  // Щелчок или стук по столу короче MIN_SPEECH_MS поднимал sawSpeech, после
  // чего закрытие по тишине не срабатывало НИКОГДА: речи меньше 400 мс.
  // Запись росла до потолка и уходила с пометкой «length», а это для
  // turn.ts значит «человек ещё говорит» — следующую настоящую фразу он
  // приклеивал к пятнадцати секундам тишины, на которой Whisper выдумывает
  // субтитры. Забываем такой всплеск и слушаем дальше.
  const falseStart =
    sawSpeech &&
    samplesToMs(silenceSamples) >= SILENCE_MS_TO_CLOSE &&
    samplesToMs(speechSamples) < MIN_SPEECH_MS;
  if (falseStart) {
    resetBuffer();
    return;
  }

  const closedByLength = samplesToMs(bufferedSamples) >= MAX_UTTERANCE_MS;

  if (closedBySilence || closedByLength) {
    emit(CH.utterance, closedBySilence ? 'silence' : 'length');
  }
}

/**
 * Takes the microphone again after something else took it away.
 *
 * Launching a game does exactly that: Dota grabbed the audio device and the
 * capture stopped dead — eighty seconds without a single buffer, not even
 * noise — while the assistant went on believing it was listening.
 */
// Когда в последний раз жаловались, что микрофона нет.
//
// Сторож пробует каждые две секунды, а Дота держит устройство минутами:
// без этого счётчика человек получил бы тридцать одинаковых строк в минуту
// и перестал бы читать их вовсе. Жалуемся на первый отказ и потом раз в
// полминуты.
let lastComplaintAt = 0;
const COMPLAIN_EVERY_MS = 30_000;

// Отпустить микрофон совсем: устройство закрыто, значок микрофона гаснет.
async function stopCapture() {
  try {
    if (processor) { processor.onaudioprocess = null; processor.disconnect(); }
    if (source) source.disconnect();
    if (stream) stream.getTracks().forEach(function (track) { track.stop(); });
    if (audioContext) await audioContext.close();
  } catch (error) {
    // Tearing down a broken pipeline is allowed to fail; taking a new one is not.
  }
  audioContext = null;
  source = null;
  processor = null;
  stream = null;
  resetBuffer();
}

// Пока микрофон брали, лекция могла кончиться — тогда отпустить его больше некому.
async function releaseIfIdle() {
  if (!ambient && !pushing && !lecture) await stopCapture();
}

async function restartCapture(reason) {
  if (restarting) return;
  restarting = true;
  await stopCapture();

  try {
    await ensureCapture();
    lastAudioAt = Date.now();
    lastComplaintAt = 0;
    ipcRenderer.send(CH.error, 'микрофон взят заново: ' + reason);
    await releaseIfIdle();
  } catch (error) {
    const now = Date.now();
    if (now - lastComplaintAt >= COMPLAIN_EVERY_MS) {
      lastComplaintAt = now;
      ipcRenderer.send(CH.error, 'не удалось вернуть микрофон: ' + String((error && error.message) || error));
    }
  } finally {
    restarting = false;
  }
}

// A stream that stops delivering is the only reliable signal: an ended track
// does not always fire, and a device change does not always end the track.
setInterval(function () {
  if (restarting) return;
  if (!ambient && !pushing && !lecture) return;
  // Сторож пробует СНОВА, пока слушание включено.
  //
  // Раньше он выходил по пустому audioContext, а неудачный перезапуск оставлял
  // его пустым: одна занятая Дотой звуковая карта — и помощник глох до
  // перезапуска приложения, хотя это ровно та беда, от которой сторож и
  // написан.
  if (!audioContext) {
    restartCapture('микрофона нет, пробую снова');
    return;
  }
  if (Date.now() - lastAudioAt > 5000) restartCapture('звук перестал поступать');
}, 2000);

let capturePromise = null;

async function ensureCapture() {
  if (audioContext) return;
  // Один подъём на всех.
  //
  // Проверка выше стоит ДО ожидания микрофона: startAmbient и startPush,
  // пришедшие подряд, оба её проходили и заводили по своему конвейеру.
  // Второй перезаписывал ссылки, но первый продолжал слать куски — в буфер
  // попадало всё дважды, а первый поток не закрывался уже никогда.
  if (capturePromise) return capturePromise;
  capturePromise = raiseCapture().finally(function () { capturePromise = null; });
  return capturePromise;
}

// После тридцати секунд полной тишины на выходе Chromium ведёт контекст не по
// часам звукового устройства, а по таймеру. На маке, а иногда и на Windows, он
// отстаёт, и треть звука микрофона пропадает. Неслышный не-ноль держит устройство.
// Для команд — только на маке: на Windows открытый выход мог бы не дать
// компьютеру заснуть, а терял он звук там лишь изредка.
function keepOutputAwake(context) {
  const whisper = context.createConstantSource();
  whisper.offset.value = 1e-8;
  whisper.connect(context.destination);
  whisper.start();
}

async function raiseCapture() {
  const processing = lecture ? lectureProcessing : commandProcessing;
  stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: processing.echoCancellation,
      noiseSuppression: processing.noiseSuppression,
      autoGainControl: processing.autoGainControl,
    },
  });
  // Что Chromium включил НА САМОМ ДЕЛЕ — в журнал: «попросили выключить» ещё
  // не значит «выключено».
  const settings = stream.getAudioTracks()[0] && stream.getAudioTracks()[0].getSettings();
  if (settings) {
    ipcRenderer.send(CH.error, 'микрофон: ' + (lecture ? 'лекция' : 'команды') +
      ', эхо ' + settings.echoCancellation + ', шум ' + settings.noiseSuppression + ', усиление ' + settings.autoGainControl);
  }
  stream.getAudioTracks().forEach(function (track) {
    track.onended = function () { restartCapture('поток микрофона оборван'); };
  });
  navigator.mediaDevices.ondevicechange = function () {
    restartCapture('сменилось звуковое устройство');
  };

  audioContext = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
  source = audioContext.createMediaStreamSource(stream);
  processor = audioContext.createScriptProcessor(4096, 1, 1);
  processor.onaudioprocess = onAudio;
  source.connect(processor);
  // ScriptProcessor only runs while connected to the graph; a zero-gain node
  // keeps it alive without putting the microphone into the speakers.
  const mute = audioContext.createGain();
  mute.gain.value = 0;
  processor.connect(mute);
  mute.connect(audioContext.destination);
  if (lecture || IS_MAC) keepOutputAwake(audioContext);
  lastAudioAt = Date.now();
}

ipcRenderer.on(CH.lecture, async (_event, payload) => {
  const on = Boolean(payload && payload.on);
  const wanted = payload && payload.source === 'system' ? 'system' : 'mic';
  if (payload && payload.processing) lectureProcessing = payload.processing;
  if (on === lecture) return;
  const wasSystem = lectureSource === 'system';
  if (!on) { sendLectureBlock(); sendSystemBlock(); stopSystemCapture(); }
  lecture = on;
  lectureSource = on ? wanted : 'mic';
  lectureBlock = [];
  lectureSamples = 0;
  if (on && wanted === 'system') {
    // Микрофон не трогаем: он в режиме команд и в запись не идёт.
    try {
      await startSystemCapture();
      ipcRenderer.send(CH.lectureSource, { ok: true });
    } catch (error) {
      await fallBackToMicrophone(String((error && error.message) || error));
    }
    return;
  }
  // Лекция из Zoom кончилась — микрофон и так в режиме команд.
  if (!on && wasSystem) return;
  // Команды не слушаются (вариант «только конспекты») — лекция кончилась,
  // микрофон отпускаем совсем: держать его открытым между парами незачем, а
  // на маке горящий значок микрофона — честный вопрос «а меня слушают?».
  if (!on && !ambient && !pushing) {
    await stopCapture();
    return;
  }
  // Обработка задаётся при взятии микрофона — берём его заново с нужной.
  if (audioContext) await restartCapture(on ? 'режим лекции' : 'лекция кончилась');
  else if (on) {
    try { await ensureCapture(); await releaseIfIdle(); } catch (error) { ipcRenderer.send(CH.error, String((error && error.message) || error)); }
  }
});

// Файл или его кусок → звук одним каналом на 16 кГц. Раскрывает сам
// Chromium: mp3, m4a, видео — без внешних программ. Отдаём поминутно: даже
// кусок в пять минут через границу процессов лучше не таскать одним куском.
ipcRenderer.on(CH.decodeFile, async (_event, request) => {
  const id = request && request.id;
  try {
    const bytes = request.bytes ? request.bytes : require('fs').readFileSync(request.path);
    const whole = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
    const buffer = whole ? bytes.buffer : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const decoded = await new OfflineAudioContext(1, TARGET_SAMPLE_RATE, TARGET_SAMPLE_RATE).decodeAudioData(buffer);
    const channels = decoded.numberOfChannels;
    const part = decoded.sampleRate * 60;
    for (let at = 0; at < decoded.length; at += part) {
      const length = Math.min(part, decoded.length - at);
      const out = new Float32Array(length);
      for (let c = 0; c < channels; c += 1) {
        const data = decoded.getChannelData(c);
        for (let i = 0; i < length; i += 1) out[i] += data[at + i] / channels;
      }
      ipcRenderer.send(CH.decoded, { id, sampleRate: decoded.sampleRate, samples: out });
    }
    ipcRenderer.send(CH.decoded, { id, sampleRate: decoded.sampleRate, done: true });
  } catch (error) {
    ipcRenderer.send(CH.decoded, { id, error: String((error && error.message) || error) });
  }
});

ipcRenderer.on(CH.startAmbient, async () => {
  try {
    await ensureCapture();
    resetBuffer();
    ambient = true;
  } catch (error) {
    ipcRenderer.send(CH.error, String((error && error.message) || error));
  }
});

ipcRenderer.on(CH.stopAmbient, () => {
  ambient = false;
  resetBuffer();
});

ipcRenderer.on(CH.startPush, async () => {
  try {
    await ensureCapture();
    resetBuffer();
    pushing = true;
  } catch (error) {
    ipcRenderer.send(CH.error, String((error && error.message) || error));
  }
});

ipcRenderer.on(CH.stopPush, () => {
  pushing = false;
  emit(CH.pushResult);
});

ipcRenderer.on(CH.speak, (_event, payload) => {
  var token = payload && payload.token;
  try {
    // Прежняя фраза обязана закончиться, даже если её обрывают: иначе тот, кто
    // её ждёт, будет ждать до срока, а очередь — стоять.
    if (player) { player.pause(); player = null; }
    if (playerDone) playerDone();
    var audio = new Audio('data:audio/wav;base64,' + (payload && payload.data));
    // Громкость приходит с каждой фразой: её меняют голосом на ходу.
    // Нулевую не ставим никогда — молчащий помощник выглядит сломанным.
    var вслух = payload && typeof payload.volume === 'number' ? payload.volume : 1;
    audio.volume = Math.min(1, Math.max(0.05, вслух));
    player = audio;
    playerToken = token;
    // О конце фразы обязан узнать тот, кто выстраивает речь в очередь. Иначе
    // следующая начнётся поверх этой и оборвёт её на полуслове.
    //
    // Метка обязательна: «отзвучало» без неё, пришедшее с опозданием, закрыло
    // бы СЛЕДУЮЩУЮ фразу, и она оборвалась бы в начале.
    var fired = false;
    var done = function () {
      if (fired) return;
      fired = true;
      if (player === audio) { player = null; playerToken = null; playerDone = null; }
      ipcRenderer.send(CH.spoken, token);
    };
    playerDone = done;
    audio.onended = done;
    audio.onerror = done;
    var started = audio.play();
    if (started && started.catch) started.catch(done);
  } catch (error) {
    ipcRenderer.send(CH.error, String((error && error.message) || error));
    // Промолчав об этом, мы подвесили бы очередь навсегда.
    ipcRenderer.send(CH.spoken, token);
  }
});

ipcRenderer.on(CH.stopSpeaking, () => {
  if (player) {
    player.pause();
    player = null;
    playerToken = null;
    if (playerDone) playerDone();
  }
});

ipcRenderer.send(CH.ready);
</script>
</body>
</html>`;
}
