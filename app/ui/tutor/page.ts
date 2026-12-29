/** Комната урока: связывает лист, лампу, звук и ленту с главным процессом. */

import type { FromPage, LessonView, SheetChange, ToPage } from '../../tutorContract';
import type { LessonStep } from '../../../jarvis/tutor/types';
import { Board, wait } from './board';
import { Lamp, type LampMood } from './lamp';
import { Microphone, VoiceOut } from './sound';
import { choicePanel, reportPanel, voicePanel } from './panels';
import { iconButton, Ribbon } from './ribbon';
import { Tape } from './tape';
import { newId, type Tool } from './things';
import { T } from './words';

declare global {
  interface Window {
    tutor: { send(message: FromPage): void; mic(frame: Float32Array, playing: number): void; on(listener: (message: ToPage) => void): void };
  }
}

const $ = <E extends Element = HTMLElement>(id: string): E => document.getElementById(id) as unknown as E;
const send = (message: FromPage): void => window.tutor.send(message);

const room = $('room');
const STEPS: Array<[LessonStep, string]> = [
  ['recall', T('Вспомнить', 'Recall')],
  ['explain', T('Разобрать', 'Explain')],
  ['together', T('Вместе', 'Together')],
  ['own', T('Сам', 'Solo')],
  ['check', T('Проверка', 'Check')],
];

// ——— Состояние ———

let speaking = false;
let thinking = false;
/** Ход репетитора ещё не кончился: тишина между фразами — не «твой ход». */
let turnOpen = false;
let hearingNow = false;
let paused = false;
let muted = false;
let hears = false;
let inLesson = false;
/** Урок собран: до этого менять голос не у кого. */
let roomReady = false;
let finished = false;
let openTask: string | null = null;
let countedMs = 0;
let countedAt = Date.now();

function mood(): LampMood {
  if (paused) return 'paused';
  if (hearingNow) return 'hearing';
  if (speaking) return 'speaking';
  if (thinking || turnOpen || !inLesson) return 'thinking';
  return finished ? 'paused' : 'listening';
}

function refresh(): void {
  const now = mood();
  lamp.mood = now;
  if (room.dataset.state !== now) room.dataset.state = now;
  const words: Record<LampMood, string> = {
    off: '',
    paused: finished ? T('Урок окончен', 'Lesson over') : T('Пауза. Скажи «продолжай»', 'Paused. Say “continue”'),
    thinking: inLesson ? T('Думает', 'Thinking') : T('Готовит урок', 'Preparing the lesson'),
    hearing: T('Слушает тебя', 'Listening to you'),
    speaking: T('Говорит', 'Speaking'),
    listening: !hears ? T('Твой ход: пиши на листе или текстом', 'Your turn: write or type') : muted ? T('Твой ход. Микрофон выключен', 'Your turn. Microphone is off') : T('Твой ход: говори или пиши', 'Your turn: speak or write'),
  };
  $<HTMLButtonElement>('stop').disabled = !inLesson || finished || paused || !(speaking || thinking || turnOpen);
  $<HTMLButtonElement>('voice').disabled = !inLesson || finished || !roomReady;
  const state = $('state');
  if (state.textContent !== words[now]) state.textContent = words[now];
}

// ——— Лист, голос, лампа ———

const voice = new VoiceOut();
const board = new Board($('viewport'), $('frame'), $('sheet'), $<HTMLCanvasElement>('ink'), {
  onChoose: (task, index) => send({ type: 'choose', task, index }),
  onPen: (down) => send({ type: 'pen', down }),
  onSheet: (page, change) => {
    if (unsent && unsent.page !== page) flushSheet();
    unsent = { page, change };
    clearTimeout(sheetTimer);
    sheetTimer = setTimeout(flushSheet, 400);
    if (board.hasWork !== workShown) drawAsks();
  },
  onTools: () => ribbon?.draw(),
  onPages: (current, titles) => drawPager(current, titles),
});
let sheetTimer: ReturnType<typeof setTimeout> | undefined;
let unsent: { page: number; change: SheetChange } | null = null;
let workShown = false;

