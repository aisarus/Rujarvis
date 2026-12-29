/**
 * Мозг репетитора: живой процесс Claude Code, который отвечает потоком.
 *
 * От `LiveSession` отличается тремя вещами, без которых урок не живой: текст
 * идёт по мере написания (первая фраза звучит, пока пишется вторая), ход
 * обрывается посреди слова, а сессия при этом помнит урок, и к реплике
 * прикладывается снимок доски.
 *
 * Рук у него нет никаких: ни инструментов, ни MCP, ни настроек человека.
 * Всё, что он может, — говорить и рисовать на доске через `script.ts`.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { looksUsageLimited } from '../backends/process';
import { cliLaunch } from '../backends/spawnCli';
import { agentEnv } from '../backends/subscriptionEnv';
import { forgetChild, stopChildTree, trackChild } from '../tasks/reaper';
import { hurry } from './priority';

/** Быстрее «sonnet» по умолчанию: первая фраза через 1,1 с против 1,5 (замер 28.12.2026). */
export const TUTOR_MODEL = 'claude-sonnet-5-6';
const FALLBACK_MODEL = 'sonnet';
/** Ход без единого слова столько времени — завис. */
const SILENCE_MS = 45_000;
/** Просили замолчать, а процесс не отпускает — заменить его. */
const LET_GO_MS = 3_000;

export interface TutorTurn {
  text: string;
  /** Снимок доски, PNG. */
  image?: Buffer;
  signal?: AbortSignal;
  onText?(delta: string): void;
}

export interface TutorAnswer {
  ok: boolean;
  text: string;
  aborted: boolean;
  firstTextMs?: number;
  outputTokens: number;
  readTokens?: number;
  error?: string;
  usageLimited?: boolean;
}

export interface TutorBrain {
  readonly kind: 'claude-code' | 'codex';
  warm(): void;
  ask(turn: TutorTurn): Promise<TutorAnswer>;
  /** По нему урок продолжается после перезапуска. */
  sessionId(): string | undefined;
  dispose(): void;
}

export interface ClaudeBrainOptions {
  command: string;
  system: string;
  /** Своя пустая папка: в ней же лежит инструкция. */
  cwd: string;
  /** Не задана — модель выбирает сам Claude Code (своя модель на домашнем сервере). */
  model?: string;
  resume?: string;
  env?: NodeJS.ProcessEnv;
  log?(line: string): void;
  spawnProcess?: typeof spawn;
}

interface Pending {
  turn: TutorTurn;
  settle(answer: TutorAnswer): void;
  startedAt: number;
  text: string;
  firstTextMs?: number;
  aborted: boolean;
  onAbort(): void;
  silence?: NodeJS.Timeout;
  letGo?: NodeJS.Timeout;
}

export class ClaudeBrain implements TutorBrain {
  readonly kind = 'claude-code' as const;
  private child: ChildProcess | null = null;
  private buffer = '';
  private stderr = '';
  private pending: Pending | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private session: string | undefined;
  private model: string | undefined;
  private requests = 0;
  private closed = false;

  constructor(private readonly o: ClaudeBrainOptions) {
    this.session = o.resume;
    this.model = o.model;
  }

  sessionId(): string | undefined {
    return this.session;
  }

