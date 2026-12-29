/**
 * Комната урока настоящим Электроном, скрытым окном: `pnpm jarvis:tutor-check`.
 *
 * `--stage` — без модели: на лист кладётся всё, что умеет рисовать репетитор,
 * рука ученика проводится мышью, снимки складываются в `--shots=<папка>`.
 * Без него — настоящий урок на копии учёбы: Claude, голос, доска, ответы
 * текстом, закрытие посреди урока и возврат. `--solve` — решения на листе,
 * пером и надписью, верные и неверные. `--voice` — ученик говорит в микрофон
 * окна голосом Piper: ответы, перебивание, кашель, голос репетитора из колонок.
 * `--voices` — «Стоп» кнопкой и смена голоса посреди рассказа.
 * `--speak=he|en` — разговор на языке, где ученик переспрашивает по-русски.
 */

import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { app, session, type BrowserWindow } from 'electron';

import { closeTutor, configureTutor, showTutor, tutorRoomForCheck } from '../../app/tutor';
import type { FromPage, ToPage } from '../../app/tutorContract';
import { openTutorWindow, sendToTutor, tutorWindow } from '../../app/tutorWindow';
import { parseDirectCommand } from '../../jarvis/control/commands';
import { jarvisPaths } from '../../jarvis/setup/paths';
import { SettingsStore } from '../../jarvis/setup/settings';
import { StudyStore } from '../../jarvis/study/store';
import { HebrewVoice } from '../../jarvis/tutor/hebrewVoice';
import { plotView } from '../../jarvis/tutor/lesson';
import { PlainVoice } from '../../jarvis/tutor/plainVoice';
import type { BoardItem, LessonRecord, SheetChange, SheetThing, SpeechLanguage } from '../../jarvis/tutor/types';

const arg = (name: string): string | undefined => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const shots = arg('shots') ?? mkdtempSync(path.join(os.tmpdir(), 'tutor-shots-'));
mkdirSync(shots, { recursive: true });

let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ПРОШЛО' : 'НЕ ПРОШЛО'}: ${name}${detail ? ` — ${detail}` : ''}`);
}

app.setPath('userData', mkdtempSync(path.join(os.tmpdir(), 'jarvis-tutor-check-')));
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
if (process.argv.includes('--calm')) app.commandLine.appendSwitch('force-prefers-reduced-motion');
app.on('window-all-closed', () => undefined);
app.on('web-contents-created', (_event, contents) => {
  // Проверку гоняют и ночью: урок идёт, а колонки молчат.
  contents.setAudioMuted(true);
});

/** Микрофон, в который говорит проверка: ровный шум комнаты, голос ученика и, по желанию, голос репетитора из колонок. */
const FAKE_MICROPHONE = `(() => {
  if (window.__student) return;
  const connect = AudioNode.prototype.connect;
  const lab = { context: null, out: null, leak: null };
  let speakers = null;
  // Каждый клип репетитора заодно идёт в «колонки», откуда его слышит микрофон.
  AudioNode.prototype.connect = function (to, ...rest) {
    if (this instanceof AudioBufferSourceNode && this.context !== lab.context) {
      if (!speakers) {
        speakers = this.context.createMediaStreamDestination();
        room();
        connect.call(lab.context.createMediaStreamSource(speakers.stream), lab.leak);
      }
      connect.call(this, speakers);
    }
    return connect.call(this, to, ...rest);
  };
  const room = () => {
    if (lab.context) return;
    const c = (lab.context = new AudioContext({ sampleRate: 48000 }));
    lab.out = c.createMediaStreamDestination();
    const noise = c.createBuffer(1, 48000 * 2, 48000);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i += 1) d[i] = (Math.random() - 0.5) * 0.004;
    const hiss = c.createBufferSource(); hiss.buffer = noise; hiss.loop = true; connect.call(hiss, lab.out); hiss.start();
    lab.leak = c.createGain(); lab.leak.gain.value = 0; connect.call(lab.leak, lab.out);
  };
  navigator.mediaDevices.getUserMedia = async () => { room(); window.__student.asked = true; return lab.out.stream.clone(); };
  window.__student = {
    leak: (k) => { room(); lab.leak.gain.value = k; },
    play: (base64, rate, gain = 1) => new Promise((done) => {
      room();
      const raw = Uint8Array.from(atob(base64), (x) => x.charCodeAt(0));
      const pcm = new Int16Array(raw.buffer);
      const b = lab.context.createBuffer(1, pcm.length, rate);
      const d = b.getChannelData(0);
      for (let i = 0; i < pcm.length; i += 1) d[i] = (pcm[i] / 32768) * gain;
      const s = lab.context.createBufferSource(); s.buffer = b; connect.call(s, lab.out); s.onended = () => done(true); s.start();
    }),
  };
})();`;

/** До скриптов страницы: на `dom-ready` урок успевал взять настоящий микрофон. */
function plugMicrophone(): void {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'jarvis-tutor-mic-')), 'mic.cjs');
  writeFileSync(file, `require('electron').webFrame.executeJavaScript(${JSON.stringify(FAKE_MICROPHONE)});`);
  session.defaultSession.registerPreloadScript({ type: 'frame', filePath: file });
}

function win(): BrowserWindow {
  const w = tutorWindow();
  if (!w) throw new Error('окна урока нет');
  return w;
}

async function shot(name: string): Promise<void> {
  // Спрятанное окно отдаёт прошлый кадр, а новый рисует только после просьбы.
  await win().webContents.capturePage(undefined, { stayHidden: true });
  await wait(150);
  const image = await win().webContents.capturePage(undefined, { stayHidden: true });
  writeFileSync(path.join(shots, `${name}.png`), image.toPNG());
}

const js = <T>(code: string): Promise<T> => win().webContents.executeJavaScript(code) as Promise<T>;

/** Провести пером по точкам листа (в единицах листа). */
async function draw(points: Array<[number, number]>): Promise<void> {
  const at = await js<{ x: number; y: number; k: number }>(`(() => { const r = document.getElementById('sheet').getBoundingClientRect(); return { x: r.left, y: r.top, k: r.width / 1000 }; })()`);
  const w = win().webContents;
  const spot = ([x, y]: [number, number]): { x: number; y: number } => ({ x: Math.round(at.x + x * at.k), y: Math.round(at.y + y * at.k) });
  w.sendInputEvent({ type: 'mouseMove', ...spot(points[0] as [number, number]) });
  w.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...spot(points[0] as [number, number]) });
  for (const p of points.slice(1)) {
    w.sendInputEvent({ type: 'mouseMove', button: 'left', modifiers: ['leftbuttondown'], ...spot(p) });
    await wait(6);
  }
  w.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...spot(points.at(-1) as [number, number]) });
  await wait(40);
}

