import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';

import { LessonHearing } from './hearing';

class Fake extends EventEmitter {
  sent: Array<{ id?: number; stale?: number }> = [];
  postMessage(m: { id?: number; stale?: number }): void {
    this.sent.push(m);
  }
  terminate(): Promise<number> {
    return Promise.resolve(0);
  }
  unref(): void {}
}

const room = () => {
  const workers: Fake[] = [];
  const log: string[] = [];
  const ears = new LessonHearing({
    installRoot: '',
    log: (l) => log.push(l),
    start: () => {
      workers.push(new Fake());
      return workers.at(-1) as never;
    },
  });
  return { ears, workers, log };
};
const tick = () => new Promise((r) => setTimeout(r, 0));
const SOUND = new Float32Array(16);

describe('слух урока', () => {
  it('фраза, сказанная до загрузки модели, дожидается её', async () => {
    const { ears, workers } = room();
    const heard = ears.hear(SOUND);
    await tick();
    expect(workers[0]?.sent).toEqual([]);
    workers[0]?.emit('message', { ready: true });
    await tick();
    workers[0]?.emit('message', { id: 1, text: 'Пять.' });
    expect(await heard).toBe('Пять.');
  });

  it('брошенная фраза освобождает очередь', async () => {
    const { ears, workers } = room();
    const stop = new AbortController();
    const heard = ears.hear(SOUND, stop.signal).catch((e: Error) => e.message);
    workers[0]?.emit('message', { ready: true });
    await tick();
    stop.abort();
    expect(await heard).toBe('брошено');
    expect(workers[0]?.sent.at(-1)).toEqual({ stale: 1 });
  });

  it('упал — поднимется ещё раз, упал снова — больше не берётся', async () => {
    const { ears, workers, log } = room();
    for (const n of [0, 1]) {
      const heard = ears.hear(SOUND).catch((e: Error) => e.message);
      workers[n]?.emit('error', new Error('нет памяти'));
      expect(await heard).toBe('нет памяти');
    }
    expect(ears.able).toBe(false);
    expect(log).toHaveLength(2);
    await expect(ears.hear(SOUND)).rejects.toThrow('нет памяти');
    expect(workers).toHaveLength(2);
  });
});
