/**
 * Урок в приложении: что слушает, чем думает и говорит, и окно комнаты.
 *
 * Сама комната (`jarvis/tutor/room.ts`) об Электроне не знает; здесь её
 * собирают из того, что есть на этом компьютере, и убирают за ней.
 */

import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { resolveCli } from '../jarvis/backends/cliProbes';
import { readCourseInfo } from '../jarvis/lecture/courses';
import { createClaudeSummarizer } from '../jarvis/lecture/summarize';
import { tr } from '../jarvis/locale/language';
import type { NotesLanguage } from '../jarvis/notes/style';
import type { JarvisPaths } from '../jarvis/setup/paths';
import type { AppSettings } from '../jarvis/setup/settings';
import type { StudyStore } from '../jarvis/study/store';
import { ClaudeBrain, TUTOR_MODEL } from '../jarvis/tutor/brain';
import { courseBrief, rankTopics, type CourseBrief } from '../jarvis/tutor/brief';
import { chooseLesson, SCENES, type CourseInfo, type LessonStart, type LessonWish } from '../jarvis/tutor/choose';
import { hearBilingual } from '../jarvis/tutor/bilingual';
import { EAR_RATE } from '../jarvis/tutor/ears';
import { installLessonEars, LESSON_EARS, LessonHearing, lessonEarsInstalled } from '../jarvis/tutor/hearing';
import { HEBREW_VOICE_BYTES, hebrewVoiceInstalled, HebrewVoice, installHebrewVoice } from '../jarvis/tutor/hebrewVoice';
import { Lesson } from '../jarvis/tutor/lesson';
import { PlainVoice } from '../jarvis/tutor/plainVoice';
import { hurry } from '../jarvis/tutor/priority';
import { courseSystemPrompt, languageSystemPrompt } from '../jarvis/tutor/prompt';
import { Room } from '../jarvis/tutor/room';
import { LessonStore } from '../jarvis/tutor/store';
import type { LessonPlan, LessonRecord, SheetLook, SpeechLanguage } from '../jarvis/tutor/types';
import { createDetector, installVad, vadInstalled } from '../jarvis/tutor/vad';
import { installLiveVoice, liveVoiceInstalled, LiveVoice, withoutStress } from '../jarvis/tutor/voice';
import { findGpuWhisper, gpuWhisperDir, installedLectureModel, lectureModelFor, startGpuWhisper, type GpuWhisperServer } from '../jarvis/voice/gpuWhisper';
import { createGpuTranscriber, isWhisperServerReady, WHISPER_SERVER_PORT } from './gpuTranscriber';
import { lectureState, onLectureState, type LectureState } from './lectureMode';
import { onStudyLesson, showStudy, studySources } from './study';
import type { ChoiceView, FromPage, LessonView, ToPage } from './tutorContract';
import { focusTutorWindow, openTutorWindow, sendToTutor, tutorPagePid } from './tutorWindow';

/** Слух, который даёт голосовой мост, пока он поднят. */
export interface TutorHearing {
  /** Сервер распознавания на видеокарте; ещё не поднялся — null. */
  endpoint(): string | null;
  transcribe(samples: Float32Array, sampleRate: number): Promise<string>;
  /** Урок идёт: услышанное — ученику, а не команда Джарвису. */
  onLesson(on: boolean): void;
}

export interface TutorSources {
  store: StudyStore;
  vaultRoot: string;
  notes: NotesLanguage;
}

export interface TutorSetup {
  settings: () => AppSettings;
  paths: JarvisPaths;
  /** Для проверки: своё хранилище и спрятанное окно. */
  sources?: () => TutorSources | null;
  hidden?: boolean;
  log?(line: string): void;
}

const OWN_SERVER_PORT = WHISPER_SERVER_PORT + 3;
const PRECISE_SERVER_PORT = WHISPER_SERVER_PORT + 4;
const PRECISE_TOO_SLOW_MS = 1_300;
const PRECISE_PATIENCE_MS = 5_000;
const RETURN_TURNS = 12;

/** Пишется звук лекции. Дописывается конспект уже без микрофона, и урок в это время слышит. */
const recording = (state = lectureState()): boolean => state === 'starting' || state === 'on';

let setup: TutorSetup | null = null;
let hearing: TutorHearing | null = null;
let desk: Desk | null = null;