/** Цифры ломаными: писать «от руки» в проверке больше некому. */
const GLYPHS: Record<string, Array<Array<[number, number]>>> = {
  '0': [[[5, 0], [1, 4], [0, 11], [2, 18], [6, 20], [10, 16], [11, 8], [9, 2], [5, 0]]],
  '1': [[[1, 6], [6, 0], [6, 20]]],
  '2': [[[1, 4], [5, 0], [10, 2], [10, 7], [5, 13], [0, 20], [11, 20]]],
  '3': [[[1, 2], [6, 0], [10, 4], [5, 9], [10, 13], [8, 19], [1, 19]]],
  '4': [[[8, 20], [8, 0], [0, 13], [12, 13]]],
  '5': [[[10, 0], [2, 0], [1, 8], [7, 7], [11, 12], [8, 19], [1, 19]]],
  '6': [[[9, 0], [3, 6], [0, 14], [4, 20], [10, 17], [9, 11], [3, 11], [1, 14]]],
  '7': [[[0, 0], [11, 0], [4, 20]]],
  '8': [[[6, 9], [1, 5], [5, 0], [10, 4], [6, 9], [1, 15], [5, 20], [11, 16], [6, 9]]],
  '9': [[[10, 6], [5, 10], [1, 5], [5, 0], [10, 3], [10, 10], [6, 20]]],
  '+': [[[6, 4], [6, 16]], [[0, 10], [12, 10]]],
  '-': [[[1, 10], [11, 10]]],
  '=': [[[1, 7], [11, 7]], [[1, 13], [11, 13]]],
  '/': [[[10, 0], [1, 20]]],
  '.': [[[4, 18], [6, 18], [6, 20], [4, 20], [4, 18]]],
  '*': [[[6, 9], [7, 11], [5, 11], [6, 9]]],
};

async function write(text: string, x: number, y: number, size = 2): Promise<void> {
  let left = x;
  for (const c of text) {
    for (const stroke of GLYPHS[c] ?? []) {
      const dense: Array<[number, number]> = [];
      stroke.forEach(([px, py], i) => {
        const [qx, qy] = stroke[i - 1] ?? [px, py];
        for (let k = 1; k <= 4; k += 1) dense.push([left + (qx + ((px - qx) * k) / 4) * size, y + (qy + ((py - qy) * k) / 4) * size]);
      });
      await draw(dense);
    }
    left += (c === ' ' ? 9 : 17) * size;
  }
}

// ——— Сцена без модели ———

async function stage(): Promise<void> {
  const got: FromPage[] = [];
  const size = arg('size')?.split('x').map(Number);
  openTutorWindow({ language: process.argv.includes('--en') ? 'en' : 'ru', hidden: true, onMessage: (m) => got.push(m), onMic: () => undefined, onClosed: () => undefined });
  if (size) win().setContentSize(size[0] as number, size[1] as number);
  for (let i = 0; i < 100 && !got.some((m) => m.type === 'ready'); i += 1) await wait(100);
  check('страница поднялась', got.some((m) => m.type === 'ready'));
  const send = (m: ToPage): void => sendToTutor(m);
  let n = 0;
  const item = (op: BoardItem['op']): void => send({ type: 'draw', turn: 1, n: n++, item: { id: `i${n}`, op } as BoardItem });
  const say = (text: string): void => {
    send({ type: 'say', turn: 1, n, text });
    send({ type: 'silent', turn: 1, n: n++ });
  };
  const settle = async (): Promise<void> => {
    send({ type: 'end-of-turn', turn: 1, expects: 'answer' });
    let spoke = false;
    for (let i = 0; i < 120; i += 1) {
      await wait(100);
      const now = await js<string>(`document.getElementById('room').dataset.state`);
      spoke ||= now === 'speaking';
      if (spoke && now === 'listening') break;
    }
    await wait(700);
  };
  await wait(500);
  await shot('0-готовит');
  send({ type: 'lesson', view: { id: 'x', title: 'Медиана по сгруппированным данным', courseTitle: 'Описательная статистика', mode: 'course', step: 'explain', activeMs: 184_000, pages: [], pictures: {}, resumed: false, turns: [] } });
  send({ type: 'hearing', state: 'ready' });
  send({ type: 'thinking', turn: 1 });
  send({ type: 'page', turn: 1, n: n++, title: 'Где середина?' });
  item({ op: 'write', text: 'Всего 50 студентов, середина на 25-м' });
  say('Смотри, всего пятьдесят студентов, значит середина это двадцать пятый.');
  await wait(1500);
  await shot('1-говорит');
  item({ op: 'math', tex: 'Me = L_0 + \\frac{\\frac{n}{2} - F_{i-1}}{f_i}\\cdot h' });
  item({ op: 'mark', kind: 'circle', target: 'n2' });
  say('Вот формула, половину данных я обвёл.');
  item({ op: 'term', term: 'שכיחות מצטברת', reading: 'шхиху́т мицтабэ́рэт', meaning: 'накопленная частота' });
  item({ op: 'mark', kind: 'underline', target: 'накопленная' });
  say('Это накопленная частота.');
  await settle();
  await shot('2-твой-ход');
  send({ type: 'page', turn: 1, n: n++, title: 'Рост и доход' });
  item({ op: 'plot', view: plotView({ title: 'Плотность', fn: [{ f: 'exp(-x^2/2)/2.5', label: 'f(x)' }, { f: '0.2+0.05*x', dash: true }], x: [-4, 4], area: { from: -1, to: 1 }, points: [{ x: 0, y: 0.4, label: 'мода' }], xLabel: 'x' }) });
  item({ op: 'chart', spec: { type: 'hist', title: 'Время в пути', labels: ['0–10', '10–20', '20–30', '30–40'], values: [6, 14, 21, 9], accent: [2], xLabel: 'минуты' } });
  say('Столбик двадцать тридцать самый высокий.');
  await settle();
  await shot('3-график');
  send({ type: 'page', turn: 1, n: n++, title: 'Схема и таблица' });
  item({ op: 'scheme', spec: { nodes: [{ id: 'a', text: 'Важен порядок?' }, { id: 'b', text: 'Размещения' }, { id: 'c', text: 'Сочетания', accent: true }], edges: [{ from: 'a', to: 'b', text: 'да' }, { from: 'a', to: 'c', text: 'нет' }] } });
  item({ op: 'table', head: ['Случай', 'Было', 'Поменяли'], rows: [['разные роли', 'Аня, Боря', 'новый вариант'], ['дежурные', 'Аня, Боря', 'то же самое']] });
  item({ op: 'fix', wrong: 'I am agree', right: 'I agree', why: 'agree уже глагол' });
  say('Так порядок не важен.');
  await settle();
  await shot('4-схема');
  send({ type: 'page', turn: 1, n: n++, title: 'Твоя задача' });
  item({ op: 'task', card: { id: 'q1', kind: 'quiz', text: 'מה מודד החציון?', translation: 'Что измеряет медиана?', options: [{ text: 'את הערך האמצעי', translation: 'значение посередине' }, { text: 'את הערך השכיח', translation: 'самое частое значение' }, { text: 'את הממוצע', translation: 'среднее' }] } });
  say('Что из этого про медиану?');
  await settle();
  send({ type: 'verdict', task: 'q1', verdict: 'wrong', given: '2', why: 'Самое частое значение это мода, а не медиана.' });
  await wait(900);
  await shot('5-неверно');
  send({ type: 'page', turn: 1, n: n++, title: 'Формулы в вариантах' });
  item({ op: 'task', card: { id: 'q3', kind: 'quiz', text: 'איזו נוסחה מתאימה כאשר הסדר לא חשוב ויש חזרה?', translation: 'Какая формула, когда порядок не важен и есть повторение?', options: [{ text: '$\\dfrac{n!}{(n-k)!}$' }, { text: '$\\dbinom{n+k-1}{k}$' }, { text: '\\binom{n}{k}' }, { text: '$n!$' }] } });
  item({ op: 'task', card: { id: 'q4', kind: 'words', text: '5 друзей берут 2 одинаковых билета в кино, одному могут достаться оба сразу. Важен ли здесь порядок?' } });
  item({ op: 'mark', kind: 'underline', target: 'могут достаться оба сразу. Важен ли' });
  item({ op: 'mark', kind: 'underline', target: 'такого текста на листе нет' });
  say('Выбирай.');
  await settle();
  send({ type: 'verdict', task: 'q4', verdict: 'correct', given: '20', why: '' });
  await wait(700);
  await shot('5а-формулы-в-вариантах');
  check('формулы в вариантах нарисованы', (await js<number>(`document.querySelectorAll('.option .katex-html').length`)) === 4 && !(await js<string>(`[...document.querySelectorAll('.option .katex-html')].map((e) => e.innerText).join()`)).includes('$'));
  check('подчёркнуто только найденное', (await js<number>(`document.querySelectorAll('.mark.underline').length`)) === 1);
  item({ op: 'task', card: { id: 'q2', kind: 'number', text: 'В интервале 20–30 лежит 21 человек, до него накоплено 20. Найди медиану для n = 50.', unit: 'минут' } });
  say('Теперь посчитай сам.');
  await settle();
  await wait(1300);
  const y = await js<number>(`Math.max(...[...document.querySelectorAll('.item')].map((e) => e.offsetTop + e.offsetHeight))`);
  await js(`document.getElementById('viewport').scrollTop = 1e6`);
  await wait(300);
  await write('25-20=5', 130, y + 25, 1.7);
  await write('5/21=024', 130, y + 80, 1.7);
  await write('20+24=224', 130, y + 135, 1.7);
  await wait(400);
  await wait(400);
  check('чернила дошли', got.some((m) => m.type === 'sheet' && m.change.ink.length > 10));
  check('строки пронумерованы', (await js<number>(`document.querySelectorAll('.line-no').length`)) === 3, `${await js<number>(`document.querySelectorAll('.line-no').length`)} строк`);
  send({ type: 'draw', turn: 1, n: n++, item: { id: `s${n}`, op: { op: 'spot', line: 3, mark: 'wrong' } } });
  send({ type: 'verdict', task: 'q2', verdict: 'wrong', given: '22,4', why: '' });
  say('Две первые строки верные, а в третьей ты забыл умножить на ширину.');
  await wait(2600);
  await shot('6-ошибка-в-строке');
  const spots = (): Promise<number> => js<number>(`document.querySelectorAll('.spot').length`);
  check('ошибка в строке обведена', (await spots()) === 1);
  item({ op: 'spot', line: 1, mark: 'right' });
  say('А первая верная.');
  await wait(2600);
  await shot('6а-верная-строка');
  check('верная строка с галочкой, кружок у ошибки остался', (await spots()) === 2);
  send({ type: 'snapshot', id: 7 });
  for (let i = 0; i < 30 && !got.some((m) => m.type === 'snapshot'); i += 1) await wait(100);
  const snap = got.find((m): m is Extract<FromPage, { type: 'snapshot' }> => m.type === 'snapshot');
  check('снимок доски для репетитора есть', Boolean(snap?.look?.png && snap.look.png.length > 3000), snap?.look?.text.replace(/\n/gu, ' / '));
  if (snap?.look?.png) writeFileSync(path.join(shots, '7-снимок-для-репетитора.png'), Buffer.from(snap.look.png));
  await settle();
  // Кнопки ленты проверка ищет по русским подписям; с `--en` смотрим только вид.
  if (!process.argv.includes('--en')) await tools(got, send);
  send({ type: 'finished', report: { minutes: 24, own: 5, helped: 2, failed: 1, mistakes: ['Медиана для n = 50: забыто умножение на ширину интервала'], cards: 2, summary: 'Середину находишь уверенно, а формулу собираешь с пропуском ширины. В следующий раз начнём с неё.', replies: 31, tokens: 12_430 } });
  await wait(1200);
  await shot('8-итог');
  send({ type: 'choice', view: { why: 'Такого курса не нашлось. Выбери сам:', resume: { id: 'a', title: 'Дисперсия', course: 'Описательная статистика' }, courses: [{ name: 'Описательная статистика', topics: [{ id: '1', title: 'Медиана по сгруппированным данным', state: 'weak', lecture: 'лекция 4' }, { id: '2', title: 'Дисперсия', state: 'covered', lecture: 'лекция 5' }] }], scenes: [{ target: 'en', level: 'basic', scene: 'возврат бракованных наушников в магазин' }], hebrew: false } });
  for (let i = 0; i < 50 && !(await js<boolean>(`document.body.innerText.includes('Выбери сам')`)); i += 1) await wait(100);
  await wait(1500);
  await shot('9-выбор');
  const bad = got.filter((m): m is Extract<FromPage, { type: 'trouble' }> => m.type === 'trouble');
  check('на странице нет ошибок', bad.length === 0, bad.map((b) => b.text).join(' | ').slice(0, 400));
}