function flushSheet(): void {
  clearTimeout(sheetTimer);
  if (unsent) send({ type: 'sheet', ...unsent });
  unsent = null;
}
window.addEventListener('pagehide', flushSheet);

const ribbon = new Ribbon($('ribbon'), board, () => $<HTMLInputElement>('file').click());

const mic = new Microphone(
  voice.playing,
  (frame, playing) => window.tutor.mic(frame, playing),
  (ok, why) => {
    if (ok) {
      if (notice.dataset.kind === 'mic') hideNotice();
      return;
    }
    send({ type: 'trouble', text: `микрофон: ${why ?? ''}` });
    showNotice(T('Микрофон не отвечает. Проверь, что он подключён и разрешён; пока можно писать.', 'The microphone is not responding. Check that it is connected and allowed; you can type meanwhile.'), { kind: 'mic', bad: true });
  },
);
const lamp = new Lamp($<SVGSVGElement>('lamp'), room, $('viewport'), $('state'), { focus: () => board.focusPoint(), level: () => voice.level(), micLevel: () => mic.level });

const tape = new Tape({
  draw: (entry) => {
    if (entry.type === 'page') return board.newPage(entry.title);
    if (entry.item.op.op === 'task') openTask = entry.item.op.card.id;
    const drawn = board.draw(entry.item);
    drawAsks();
    return drawn;
  },
  caption: (text, ms, aside) => {
    caption(text, ms);
    if (!aside) log('tutor', text);
  },
  play: (clip) => voice.play(clip),
  played: (turn, n, kind, y, box) => send({ type: 'played', turn, n, kind, y, box }),
  speaking: (on) => {
    speaking = on;
    if (on) thinking = false;
    send({ type: 'speaking', on });
    refresh();
  },
  over: () => {
    thinking = false;
    turnOpen = false;
    refresh();
  },
});

// ——— Слова рядом с листом ———

let captionRun = 0;

function caption(text: string, ms: number): void {
  const el = $('caption');
  const run = ++captionRun;
  el.classList.remove('mine');
  el.classList.toggle('long', text.length > 105);
  const words = text.split(/(\s+)/u).filter(Boolean);
  const spans = words.map((w) => {
    const s = document.createElement('span');
    s.textContent = w;
    return s;
  });
  el.replaceChildren(...spans);
  void (async () => {
    const letter = (ms * 0.93) / Math.max(1, text.length);
    for (const s of spans) {
      if (run !== captionRun) return;
      while (paused && run === captionRun) await wait(80);
      s.classList.add('said');
      await wait((s.textContent?.length ?? 1) * letter);
    }
  })();
}

function log(who: 'tutor' | 'student', text: string): void {
  const p = document.createElement('p');
  p.className = who;
  p.dir = 'auto';
  p.textContent = text;
  const box = $('log');
  box.append(p);
  while (box.childElementCount > 120) box.firstElementChild?.remove();
  box.scrollTop = box.scrollHeight;
}

function mine(text: string): void {
  captionRun += 1;
  const el = $('caption');
  el.classList.add('mine');
  el.classList.toggle('long', text.length > 105);
  el.textContent = text;
  log('student', text);
}

// ——— Сообщения ———

const notice = $('notice');
let noticeTimer: ReturnType<typeof setTimeout> | undefined;

function hideNotice(): void {
  notice.hidden = true;
  delete notice.dataset.kind;
}

function showNotice(text: string, o: { kind?: string; bad?: boolean; progress?: number; action?: [string, () => void]; stay?: boolean } = {}): void {
  clearTimeout(noticeTimer);
  notice.className = o.bad ? 'notice bad' : 'notice';
  notice.dataset.kind = o.kind ?? '';
  const words = document.createElement('span');
  words.textContent = text;
  notice.replaceChildren(words);
  if (o.progress !== undefined) {
    const bar = document.createElement('progress');
    bar.max = 100;
    bar.value = o.progress;
    notice.append(bar);
  }
  if (o.action) {
    const [name, run] = o.action;
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = name;
    b.addEventListener('click', () => {
      hideNotice();
      run();
    });
    notice.append(b);
  }
  notice.hidden = false;
  if (!o.stay && o.progress === undefined) noticeTimer = setTimeout(hideNotice, o.bad ? 12_000 : 7_000);
}