export function configureTutor(options: TutorSetup): void {
  setup = options;
  onStudyLesson((course, topicId) => showTutor(topicId ? { kind: 'topic', course, topicId } : { kind: 'said', subject: course }));
}

export function setTutorHearing(next: TutorHearing | null): void {
  hearing = next;
  if (next && desk?.busy) next.onLesson(true);
}

/** Открыть комнату. Урок уже идёт — показать его окно, второй не начинается. */
export function showTutor(wish: LessonWish = { kind: 'said', subject: '' }): void {
  if (!setup) return;
  if (desk) {
    if (desk.busy || !focusTutorWindow()) focusTutorWindow();
    else desk.begin(wish);
    return;
  }
  desk = new Desk(setup, wish);
}

export function closeTutor(): void {
  desk?.close();
}

/** Для проверки окна: что сейчас происходит в комнате. */
export function tutorRoomForCheck(): Room | null {
  return desk?.room ?? null;
}

class Desk {
  room: Room | null = null;
  private starting = false;
  private pageReady = false;
  private readonly waiting: ToPage[] = [];
  private readonly lessons: LessonStore;
  private ownServer: Promise<GpuWhisperServer | null> | null = null;
  private preciseServer: Promise<GpuWhisperServer | null> | null = null;
  private readonly snapshots = new Map<number, (look: SheetLook | null) => void>();
  private nextSnapshot = 0;
  private generation = 0;
  /** Пока точная модель грузится, слушает обычная. */
  private preciseEndpoint: string | null = null;
  private preciseAgain = false;
  private readonly ownEars: LessonHearing;
  private preciseSlow = 0;
  private speech: SpeechLanguage | null = null;
  private silent = false;
  private closed = false;
  private readonly stopWatchingLecture: () => void;
  private readonly calmDown = hurry(0);
  private readonly fetching = new Set<string>();

  constructor(
    private readonly s: TutorSetup,
    private wish: LessonWish,
  ) {
    this.lessons = new LessonStore(path.join(s.paths.data, 'tutor'));
    this.ownEars = new LessonHearing({ installRoot: this.earsRoot, log: (l) => this.log(l) });
    this.stopWatchingLecture = onLectureState((state) => this.lecture(state));
    openTutorWindow({
      language: s.settings().language,
      hidden: s.hidden,
      onMessage: (m) => this.message(m),
      onMic: (frame, playing) => this.room?.mic(frame, playing),
      onClosed: () => this.close(),
    });
  }

  private get earsRoot(): string {
    return path.join(this.s.paths.home, 'models', 'ears');
  }

  get busy(): boolean {
    return this.starting || (this.room !== null && !this.room.lesson.record.endedAt);
  }

  private log(line: string): void {
    (this.s.log ?? ((l: string) => console.log(`[jarvis:tutor] ${l}`)))(line);
  }

  private send(message: ToPage): void {
    if (this.pageReady) sendToTutor(message);
    else this.waiting.push(message);
  }

  private sources(): TutorSources | null {
    return (this.s.sources ?? studySources)();
  }

  // ——— Страница ———

  private message(m: FromPage): void {
    const { room } = this;
    switch (m.type) {
      case 'ready':
        this.pageReady = true;
        hurry(tutorPagePid());
        for (const w of this.waiting.splice(0)) sendToTutor(w);
        this.begin(this.wish);
        return;
      case 'begin':
        this.begin(m.wish);
        return;
      case 'menu':
        this.choice();
        return;
      case 'played':
        room?.played(m.turn, m.n, m.kind, m.y);
        return;
      case 'speaking':
        room?.setSpeaking(m.on);
        return;
      case 'pen':
        room?.pen(m.down);
        return;
      case 'sheet':
        room?.sheet(m.page, m.change);
        return;
      case 'picture':
        if (room) this.lessons.savePicture(room.lesson.record.id, m.id, m.bytes);
        return;
      case 'snapshot':
        this.snapshots.get(m.id)?.(m.look && { text: m.look.text, png: m.look.png ? Buffer.from(m.look.png) : null });
        this.snapshots.delete(m.id);
        return;
      case 'typed':
        void room?.typed(m.text);
        return;
      case 'show':
        void room?.show();
        return;
      case 'choose':
        room?.choose(m.task, m.index);
        return;
      case 'command':
        void room?.command(m.command);
        return;
      case 'mute':
        room?.setMuted(m.on);
        return;
      case 'retry':
        void room?.lesson.retry();
        return;
      case 'study':
        showStudy();
        return;
      case 'close':
        closeTutorWindow();
        return;
      case 'trouble':
        this.log(`страница: ${m.text}`);
    }
  }