// ——— Инструменты листа ———

/** В спрятанном окне плавная прокрутка доезжает когда захочет — ждём, пока лист правда вверху. */
async function toTop(): Promise<void> {
  for (let i = 0; i < 12; i += 1) {
    await js(`(() => { const v = document.getElementById('viewport'); v.scrollTop = 1; v.scrollTop = 0; })()`);
    await wait(120);
  }
}

async function tools(got: FromPage[], send: (m: ToPage) => void): Promise<void> {
  const w = win().webContents;
  const last = (): Extract<FromPage, { type: 'sheet' }> | undefined => got.filter((m): m is Extract<FromPage, { type: 'sheet' }> => m.type === 'sheet').at(-1);
  const things = (): SheetThing[] => last()?.change.things ?? [];
  const press = (selector: string): Promise<void> => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const tool = (name: string): Promise<void> => press(`#ribbon [aria-label="${name}"]`);
  const key = (keyCode: string, modifiers: Array<'control' | 'shift'> = []): void => {
    w.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    w.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  };
  const type = async (text: string): Promise<void> => {
    for (const c of text) {
      if (c === '\n') {
        key('Enter');
        w.sendInputEvent({ type: 'char', keyCode: '\r' });
      } else w.sendInputEvent({ type: 'char', keyCode: c });
      await wait(4);
    }
    await wait(60);
  };
  await press('#pager [aria-label="Чистый лист"]');
  await wait(500);
  check('ученик завёл свой лист', last()?.page === 5 && things().length === 0, `лист ${last()?.page}`);

  await tool('Надпись');
  await draw([[120, 60], [121, 60]]);
  await type('Me = 20 + 5/21 * 10 = 22,4\nвторая строка');
  await wait(600);
  await shot('t1-надпись');
  check('надпись набирается', JSON.stringify(things()).includes('вторая строка'), JSON.stringify(things()).slice(0, 200));
  await js(`document.querySelector('.thing.editing').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
  await tool('Жирный');
  await tool('Крупнее');
  await wait(500);
  const text = things()[0];
  check('жирный и размер — всей надписи', text?.kind === 'text' && text.size === 27 && /font-weight|<b>/u.test(text.html), JSON.stringify(text).slice(0, 240));

  await tool('Линии и фигуры');
  await wait(80);
  await shot('t2-меню-фигур');
  await tool('Прямоугольник');
  await draw([[560, 60], [640, 100], [800, 190]]);
  await tool('Заштриховать');
  await tool('Линии и фигуры');
  await tool('Стрелка');
  await draw([[470, 120], [500, 120], [550, 120]]);
  await wait(500);
  check('фигуры встали', things().filter((t) => t.kind === 'shape').length === 2 && things().some((t) => t.kind === 'shape' && t.fill));
  check('ровная стрелка видна', things().some((t) => t.kind === 'shape' && t.h === 0) && (await js<boolean>(`[...document.querySelectorAll('.shape-thing svg')].every((s) => s.viewBox.baseVal.width > 0 && s.viewBox.baseVal.height > 0)`)));

  await tool('Вставить таблицу');
  await wait(60);
  await shot('t3-меню-таблицы');
  await press('.table-size button:nth-child(9)');
  await wait(100);
  await type('x');
  key('Tab');
  await type('f');
  key('Tab');
  await type('F');
  key('Tab');
  await type('10');
  await js(`document.querySelector('.thing.editing').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
  await wait(500);
  const table = things().find((t) => t.kind === 'table');
  check('таблица заполняется с клавиатуры', table?.kind === 'table' && table.cells[0]?.join() === 'x,f,F' && table.cells[1]?.[0] === '10', JSON.stringify(table));

  await js(`(async () => {
    const c = document.createElement('canvas'); c.width = 900; c.height = 500;
    const x = c.getContext('2d'); x.fillStyle = '#dfe9d8'; x.fillRect(0, 0, 900, 500); x.fillStyle = '#334'; x.font = '60px sans-serif'; x.fillText('Фото задачи: 2x + 6 = 14', 60, 260);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const d = new DataTransfer(); d.items.add(new File([blob], 'фото.png', { type: 'image/png' }));
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
  })()`);
  await wait(2500);
  check('картинка вставляется из буфера', things().some((t) => t.kind === 'image') && got.some((m) => m.type === 'picture' && m.bytes.length > 500), `${things().map((t) => t.kind).join()} ${got.filter((m) => m.type === 'picture').map((m) => (m.type === 'picture' ? m.bytes.length : 0)).join()}`);

  const box = things()[0] as SheetThing;
  await toTop();
  await wait(1300);
  await tool('Выделить и двигать');
  await draw([[box.x + 40, box.y + 20], [box.x + 60, box.y + 60], [box.x + 60, box.y + 120]]);
  await wait(500);
  const moved = things()[0] as SheetThing;
  check('надпись двигается мышкой', Math.abs(moved.y - box.y - 100) < 6, `${box.y} → ${moved.y}`);
  await tool('Отменить');
  await wait(500);
  check('«Отменить» возвращает', Math.abs((things()[0] as SheetThing).y - box.y) < 1);
  await tool('Вернуть');
  await wait(500);
  check('«Вернуть» повторяет', Math.abs((things()[0] as SheetThing).y - moved.y) < 1);
  const before = things().length;
  key('D', ['control']);
  await wait(500);
  check('копия сделана', things().length === before + 1, `${before} → ${things().length}`);
  key('Delete');
  await wait(500);
  check('удаляется клавишей', things().length === before, `${things().length}`);
  await toTop();
  await wait(300);
  await shot('t4-всё-вместе');

  await press('#pager [aria-label="Чистый лист"]');
  await wait(400);
  await tool('Ручка');
  await write('8-3=5', 130, 60, 1.7);
  await tool('Линии и фигуры');
  await tool('Прямоугольник');
  await draw([[420, 60], [500, 100], [620, 160]]);
  await wait(500);
  const drawnBefore = [last()?.change.ink.length ?? 0, things().length];
  await tool('Ластик');
  await draw([[110, 85], [640, 100]]);
  await wait(600);
  await shot('t7-ластик');
  check('ластик одним движением стёр всё, по чему прошёл', (last()?.change.ink.length ?? 9) === 0 && things().length === 0, `${drawnBefore.join(' и ')} → ${last()?.change.ink.length} и ${things().length}`);
  await tool('Отменить');
  await wait(500);
  check('стёртое возвращается одним «Отменить»', last()?.change.ink.length === drawnBefore[0] && things().length === drawnBefore[1]);
  await press('#pager [aria-label="Прошлый лист"]');
  await wait(400);
  await toTop();

  const asked = Date.now();
  send({ type: 'snapshot', id: 8 });
  for (let i = 0; i < 60 && !got.some((m) => m.type === 'snapshot' && m.id === 8); i += 1) await wait(100);
  const look = got.find((m): m is Extract<FromPage, { type: 'snapshot' }> => m.type === 'snapshot' && m.id === 8)?.look;
  const took = Date.now() - asked;
  check('снимок доски готов за полторы секунды', Boolean(look?.png) && took < 1_500, `${took} мс`);
  check('репетитор получает напечатанное словами', Boolean(look?.text.includes('22,4') && look.text.includes('ряд таблицы: x | f | F')), look?.text.replace(/\n/gu, ' / '));
  if (look?.png) writeFileSync(path.join(shots, 't5-снимок-листа.png'), Buffer.from(look.png));

  // Тот же лист, загруженный заново, как после возврата к уроку.
  const pages = got.filter((m): m is Extract<FromPage, { type: 'sheet' }> => m.type === 'sheet' && m.page === 5).at(-1)?.change as SheetChange;
  const picture = got.find((m): m is Extract<FromPage, { type: 'picture' }> => m.type === 'picture');
  send({ type: 'lesson', view: { id: 'x', title: 'Медиана', courseTitle: 'Описательная статистика', mode: 'course', step: 'own', activeMs: 184_000, pages: [{ ...pages, items: [] }], pictures: picture ? { [picture.id]: `data:image/webp;base64,${Buffer.from(picture.bytes).toString('base64')}` } : {}, resumed: true, turns: [] } });
  await wait(900);
  await shot('t6-после-возврата');
  check('после возврата всё на месте', (await js<number>(`document.querySelectorAll('.thing').length`)) === before && (await js<boolean>(`document.querySelector('.image-thing img').naturalWidth > 100`)));

  send({ type: 'hearing', state: 'ready' });
  await wait(100);
  await press('#voice');
  check('«Голос» просит выбор', got.some((m) => m.type === 'voices' && m.open));
  send({ type: 'voices', now: 6 });
  await wait(300);
  await shot('t7-голоса');
  await js(`[...document.querySelectorAll('.voices .pick')].find((b) => b.innerText.startsWith('Вера')).click()`);
  check('нажатый голос отмечен и отправлен', got.some((m) => m.type === 'voice' && m.n === 0) && (await js<string>(`[...document.querySelectorAll('.voices [aria-pressed="true"]')].map((b) => b.innerText.split('\\n')[0]).join()`)) === 'Вера');
  await press('.slip .main');
  check('«Готово» возвращает урок', got.some((m) => m.type === 'voices' && !m.open) && (await js<boolean>(`document.getElementById('panel').hidden`)));
}

// ——— Настоящий урок ———

interface Live {
  copy: string;
  lines: string[];
  state(): Promise<string>;
  turnOver(limit?: number): Promise<boolean>;
  talk(): Promise<string[]>;
  type(text: string): Promise<void>;
  done(): Promise<void>;
}

async function live(): Promise<Live | null> {
  const home = jarvisPaths();
  const source = path.join(home.data, 'study');
  if (!existsSync(source) || readdirSync(source).length === 0) {
    console.log('НЕЧЕМ МЕРИТЬ: заготовленных лекций нет — pnpm jarvis:study-prepare');
    app.exit(2);
    return null;
  }
  const copy = mkdtempSync(path.join(os.tmpdir(), 'jarvis-tutor-copy-'));
  cpSync(source, path.join(copy, 'study'), { recursive: true });
  let settings = new SettingsStore(home.settings).get();
  const lines: string[] = [];
  configureTutor({
    settings: () => settings,
    save: (patch) => (settings = { ...settings, ...patch }),
    paths: { ...home, data: copy, ...(arg('voices') ? { voiceModels: arg('voices') as string } : {}) },
    sources: () => ({ store: new StudyStore(path.join(copy, 'study')), vaultRoot: copy, notes: 'ru' }),
    hidden: true,
    log: (l) => {
      lines.push(l);
      console.log(`  · ${l}`);
    },
  });
  const state = (): Promise<string> => js(`document.getElementById('room').dataset.state`);
  const turnOver = async (limit = 90_000): Promise<boolean> => {
    const until = Date.now() + limit;
    await wait(1500);
    while (Date.now() < until) {
      if ((await state()) === 'listening') {
        await wait(1200);
        if ((await state()) === 'listening') return true;
      }
      await wait(200);
    }
    return false;
  };
  const talk = (): Promise<string[]> => js(`[...document.querySelectorAll('#log p')].map((p) => (p.className === 'student' ? 'УЧЕНИК: ' : 'РЕПЕТИТОР: ') + p.textContent)`);
  const type = (text: string): Promise<void> => js(`(() => { const i = document.getElementById('text'); i.value = ${JSON.stringify(text)}; document.getElementById('say').requestSubmit(); })()`);
  const done = async (): Promise<void> => {
    const delays = [...(tutorRoomForCheck()?.delays ?? [])];
    console.log(`задержки ответа, с: ${delays.map((d) => (d / 1000).toFixed(1)).join(', ')}`);
    console.log(`пауза после первой фразы, с: ${(tutorRoomForCheck()?.gaps ?? []).map((d) => (d / 1000).toFixed(1)).join(', ')}`);
    const bad = lines.filter((l) => l.startsWith('страница:'));
    check('на странице нет ошибок', bad.length === 0, bad.join(' | '));
    closeTutor();
    await wait(1500);
    try {
      rmSync(copy, { recursive: true, force: true });
    } catch {
      // Процесс модели ещё держит папку — временная, система уберёт.
    }
  };
  return { copy, lines, state, turnOver, talk, type, done };
}

async function real(): Promise<void> {
  const it = await live();
  if (!it) return;
  const { copy, turnOver, talk, type } = it;
  showTutor({ kind: 'said', subject: arg('course') ?? 'статистикой' });
  showTutor({ kind: 'said', subject: 'статистикой' });
  check('репетитор начал сам и отдал ход', await turnOver(120_000));
  await shot('r1-начало');
  const id = tutorRoomForCheck()?.lesson.record.id;
  showTutor();
  check('второе нажатие второй урок не открыло', tutorRoomForCheck()?.lesson.record.id === id);
  for (const said of (arg('say') ?? 'Я думаю, второй вариант|Не понял|Дай задачу на счёт').split('|')) {
    await type(said);
    check(`ответил на «${said}»`, await turnOver());
  }
  await shot('r2-разговор');
  const before = await talk();
  console.log(before.join('\n'));
  await type('Расскажи подробно, зачем всё это нужно');
  await wait(3500);
  win().close();
  await wait(1200);
  check('окно закрылось посреди урока', tutorWindow() === null);
  const saved = readdirSync(path.join(copy, 'tutor')).filter((f) => f.endsWith('.json'));
  check('урок сохранён один', saved.length === 1, saved.join(', '));
  const record = JSON.parse(readFileSync(path.join(copy, 'tutor', saved[0] as string), 'utf8')) as { turns: unknown[]; endedAt?: number };
  check('в нём весь разговор', record.turns.length >= 6 && !record.endedAt, `${record.turns.length} реплик`);
  showTutor();
  check('возврат: репетитор продолжил', await turnOver(120_000));
  check('тот же урок', tutorRoomForCheck()?.lesson.record.id === id);
  await shot('r3-возврат');
  console.log((await talk()).slice(-4).join('\n'));
  await it.done();
}

/** «Стоп» кнопкой и смена голоса посреди рассказа. Чей голос звучит, видно по высоте тона. */
async function voices(): Promise<void> {
  const it = await live();
  if (!it) return;
  showTutor({ kind: 'said', subject: arg('course') ?? 'статистикой' });
  await wait(300);
  await js(`(() => {
    window.__played = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      const rate = this.buffer.sampleRate, x = this.buffer.getChannelData(0), tones = [], size = Math.round(rate * 0.064);
      for (let at = 0; at + size < x.length; at += size) {
        let power = 0, best = 0, lag = 0;
        for (let i = 0; i < size; i += 1) power += x[at + i] ** 2;
        if (power / size < 0.002) continue;
        for (let l = Math.round(rate / 400); l < rate / 70; l += 2) {
          let c = 0;
          for (let i = 0; i + l < size; i += 2) c += x[at + i] * x[at + i + l];
          c /= size - l;
          if (c > best) { best = c; lag = l; }
        }
        if (lag && best > (0.25 * power) / size) tones.push(rate / lag);
      }
      tones.sort((a, b) => a - b);
      window.__played.push({ hz: Math.round(tones[tones.length >> 1] || 0), s: +(x.length / rate).toFixed(1) });
      return start.apply(this, args);
    };
  })()`);
  const played = (): Promise<Array<{ hz: number; s: number }>> => js('window.__played');
  const until = async (state: string, limit: number): Promise<number | null> => {
    for (const from = Date.now(); Date.now() - from < limit; await wait(25)) if ((await it.state()) === state) return Date.now() - from;
    return null;
  };
  const press = (id: string): Promise<void> => js(`document.getElementById('${id}').click()`);
  check('репетитор начал', await it.turnOver(120_000));
  const female = (await played()).filter((p) => p.s > 0.8);
  check('начал женским голосом', female.length > 0 && female.every((p) => p.hz > 145), JSON.stringify(female));

  await it.type('Расскажи подробно, зачем вообще нужна эта тема, в нескольких фразах');
  await until('speaking', 30_000);
  await wait(1_500);
  await shot('v1-говорит');
  await press('stop');
  const quiet = await until('listening', 5_000);
  const after = (await played()).length;
  await wait(3_000);
  check('кнопка «Стоп» замолкает сразу', quiet !== null && quiet < 400 && (await played()).length === after, `${quiet} мс`);

  await it.type('Продолжай, расскажи ещё три-четыре вещи про это подряд');
  await until('speaking', 30_000);
  await wait(1_200);
  await press('voice');
  await wait(400);
  await shot('v2-выбор');
  const lessonHeard = (await played()).length;
  await wait(1_500);
  check('пока выбирают, урок молчит', (await played()).length === lessonHeard && (await it.state()) === 'paused');
  for (const [name, low] of [['Борис', true], ['Соня', false], ['Илья', true]] as const) {
    const before = (await played()).length;
    const pressed = Date.now();
    await js(`[...document.querySelectorAll('.voices .pick')].find((b) => b.innerText.startsWith('${name}')).click()`);
    for (let i = 0; i < 400 && (await played()).length === before; i += 1) await wait(25);
    const sample = (await played())[before];
    check(`${name} представился`, sample !== undefined && sample.hz > 0 && sample.hz < 150 === low, `${JSON.stringify(sample)}, через ${Date.now() - pressed} мс`);
    await wait(400);
  }
  const trials = (await played()).length;
  await js(`document.querySelector('.slip .main').click()`);
  await it.turnOver();
  const rest = (await played()).slice(trials).filter((p) => p.s > 0.8);
  check('дальше тот же рассказ новым голосом', rest.length > 0 && rest.slice(1).every((p) => p.hz < 160), JSON.stringify(rest));
  await it.type('Ты сам это понял или тебе рассказали? Ответь о себе одной фразой');
  await it.turnOver();
  console.log((await it.talk()).slice(-9).join('\n'));
  await it.done();
}

/** Число так, как его напишет ученик пером: глифы проверки знают цифры и знаки. */
function plain(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

/** Решения на листе: верное должно быть засчитано, неверное — нет, пером и надписью. */
async function solve(): Promise<void> {
  const it = await live();
  if (!it) return;
  const { turnOver, talk, type } = it;
  showTutor({ kind: 'said', subject: arg('course') ?? 'статистикой' });
  check('репетитор начал', await turnOver(120_000));
  const current = (): ReturnType<NonNullable<ReturnType<typeof tutorRoomForCheck>>['lesson']['current']> => tutorRoomForCheck()?.lesson.current();
  const fresh = async (used: ReadonlySet<string>): Promise<NonNullable<ReturnType<typeof current>> | null> => {
    for (const ask of ['Дай мне задачу на счёт, решу на доске', 'Дай другую задачу с числовым ответом, посчитаю сам', 'Нужна задача, где в ответе число']) {
      const now = current();
      if (now?.kind === 'number' && !used.has(now.id) && now.attempts.length === 0) return now;
      await type(ask);
      await turnOver();
    }
    const now = current();
    return now?.kind === 'number' && !used.has(now.id) ? now : null;
  };
  const free = async (): Promise<number> => {
    const y = await js<number>(`(() => { const s = document.getElementById('sheet').getBoundingClientRect(); const k = s.width / 1000; return Math.max(0, ...[...document.querySelectorAll('#sheet .item, #sheet .thing, #sheet .line-no')].map((e) => (e.getBoundingClientRect().bottom - s.top) / k)); })()`);
    await js(`document.getElementById('viewport').scrollTop = 1e6`);
    await wait(1500);
    return y + 25;
  };
  const press = (label: string): Promise<void> => js(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)}).click()`);
  const attempts = (id: string): string => (tutorRoomForCheck()?.lesson.record.tasks.find((t) => t.id === id)?.attempts ?? []).map((a) => `${a.given}:${a.verdict}`).join(', ');
  const used = new Set<string>();
  const run = async (name: string, right: boolean, put: (value: string, y: number) => Promise<void>): Promise<void> => {
    // Ошибся — та же задача ещё открыта, и верное решение пишется к ней.
    const open = current();
    const task = right && open?.kind === 'number' && open.attempts.length > 0 ? open : await fresh(used);
    if (!task || task.reference === undefined) {
      check(name, false, 'задачи с числом не дождался');
      return;
    }
    used.add(task.id);
    const value = plain(right ? task.reference : task.reference * 2 + 3);
    console.log(`  задача: ${task.text} | эталон ${task.reference} | пишу ${value}`);
    await put(value, await free());
    await wait(700);
    await press('Проверь');
    await turnOver();
    const got = attempts(task.id).split(', ').at(-1) ?? '';
    check(name, right ? got.endsWith(':correct') : got.endsWith(':wrong'), attempts(task.id) || 'попытки нет');
    await shot(`s-${name}`);
  };
  const byPen = (value: string, y: number): Promise<void> => write(`=${value}`, 140, y, 2);
  const byText = async (value: string, y: number): Promise<void> => {
    await js(`document.querySelector('#ribbon [aria-label="Надпись"]').click()`);
    await draw([[140, y], [141, y]]);
    for (const c of `Ответ: ${value.replace('.', ',')}`) win().webContents.sendInputEvent({ type: 'char', keyCode: c });
    await wait(200);
    await js(`document.querySelector('.thing.editing').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await js(`document.querySelector('#ribbon [aria-label="Ручка"]').click()`);
  };
  await run('неверное пером не засчитано', false, byPen);
  await run('верное пером засчитано', true, byPen);
  await run('неверное надписью не засчитано', false, byText);
  await run('верное надписью засчитано', true, byText);
  console.log((await talk()).join('\n'));
  await it.done();
}