// ——— Кнопки ———

function button(className: string, text: string, onClick: () => void, title?: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = text;
  if (title) {
    b.title = title;
    b.setAttribute('aria-label', title);
  }
  b.addEventListener('click', onClick);
  return b;
}

let sheetNow = 0;
/** Кнопки одни и те же: перерисованная под пальцем теряет нажатие. */
const pager = {
  back: iconButton('M14 6l-6 6 6 6', T('Прошлый лист', 'Previous sheet'), () => board.show(sheetNow - 1)),
  where: document.createElement('span'),
  next: iconButton('M10 6l6 6-6 6', T('Следующий лист', 'Next sheet'), () => board.show(sheetNow + 1)),
  more: iconButton('M12 5v14M5 12h14', T('Чистый лист', 'New sheet'), () => board.addSheet()),
};
$('pager').replaceChildren(pager.back, pager.where, pager.next, pager.more);

function drawPager(current: number, titles: string[]): void {
  sheetNow = current;
  pager.back.disabled = current === 0;
  pager.next.disabled = current === titles.length - 1;
  pager.where.textContent = `${current + 1} / ${titles.length}`;
  pager.where.title = titles[current] ?? '';
  for (const el of [pager.back, pager.where, pager.next]) el.hidden = titles.length < 2;
}

function drawAsks(): void {
  if (!inLesson || finished) {
    $('asks').replaceChildren();
    return;
  }
  workShown = board.hasWork;
  const check = button(workShown ? 'ask lit' : 'ask', T('Проверь', 'Check it'), () => {
    if (!board.hasWork) {
      showNotice(T('На листе пока нет твоего решения. Напиши ручкой или напечатай в надписи, я прочту.', 'Nothing of yours on the sheet yet. Write with the pen or type in a text box.'));
      return;
    }
    board.things.finishEdit();
    flushSheet();
    thinking = true;
    refresh();
    send({ type: 'show' });
  });
  $('asks').replaceChildren(
    check,
    button('ask', T('Подсказка', 'Hint'), () => command('hint')),
    button('ask', T('Не понял', 'I’m lost'), () => command('confused')),
    button('ask', T('Повтори', 'Repeat'), () => command('repeat')),
  );
}

function command(name: Extract<FromPage, { type: 'command' }>['command']): void {
  send({ type: 'command', command: name });
}

function drawSteps(step: LessonStep): void {
  const at = STEPS.findIndex(([id]) => id === step);
  $('steps').replaceChildren(
    ...STEPS.map(([, name], i) => {
      const li = document.createElement('li');
      li.textContent = name;
      li.title = name;
      if (i < at) li.className = 'done';
      if (i === at) {
        li.className = 'now';
        li.setAttribute('aria-current', 'step');
      }
      return li;
    }),
  );
}

/** Как и в записи урока: молчание длиннее двух минут не считается. */
const IDLE_MS = 2 * 60_000;
const lessonMs = (): number => countedMs + Math.min(IDLE_MS, Date.now() - countedAt);

setInterval(() => {
  if (!inLesson || finished) return;
  const s = Math.floor(lessonMs() / 1000);
  $('clock').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}, 1000);

const meter = (): void => {
  requestAnimationFrame(meter);
  if (hears && !muted) $('mic').style.setProperty('--mic', mic.level.toFixed(2));
};
requestAnimationFrame(meter);

$('mic').addEventListener('click', () => {
  if (!hears) {
    showNotice(deafWhy || T('Слушать сейчас нечем: пиши на листе или текстом.', 'Speech recognition is unavailable: write or type.'));
    return;
  }
  muted = !muted;
  $('mic').setAttribute('aria-pressed', String(!muted));
  send({ type: 'mute', on: muted });
  if (muted) mic.stop();
  else mic.start();
  hearingNow = false;
  refresh();
});

$<HTMLFormElement>('say').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('text');
  const text = input.value.trim();
  if (!text || !inLesson || finished) return;
  input.value = '';
  mine(text);
  thinking = true;
  refresh();
  send({ type: 'typed', text });
});