  private snapshot(): Promise<SheetLook | null> {
    const id = (this.nextSnapshot += 1);
    return new Promise((resolve) => {
      const done = (look: SheetLook | null): void => {
        clearTimeout(timer);
        this.snapshots.delete(id);
        resolve(look);
      };
      const timer = setTimeout(() => done(null), 5_000);
      this.snapshots.set(id, done);
      this.send({ type: 'snapshot', id });
    });
  }

  // ——— Урок ———

  begin(wish: LessonWish): void {
    if (this.starting) return;
    this.starting = true;
    this.wish = wish;
    void this.prepare(wish)
      .catch((error: unknown) => {
        const why = error instanceof Error ? error.message : String(error);
        this.log(`урок не начался: ${why}`);
        this.send({ type: 'trouble', kind: 'other', text: tr(`Урок не начался: ${why}`, `The lesson did not start: ${why}`) });
      })
      .finally(() => {
        this.starting = false;
      });
  }

  private courses(sources: TutorSources): CourseInfo[] {
    return sources.store.courses().map((name) => {
      const info = readCourseInfo(sources.vaultRoot, name);
      return { name, hebrew: info.hebrew, code: info.code, exam: info.exam };
    });
  }

  private choice(why?: string): void {
    const sources = this.sources();
    const list = sources ? this.courses(sources) : [];
    const going = this.lessons.unfinished();
    const lang = this.s.settings().language;
    const view: ChoiceView = {
      why,
      ...(going && going.id !== this.room?.lesson.record.id ? { resume: { id: going.id, title: going.title, course: going.courseTitle } } : {}),
      courses: list
        .map((c) => ({
          name: c.name,
          topics: sources ? rankTopics(c.name, sources.store.banks(c.name), sources.store.progress(c.name)).slice(0, 12).map((t) => ({ id: t.topicId, title: t.title, state: t.state, lecture: t.lectureLabel })) : [],
        }))
        .filter((c) => c.topics.length > 0),
      scenes: (['en', 'he'] as const).flatMap((target) => SCENES[target].map((s) => ({ target, level: s.level, scene: s[lang] }))),
      hebrew: true,
    };
    this.send({ type: 'choice', view });
  }