interface Clip {
  base64: string;
  rate: number;
  ms: number;
}

/** Рот ученика: его фразы идут в микрофон страницы. */
function studentOf(it: Live) {
  const voices = jarvisPaths().voiceModels;
  const plain = new PlainVoice(voices, { ru: arg('student') ?? 'vits-piper-ru_RU-ruslan-medium' });
  const hebrew = new HebrewVoice(voices);
  const spoken = async (text: string, language: SpeechLanguage = 'ru'): Promise<Clip> => {
    const { samples, sampleRate } = await (language === 'he' ? hebrew : plain).say(text, { language });
    const pcm = Int16Array.from(samples, (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767))));
    return { base64: Buffer.from(pcm.buffer).toString('base64'), rate: sampleRate, ms: (samples.length / sampleRate) * 1000 };
  };
  const play = (clip: Pick<Clip, 'base64' | 'rate'>, gain = 0.8): Promise<boolean> => js(`window.__student.play(${JSON.stringify(clip.base64)}, ${clip.rate}, ${gain})`);
  const heard = async (): Promise<string[]> => (await it.talk()).filter((t) => t.startsWith('УЧЕНИК'));
  const until = async (wanted: string, limit: number): Promise<number | null> => {
    const from = Date.now();
    while (Date.now() - from < limit) {
      if ((await it.state()) === wanted) return Date.now() - from;
      await wait(25);
    }
    return null;
  };
  const dispose = (): void => {
    plain.dispose();
    hebrew.dispose();
  };
  return { spoken, play, heard, until, dispose };
}

