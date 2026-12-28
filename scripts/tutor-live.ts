/**
 * Урок целиком без окна: настоящие Claude, голос и распознавание, а ученика
 * играет Piper, который говорит в «микрофон» в реальном времени.
 *
 *   pnpm jarvis:tutor-live -- --course=статистика --voices=<папка голосов>
 *
 * Печатает разговор и задержку от конца фразы ученика до первого звука ответа.
 * Прогресс и уроки пишутся во временную папку: настоящая учёба не меняется.
 */

import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isWhisperServerReady, createGpuTranscriber } from '../app/gpuTranscriber';
import { resolveCli } from '../jarvis/backends/cliProbes';
import { StudyStore } from '../jarvis/study/store';
import { ClaudeBrain, TUTOR_MODEL } from '../jarvis/tutor/brain';
import { courseBrief, matchCourse, rankTopics } from '../jarvis/tutor/brief';
import { EAR_FRAME, EAR_RATE } from '../jarvis/tutor/ears';
import { Lesson } from '../jarvis/tutor/lesson';
import { courseSystemPrompt } from '../jarvis/tutor/prompt';
import { Room, type RoomMessage } from '../jarvis/tutor/room';
import { LessonStore } from '../jarvis/tutor/store';
import type { LessonRecord } from '../jarvis/tutor/types';
import { createDetector, installVad } from '../jarvis/tutor/vad';
import { LiveVoice, type Speech } from '../jarvis/tutor/voice';
import { findGpuWhisper, gpuWhisperDir, startGpuWhisper } from '../jarvis/voice/gpuWhisper';
import { DEFAULT_VOICE, Speaker } from '../jarvis/voice/tts';

const arg = (name: string, fallback = ''): string => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const home = path.join(process.env.LOCALAPPDATA ?? os.homedir(), 'Rujarvis');
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function to16k({ samples, sampleRate }: Speech): Float32Array {
  const ratio = sampleRate / EAR_RATE;
  return Float32Array.from({ length: Math.floor(samples.length / ratio) }, (_, i) => samples[Math.floor(i * ratio)] ?? 0);
}

