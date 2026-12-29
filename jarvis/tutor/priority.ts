/**
 * Урок вперёд остального: рядом бывает сборка или игра, и на занятом
 * процессоре ответ репетитора приходит втрое позже.
 */

import os from 'node:os';

/** Поднять процесс (0 — свой). Вернуть как было — тем, что вернулось. Нельзя (macOS и Linux без прав) — ничего. */
export function hurry(pid: number | undefined): () => void {
  if (pid === undefined) return () => undefined;
  try {
    const before = os.getPriority(pid);
    os.setPriority(pid, os.constants.priority.PRIORITY_ABOVE_NORMAL);
    return () => {
      try {
        os.setPriority(pid, before);
      } catch {
        // Процесса уже нет.
      }
    };
  } catch {
    return () => undefined;
  }
}