/** Урок слушает подставного ученика, а не комнату. */
async function ownMicrophone(): Promise<void> {
  if (await js<boolean>('Boolean(window.__student?.asked)')) return;
  throw new Error('НЕЧЕМ МЕРИТЬ: урок взял настоящий микрофон');
}

/** Середина задержек без первой: в первой репетитор читает конспект. */
function usualDelay(): number {
  const waits = [...(tutorRoomForCheck()?.delays ?? [])].slice(1).sort((a, b) => a - b);
  return waits[Math.floor(waits.length / 2)] ?? Infinity;
}

/** Урок языка: ученик говорит на нём с ошибкой, а спрашивает по-русски. */
async function speak(): Promise<void> {
  const it = await live();
  if (!it) return;
  const target = arg('speak') === 'he' ? 'he' : 'en';
  const mouth = studentOf(it);
  const scene = target === 'he' ? 'кофе с собой у стойки в кампусе' : 'возврат бракованных наушников в магазин';
  showTutor({ kind: 'language', target, level: 'basic', scene });
  check('репетитор начал', await it.turnOver(240_000));
  await ownMicrophone();
  await shot('l1-начало');
  const lines: Array<[SpeechLanguage, string, RegExp]> =
    target === 'he'
      ? [
          ['he', 'שלום, אני רוצה קפה קר גדול.', /קפה/u],
          ['ru', 'А как сказать «без сахара»?', /сахар/iu],
          ['he', 'בלי סוכר, בבקשה. כמה זה עולה?', /סוכר/u],
          ['he', 'אתמול אני הולך לקפה עם חברה שלי.', /אתמול/u],
        ]
      : [
          ['en', 'Hello, I want to return this headphones.', /headphone/iu],
          ['ru', 'А как сказать «левый наушник не работает»?', /наушник/iu],
          ['en', 'The left one do not work. I buy it yesterday.', /left/iu],
          ['en', 'No, I would like to get my money back, please.', /money/iu],
        ];
  for (const [language, text, sign] of lines) {
    const before = (await mouth.heard()).length;
    await mouth.play(await mouth.spoken(text, language));
    const answered = await it.turnOver();
    const now = await mouth.heard();
    check(`расслышал «${text}» и ответил`, answered && now.length === before + 1 && sign.test(now.at(-1) ?? ''), now.at(-1));
  }
  await shot('l2-разговор');
  const talk = await it.talk();
  console.log(talk.join('\n'));
  const tutor = talk.filter((t) => t.startsWith('РЕПЕТИТОР'));
  const own = target === 'he' ? /\p{Script=Hebrew}/u : /\p{Script=Latin}{2}/u;
  check('ведёт разговор на языке урока', tutor.filter((t) => own.test(t)).length >= tutor.length / 2);
  const fixes = (tutorRoomForCheck()?.lesson.record.pages ?? []).flatMap((p) => p.items).filter((i) => i.op.op === 'fix').length;
  check('ошибку разобрал на доске', fixes > 0, `разборов ${fixes}`);
  const silent = it.lines.filter((l) => l.startsWith('фраза не озвучилась'));
  check('каждая фраза прозвучала', silent.length === 0, silent.join(' | '));
  check('обычный ответ начинается в пределах 3 с', usualDelay() <= 3_000, `середина ${(usualDelay() / 1000).toFixed(1)} с`);
  mouth.dispose();
  await it.done();
}