$('subject').addEventListener('click', () => send({ type: 'menu' }));
$('voice').addEventListener('click', () => send({ type: 'voices', open: true }));
$('stop').addEventListener('click', () => command('stop'));
$('finish').addEventListener('click', () => {
  if (inLesson && !finished) command('end');
  else send({ type: 'close' });
});

const KEYS: Record<string, Tool> = { KeyV: 'select', KeyP: 'pen', KeyM: 'marker', KeyE: 'eraser', KeyT: 'text' };

document.addEventListener('keydown', (e) => {
  const { things } = board;
  if (e.key === 'Escape') {
    if (!$('panel').hidden && inLesson && !finished) closePanel();
    else if (things.chosen.length + things.chosenStrokes > 0) things.clearSelection();
    else command('stop');
    return;
  }
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || things.editing || !$('panel').hidden) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const act = (run: () => void): void => {
    e.preventDefault();
    run();
  };
  if (ctrl && e.code === 'KeyZ') act(() => (e.shiftKey ? board.redo() : board.undo()));
  else if (ctrl && e.code === 'KeyY') act(() => board.redo());
  else if (ctrl && e.code === 'KeyA') act(() => { ribbon.use('select'); things.selectAll(); });
  else if (ctrl && e.code === 'KeyD') act(() => things.duplicate());
  else if (ctrl || e.altKey) return;
  else if (e.key === 'Delete' || e.key === 'Backspace') act(() => things.remove());
  else if (e.key.startsWith('Arrow') && things.chosen.length + things.chosenStrokes > 0) {
    const step = e.shiftKey ? 25 : 5;
    act(() => things.nudge(e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0, e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0));
  } else if (KEYS[e.code]) act(() => ribbon.use(KEYS[e.code] as Tool));
  else if (/^Digit[1-4]$/u.test(e.code) && openTask) {
    document.querySelector<HTMLButtonElement>(`[data-task="${CSS.escape(openTask)}"] .option[data-index="${Number(e.code.slice(5)) - 1}"]`)?.click();
  } else if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement) && inLesson) act(() => command(paused ? 'resume' : 'pause'));
});

// ——— Вставка: своё скопированное, картинки, текст ———

const typingElsewhere = (e: Event): boolean => e.target instanceof HTMLInputElement || !$('panel').hidden;

for (const kind of ['copy', 'cut'] as const) {
  document.addEventListener(kind, (e) => {
    if (typingElsewhere(e) || board.things.editing || !board.things.copy()) return;
    // Метка в общем буфере: скопированное потом в другом месте важнее нашего.
    e.clipboardData?.setData('text/plain', board.things.chosen.map((t) => board.things.element(t.id)?.innerText ?? '').join('\n').trim());
    e.clipboardData?.setData('application/x-tutor', '1');
    e.preventDefault();
    if (kind === 'cut') board.things.remove();
  });
}

document.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
  if (typingElsewhere(e) && files.length === 0) return;
  if (files.length > 0) {
    e.preventDefault();
    void insertPictures(files);
    return;
  }
  if (board.things.editing) return;
  e.preventDefault();
  if (board.things.canPaste && e.clipboardData?.types.includes('application/x-tutor')) {
    board.things.paste();
    return;
  }
  const text = e.clipboardData?.getData('text/plain').trim();
  if (!text) return;
  const holder = document.createElement('div');
  holder.textContent = text;
  board.addText(holder.innerHTML.replace(/\r?\n/gu, '<br>'));
});

/** Картинка ужимается до размера листа: исходник с телефона весит в десять раз больше нужного. */
async function insertPictures(files: File[], at?: { x: number; y: number }): Promise<void> {
  for (const file of files.slice(0, 6)) {
    try {
      const source = await createImageBitmap(file);
      const k = Math.min(1, 1_600 / Math.max(source.width, source.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(source.width * k));
      canvas.height = Math.max(1, Math.round(source.height * k));
      canvas.getContext('2d')?.drawImage(source, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.86));
      if (!blob) throw new Error('пустая картинка');
      const id = newId();
      send({ type: 'picture', id, bytes: new Uint8Array(await blob.arrayBuffer()) });
      board.addPicture(id, canvas.toDataURL('image/webp', 0.86), canvas.width, canvas.height, at);
      at = undefined;
    } catch {
      showNotice(T(`Не удалось открыть картинку «${file.name}».`, `Could not open the picture “${file.name}”.`), { bad: true });
    }
  }
}

