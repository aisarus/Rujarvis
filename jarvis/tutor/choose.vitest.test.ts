import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { StudyStore } from '../study/store';
import { emptyProgress, type CourseProgress, type EvidenceEvent, type LectureBank } from '../study/types';
import { chooseLesson, type CourseInfo, type LessonWish } from './choose';
import { LessonStore } from './store';
import type { LessonPlan, LessonRecord } from './types';

const DAY = 86_400_000;
const NOW = Date.parse('2027-01-10T10:00:00Z');

function bank(course: string, topics: string[]): LectureBank {
  const lecture = `${course}-Л1`;
  return {
    version: 1, lecture, notesFile: '', course, date: '2026-11-01', number: 1, generatedAt: 0,
    topics: topics.map((title, i) => ({ id: `${lecture}#${i + 1}`, lecture, title })),
    questions: topics.map((_, i) => ({ id: `${lecture}#q${i}`, topicId: `${lecture}#${i + 1}`, prompt: '', options: [], correctIndex: 0, explanation: '', memoryHint: '', answer: '', source: { lecture } })),
    cards: [], tasks: [], warnings: [],
  };
}

let dir: string;
let lessons: LessonStore;
let banks: Record<string, LectureBank[]>;
let progress: Record<string, CourseProgress>;
let courses: CourseInfo[];

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'choose-'));
  lessons = new LessonStore(dir);
  courses = [{ name: 'Статистика 1' }, { name: 'Статистика 2' }, { name: 'Социология' }];
  banks = { 'Статистика 1': [bank('Статистика 1', ['Медиана', 'Дисперсия'])], 'Статистика 2': [bank('Статистика 2', ['Регрессия'])], Социология: [bank('Социология', ['Вебер'])] };
  progress = {};
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function choose(wish: LessonWish) {
  const study = { banks: (c: string) => banks[c] ?? [], progress: (c: string) => progress[c] ?? emptyProgress() } as unknown as StudyStore;
  return chooseLesson(wish, { courses, study, lessons, now: NOW });
}
const said = (subject = '') => choose({ kind: 'said', subject });

function saved(id: string, plan: LessonPlan, over: Partial<LessonRecord> = {}): LessonRecord {
  const r: LessonRecord = { version: 1, id, plan, title: id, courseTitle: '', startedAt: NOW - DAY, updatedAt: NOW - DAY, activeMs: 0, step: 'recall', turns: [{ who: 'student', text: 'да', at: 0 }] as LessonRecord['turns'], pages: [], tasks: [], cards: 0, replies: 0, tokens: 0, ...over };
  lessons.save(r);
  return r;
}
const failure = (topicId: string): EvidenceEvent => ({ id: topicId, topicId, itemId: 'x', kind: 'recall', source: 'quiz', outcome: 'failure', at: NOW - DAY });

describe('выбор урока', () => {
  it('без предмета — где больше ошибок', () => {
    progress['Социология'] = { ...emptyProgress(), events: [failure('Социология-Л1#1')] };
    expect(said()).toMatchObject({ kind: 'new', title: 'Вебер' });
  });

  it('близкий экзамен важнее ошибок, далёкий и прошедший — нет', () => {
    progress['Социология'] = { ...emptyProgress(), events: [failure('Социология-Л1#1')] };
    (courses[1] as CourseInfo).exam = '2027-01-20';
    expect(said()).toMatchObject({ title: 'Регрессия' });
    (courses[1] as CourseInfo).exam = '2027-06-20';
    expect(said()).toMatchObject({ title: 'Вебер' });
    (courses[1] as CourseInfo).exam = '2026-12-20';
    expect(said()).toMatchObject({ title: 'Вебер' });
  });

  it('курс назван целиком — он, хотя похожих два; неясно, какой из похожих, — спросить', () => {
    expect(said('Статистика 2')).toMatchObject({ courseTitle: 'Статистика 2' });
    expect(said('статистикой')).toMatchObject({ kind: 'ask', why: 'unknown-course' });
  });

  it('названа тема, а не курс', () => {
    expect(said('медианой')).toMatchObject({ kind: 'new', title: 'Медиана', courseTitle: 'Статистика 1' });
    expect(said('химией')).toMatchObject({ kind: 'ask', why: 'unknown-course' });
  });

  it('начатый урок продолжается, законченный — нет', () => {
    const plan: LessonPlan = { mode: 'course', course: 'Социология', topicId: 'Социология-Л1#1' };
    saved('u1', plan);
    expect(said('социологией')).toMatchObject({ kind: 'resume', record: { id: 'u1' } });
    expect(choose({ kind: 'topic', course: 'Социология', topicId: 'Социология-Л1#1' })).toMatchObject({ kind: 'resume' });
    saved('u1', plan, { endedAt: NOW });
    expect(said('социологией')).toMatchObject({ kind: 'new', title: 'Вебер' });
  });

  it('язык: сцена, и в следующий раз — другая, на том же уровне', () => {
    const first = said('английским');
    expect(first).toMatchObject({ kind: 'new', plan: { mode: 'language', target: 'en', level: 'basic' } });
    if (first.kind !== 'new') return;
    saved('en1', first.plan, { title: first.title, endedAt: NOW });
    const second = said('English');
    expect(second).toMatchObject({ kind: 'new', plan: { target: 'en', level: 'basic' } });
    if (second.kind === 'new') expect(second.title).not.toBe(first.title);
  });

  it('курс английского важнее разговора на нём', () => {
    courses.push({ name: 'Английский для академических целей' });
    banks['Английский для академических целей'] = [bank('Английский для академических целей', ['Эссе'])];
    expect(said('английским')).toMatchObject({ kind: 'new', title: 'Эссе' });
  });

  it('учить нечего: курсов нет или к лекциям нет вопросов', () => {
    banks = {};
    expect(said('социологией')).toMatchObject({ kind: 'ask', why: 'no-material', course: 'Социология' });
    courses = [];
    expect(said()).toMatchObject({ kind: 'ask', why: 'no-courses' });
  });
});

describe('уроки на диске', () => {
  it('картинка с листа переживает закрытие, чужое имя файла не проходит', () => {
    lessons.savePicture('u1', 'p1', Buffer.from('webp'));
    expect(lessons.pictures('u1')).toEqual({ p1: `data:image/webp;base64,${Buffer.from('webp').toString('base64')}` });
    expect(lessons.pictures('u2')).toEqual({});
    expect(() => lessons.savePicture('u1', '../../x', Buffer.from('1'))).toThrow();
    expect(() => lessons.savePicture('../u', 'x', Buffer.from('1'))).toThrow();
    expect(lessons.all()).toEqual([]);
  });
});