/** Ученик говорит вслух: ответы, перебивание, шум и эхо. */
async function voice(): Promise<void> {
  const it = await live();
  if (!it) return;
  const { turnOver, talk, state } = it;
  const mouth = studentOf(it);
  const { spoken, play, heard, until } = mouth;
  showTutor({ kind: 'said', subject: arg('course') ?? 'статистикой' });
  check('репетитор начал', await turnOver(240_000));
  await ownMicrophone();
  for (const text of ['Я думаю, медиана это значение посередине.', 'Не понял, объясни ещё раз на примере.', 'А зачем это вообще нужно в жизни?']) {
    const clip = await spoken(text);
    const before = (await heard()).length;
    await play(clip);
    const answered = await turnOver();
    const now = await heard();
    check(`расслышал «${text}» и ответил`, answered && now.length === before + 1, now.at(-1));
  }

  // Перебивание: просьба длинная, чтобы успеть вклиниться.
  await play(await spoken('Расскажи подробно, как считать медиану по сгруппированным данным, шаг за шагом.'));
  check('рассказывает', (await until('speaking', 20_000)) !== null);
  await wait(2_500);
  const cut = await spoken('Подожди, а что такое накопленная частота?');
  const count = (await heard()).length;
  void play(cut);
  const quiet = await until('hearing', 3_000);
  check('замолчал, когда я заговорил', quiet !== null && quiet < 900, `${quiet} мс от начала моей фразы`);
  check('ответил на перебивание', (await turnOver()) && (await heard()).length === count + 1, (await heard()).at(-1));

  // Кашель поверх речи: пауза на миг и дальше с того же места.
  await play(await spoken('Объясни подробно, чем медиана отличается от среднего, на примере зарплат.'));
  // «Так…» перед ответом — ещё не рассказ.
  const answers = (): number => tutorRoomForCheck()?.delays.length ?? 0;
  const rounds = answers();
  for (let i = 0; i < 300 && answers() === rounds; i += 1) await wait(100);
  check('снова рассказывает', (await until('speaking', 20_000)) !== null);
  await wait(1_000);
  const cough = Int16Array.from({ length: 48_000 * 0.45 }, (_, i) => (Math.random() - 0.5) * 30_000 * Math.exp(-((i / 48_000 - 0.12) ** 2) / 0.006));
  const beforeCough = (await heard()).length;
  await play({ base64: Buffer.from(cough.buffer).toString('base64'), rate: 48_000 });
  await wait(1_500);
  check('от кашля не сбился', (await state()) === 'speaking' && (await heard()).length === beforeCough, `состояние ${await state()}`);
  await turnOver();

  // Колонки без подавления эха: свой же голос возвращается в микрофон.
  for (const [name, leak] of [['тихое эхо', 0.05], ['громкое эхо', 0.35]] as const) {
    await play(await spoken('Приведи ещё один пример с числами.'));
    await js(`window.__student.leak(${leak})`);
    const beforeEcho = (await heard()).length;
    const ok = await turnOver();
    await wait(2_500);
    check(`${name}: себя за ученика не принял`, ok && (await heard()).length <= beforeEcho + 1, (await heard()).slice(beforeEcho).join(' | '));
    await js(`window.__student.leak(0)`);
  }
  // Синтезатор ученика глотает одиночное слово в каждом пятом случае — тогда, как человек, повторяет.
  let stopped = 0;
  const misheard: string[] = [];
  for (let i = 1; i <= 3 && !stopped; i += 1) {
    await play(await spoken('Расскажи подробно, зачем нужна медиана.'));
    await until('speaking', 20_000);
    await wait(1_500);
    const said = (await heard()).length;
    const replies = answers();
    await play(await spoken('Стоп.'));
    await wait(4_000);
    if ((await state()) === 'listening' && answers() === replies) stopped = i;
    else {
      misheard.push(...(await heard()).slice(said));
      await turnOver();
    }
  }
  check('на «стоп» замолчал и отдал ход', stopped > 0, `с ${stopped}-го раза${misheard.length ? `, до того: ${misheard.join(' | ')}` : ''}`);
  console.log((await talk()).join('\n'));
  check('обычный ответ начинается в пределах 3 с', usualDelay() <= 3_000, `середина ${(usualDelay() / 1000).toFixed(1)} с`);
  mouth.dispose();
  await it.done();
}

