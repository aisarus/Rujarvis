/** С чего начать урок: что просили словами, что не закончено, где слабее всего. */

import { tr } from '../locale/language';
import type { StudyStore } from '../study/store';
import { matchCourse, rankTopics, type TopicChoice } from './brief';
import type { LessonStore } from './store';
import type { LanguageLevel, LessonPlan, LessonRecord } from './types';

export type LessonWish =
  /** Кнопка или фраза без предмета, либо с ним: «позанимаемся статистикой». */
  | { kind: 'said'; subject: string }
  | { kind: 'topic'; course: string; topicId: string }
  | { kind: 'language'; target: 'he' | 'en'; level: LanguageLevel; scene: string }
  | { kind: 'resume'; id: string };

export type LessonStart =
  | { kind: 'resume'; record: LessonRecord }
  | { kind: 'new'; plan: LessonPlan; title: string; courseTitle: string; topic?: TopicChoice }
  /** Начинать не с чего: показать выбор и сказать почему. */
  | { kind: 'ask'; why: 'no-courses' | 'unknown-course' | 'no-material'; course?: string };

const HEBREW = /иврит|hebrew|עברית/iu;
const ENGLISH = /английск|инглиш|english|אנגלית/iu;

export function languageWish(subject: string): 'he' | 'en' | null {
  if (HEBREW.test(subject)) return 'he';
  return ENGLISH.test(subject) ? 'en' : null;
}

export interface CourseInfo {
  name: string;
  hebrew?: string;
  code?: string;
  /** Дата экзамена ISO. */
  exam?: string;
}

const EXAM_SOON_MS = 21 * 86_400_000;

export function chooseLesson(wish: LessonWish, d: { courses: readonly CourseInfo[]; study: StudyStore; lessons: LessonStore; now?: number }): LessonStart {
  const now = d.now ?? Date.now();
  if (wish.kind === 'resume') {
    const record = d.lessons.load(wish.id);
    if (record && !record.endedAt) return { kind: 'resume', record };
    return chooseLesson({ kind: 'said', subject: '' }, d);
  }
  if (wish.kind === 'language') {
    const { target, level, scene } = wish;
    return { kind: 'new', plan: { mode: 'language', target, level, scene }, title: scene, courseTitle: target };
  }
  const ranked = (course: string): TopicChoice[] => rankTopics(course, d.study.banks(course), d.study.progress(course), now);
  if (wish.kind === 'topic') {
    const topic = ranked(wish.course).find((t) => t.topicId === wish.topicId);
    const going = d.lessons.unfinished((p) => p.mode === 'course' && p.topicId === wish.topicId, now);
    if (going) return { kind: 'resume', record: going };
    return topic ? fresh(topic) : { kind: 'ask', why: 'no-material', course: wish.course };
  }

  const named = wish.subject.trim();
  const target = languageWish(named);
  // Курс с таким же словом в названии важнее: «английский» бывает и предметом.
  if (target && !matchCourse(named, d.courses)) return speak(target, d.lessons, now);
  let courses = d.courses.map((c) => c.name);
  if (named) {
    // Кнопка в окне учёбы называет курс целиком — гадать по словам незачем.
    const course = courses.includes(named) ? named : matchCourse(named, d.courses);
    if (!course) {
      const topics = courses.flatMap(ranked);
      const title = matchCourse(named, topics.map((t) => ({ name: t.title })));
      const topic = topics.find((t) => t.title === title);
      return topic ? chooseLesson({ kind: 'topic', course: topic.course, topicId: topic.topicId }, d) : { kind: 'ask', why: 'unknown-course' };
    }
    courses = [course];
  }
  const going = d.lessons.unfinished((p) => p.mode === 'course' && courses.includes(p.course), now);
  if (going) return { kind: 'resume', record: going };

  // Без названия — ближайший экзамен, потом курс, где есть ошибки, потом любой.
  const candidates = courses
    .map((course) => ({ course, best: ranked(course)[0], exam: Date.parse(d.courses.find((c) => c.name === course)?.exam ?? '') }))
    .filter((c): c is { course: string; best: TopicChoice; exam: number } => c.best !== undefined);
  if (candidates.length === 0) return { kind: 'ask', why: d.courses.length === 0 ? 'no-courses' : 'no-material', ...(named ? { course: courses[0] } : {}) };
  const soon = (exam: number): number => (exam >= now - 86_400_000 && exam - now < EXAM_SOON_MS ? exam : Number.MAX_SAFE_INTEGER);
  candidates.sort((a, b) => soon(a.exam) - soon(b.exam) || b.best.failures - a.best.failures);
  return fresh((candidates[0] as { best: TopicChoice }).best);
}

/** Разговор на языке: недосказанная сцена или следующая по кругу на прежнем уровне. */
function speak(target: 'he' | 'en', lessons: LessonStore, now: number): LessonStart {
  const mine = (p: LessonPlan): boolean => p.mode === 'language' && p.target === target;
  const going = lessons.unfinished(mine, now);
  if (going) return { kind: 'resume', record: going };
  const before = lessons.all().filter((r) => mine(r.plan));
  const last = before[0]?.plan;
  const level = last?.mode === 'language' ? last.level : 'basic';
  const seen = before.map((r) => r.title);
  const often = (s: { ru: string; en: string }): number => seen.filter((t) => t === s.ru || t === s.en).length;
  const scenes = SCENES[target].map((scene, i) => ({ scene, i })).sort((a, b) => often(a.scene) - often(b.scene) || Number(b.scene.level === level) - Number(a.scene.level === level) || a.i - b.i);
  const { scene } = scenes[0] as { scene: (typeof SCENES)['en'][number] };
  const title = tr(scene.ru, scene.en);
  return { kind: 'new', plan: { mode: 'language', target, level, scene: title }, title, courseTitle: target };
}

function fresh(topic: TopicChoice): LessonStart {
  return { kind: 'new', plan: { mode: 'course', course: topic.course, topicId: topic.topicId }, title: topic.title, courseTitle: topic.course, topic };
}

/** Сцены для разговора: из них студенту жить, а не сдавать. */
export const SCENES: Record<'he' | 'en', ReadonlyArray<{ ru: string; en: string; level: LanguageLevel }>> = {
  he: [
    { ru: 'кофе с собой у стойки в кампусе', en: 'coffee to go at the campus counter', level: 'start' },
    { ru: 'хозяин квартиры и сломанный кондиционер', en: 'the landlord and a broken air conditioner', level: 'basic' },
    { ru: 'попросить у преподавателя отсрочку', en: 'asking a lecturer for an extension', level: 'basic' },
    { ru: 'запись к врачу по телефону', en: 'booking a doctor by phone', level: 'basic' },
    { ru: 'спор с другом, какой фильм смотреть', en: 'arguing with a friend about a film', level: 'free' },
  ],
  en: [
    { ru: 'знакомство на вечеринке студентов', en: 'meeting people at a student party', level: 'start' },
    { ru: 'возврат бракованных наушников в магазин', en: 'returning faulty headphones to a shop', level: 'basic' },
    { ru: 'собеседование на первую работу', en: 'an interview for a first job', level: 'basic' },
    { ru: 'объяснить свой проект на хакатоне', en: 'explaining your project at a hackathon', level: 'free' },
  ],
};