  private async prepare(wish: LessonWish): Promise<void> {
    const sources = this.sources();
    if (!sources) return;
    const generation = ++this.generation;
    const start = chooseLesson(wish, { courses: this.courses(sources), study: sources.store, lessons: this.lessons });
    if (start.kind === 'ask') {
      this.choice(whyAsk(start));
      return;
    }
    this.leaveRoom();

    const { settings } = this.s;
    const lang = settings().language;
    const plan = start.kind === 'resume' ? start.record.plan : start.plan;
    const record = start.kind === 'resume' ? start.record : newRecord(start.plan, start.title, start.courseTitle);
    const speech: SpeechLanguage = plan.mode === 'language' ? plan.target : lang;
    this.send({ type: 'lesson', view: { ...viewOf(record, start.kind === 'resume'), pictures: this.lessons.pictures(record.id) } });

    const claude = resolveCli('claude');
    if (!claude) {
      this.send({ type: 'trouble', kind: 'other', text: tr('Для урока нужен Claude Code: поставь его и войди в подписку, потом открой урок снова.', 'Lessons need Claude Code: install it, sign in, then open the lesson again.') });
      return;
    }
    let brief: CourseBrief | undefined;
    let system: string;
    if (plan.mode === 'course') {
      const same = (p: LessonPlan): boolean => p.mode === 'course' && p.course === plan.course;
      brief = await courseBrief(plan.course, plan.topicId, { study: sources.store, notes: sources.notes, lastLesson: this.lessons.lastFinished(same) });
      system = courseSystemPrompt(brief, speech);
    } else {
      const last = this.lessons.lastFinished((p) => p.mode === 'language' && p.target === plan.target);
      const days = last ? Math.floor((Date.now() - (last.endedAt ?? 0)) / 86_400_000) : 0;
      system = languageSystemPrompt({ target: plan.target, level: plan.level, scene: plan.scene, explain: lang, mistakes: last?.report?.mistakes ?? [], ...(last?.report ? { last: { summary: last.report.summary, daysAgo: days } } : {}) });
    }
    if (generation !== this.generation || this.closed) return;

    const brain = new ClaudeBrain({
      command: claude,
      system,
      cwd: path.join(this.s.paths.data, 'tutor', 'brain'),
      model: TUTOR_MODEL,
      resume: record.brainSession,
      log: (l) => this.log(l),
    });
    brain.warm();
    const { voiceModels } = this.s.paths;
    const hebrew = new HebrewVoice(voiceModels);
    const voice = new LiveVoice({ installRoot: voiceModels, fallback: new PlainVoice(voiceModels, { [lang]: settings().voiceId }), hebrew, log: (l) => this.log(l) });
    if (liveVoiceInstalled(voiceModels)) voice.warm();
    else void this.fetchVoice();
    if (/\p{Script=Hebrew}/u.test(system) || speech === 'he') {
      const ready = hebrewVoiceInstalled(voiceModels) ? Promise.resolve() : this.fetchHebrewVoice();
      // На курсе это голос отдельных терминов, а на уроке иврита без него говорить нечем.
      if (speech === 'he') await ready;
      void ready.then(() => hebrew.warm());
    }

    const vad = path.join(this.s.paths.home, 'models', 'vad');
    const listens = await this.canHear(speech);
    this.speech = speech;
    if (listens) this.wantPrecise();
    if (listens && !vadInstalled(vad)) await installVad(vad).catch((error: unknown) => this.log(`детектор речи не скачался: ${error instanceof Error ? error.message : String(error)}`));
    if (generation !== this.generation || this.closed) {
      brain.dispose();
      voice.dispose();
      return;
    }
    const ears = listens && vadInstalled(vad);
    const words = (): string => expected(this.room?.lesson, speech);
    const room = new Room({
      lesson: (emit) =>
        new Lesson(
          {
            brain,
            study: sources.store,
            lessons: this.lessons,
            brief,
            emit,
            examine: createClaudeSummarizer({ effort: 'low' }),
            log: (l) => this.log(l),
          },
          record,
        ),
      voice,
      language: speech,
      ...(ears ? { detector: createDetector(vad), transcribe: (samples: Float32Array, stale?: AbortSignal) => this.hear(samples, speech, lang, words, stale) } : {}),
      send: (m) => this.send(m),
      snapshot: () => this.snapshot(),
      log: (l) => this.log(l),
    });
    this.room = room;
    hearing?.onLesson(true);
    this.silent = recording();
    room.setQuiet(this.silent);
    this.tellHearing();
    await room.lesson.start(greeting(start, speech));
  }

  private leaveRoom(): void {
    this.room?.close();
    this.room = null;
    this.speech = null;
  }

  // ——— Слух ———

  private async canHear(language: SpeechLanguage): Promise<boolean> {
    if (LESSON_EARS.languages.includes(language)) {
      const fetched = lessonEarsInstalled(this.earsRoot) ? Promise.resolve() : this.fetchEars();
      void fetched.then(() => !this.closed && this.ownEars.warm());
      // Пока модель качается, слушает то, что уже стоит. Не стоит ничего — ждём.
      if (this.ownEars.able) return true;
      if (await this.usualEars()) return true;
      await fetched;
      return this.ownEars.able;
    }
    return this.usualEars();
  }

  private async usualEars(): Promise<boolean> {
    if (hearing) return true;
    this.ownServer ??= this.startServer();
    return (await this.ownServer) !== null;
  }

