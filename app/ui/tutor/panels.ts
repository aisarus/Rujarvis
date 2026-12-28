/** Листы поверх урока: выбор темы и итог. */

import type { LessonReport } from '../../../jarvis/tutor/types';
import type { LessonWish } from '../../../jarvis/tutor/choose';
import type { ChoiceView } from '../../tutorContract';
import { T } from './words';

function el<K extends keyof HTMLElementTagNameMap>(name: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(name);
  if (className) e.className = className;
  if (text !== undefined) {
    e.textContent = text;
    e.dir = 'auto';
  }
  return e;
}

function press(className: string, text: string, onClick: () => void, small?: string): HTMLButtonElement {
  const b = el('button', className);
  b.type = 'button';
  b.append(el('span', '', text));
  if (small) b.append(el('small', '', small));
  b.addEventListener('click', onClick);
  return b;
}

const STATES: Record<string, string> = {
  weak: T('слабое место', 'weak spot'),
  fragile: T('шатко', 'shaky'),
  covered: T('ещё не проверяли', 'not checked yet'),
  unseen: T('ещё не проверяли', 'not checked yet'),
  strong: T('знаешь', 'solid'),
};
const LEVELS = { start: T('начальный', 'beginner'), basic: T('средний', 'intermediate'), free: T('свободный', 'advanced') };

export function choicePanel(view: ChoiceView, on: { inLesson: boolean; begin(wish: LessonWish): void; back(): void; study(): void }): HTMLElement[] {
  const out: HTMLElement[] = [el('h1', '', T('Чем займёмся?', 'What shall we do?'))];
  if (view.why) out.push(el('p', '', view.why));
  const { resume } = view;
  if (resume) {
    const row = el('div', 'row');
    row.append(press('main', T(`Продолжить: ${resume.title}`, `Continue: ${resume.title}`), () => on.begin({ kind: 'resume', id: resume.id })));
    out.push(row);
  }
  if (view.courses.length > 0) {
    out.push(el('h2', '', T('По курсам, слабое сначала', 'Your courses, weakest first')));
    view.courses.forEach((course, i) => {
      const box = el('details');
      box.open = i === 0 && view.courses.length < 4;
      const list = el('div', 'choices');
      list.append(...course.topics.map((t) => press(`pick ${t.state === 'weak' ? 'weak' : ''}`, t.title, () => on.begin({ kind: 'topic', course: course.name, topicId: t.id }), [STATES[t.state] ?? '', t.lecture].filter(Boolean).join(', '))));
      box.append(el('summary', '', course.name), list);
      out.push(box);
    });
  }
  for (const target of ['en', 'he'] as const) {
    const scenes = view.scenes.filter((s) => s.target === target);
    if (scenes.length === 0 || (target === 'he' && !view.hebrew)) continue;
    out.push(el('h2', '', target === 'en' ? T('Поговорить на английском', 'Talk in English') : T('Поговорить на иврите', 'Talk in Hebrew')));
    const list = el('div', 'choices');
    list.append(...scenes.map((s) => press('pick', s.scene[0]?.toUpperCase() + s.scene.slice(1), () => on.begin({ kind: 'language', target, level: s.level, scene: s.scene }), T(`уровень ${LEVELS[s.level]}`, `${LEVELS[s.level]} level`))));
    out.push(list);
  }
  const row = el('div', 'row');
  if (on.inLesson) row.append(press('plain', T('Вернуться к уроку', 'Back to the lesson'), on.back));
  if (view.courses.length === 0) row.append(press('plain', T('Открыть «Учёбу»', 'Open Study'), on.study));
  if (row.childElementCount) out.push(row);
  return out;
}

const plural = (n: number, one: string, few: string, many: string): string => {
  const d = n % 100;
  return d % 10 === 1 && d !== 11 ? one : d % 10 >= 2 && d % 10 <= 4 && (d < 12 || d > 14) ? few : many;
};

export function reportPanel(r: LessonReport, on: { again(): void; other(): void; close(): void }): HTMLElement[] {
  const out: HTMLElement[] = [el('h1', '', T('Что вышло', 'How it went'))];
  const score = el('div', 'score');
  const cell = (n: number, words: string, className = ''): void => {
    const d = el('div', className);
    d.append(el('b', '', String(n)), el('span', '', words));
    score.append(d);
  };
  if (r.own + r.helped + r.failed > 0) {
    cell(r.own, T('без подсказок', 'solved on your own'), 'ok');
    if (r.helped) cell(r.helped, T('с подсказкой', 'solved with help'));
    if (r.failed) cell(r.failed, T('не вышло', 'not solved'), 'bad');
    out.push(score);
  } else out.push(el('p', '', T('Заданий в этот раз не решали.', 'No tasks were attempted this time.')));
  if (r.summary) out.push(el('p', '', r.summary));
  if (r.mistakes.length) {
    out.push(el('h2', '', T('Где была ошибка', 'Where it went wrong')));
    const list = el('ul');
    list.append(...r.mistakes.map((m) => el('li', '', m)));
    out.push(list);
  }
  if (r.cards) out.push(el('p', '', T(`В повторение ${plural(r.cards, 'ушла', 'ушло', 'ушло')} ${r.cards} ${plural(r.cards, 'карточка', 'карточки', 'карточек')}: они ждут в «Учёбе».`, `${r.cards} review ${r.cards === 1 ? 'card is' : 'cards are'} waiting in Study.`)));
  const row = el('div', 'row');
  row.append(press('main', T('Ещё тема', 'Another topic'), on.again), press('plain', T('Выбрать самому', 'Pick one'), on.other), press('plain', T('Закрыть', 'Close'), on.close));
  out.push(row);
  out.push(el('p', 'spent', T(`${r.minutes} мин, ${r.replies} ${plural(r.replies, 'ответ', 'ответа', 'ответов')} репетитора, ${(Math.round(r.tokens / 100) / 10).toLocaleString('ru')} тыс. токенов из подписки`, `${r.minutes} min, ${r.replies} tutor replies, ${Math.round(r.tokens / 100) / 10}k tokens of your subscription`)));
  return out;
}
