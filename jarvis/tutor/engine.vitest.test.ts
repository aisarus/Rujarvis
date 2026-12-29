import { describe, expect, it } from 'vitest';

import { startEngine, type Engine } from './engine';

/** Настоящий процесс: проверяется именно граница. */
const next = <T>(engine: Engine, event: 'message' | 'end'): Promise<T> => new Promise((resolve) => engine.on(event as 'message', resolve as (m: never) => void));

describe('движок в отдельном процессе', () => {
  it('получает данные и звук, отвечает звуком', async () => {
    const engine = startEngine(`port.on((m) => port.post({ id: m.id, samples: m.samples.map((x) => x * d.gain) }));`, { gain: 2 });
    const answer = next<{ id: number; samples: Float32Array }>(engine, 'message');
    engine.post({ id: 7, samples: Float32Array.from([0.25, -0.5]) });
    const { id, samples } = await answer;
    expect(id).toBe(7);
    expect(samples).toBeInstanceOf(Float32Array);
    expect([...samples]).toEqual([0.5, -1]);
    engine.stop();
  });

  it('упал — говорит почему, писать ему дальше безопасно', async () => {
    const engine = startEngine(`port.on(() => { throw new Error('память кончилась'); });`, {});
    const why = next<string>(engine, 'end');
    engine.post({ id: 1 });
    expect(await why).toContain('память кончилась');
    expect(() => engine.post({ id: 2 })).not.toThrow();
  });

  it('между работами доходит «брось остальное»', async () => {
    const busy = 'const end = Date.now() + 150; while (Date.now() < end);';
    const engine = startEngine(`let floor = 0; const queue = []; let going = false;
      const next = () => { const id = queue.shift(); if (id === undefined) { going = false; return; } if (id >= floor) { ${busy} port.post(id); } port.rest(next); };
      port.on((m) => { if (m.floor) { floor = m.floor; return; } queue.push(m.id); if (!going) { going = true; port.rest(next); } });`, {});
    const done: number[] = [];
    const last = new Promise<void>((resolve) => engine.on('message', ((id: number) => { done.push(id); if (id === 1) { engine.post({ floor: 9 }); engine.post({ id: 9 }); } if (id === 9) resolve(); }) as (m: never) => void));
    for (let id = 1; id <= 6; id += 1) engine.post({ id });
    await last;
    // Та, что уже началась, договаривается; остальные брошены.
    expect(done.length).toBeLessThanOrEqual(3);
    engine.stop();
  });

  it('остановлен посреди работы — кончается сразу и молча', async () => {
    const engine = startEngine(`port.post('занят ' + process.pid); setImmediate(() => { for (;;); });`, {});
    let ended = '';
    engine.on('end', (why) => (ended = why));
    const pid = Number((await next<string>(engine, 'message')).split(' ')[1]);
    engine.stop();
    await expect.poll(() => { try { process.kill(pid, 0); return 'жив'; } catch { return 'нет'; } }, { timeout: 5_000 }).toBe('нет');
    expect(ended).toBe('');
  });
});