  /** Моста со слухом нет, а распознавание стоит: урок поднимает своё и гасит в конце. */
  private async startServer(): Promise<GpuWhisperServer | null> {
    const files = await findGpuWhisper(gpuWhisperDir(this.s.paths.home)).catch(() => null);
    if (!files) return null;
    this.send({ type: 'hearing', state: 'starting' });
    try {
      const server = await startGpuWhisper(files, { port: OWN_SERVER_PORT, isReady: isWhisperServerReady, readyMs: 180_000, log: (l) => this.log(`сервер: ${l.slice(0, 160)}`) });
      if (this.closed) {
        server.stop();
        return null;
      }
      hurry(server.pid);
      // Первая фраза иначе платит секунды за разгон видеокарты.
      await createGpuTranscriber({ endpoint: server.endpoint }).transcribe(new Float32Array(EAR_RATE), EAR_RATE).catch(() => undefined);
      return server;
    } catch (error) {
      this.log(`распознавание не поднялось: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  private async transcribe(samples: Float32Array, language: SpeechLanguage, words: () => string, signal?: AbortSignal): Promise<string> {
    const endpoint = hearing?.endpoint() ?? (await this.ownServer)?.endpoint ?? null;
    if (endpoint) return (await createGpuTranscriber({ endpoint, language, prompt: words, signal }).transcribe(samples, EAR_RATE)).text;
    if (hearing) return hearing.transcribe(samples, EAR_RATE);
    throw new Error('слушать нечем');
  }

  /** Ивритская модель лекций, если стоит. Нет её, медленна или упала — слушает общая. */
  private async startPrecise(): Promise<GpuWhisperServer | null> {
    const dir = gpuWhisperDir(this.s.paths.home);
    const files = await findGpuWhisper(dir).catch(() => null);
    if (!files) return null;
    // 1,6 ГБ ради разговора не качаем: она ставится вместе с лекциями.
    const model = await installedLectureModel(dir, lectureModelFor('he'));
    if (!model || this.closed) return null;
    try {
      const server = await startGpuWhisper({ ...files, model }, { port: PRECISE_SERVER_PORT, isReady: isWhisperServerReady, readyMs: 180_000, log: (l) => this.log(`точный слух: ${l.slice(0, 160)}`) });
      if (this.closed) {
        server.stop();
        return null;
      }
      hurry(server.pid);
      const listen = createGpuTranscriber({ endpoint: server.endpoint, language: 'he' });
      await listen.transcribe(new Float32Array(EAR_RATE), EAR_RATE);
      const from = Date.now();
      await listen.transcribe(new Float32Array(EAR_RATE), EAR_RATE);
      if (Date.now() - from > PRECISE_TOO_SLOW_MS) {
        this.log(`точный слух медленный (${Date.now() - from} мс на секунду тишины) — слушает обычный`);
        server.stop();
        return null;
      }
      this.preciseEndpoint = server.endpoint;
      return server;
    } catch (error) {
      this.log(`точный слух не поднялся: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  /** Пока видеокарта занята лекцией, вторая модель на неё не лезет. */
  private wantPrecise(): void {
    if (this.speech === 'he' && lectureState() === 'off') this.preciseServer ??= this.startPrecise();
  }

  private dropPrecise(): void {
    this.preciseEndpoint = null;
    this.preciseSlow = 0;
    void this.preciseServer?.then((server) => server?.stop());
  }

  /** Спросить точную модель. Упала — поднять ещё раз, а эту фразу отдать обычной. */
  private async precisely<T>(ask: (endpoint: string) => Promise<T>, signal?: AbortSignal): Promise<T | null> {
    const endpoint = this.preciseEndpoint;
    if (!endpoint) return null;
    const from = Date.now();
    try {
      const heard = await ask(endpoint);
      const ms = Date.now() - from;
      this.preciseSlow = ms > PRECISE_TOO_SLOW_MS ? this.preciseSlow + (ms > PRECISE_TOO_SLOW_MS * 1.5 ? 2 : 1) : 0;
      if (this.preciseSlow >= 2 && this.preciseEndpoint === endpoint) {
        this.log('точный слух не поспевает: видеокарта занята — дальше слушает обычный');
        this.dropPrecise();
      }
      return heard;
    } catch (error) {
      if (signal?.aborted) throw error;
      this.log(`точный слух отказал: ${error instanceof Error ? error.message : String(error)}`);
      if (this.preciseEndpoint === endpoint) {
        this.dropPrecise();
        if (!this.preciseAgain) {
          this.preciseAgain = true;
          this.preciseServer = this.startPrecise();
        }
      }
      return null;
    }
  }

  private async hear(samples: Float32Array, target: SpeechLanguage, native: SpeechLanguage, words: () => string, signal?: AbortSignal): Promise<string> {
    if (LESSON_EARS.languages.includes(target) && this.ownEars.able) {
      try {
        return await this.ownEars.hear(samples, signal);
      } catch (error) {
        if (signal?.aborted) throw error;
        this.log(`слух урока отказал: ${error instanceof Error ? error.message : String(error)}`);
        if (!(await this.usualEars())) throw error;
      }
    }
    const usual = hearing?.endpoint() ?? (await this.ownServer)?.endpoint ?? null;
    if (!usual || native === target) return this.transcribe(samples, target, words, signal);
    const ask = (at: string, language: string, timeoutMs?: number) =>
      createGpuTranscriber({ endpoint: at, language, withConfidence: true, signal, timeoutMs, ...(language === target ? { prompt: words } : {}) }).transcribe(samples, EAR_RATE);
    return hearBilingual({
      native,
      target,
      general: (language) => ask(usual, language),
      ...(target === 'he' ? { special: () => this.precisely((at) => ask(at, 'he', PRECISE_PATIENCE_MS), signal) } : {}),
    });
  }

  private whyDeaf(): string {
    if (recording()) return tr('Идёт запись лекции, поэтому урок без звука: пиши на листе или текстом.', 'A lecture is being recorded, so this lesson is silent: write on the sheet or type.');
    return tr('Распознавание речи не установлено. Пиши на листе или текстом, репетитор всё прочтёт.', 'Speech recognition is not installed. Write on the sheet or type; the tutor will read it.');
  }

  /** Лекция пишет тот же микрофон и те же колонки: урок на это время немой и глухой. */
  private lecture(state: LectureState): void {
    if (recording(state)) {
      this.dropPrecise();
      this.preciseServer = null;
    } else this.wantPrecise();
    if (!this.room || this.silent === recording(state)) return;
    this.silent = !this.silent;
    this.room.setQuiet(this.silent);
    this.tellHearing();
  }

  private tellHearing(): void {
    this.send(!this.silent && this.room?.hears ? { type: 'hearing', state: 'ready' } : { type: 'hearing', state: 'none', why: this.whyDeaf() });
  }

  private fetchVoice(): Promise<void> {
    return this.fetch('live', (p) => installLiveVoice(this.s.paths.voiceModels, p), {
      going: tr('Скачиваю живой голос, 123 МБ. Пока говорю обычным.', 'Downloading a livelier voice, 123 MB. Using the plain one for now.'),
      done: tr('Живой голос готов.', 'The livelier voice is ready.'),
      failed: tr('Живой голос не скачался, говорю обычным. Попробую в следующий раз.', 'The livelier voice did not download; using the plain one. Will retry next time.'),
    });
  }

  private fetchHebrewVoice(): Promise<void> {
    const size = Math.round(HEBREW_VOICE_BYTES / 1024 / 1024);
    return this.fetch('hebrew', (p) => installHebrewVoice(this.s.paths.voiceModels, p), {
      going: tr(`Скачиваю голос на иврите, ${size} МБ. Это один раз.`, `Downloading the Hebrew voice, ${size} MB. This happens once.`),
      done: tr('Голос на иврите готов.', 'The Hebrew voice is ready.'),
      failed: tr('Голос на иврите не скачался: иврит будет только текстом. Попробую в следующий раз.', 'The Hebrew voice did not download: Hebrew will be text only. Will retry next time.'),
    });
  }

  private fetchEars(): Promise<void> {
    const size = Math.round(LESSON_EARS.bytes / 1024 / 1024);
    return this.fetch('ears', (p) => installLessonEars(this.earsRoot, p), {
      going: tr(`Скачиваю слух для урока, ${size} МБ. Это один раз.`, `Downloading hearing for lessons, ${size} MB. This happens once.`),
      done: tr('Слух готов.', 'Hearing is ready.'),
      failed: tr('Слух для урока не скачался. Попробую в следующий раз.', 'Hearing for lessons did not download. Will retry next time.'),
    });
  }

  /** Скачать нужное уроку, показывая ход; отказ урок не останавливает. */
  private async fetch(what: string, install: (onProgress: (p: { ratio?: number | null }) => void) => Promise<unknown>, say: { going: string; done: string; failed: string }): Promise<void> {
    if (this.fetching.has(what)) return;
    this.fetching.add(what);
    this.send({ type: 'notice', text: say.going, progress: 0 });
    let shown = 0;
    try {
      await install((p) => {
        const percent = Math.floor((p.ratio ?? 0) * 100);
        if (percent < shown + 3) return;
        shown = percent;
        this.send({ type: 'notice', text: say.going, progress: percent });
      });
      this.send({ type: 'notice', text: say.done });
    } catch (error) {
      this.log(`не скачалось (${what}): ${error instanceof Error ? error.message : String(error)}`);
      this.send({ type: 'notice', text: say.failed });
    } finally {
      this.fetching.delete(what);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.generation += 1;
    this.stopWatchingLecture();
    this.calmDown();
    this.leaveRoom();
    this.ownEars.dispose();
    for (const own of [this.ownServer, this.preciseServer]) void own?.then((server) => server?.stop());
    hearing?.onLesson(false);
    if (desk === this) desk = null;
    closeTutorWindow();
  }
}

function closeTutorWindow(): void {
  void import('./tutorWindow').then(({ tutorWindow }) => tutorWindow()?.close());
}

function newRecord(plan: LessonPlan, title: string, courseTitle: string): LessonRecord {
  const now = Date.now();
  const languageName = plan.mode === 'language' ? (plan.target === 'he' ? tr('Иврит', 'Hebrew') : tr('Английский', 'English')) : courseTitle;
  return { version: 1, id: `${new Date(now).toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`, plan, title, courseTitle: languageName, startedAt: now, updatedAt: now, activeMs: 0, step: 'recall', turns: [], pages: [], tasks: [], cards: 0, replies: 0, tokens: 0 };
}

function viewOf(record: LessonRecord, resumed: boolean): Omit<LessonView, 'pictures'> {
  return {
    id: record.id,
    title: record.title,
    courseTitle: record.courseTitle,
    mode: record.plan.mode,
    step: record.step,
    startedAgoMs: record.activeMs,
    pages: record.pages,
    currentTask: record.currentTask,
    resumed,
    turns: record.turns.slice(-RETURN_TURNS).map((t) => ({ who: t.who, text: withoutStress(t.text) })),
  };
}

function whyAsk(start: Extract<LessonStart, { kind: 'ask' }>): string {
  if (start.why === 'unknown-course') return tr('Такого курса не нашлось. Выбери сам:', 'No such course. Pick one:');
  if (start.why === 'no-courses') return tr('Курсов пока нет: они появляются после первой лекции. А поговорить на языке можно уже сейчас.', 'No courses yet: they appear after the first lecture. You can practise a language right now.');
  return tr(`Вопросы к лекциям${start.course ? ` курса «${start.course}»` : ''} ещё не заготовлены. Заготовь их в окне «Учёба» или выбери другое.`, `Questions for the lectures${start.course ? ` of "${start.course}"` : ''} are not prepared yet. Prepare them in the Study window or pick something else.`);
}

/** Звучит сразу, пока модель читает конспект. */
function greeting(start: Exclude<LessonStart, { kind: 'ask' }>, speech: SpeechLanguage): string {
  if (start.kind === 'resume') return speech === 'ru' ? 'С возвращением! Продолжаем с того же места.' : speech === 'he' ? 'ברוך שובך! ממשיכים מאותו מקום.' : 'Welcome back! Let’s pick up where we stopped.';
  if (start.plan.mode === 'language') return speech === 'he' ? 'היי! בוא נתחיל.' : 'Hi there! Let’s get going.';
  const title = start.title.replace(/\([^)]*\)/gu, ' ').replace(/\s+/gu, ' ').trim();
  const clean = speech === 'ru' ? !/\p{Script=Hebrew}|\p{Script=Latin}|[\d=^_\\]/u.test(title) : !/\p{Script=Hebrew}|\p{Script=Cyrillic}|[=^_\\]/u.test(title);
  if (speech === 'ru') return clean && title.length < 90 ? `Привет! Сегодня у нас вот что: ${title[0]?.toLowerCase()}${title.slice(1)}.` : 'Привет! Садись, начнём.';
  return clean && title.length < 90 ? `Hi! Today it’s this: ${title}.` : 'Hi! Take a seat, let’s begin.';
}

/** Чего ждать от ученика — подсказка распознаванию: короткие слова без неё слышатся чем попало. */
function expected(lesson: Lesson | undefined, speech: SpeechLanguage): string {
  const task = lesson?.current();
  const about = [task?.translation ?? task?.text ?? lesson?.record.title ?? ''].join(' ').replace(/\s+/gu, ' ').slice(0, 160);
  if (speech === 'he') return about;
  return speech === 'en' ? `Stop. Repeat. Slower. Give me a hint. I don't get it. ${about}` : `Стоп. Повтори. Помедленнее. Дай подсказку. Не понял. ${about}`;
}