/**
 * Пульт к скрытому окну: `--drive=8199`. Заниматься уроком как ученик —
 * говорить, писать, нажимать, смотреть снимки — запросами с этого компьютера.
 */
async function drive(): Promise<void> {
  const it = await live();
  if (!it) return;
  const mouth = studentOf(it);
  let shotNo = 0;
  const sheetText = (): Promise<string[]> => js(`[...document.querySelectorAll('#sheet .item, #sheet .thing')].map((e) => (e.classList.contains('thing') ? '[ученик] ' : '[репетитор] ') + e.innerText.replace(/\\s+/g, ' ').trim()).filter((t) => t.length > 13)`);
  const acts: Record<string, (b: Record<string, string>) => Promise<unknown>> = {
    // Сказанное Джарвису до урока: разбирает та же таблица команд, что и в приложении.
    phrase: async (b) => {
      const command = parseDirectCommand((b.text ?? '').replace(/^\s*(?:джарвис|jarvis)[\s,]+/iu, ''));
      if (command?.kind !== 'tutor') return { понял: command?.kind ?? null };
      showTutor({ kind: 'said', subject: command.subject ?? '' });
      return { понял: 'урок', предмет: command.subject };
    },
    button: async () => (showTutor(), 'нажата кнопка «Урок»'),
    language: async (b) => (showTutor({ kind: 'language', target: b.target === 'he' ? 'he' : 'en', level: 'basic', scene: b.scene ?? 'возврат бракованных наушников в магазин' }), 'ok'),
    say: async (b) => {
      await mouth.play(await mouth.spoken(b.text ?? '', (b.lang ?? 'ru') as SpeechLanguage), Number(b.gain ?? 0.8));
      return 'сказано';
    },
    noise: async () => {
      const cough = Int16Array.from({ length: 48_000 * 0.45 }, (_, i) => (Math.random() - 0.5) * 30_000 * Math.exp(-((i / 48_000 - 0.12) ** 2) / 0.006));
      return mouth.play({ base64: Buffer.from(cough.buffer).toString('base64'), rate: 48_000 });
    },
    // Что приходит в уши: микрофон и громкость колонок, кусками по 512 отсчётов, — чтобы разобрать ошибку слуха без окна.
    record: async (b) => {
      const room = tutorRoomForCheck();
      if (!room) return 'урока нет';
      const chunks: Buffer[] = [];
      const mic = room.mic.bind(room);
      room.mic = (frame, playing = 0) => {
        chunks.push(Buffer.from(Float32Array.from([playing, ...frame]).buffer));
        mic(frame, playing);
      };
      await wait(Number(b.ms ?? 60_000));
      room.mic = mic;
      const file = path.join(shots, `уши-${Date.now()}.f32`);
      writeFileSync(file, Buffer.concat(chunks));
      return file;
    },
    speakers: async (b) => js(`window.__student.leak(${Number(b.leak ?? 0)}); 'колонки слышны в микрофоне: ${Number(b.leak ?? 0)}'`),
    type: async (b) => it.type(b.text ?? ''),
    pen: async (b) => write(b.text ?? '', Number(b.x ?? 140), Number(b.y ?? 100), Number(b.size ?? 2)),
    textbox: async (b) => {
      await js(`document.querySelector('#ribbon [aria-label^="Надпись"]').click()`);
      await draw([[Number(b.x ?? 140), Number(b.y ?? 100)], [Number(b.x ?? 140) + 1, Number(b.y ?? 100)]]);
      for (const c of b.text ?? '') win().webContents.sendInputEvent({ type: 'char', keyCode: c });
      await wait(200);
      return js(`document.querySelector('.thing.editing')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); document.querySelector('#ribbon [aria-label^="Ручка"]').click(); 'ok'`);
    },
    free: async () => js(`(() => { const s = document.getElementById('sheet').getBoundingClientRect(); const k = s.width / 1000; const y = Math.max(0, ...[...document.querySelectorAll('#sheet .item, #sheet .thing')].map((e) => (e.getBoundingClientRect().bottom - s.top) / k)); document.getElementById('viewport').scrollTop = 1e6; return { свободно_ниже_y: Math.round(y + 25), ширина_листа: 1000 }; })()`),
    click: async (b) => js(`(() => { const all = [...document.querySelectorAll('button, summary, select')]; const t = ${JSON.stringify(b.label ?? '')}; const e = all.find((x) => x.textContent.trim() === t || x.getAttribute('aria-label') === t) ?? all.find((x) => (x.textContent + ' ' + (x.getAttribute('aria-label') ?? '')).includes(t)); if (!e) return 'нет такой кнопки; есть: ' + all.map((x) => x.getAttribute('aria-label') || x.textContent.trim()).filter(Boolean).join(' | '); e.click(); return 'нажато: ' + (e.textContent.trim() || e.getAttribute('aria-label')); })()`),
    mouse: async (b) => draw((b.points ?? '').split(' ').map((p) => p.split(',').map(Number) as [number, number])),
    size: async (b) => (win().setContentSize(Number(b.w ?? 1220), Number(b.h ?? 800)), 'ok'),
    shot: async () => {
      const name = `d${String((shotNo += 1)).padStart(2, '0')}`;
      await shot(name);
      return path.join(shots, `${name}.png`);
    },
    look: async () => ({ открыт: tutorWindow() !== null, ...(tutorWindow() ? { состояние: await it.state(), подпись: await js(`document.getElementById('state').textContent`), разговор: await it.talk(), лист: await sheetText() } : {}), задержки_ответа_с: (tutorRoomForCheck()?.delays ?? []).map((d) => Math.round(d / 100) / 10), до_первого_звука_с: (tutorRoomForCheck()?.firstSounds ?? []).map((d) => Math.round(d / 100) / 10) }),
    wait: async (b) => ({ ход_отдан: await it.turnOver(Number(b.ms ?? 90_000)) }),
    close: async () => (win().close(), 'окно закрыто'),
    saved: async () => {
      const dir = path.join(it.copy, 'tutor');
      if (!existsSync(dir)) return [];
      return readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => {
        const r = JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as LessonRecord;
        return { файл: f, тема: r.title, реплик: r.turns.length, закончен: Boolean(r.endedAt), задания: r.tasks.map((t) => ({ текст: t.text, попытки: t.attempts.map((a) => `${a.given}: ${a.verdict}`) })) };
      });
    },
  };
  let stop: () => void = () => undefined;
  const over = new Promise<void>((r) => (stop = r));
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const name = url.pathname.slice(1);
    const answer = (value: unknown): void => void response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(value ?? 'ok', null, 1));
    if (name === 'quit') {
      answer('выключаюсь');
      stop();
      return;
    }
    const act = acts[name];
    if (!act) return answer({ нет_такого: name, есть: Object.keys(acts) });
    act(Object.fromEntries(url.searchParams)).then(answer, (error: unknown) => answer({ ошибка: error instanceof Error ? error.message : String(error) }));
  });
  server.listen(Number(arg('drive')), '127.0.0.1', () => console.log(`ПУЛЬТ ГОТОВ: http://127.0.0.1:${arg('drive')}/`));
  await over;
  server.close();
  mouth.dispose();
  await it.done();
}

void app.whenReady().then(async () => {
  try {
    if (process.argv.includes('--voice') || arg('speak') || arg('drive')) plugMicrophone();
    const mode = process.argv.includes('--stage') ? stage : process.argv.includes('--solve') ? solve : process.argv.includes('--voices') ? voices : process.argv.includes('--voice') ? voice : arg('speak') ? speak : arg('drive') ? drive : real;
    await mode();
  } catch (error) {
    check('проверка дошла до конца', false, error instanceof Error ? (error.stack ?? error.message) : String(error));
  }
  console.log(`снимки: ${shots}`);
  app.exit(failed ? 1 : 0);
});
