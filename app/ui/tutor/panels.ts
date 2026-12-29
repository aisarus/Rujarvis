/** Листы поверх урока: выбор темы и итог. */

import type { LessonReport } from '../../../jarvis/tutor/types';
import type { LessonWish } from '../../../jarvis/tutor/choose';
import { TUTOR_VOICES } from '../../../jarvis/tutor/voiceNames';
import type { ChoiceView } from '../../tutorContract';
import { withMath } from './formula';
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

export function voicePanel(now: number, note: string | undefined, on: { pick(n: number): void; done(): void }): HTMLElement[] {
  const out: HTMLElement[] = [el('h1', '', T('Каким голосом говорить?', 'Which voice should I use?')), el('p', '', note ?? T('Нажми на имя, и голос скажет пару слов.', 'Press a name to hear a few words.'))];
  const buttons = TUTOR_VOICES.map((v, n) => {
    const b = press('pick', T(v.ru, v.en), () => {
      buttons.forEach((other, i) => other.setAttribute('aria-pressed', String(i === n)));
      on.pick(n);
    }, T(v.how.ru, v.how.en));
    b.setAttribute('aria-pressed', String(n === now));
    return b;
  });
  for (const female of [true, false]) {
    const list = el('div', 'choices voices');
    list.append(...buttons.filter((_, n) => TUTOR_VOICES[n]?.female === female));
    out.push(el('h2', '', female ? T('Женские', 'Female') : T('Мужские', 'Male')), list);
  }
  const row = el('div', 'row');
  row.append(press('main', T('Готово', 'Done'), on.done));
  out.push(row);
  return out;
}

const plural = (n: number, one: string, few: string, many: string): string => {
  const d = n % 100;
  return d % 10 === 1 && d !== 11 ? one : d % 10 >= 2 && d % 10 <= 4 && (d < 12 || d > 14) ? few : many;
};

const thousands = (n: number, lang: string): string => (n < 100_000 ? Math.round(n / 100) / 10 : Math.round(n / 1000)).toLocaleString(lang);

export function reportPanel(r: LessonReport, on: { again(): void; other(): void; close(): void }): HTMLElement[] {
  const out: HTMLElement[] = [el('h1', '', T('Что вышло', 'How it went'))];
  const score = el('div', 'score');
  const cell = (n: number, words: string, className = ''): void => {
    const d = el('div', className);
    d.append(el('b', '', String(n)), el('span', '', words));
    score.append(d);
  };
  if (r.own + r.helped + r.failed > 0) {
    cell(r.own, T('с первого раза, без помощи', 'first try, no help'), 'ok');
    if (r.helped) cell(r.helped, T('с помощью или не с первого раза', 'with help or a retry'));
    if (r.failed) cell(r.failed, T('не вышло', 'not solved'), 'bad');
    out.push(score);
  } else out.push(el('p', '', T('Заданий в этот раз не решали.', 'No tasks were attempted this time.')));
  if (r.summary) out.push(el('p', '', r.summary));
  if (r.mistakes.length) {
    out.push(el('h2', '', T('Где была ошибка', 'Where it went wrong')));
    const list = el('ul');
    list.append(...r.mistakes.map((m) => {
      const li = el('li');
      li.dir = 'auto';
      return withMath(li, m);
    }));
    out.push(list);
  }
  if (r.cards) out.push(el('p', '', T(`В повторение ${plural(r.cards, 'ушла', 'ушло', 'ушло')} ${r.cards} ${plural(r.cards, 'карточка', 'карточки', 'карточек')}: они ждут в «Учёбе».`, `${r.cards} review ${r.cards === 1 ? 'card is' : 'cards are'} waiting in Study.`)));
  const row = el('div', 'row');
  row.append(press('main', T('Ещё тема', 'Another topic'), on.again), press('plain', T('Выбрать самому', 'Pick one'), on.other), press('plain', T('Закрыть', 'Close'), on.close));
  out.push(row);
  out.push(el('p', 'spent', T(`${r.minutes} мин, ${r.replies} ${plural(r.replies, 'ответ', 'ответа', 'ответов')} репетитора. Из подписки: написано ${thousands(r.tokens, 'ru')} тыс. токенов${r.readTokens ? `, прочитано ${thousands(r.readTokens, 'ru')} тыс., почти всё повторно` : ''}`, `${r.minutes} min, ${r.replies} tutor replies. From your subscription: ${thousands(r.tokens, 'en')}k tokens written${r.readTokens ? `, ${thousands(r.readTokens, 'en')}k read, mostly from cache` : ''}`)));
  return out;
}