  warm(): void {
    if (this.child || this.closed) return;
    mkdirSync(this.o.cwd, { recursive: true });
    const prompt = path.join(this.o.cwd, 'instructions.txt');
    writeFileSync(prompt, this.o.system, 'utf8');
    const args = [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      ...(this.model ? ['--model', this.model] : []),
      // Новые модели размышляют и с выключенным размышлением: 3–6 с молчания против 1–2 с на низком усилии.
      '--effort', 'low',
      '--tools', '', '--strict-mcp-config', '--setting-sources', '',
      '--system-prompt-file', prompt,
      ...(this.session ? ['--resume', this.session] : []),
    ];
    const launch = cliLaunch(this.o.command, args);
    const child = (this.o.spawnProcess ?? spawn)(launch.command, launch.args, {
      cwd: this.o.cwd,
      // Задачи с эталоном считает программа — размышлять модели незачем.
      env: { ...(this.o.env ?? agentEnv()), MAX_THINKING_TOKENS: '0', CLAUDE_CODE_DISABLE_THINKING: '1' },
      shell: launch.shell,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    this.buffer = '';
    this.stderr = '';
    trackChild(child.pid);
    if (!this.o.spawnProcess) hurry(child.pid);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => this.read(child, chunk));
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-600);
    });
    // Запись в уже умерший процесс — событие «exit» расскажет об этом само.
    child.stdin?.on('error', () => undefined);
    child.on('error', (error) => this.gone(child, error.message));
    child.on('exit', (code) => {
      forgetChild(child.pid);
      this.gone(child, `Claude Code вышел с кодом ${code ?? '-'}: ${this.stderr.trim().slice(-300)}`);
    });
  }

  ask(turn: TutorTurn): Promise<TutorAnswer> {
    const run = this.queue.then(async () => {
      const answer = await this.run(turn);
      const again = this.retry(answer);
      return again ? this.run(turn) : answer;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Старый Claude Code не знает новой модели, а прежняя сессия могла пропасть: один повтор без них. */
  private retry(answer: TutorAnswer): boolean {
    if (answer.ok || answer.aborted || answer.text || this.closed) return false;
    const why = answer.error ?? '';
    if (this.model && this.model !== FALLBACK_MODEL && /model/iu.test(why) && !answer.usageLimited) {
      this.o.log?.(`модель ${this.model} не взялась (${why.slice(0, 120)}) — беру ${FALLBACK_MODEL}`);
      this.model = FALLBACK_MODEL;
    } else if (this.o.resume && this.session === this.o.resume && /session|conversation/iu.test(why)) {
      this.o.log?.('прежняя сессия урока не нашлась — начинаю новую');
      this.session = undefined;
    } else return false;
    this.kill();
    return true;
  }

  private run(turn: TutorTurn): Promise<TutorAnswer> {
    return new Promise((settle) => {
      if (this.closed || turn.signal?.aborted) {
        settle({ ok: false, text: '', aborted: true, outputTokens: 0 });
        return;
      }
      this.warm();
      const pending: Pending = { turn, settle, startedAt: Date.now(), text: '', aborted: false, onAbort: () => this.interrupt(pending) };
      this.pending = pending;
      turn.signal?.addEventListener('abort', pending.onAbort, { once: true });
      this.watch(pending);
      const text = { type: 'text', text: turn.text };
      const image = turn.image && { type: 'image', source: { type: 'base64', media_type: 'image/png', data: turn.image.toString('base64') } };
      this.write({ type: 'user', message: { role: 'user', content: image ? [image, text] : [text] } });
    });
  }

  private write(message: unknown): void {
    this.child?.stdin?.write(`${JSON.stringify(message)}\n`, 'utf8');
  }

  private watch(pending: Pending): void {
    clearTimeout(pending.silence);
    pending.silence = setTimeout(() => {
      if (this.pending !== pending) return;
      this.kill();
      this.done(pending, { ok: false, error: 'Claude Code молчит слишком долго' });
    }, SILENCE_MS);
    pending.silence.unref?.();
  }

  private interrupt(pending: Pending): void {
    if (this.pending !== pending || pending.aborted) return;
    pending.aborted = true;
    this.write({ type: 'control_request', request_id: `stop-${++this.requests}`, request: { subtype: 'interrupt' } });
    pending.letGo = setTimeout(() => {
      if (this.pending !== pending) return;
      this.o.log?.('процесс не остановился вовремя — заменяю');
      this.kill();
      this.done(pending, { ok: false });
    }, LET_GO_MS);
    pending.letGo.unref?.();
  }

  private done(pending: Pending, result: { ok: boolean; error?: string; outputTokens?: number; readTokens?: number }): void {
    if (this.pending !== pending) return;
    this.pending = null;
    clearTimeout(pending.silence);
    clearTimeout(pending.letGo);
    pending.turn.signal?.removeEventListener('abort', pending.onAbort);
    pending.settle({
      ok: result.ok && !pending.aborted,
      text: pending.text,
      aborted: pending.aborted,
      firstTextMs: pending.firstTextMs,
      outputTokens: result.outputTokens ?? 0,
      readTokens: result.readTokens ?? 0,
      ...(result.error && !pending.aborted ? { error: result.error, usageLimited: looksUsageLimited(result.error) } : {}),
    });
  }

  private gone(child: ChildProcess, why: string): void {
    if (this.child !== child) return;
    this.child = null;
    if (this.pending) this.done(this.pending, { ok: false, error: why });
  }

  private read(child: ChildProcess, chunk: string): void {
    if (this.child !== child) return;
    this.buffer += chunk;
    for (let end = this.buffer.indexOf('\n'); end >= 0; end = this.buffer.indexOf('\n')) {
      const line = this.buffer.slice(0, end).trim();
      this.buffer = this.buffer.slice(end + 1);
      if (!line.startsWith('{')) continue;
      try {
        this.event(JSON.parse(line) as Record<string, unknown>);
      } catch {
        // Не JSON — не наша строка.
      }
    }
  }

  private event(raw: Record<string, unknown>): void {
    if (typeof raw.session_id === 'string' && raw.session_id) this.session = raw.session_id;
    const pending = this.pending;
    if (!pending) return;
    if (!pending.aborted) this.watch(pending);
    if (raw.type === 'stream_event') {
      const event = raw.event as { type?: string; delta?: { type?: string; text?: string; stop_reason?: string } } | undefined;
      if (pending.aborted) return;
      if (event?.delta?.type === 'text_delta' && event.delta.text) {
        pending.firstTextMs ??= Date.now() - pending.startedAt;
        pending.text += event.delta.text;
        pending.turn.onText?.(event.delta.text);
      } else if (event?.type === 'message_delta' && event.delta?.stop_reason === 'end_turn') {
        // Ответ дописан, а «result» придёт ещё через полсекунды: последней фразе ждать незачем.
        pending.turn.onText?.('\n');
      }
      return;
    }
    if (raw.type !== 'result') return;
    const failed = raw.is_error === true || (raw.subtype !== undefined && raw.subtype !== 'success');
    const usage = raw.usage as { output_tokens?: number; input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } | undefined;
    this.done(pending, {
      ok: !failed,
      outputTokens: usage?.output_tokens ?? 0,
      readTokens: (usage?.input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0),
      ...(failed ? { error: typeof raw.result === 'string' && raw.result ? raw.result : String(raw.subtype ?? 'не вышло') } : {}),
    });
  }

  private kill(): void {
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      if (this.o.spawnProcess) child.kill();
      else stopChildTree(child);
    } catch {
      // Уже мёртв.
    }
  }

  dispose(): void {
    this.closed = true;
    const pending = this.pending;
    this.kill();
    if (pending) {
      pending.aborted = true;
      this.done(pending, { ok: false });
    }
  }
}
