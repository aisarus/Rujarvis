/**
 * Голос и слух урока — в отдельных процессах.
 *
 * Поток (Worker) для них не годится: остановленный посреди синтеза, он роняет
 * весь процесс, а с ним Джарвиса и идущую запись лекции.
 */

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

import { hurry } from './priority';

export interface Engine {
  on(event: 'message', listener: (message: never) => void): unknown;
  /** Кончился сам или упал. После `stop` не приходит. */
  on(event: 'end', listener: (why: string) => void): unknown;
  post(message: unknown): void;
  stop(): void;
}

const PRELUDE = `
const d = JSON.parse(process.env.RUJARVIS_ENGINE);
const port = { post: (m) => { if (process.connected) process.send(m); }, on: (fn) => process.on('message', fn), rest: (fn) => setTimeout(fn, 10) };
process.on('disconnect', () => process.exit(0));
`;

/**
 * `source` видит `d` — эти данные — и `port`: `port.post(…)`, `port.on(…)`,
 * `port.rest(…)` — между тяжёлыми работами. Канал Windows отдаёт сообщение за
 * несколько оборотов цикла: с `setImmediate` «брось» доходило через две фразы.
 */
export function startEngine(source: string, data: unknown): Engine {
  const events = new EventEmitter();
  const child = spawn(process.execPath, ['-e', PRELUDE + source], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', RUJARVIS_ENGINE: JSON.stringify(data) },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    serialization: 'advanced',
    windowsHide: true,
  });
  let over = false;
  let complaint = '';
  const end = (why: string): void => {
    if (over) return;
    over = true;
    events.emit('end', why);
  };
  child.stderr?.setEncoding('utf8').on('data', (text: string) => (complaint = (complaint + text).slice(-600)));
  child.on('message', (m) => !over && events.emit('message', m));
  child.on('error', (error) => end(error.message));
  child.on('exit', (code) => end(`процесс вышел с кодом ${code}${complaint.trim() ? `: ${complaint.trim()}` : ''}`));
  child.unref();
  child.channel?.unref();
  hurry(child.pid);
  return {
    on: (event: string, listener: (value: never) => void) => events.on(event, listener as () => void),
    post: (message) => {
      if (!over && child.connected) child.send(message as object, () => undefined);
    },
    stop: () => {
      over = true;
      child.kill();
    },
  };
}
