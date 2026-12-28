/**
 * Уроки на диске: по файлу на урок, `data/tutor/<id>.json`.
 *
 * Пишется после каждого хода через временный файл: урок, закрытый на
 * полуслове, продолжается с того же места.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { LessonPlan, LessonRecord } from './types';

/** Урок, к которому не вернулись за это время, продолжать не предлагаем: проще начать новый. */
const RESUME_WITHIN_MS = 14 * 24 * 60 * 60 * 1000;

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

  load(id: string): LessonRecord | null {
    try {
      const record = JSON.parse(readFileSync(this.file(id), 'utf8')) as LessonRecord;
      return record.version === 1 && Array.isArray(record.turns) ? record : null;
    } catch {
      return null;
    }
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
