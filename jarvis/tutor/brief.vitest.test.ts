import { describe, expect, it } from 'vitest';

import { emptyProgress, type EvidenceEvent, type LectureBank } from '../study/types';
import { matchCourse, rankTopics } from './brief';

const COURSES = [
  { name: 'Описательная статистика', hebrew: 'סטטיסטיקה תיאורית' },
  { name: 'Введение в микроэкономику' },
  { name: 'Введение в социологию' },
  { name: 'Математика А' },
  { name: 'Коммерческое право' },
];

describe('курс по услышанному', () => {
  it.each([
    ['статистикой', 'Описательная статистика'],
    ['описательной статистикой', 'Описательная статистика'],
    ['микроэкономикой', 'Введение в микроэкономику'],
    ['математикой', 'Математика А'],
    ['социологию', 'Введение в социологию'],
    ['правом', 'Коммерческое право'],
    ['סטטיסטיקה', 'Описательная статистика'],
    ['введением', null],
    ['химией', null],
    ['', null],
  ])('%s', (said, course) => {
    expect(matchCourse(said, COURSES)).toBe(course);
  });
});

function bank(lecture: string, number: number, topics: string[]): LectureBank {
  return {
    version: 1, lecture, notesFile: '', course: 'К', date: `2026-11-0${number}`, number, generatedAt: 0,
    topics: topics.map((title, i) => ({ id: `${lecture}#${i + 1}`, lecture, title })),
    questions: topics.map((_, i) => ({ id: `${lecture}#q${i}`, topicId: `${lecture}#${i + 1}`, prompt: '', options: [], correctIndex: 0, explanation: '', memoryHint: '', answer: '', source: { lecture } })),
    cards: [], tasks: [], warnings: [],
  };
}

describe('с чего начать', () => {
  const banks = [bank('Л1', 1, ['а', 'б']), bank('Л2', 2, ['в', 'г'])];
  const event = (topicId: string, outcome: EvidenceEvent['outcome'], at: number): EvidenceEvent => ({ id: `${topicId}${at}`, topicId, itemId: 'x', kind: 'recall', source: 'quiz', outcome, at });

  it('слабое раньше шаткого, шаткое раньше непроверенного', () => {
    const progress = { ...emptyProgress(), events: [event('Л1#2', 'failure', 1), event('Л1#2', 'failure', 2), event('Л1#1', 'success', 3)] };
    expect(rankTopics('К', banks, progress, 10).map((t) => t.title)).toEqual(['б', 'а', 'в', 'г']);
  });
  it('ничего не проверялось — с последней лекции', () => {
    expect(rankTopics('К', banks, emptyProgress(), 10).map((t) => t.title)).toEqual(['в', 'г', 'а', 'б']);
  });
  it('тема без вопросов и задач на урок не годится', () => {
    const empty = { ...bank('Л3', 3, ['д']), questions: [] };
    expect(rankTopics('К', [empty], emptyProgress(), 10)).toEqual([]);
  });
});