$<HTMLInputElement>('file').addEventListener('change', () => {
  const input = $<HTMLInputElement>('file');
  void insertPictures([...(input.files ?? [])]);
  input.value = '';
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  const files = [...(e.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith('image/'));
  const on = (e.target as Element).closest?.('.sheet');
  if (files.length > 0) void insertPictures(files, on ? board.pointAt(e) : undefined);
});

// ——— Поверх листа ———

/** Пробы голосов идут мимо ленты урока: она в это время на паузе. */
let trial: { out: VoiceOut; n: number } | null = null;

function endTrial(): void {
  if (!trial) return;
  trial.out.close();
  trial = null;
  send({ type: 'voices', open: false });
}

function openPanel(...content: HTMLElement[]): void {
  endTrial();
  const slip = document.createElement('div');
  slip.className = 'slip';
  slip.setAttribute('role', 'dialog');
  slip.append(...content);
  const panel = $('panel');
  panel.replaceChildren(slip);
  panel.hidden = false;
  (slip.querySelector<HTMLElement>('[aria-pressed="true"]') ?? slip.querySelector<HTMLElement>('.main, .pick'))?.focus({ preventScroll: true });
}

function closePanel(): void {
  endTrial();
  $('panel').hidden = true;
  $('panel').replaceChildren();
}

$('panel').addEventListener('click', (e) => {
  if (e.target === $('panel') && inLesson && !finished) closePanel();
});

// ——— От главного процесса ———

let deafWhy = '';

function lesson(view: LessonView): void {
  tape.cut();
  voice.cut();
  closePanel();
  hideNotice();
  inLesson = true;
  roomReady = false;
  finished = false;
  paused = false;
  thinking = true;
  countedMs = view.activeMs;
  countedAt = Date.now();
  openTask = view.currentTask ?? null;
  $('course').textContent = view.courseTitle;
  $('topic').textContent = view.title;
  $('topic').dir = 'auto';
  $('subject').title = T('Сменить тему', 'Change the topic');
  $('finish').textContent = T('Закончить', 'Finish');
  $('log').replaceChildren();
  for (const t of view.turns) log(t.who, t.text);
  drawSteps(view.step);
  unsent = null;
  board.load(view.pages, view.pictures);
  unsent = null;
  drawAsks();
  refresh();
}

window.tutor.on((m) => {
  switch (m.type) {
    case 'lesson':
      lesson(m.view);
      return;
    case 'choice':
      openPanel(...choicePanel(m.view, { inLesson: inLesson && !finished, begin: (wish) => { closePanel(); inLesson = false; refresh(); send({ type: 'begin', wish }); }, back: closePanel, study: () => send({ type: 'study' }) }));
      return;
    case 'say':
    case 'draw':
    case 'page':
      turnOpen = true;
      tape.push(m);
      return;
    case 'audio':
      tape.clip(m.turn, m.n, m);
      return;
    case 'murmur':
      tape.aside({ type: 'say', turn: m.turn, n: m.n, text: m.text }, m);
      return;
    case 'silent':
      tape.clip(m.turn, m.n, null);
      return;
    case 'thinking':
      countedMs = lessonMs();
      countedAt = Date.now();
      thinking = !speaking;
      turnOpen = true;
      break;
    case 'end-of-turn':
      tape.end();
      break;
    case 'hush':
      voice.hush();
      tape.setHushed(true);
      return;
    case 'unhush':
      voice.unhush();
      tape.setHushed(false);
      return;
    case 'cut':
      turnOpen = false;
      board.finishAnimations();
      tape.cut();
      voice.cut();
      break;
    case 'listening':
      hearingNow = m.on;
      break;
    case 'heard':
      mine(m.text);
      if (!m.command) thinking = true;
      break;
    case 'paused':
      paused = m.on;
      break;
    case 'recast':
      tape.recast();
      return;
    case 'voices':
      openPanel(
        ...voicePanel(m.now, m.note, {
          pick: (n) => {
            if (trial) trial.n = n;
            send({ type: 'voice', n });
          },
          done: closePanel,
        }),
      );
      trial = { out: new VoiceOut(), n: m.now };
      return;
    case 'sample':
      if (trial?.n === m.n) void trial.out.play(m);
      return;
    case 'pace':
      showNotice(m.speed < 1 ? T('Говорю медленнее', 'Speaking slower') : m.speed > 1 ? T('Говорю быстрее', 'Speaking faster') : T('Обычный темп', 'Normal pace'));
      return;
    case 'step':
      drawSteps(m.step);
      return;
    case 'verdict':
      board.verdict(m.task, m.verdict, m.given, m.why);
      if (m.verdict === 'correct') lamp.nod();
      else if (m.verdict === 'wrong') lamp.droop();
      return;
    case 'card':
      showNotice(T(`Карточка на повторение: ${m.front}`, `Review card: ${m.front}`));
      return;
    case 'trouble':
      thinking = false;
      turnOpen = false;
      showNotice(m.text, { bad: true, stay: true, ...(m.kind === 'limit' ? {} : { action: [T('Ещё раз', 'Retry'), () => { thinking = true; refresh(); send({ type: 'retry' }); }] }) });
      break;
    case 'notice':
      showNotice(m.text, { kind: 'voice', progress: m.progress });
      return;
    case 'hearing':
      hears = m.state === 'ready';
      roomReady ||= m.state !== 'starting';
      deafWhy = m.why ?? '';
      if (hears && !muted && !finished) mic.start();
      else mic.stop();
      $('mic').setAttribute('aria-pressed', String(hears && !muted));
      if (hears && notice.dataset.kind === 'deaf') hideNotice();
      if (m.state === 'none' && m.why) showNotice(m.why, { kind: 'deaf', stay: true, action: [T('Понятно', 'Got it'), () => undefined] });
      break;
    case 'snapshot':
      void board.look().catch(() => null).then((look) => send({ type: 'snapshot', id: m.id, look }));
      return;
    case 'finished':
      finished = true;
      thinking = false;
      mic.stop();
      $('finish').textContent = T('Закрыть', 'Close');
      drawAsks();
      // Последняя фраза урока ещё звучит — итог ждёт её.
      void (async () => {
        for (let i = 0; i < 60 && speaking; i += 1) await wait(250);
        openPanel(...reportPanel(m.report, { again: () => send({ type: 'begin', wish: { kind: 'said', subject: '' } }), other: () => send({ type: 'menu' }), close: () => send({ type: 'close' }) }));
      })();
      break;
    case 'opening':
      break;
  }
  refresh();
});

// ——— Начало ———

document.documentElement.lang = T('ru', 'en');
document.title = T('Урок', 'Lesson');
$<HTMLInputElement>('text').placeholder = T('Ответить текстом', 'Type an answer');
$('text').setAttribute('aria-label', T('Ответить текстом', 'Type an answer'));
$('send').textContent = T('Сказать', 'Say');
$('mic').setAttribute('aria-label', T('Микрофон', 'Microphone'));
$('viewport').setAttribute('aria-label', T('Доска', 'Board'));
$('finish').textContent = T('Закончить', 'Finish');
$('voice').textContent = T('Голос', 'Voice');
$('voice').title = T('Выбрать голос репетитора', 'Choose the tutor’s voice');
$('stop').textContent = T('Стоп', 'Stop');
$('stop').title = T('Замолчать (Esc)', 'Be quiet (Esc)');
window.addEventListener('error', (e) => send({ type: 'trouble', text: `${e.message} (${e.filename}:${e.lineno})` }));
window.addEventListener('unhandledrejection', (e) => send({ type: 'trouble', text: String(e.reason) }));
drawSteps('recall');
refresh();
// Высота рукописных строк меряется сразу: шрифт должен быть уже на месте.
void Promise.all(['36px Caveat', '700 40px Caveat', '36px "Gveret Levin"', '23px "Golos Text"'].map((f) => document.fonts.load(f, 'Абв abc אבג').catch(() => []))).then(() => send({ type: 'ready' }));
