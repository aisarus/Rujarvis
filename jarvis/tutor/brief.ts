/**
 * С чем репетитор приходит на урок: тема, конспект и слова лектора, вопросы и
 * задачи из заготовленного банка, прежние ошибки, прошлый урок.
 *
 * Тему выбирает программа, а не модель: слабое сначала, потом шаткое, потом
 * пройденное, но ни разу не проверенное — начиная с последней лекции.
 */

import { existsSync } from 'node:fs';

import type { NotesLanguage } from '../notes/style';
import { readLectureSource, readMaterialSource } from '../study/generate';
import { STATE_PRIORITY, topicKnowledge, type KnowledgeState } from '../study/knowledge';
import type { StudyStore } from '../study/store';
import type { CourseProgress, LectureBank, QuizQuestion, StudyTask, StudyTopic } from '../study/types';
import type { LessonRecord } from './types';

const MAX_NOTES = 7_000;
const MAX_TRANSCRIPT = 7_000;
const MAX_QUESTIONS = 8;
const MAX_TASKS = 6;

export interface TopicChoice {
  course: string;
  lecture: string;
  lectureLabel: string;
  topicId: string;
  title: string;
  state: KnowledgeState;
  failures: number;
}

export interface CourseBrief {
  course: string;
  topic: StudyTopic;
  lectureLabel: string;
  state: KnowledgeState;
  /** В курсе ещё ни одного ответа: слабое место искать надо самому. */
  neverChecked: boolean;
  notes: string;
  transcript: string;
  concepts: string[];
  questions: Array<{ key: string; question: QuizQuestion; failed: boolean }>;
  tasks: StudyTask[];
  neighbours: string[];
  last?: { title: string; summary: string; mistakes: string[]; daysAgo: number };
}

function cut(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const at = text.lastIndexOf('\n', limit);
  return `${text.slice(0, at > limit / 2 ? at : limit)}\n…`;
}

function lectureLabel(bank: LectureBank): string {
  return bank.number ? `лекция ${bank.number}${bank.topic ? ` «${bank.topic}»` : ''}` : (bank.topic ?? bank.lecture);
}

/** Темы курса по порядку «что учить первым». */
export function rankTopics(course: string, banks: readonly LectureBank[], progress: CourseProgress, now = Date.now()): TopicChoice[] {
  const choices = banks.flatMap((bank, order) =>
    bank.topics.map((topic, index) => {
      const events = progress.events.filter((e) => e.topicId === topic.id);
      const questions = bank.questions.filter((q) => q.topicId === topic.id).length;
      const tasks = bank.tasks.filter((t) => t.topicId === topic.id).length;
      const known = topicKnowledge(events, questions + tasks > 0, now);
      return {
        choice: { course, lecture: bank.lecture, lectureLabel: lectureLabel(bank), topicId: topic.id, title: topic.title, state: known.state, failures: known.failures },
        material: questions + tasks,
        stale: known.risk === 'high' ? 0 : 1,
        order,
        index,
      };
    }),
  );
  return choices
    .filter((c) => c.material > 0)
    .sort(
      (a, b) =>
        STATE_PRIORITY[a.choice.state] - STATE_PRIORITY[b.choice.state] ||
        b.choice.failures - a.choice.failures ||
        a.stale - b.stale ||
        // Ничего не проверялось — с последней лекции, по порядку её разделов.
        b.order - a.order ||
        a.index - b.index,
    )
    .map((c) => c.choice);
}

/** Курс по услышанному: «статистикой» → «Описательная статистика». */
export function matchCourse(said: string, courses: ReadonlyArray<{ name: string; hebrew?: string; code?: string }>): string | null {
  const words = (s: string): string[] => s.toLowerCase().replace(/ё/gu, 'е').split(/[^\p{L}\d]+/u).filter((w) => w.length > 2);
  // Падежи: сравниваются начала слов, а не целые слова.
  const stem = (w: string): string => (w.length > 7 ? w.slice(0, w.length - 3) : w.length > 4 ? w.slice(0, w.length - 2) : w);
  const heard = words(said).map(stem);
  if (heard.length === 0) return null;
  let best: { name: string; score: number } | null = null;
  let tie = false;
  for (const c of courses) {
    const own = [...words(c.name), ...words(c.hebrew ?? ''), ...words(c.code ?? '')].map(stem);
    const score = heard.filter((h) => own.some((o) => o.startsWith(h) || h.startsWith(o))).length;
    if (score === 0) continue;
    if (!best || score > best.score) {
      best = { name: c.name, score };
      tie = false;
    } else if (score === best.score) tie = true;
  }
  return best && !tie ? best.name : null;
}