async function main(): Promise<void> {
  const work = mkdtempSync(path.join(os.tmpdir(), 'tutor-live-'));
  cpSync(path.join(home, 'data', 'study'), path.join(work, 'study'), { recursive: true });
  const study = new StudyStore(path.join(work, 'study'));
  const course = matchCourse(arg('course', 'статистика'), study.courses().map((name) => ({ name })));
  if (!course) throw new Error('курс не нашёлся');
  const topics = rankTopics(course, study.banks(course), study.progress(course));
  const topic = topics[Number(arg('topic', '0'))];
  if (!topic) throw new Error('нет тем');
  const brief = await courseBrief(course, topic.topicId, { study, notes: 'ru' });
  console.log(`курс «${course}», тема «${topic.title}», конспекта ${brief.notes.length} знаков, вопросов ${brief.questions.length}`);

  const claude = resolveCli('claude');
  if (!claude) throw new Error('claude не найден');
  const files = await findGpuWhisper(gpuWhisperDir(home));
  if (!files) throw new Error('распознавания на видеокарте нет');
  const server = await startGpuWhisper(files, { port: 8192, isReady: isWhisperServerReady });
  const stt = createGpuTranscriber({ endpoint: server.endpoint, language: 'ru' });
  await stt.transcribe(new Float32Array(16_000), 16_000);
  await installVad(path.join(work, 'vad'));

  const record: LessonRecord = { version: 1, id: 'live', plan: { mode: 'course', course, topicId: topic.topicId }, title: topic.title, courseTitle: course, startedAt: Date.now(), updatedAt: Date.now(), activeMs: 0, step: 'recall', turns: [], pages: [], tasks: [], cards: 0, replies: 0, tokens: 0 };
  const brain = new ClaudeBrain({ command: claude, system: courseSystemPrompt(brief, 'ru'), cwd: path.join(work, 'brain'), model: arg('model', TUTOR_MODEL), log: (l) => console.log(`  · ${l}`) });
  brain.warm();
  const voice = new LiveVoice({ installRoot: arg('voices', path.join(home, 'models', 'voices')), log: (l) => console.log(`  · ${l}`) });
  voice.warm();
  await voice.say('Раз.', { language: 'ru' });

  // Страница понарошку: играет ленту столько, сколько длится звук.
  const tape: RoomMessage[] = [];
  const audio = new Map<number, Speech | null>();
  let ended = false;
  let cut = 0;
  let held = false;
  const view = (m: RoomMessage): void => {
    if (m.type === 'thinking') ended = false;
    if (m.type === 'say' || m.type === 'draw' || m.type === 'page' || m.type === 'spot') tape.push(m);
    else if (m.type === 'audio') audio.set(m.n, m);
    else if (m.type === 'silent') audio.set(m.n, null);
    else if (m.type === 'cut') { tape.length = 0; audio.clear(); cut += 1; held = false; }
    else if (m.type === 'hush') held = true;
    else if (m.type === 'unhush') held = false;
    else if (m.type === 'end-of-turn') ended = true;
    else if (m.type === 'heard') console.log(`УЧЕНИК (слышно): ${m.text}`);
    else if (m.type === 'verdict') console.log(`  ${m.verdict === 'correct' ? '✓' : '✗'} ${m.given} ${m.why ?? ''}`);
    else if (m.type === 'step') console.log(`— шаг ${m.step}`);
    else if (m.type === 'trouble' || m.type === 'card' || m.type === 'finished') console.log(`  ${JSON.stringify(m)}`);
  };
  const room = new Room({
    lesson: (emit) => new Lesson({ brain, study, lessons: new LessonStore(path.join(work, 'lessons')), brief, emit, log: (l) => console.log(`  · ${l}`) }, record),
    voice, language: 'ru', detector: createDetector(path.join(work, 'vad')),
    transcribe: async (samples) => (await stt.transcribe(samples, EAR_RATE)).text,
    send: view, snapshot: async () => null, log: (l) => console.log(`  · ${l}`),
  });
  let playing = true;
  void (async () => {
    while (playing) {
      const next = tape[0];
      if (!next || !('n' in next)) { room.setSpeaking(false); await sleep(15); continue; }
      if (next.type !== 'say') { tape.shift(); console.log(`  [доска] ${JSON.stringify('item' in next ? next.item.op : next).slice(0, 210)}`); room.played(next.turn, next.n, 'draw'); continue; }
      if (!audio.has(next.n)) { await sleep(10); continue; }
      const sound = audio.get(next.n);
      tape.shift();
      room.setSpeaking(true);
      room.played(next.turn, next.n, 'say');
      console.log(`РЕПЕТИТОР: ${next.text}`);
      const mine = cut;
      for (let left = sound ? (sound.samples.length / sound.sampleRate) * 1000 : 400; left > 0 && mine === cut; ) { await sleep(20); if (!held) left -= 20; }
    }
  })();

  // Микрофон: тишина, а поверх — голос ученика.
  const student = new Speaker(path.join(home, 'models', 'voices'), DEFAULT_VOICE.ru);
  let line: Float32Array = new Float32Array(0);
  const mic = setInterval(() => {
    const frame = new Float32Array(EAR_FRAME);
    frame.set(line.subarray(0, EAR_FRAME));
    line = line.subarray(Math.min(EAR_FRAME, line.length));
    room.mic(frame);
  }, 32);
  const speak = async (text: string): Promise<void> => {
    const { wav, sampleRate } = await student.say(text);
    const pcm = new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + wav.length));
    line = to16k({ samples: Float32Array.from(pcm, (v) => v / 32768), sampleRate });
    while (line.length > 0) await sleep(30);
  };
  const quiet = async (): Promise<void> => {
    const until = Date.now() + 60_000;
    while (Date.now() < until && !(ended && tape.length === 0)) await sleep(50);
    await sleep(900);
  };

  try {
    void room.lesson.start('Привет! Садись, начнём.');
    await quiet();
    for (const said of arg('say', 'Не знаю, наверное первый вариант.|Второй.|А можешь показать на примере?|Повтори|Давай задачу, я попробую.').split('|')) {
      console.log(`\nученик говорит: ${said}`);
      ended = false;
      await speak(said.replace(/^!/u, ''));
      if (roomQuick(said)) await sleep(2500);
      else await quiet();
    }
    const d = [...room.delays].sort((a, b) => a - b);
    console.log(`\nзадержки, с: ${room.delays.map((x) => (x / 1000).toFixed(1)).join(', ')}; середина ${((d[Math.floor(d.length / 2)] ?? 0) / 1000).toFixed(1)}`);
    console.log(`ответов ${record.replies}, токенов ответа ${record.tokens}`);
  } finally {
    playing = false;
    clearInterval(mic);
    room.close();
    student.dispose();
    server.stop();
    await sleep(500);
    rmSync(work, { recursive: true, force: true });
  }
  process.exit(0);
}

const roomQuick = (said: string): boolean => /^(стоп|повтори)/iu.test(said);

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
