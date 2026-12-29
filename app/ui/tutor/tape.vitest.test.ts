import { describe, expect, it } from 'vitest';

import { Tape, type TapeEntry } from './tape';

const clip = { samples: new Float32Array(16_000), sampleRate: 16_000 };
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 1));
const draw = (n: number): TapeEntry => ({ type: 'page', turn: 1, n, title: `p${n}` });
const say = (n: number): TapeEntry => ({ type: 'say', turn: 1, n, text: `фраза ${n}` });

function stage() {
  const log: string[] = [];
  let endSound: () => void = () => undefined;
  let endPen: () => void = () => undefined;
  const tape = new Tape(
    {
      draw: (e) => {
        log.push(`рисует ${e.n}`);
        return { y: 100, done: new Promise((r) => (endPen = r)) };
      },
      caption: (t) => log.push(t),
      play: () => new Promise((r) => (endSound = r)),
      played: (_t, n, kind) => log.push(`${kind} ${n}`),
      speaking: (on) => log.push(on ? 'говорит' : 'молчит'),
      over: () => log.push('твой ход'),
    },
    () => Promise.resolve(),
  );
  return { log, tape, sound: () => endSound(), pen: () => endPen() };
}

describe('лента', () => {
  it('рисунок идёт вместе со следующей фразой, второй рисунок ждёт перо', async () => {
    const s = stage();
    s.tape.push(draw(0));
    s.tape.push(say(1));
    s.tape.push(draw(2));
    s.tape.clip(1, 1, clip);
    await tick();
    expect(s.log).toEqual(['рисует 0', 'draw 0', 'говорит', 'say 1', 'фраза 1']);
    s.sound();
    await tick();
    expect(s.log).not.toContain('рисует 2');
    s.pen();
    await tick();
    expect(s.log).toContain('рисует 2');
  });
  it('фраза ждёт свой звук, а не обгоняет его', async () => {
    const s = stage();
    s.tape.push(say(0));
    s.tape.push(say(1));
    s.tape.clip(1, 1, clip);
    await tick();
    expect(s.log).toEqual([]);
    s.tape.clip(1, 0, clip);
    await tick();
    expect(s.log).toEqual(['говорит', 'say 0', 'фраза 0']);
  });
  it('«Так…» звучит, пока написанная фраза ждёт голоса, а опоздавшее «Так…» не звучит', async () => {
    const s = stage();
    s.tape.push(say(0));
    s.tape.aside({ type: 'say', turn: 1, n: -1, text: 'Так…' }, clip);
    await tick();
    expect(s.log).toEqual(['говорит', 'say -1', 'Так…']);
    s.tape.clip(1, 0, clip);
    s.sound();
    await tick();
    expect(s.log.slice(3)).toEqual(['say 0', 'фраза 0']);
    s.tape.aside({ type: 'say', turn: 1, n: -1, text: 'Сейчас…' }, clip);
    s.tape.push(say(1));
    s.tape.clip(1, 1, clip);
    s.sound();
    await tick();
    expect(s.log).not.toContain('Сейчас…');
  });
  it('модель ещё ничего не написала — «Так…» звучит сразу', async () => {
    const s = stage();
    s.tape.aside({ type: 'say', turn: 1, n: -1, text: 'Так…' }, clip);
    await tick();
    expect(s.log).toEqual(['говорит', 'say -1', 'Так…']);
  });
  it('первая фраза кусками: начало звучит сразу, следующая фраза ждёт конца', async () => {
    const s = stage();
    s.tape.push(say(0));
    s.tape.push(say(1));
    s.tape.clip(1, 0, { ...clip, share: 0.25, more: true });
    s.tape.clip(1, 1, clip);
    await tick();
    expect(s.log).toEqual(['говорит', 'say 0', 'фраза 0']);
    s.sound();
    await tick();
    expect(s.log).toHaveLength(3);
    s.tape.clip(1, 0, clip);
    await tick();
    expect(s.log).toHaveLength(3);
    s.sound();
    await tick();
    expect(s.log.slice(3)).toEqual(['say 1', 'фраза 1']);
  });
  it('хвост фразы не озвучился — разговор идёт дальше', async () => {
    const s = stage();
    s.tape.push(say(0));
    s.tape.clip(1, 0, { ...clip, more: true });
    s.tape.end();
    await tick();
    s.sound();
    await tick();
    expect(s.log).not.toContain('твой ход');
    s.tape.clip(1, 0, null);
    await tick();
    expect(s.log.at(-1)).toBe('твой ход');
  });
  it('ход дописан раньше, чем озвучен: слово ученику — только после последней фразы', async () => {
    const s = stage();
    s.tape.push(say(0));
    s.tape.end();
    await tick();
    expect(s.log).toEqual([]);
    s.tape.clip(1, 0, clip);
    await tick();
    expect(s.log).not.toContain('твой ход');
    s.sound();
    await tick();
    expect(s.log.slice(-2)).toEqual(['молчит', 'твой ход']);
  });
  it('на паузе новая фраза не начинается, даже если звук уже есть', async () => {
    const s = stage();
    s.tape.setHushed(true);
    s.tape.push(say(0));
    s.tape.clip(1, 0, clip);
    await tick();
    expect(s.log).toEqual([]);
    s.tape.setHushed(false);
    await tick();
    expect(s.log).toEqual(['говорит', 'say 0', 'фраза 0']);
  });
  it('голос сменился: звучащая фраза доигрывает, остальные ждут новой записи', async () => {
    const s = stage();
    for (const n of [0, 1]) {
      s.tape.push(say(n));
      s.tape.clip(1, n, clip);
    }
    await tick();
    s.tape.recast();
    s.sound();
    await tick();
    expect(s.log).toEqual(['говорит', 'say 0', 'фраза 0']);
    s.tape.clip(1, 1, clip);
    await tick();
    expect(s.log.slice(3)).toEqual(['say 1', 'фраза 1']);
  });
  it('оборвали — остальное не играет, следующий ход чистый', async () => {
    const s = stage();
    s.tape.push(say(0));
    s.tape.push(say(1));
    s.tape.clip(1, 0, clip);
    await tick();
    s.tape.cut();
    s.sound();
    s.tape.clip(1, 1, clip);
    await tick();
    expect(s.log).toEqual(['говорит', 'say 0', 'фраза 0', 'молчит']);
    s.tape.push({ type: 'say', turn: 2, n: 0, text: 'новая' });
    s.tape.clip(2, 0, null);
    s.tape.end();
    await tick();
    expect(s.log.slice(4)).toEqual(['говорит', 'say 0', 'новая', 'молчит', 'твой ход']);
  });
});