export interface BriefDeps {
  study: StudyStore;
  notes: NotesLanguage;
  lastLesson?: LessonRecord | null;
  now?: number;
}

/** Варианты вперемешку: в банке верный слишком часто стоит на одном месте. */
function shuffled(q: QuizQuestion): QuizQuestion {
  const order = q.options.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j] as number, order[i] as number];
  }
  return { ...q, options: order.map((i) => q.options[i] as QuizQuestion['options'][number]), correctIndex: order.indexOf(q.correctIndex) };
}

export async function courseBrief(course: string, topicId: string, deps: BriefDeps): Promise<CourseBrief> {
  const now = deps.now ?? Date.now();
  const banks = deps.study.banks(course);
  const bank = banks.find((b) => b.topics.some((t) => t.id === topicId));
  const topic = bank?.topics.find((t) => t.id === topicId);
  if (!bank || !topic) throw new Error('такой темы в курсе уже нет');
  const progress = deps.study.progress(course);
  const events = progress.events.filter((e) => e.topicId === topicId);

  let notes = '';
  let transcript = '';
  let concepts: string[] = [];
  if (existsSync(bank.notesFile)) {
    const source = (await readLectureSource(bank.notesFile, deps.notes).catch(() => null)) ?? (await readMaterialSource(bank.notesFile).catch(() => null));
    const at = source?.topics.findIndex((t) => t.id === topicId) ?? -1;
    if (source && at >= 0) {
      notes = source.sectionText[at] ?? '';
      transcript = source.sectionTranscript[at] ?? '';
      concepts = source.concepts;
    }
  }

  const failed = new Set(events.filter((e) => e.outcome === 'failure').map((e) => e.itemId));
  const passed = new Set(events.filter((e) => e.outcome === 'success').map((e) => e.itemId));
  // Провалённые — первыми, решённые — последними: повторять верное скучно.
  const weight = (id: string): number => (failed.has(id) ? 0 : passed.has(id) ? 2 : 1);
  const own = bank.questions.filter((q) => q.topicId === topicId).sort((a, b) => weight(a.id) - weight(b.id));
  const others = bank.questions.filter((q) => q.topicId !== topicId);
  const neverChecked = progress.events.length === 0;
  // Ничего не проверялось — в вопросы попадают и соседние темы: по ним видно, где слабо.
  const questions = neverChecked ? [...own.slice(0, MAX_QUESTIONS - 3), ...others.filter((_, i) => i % Math.max(1, Math.floor(others.length / 3)) === 0).slice(0, 3)] : own.slice(0, MAX_QUESTIONS);

  const last = deps.lastLesson?.report;
  return {
    course,
    topic,
    lectureLabel: lectureLabel(bank),
    state: topicKnowledge(events, true, now).state,
    neverChecked,
    notes: cut(notes, MAX_NOTES),
    transcript: cut(transcript, MAX_TRANSCRIPT),
    concepts: concepts.slice(0, 40),
    questions: questions.map((question, i) => ({ key: `q${i + 1}`, question: shuffled(question), failed: failed.has(question.id) })),
    tasks: [...bank.tasks.filter((t) => t.topicId === topicId), ...bank.tasks.filter((t) => t.topicId !== topicId)].slice(0, MAX_TASKS),
    neighbours: bank.topics.filter((t) => t.id !== topicId).map((t) => t.title).slice(0, 12),
    ...(last && deps.lastLesson
      ? { last: { title: deps.lastLesson.title, summary: last.summary, mistakes: last.mistakes, daysAgo: Math.floor((now - (deps.lastLesson.endedAt ?? now)) / 86_400_000) } }
      : {}),
  };
}
