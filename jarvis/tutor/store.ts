/**
 * Уроки на диске: по файлу на урок, `data/tutor/<id>.json`.
 *
 * Пишется после каждого хода через временный файл: урок, закрытый на
 * полуслове, продолжается с того же места.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { LessonPlan, LessonRecord } from './types';

/** Урок, к которому не вернулись за это время, продолжать не предлагаем: проще начать новый. */
const RESUME_WITHIN_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_PICTURE = 8 * 1024 * 1024;

export class LessonStore {
  constructor(readonly root: string) {}

  private file(id: string): string {
    if (!/^[\w-]{1,64}$/u.test(id)) throw new Error('непонятный номер урока');
    return path.join(this.root, `${id}.json`);
  }

  save(record: LessonRecord): void {
    mkdirSync(this.root, { recursive: true });
    const file = this.file(record.id);
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(record), 'utf8');
    renameSync(temporary, file);
  }

  /** Окно открыли и сразу закрыли: ученик не сказал и не написал ничего. */
  dropIfEmpty(record: LessonRecord): void {
    if (record.turns.some((t) => t.who === 'student') || record.tasks.some((t) => t.attempts.length > 0) || record.pages.some((p) => p.ink.length > 0 || (p.things?.length ?? 0) > 0)) return;
    rmSync(this.file(record.id), { force: true });
  }

  load(id: string): LessonRecord | null {
    try {
      const record = JSON.parse(readFileSync(this.file(id), 'utf8')) as LessonRecord;
      return record.version === 1 && Array.isArray(record.turns) ? record : null;
    } catch {
      return null;
    }
  }

  private pictureDir(id: string): string {
    return path.join(path.dirname(this.file(id)), 'pictures', id);
  }

  /** Вставленная учеником картинка — отдельным файлом: сам урок переписывается после каждого штриха. */
  savePicture(id: string, picture: string, bytes: Uint8Array): void {
    if (!/^[\w-]{1,64}$/u.test(picture)) throw new Error('непонятный номер картинки');
    if (bytes.byteLength > MAX_PICTURE) return;
    const dir = this.pictureDir(id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${picture}.webp`), bytes);
  }

  pictures(id: string): Record<string, string> {
    const dir = this.pictureDir(id);
    if (!existsSync(dir)) return {};
    return Object.fromEntries(
      readdirSync(dir)
        .filter((f) => f.endsWith('.webp'))
        .map((f) => [f.slice(0, -5), `data:image/webp;base64,${readFileSync(path.join(dir, f)).toString('base64')}`]),
    );
  }

  /** Все уроки, свежие первыми. Испорченный файл пропускается. */
  all(): LessonRecord[] {
    if (!existsSync(this.root)) return [];
    return readdirSync(this.root)
      .filter((f) => f.endsWith('.json'))
      .map((f) => this.load(f.slice(0, -5)))
      .filter((r): r is LessonRecord => r !== null)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** Незаконченный урок, к которому стоит вернуться. */
  unfinished(match: (plan: LessonPlan) => boolean = () => true, now = Date.now()): LessonRecord | null {
    return this.all().find((r) => !r.endedAt && r.turns.some((t) => t.who === 'student') && now - r.updatedAt < RESUME_WITHIN_MS && match(r.plan)) ?? null;
  }

  lastFinished(match: (plan: LessonPlan) => boolean): LessonRecord | null {
    return this.all().find((r) => r.endedAt !== undefined && match(r.plan)) ?? null;
  }
}
