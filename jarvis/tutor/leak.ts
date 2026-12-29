/**
 * Свой голос из колонок: отличить его от ученика по звуку, до всяких слов.
 *
 * Подавление эха в Chromium справляется почти всегда, но громкие колонки и
 * первые секунды оно пропускает, а обрывок своей фразы распознаётся чужими
 * словами. Что играет, известно точно: страница шлёт громкость колонок вместе с
 * каждым куском микрофона. Отсюда видно, с какой задержкой и во сколько раз тише
 * колонки слышны в микрофоне; громче этого — уже ученик.
 */

/** Столько кусков (по 32 мс) помним: около пяти секунд. */
const HISTORY = 160;
/** Задержка колонок до полусекунды: бывают и беспроводные. */
const MAX_LAG = 15;
const LEARN_FROM = 14;
const LEARN_EVERY = 8;
const PLAYING = 0.003;
const MARGIN = 1.7;
/** Тише этой доли колонок в микрофоне, считай, и нет: подавление эха справилось. */
const AUDIBLE = 0.04;
/** Комната гулкая: звук гаснет не сразу. */
const TAIL = 0.72;
const TAIL_FRAMES = 9;

export function loudness(frame: Float32Array): number {
  let sum = 0;
  for (const v of frame) sum += v * v;
  return Math.sqrt(sum / Math.max(1, frame.length));
}

export class Leak {
  private readonly mic: number[] = [];
  private readonly out: number[] = [];
  private lag = 0;
  private share: number | null = null;
  private sinceLearned = 0;

  /** Слышны ли колонки в микрофоне вообще. */
  get audible(): boolean {
    return this.share !== null && this.share > AUDIBLE;
  }

  /** Объясняется ли этот кусок микрофона тем, что играло из колонок. */
  explains(mic: number, out: number): boolean {
    this.mic.push(mic);
    this.out.push(out);
    if (this.mic.length > HISTORY) {
      this.mic.shift();
      this.out.shift();
    }
    this.sinceLearned += 1;
    if (this.sinceLearned >= LEARN_EVERY || this.share === null) this.learn();
    const played = this.played(this.mic.length - 1, this.lag);
    if (played < PLAYING) return false;
    return this.share === null || mic < played * this.share * MARGIN;
  }

  /** Громкость колонок, какой её должен слышать микрофон на этом куске. */
  private played(at: number, lag: number): number {
    let loudest = 0;
    let fade = 1;
    for (let k = -1; k < TAIL_FRAMES; k += 1) {
      const i = at - lag - k;
      if (i >= 0 && i < this.out.length) loudest = Math.max(loudest, (this.out[i] as number) * fade);
      if (k >= 1) fade *= TAIL;
    }
    return loudest;
  }

  private learn(): void {
    this.sinceLearned = 0;
    let best = -Infinity;
    for (let lag = 0; lag <= MAX_LAG; lag += 1) {
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = lag; i < this.mic.length; i += 1) {
        const o = this.out[i - lag] as number;
        if (o < PLAYING) continue;
        xs.push(Math.log(o));
        ys.push(Math.log((this.mic[i] as number) + 1e-4));
      }
      if (xs.length < LEARN_FROM) continue;
      const likeness = correlation(xs, ys);
      if (likeness > best + 0.01) {
        best = likeness;
        this.lag = lag;
      }
    }
    if (best === -Infinity) return;
    const shares: number[] = [];
    for (let i = 0; i < this.mic.length; i += 1) {
      const played = this.played(i, this.lag);
      if (played >= PLAYING) shares.push((this.mic[i] as number) / played);
    }
    shares.sort((a, b) => a - b);
    this.share = shares[Math.floor(shares.length * 0.8)] ?? null;
  }
}

function correlation(xs: readonly number[], ys: readonly number[]): number {
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let xy = 0;
  let xx = 0;
  let yy = 0;
  for (let i = 0; i < n; i += 1) {
    const x = (xs[i] as number) - mx;
    const y = (ys[i] as number) - my;
    xy += x * y;
    xx += x * x;
    yy += y * y;
  }
  return xx > 0 && yy > 0 ? xy / Math.sqrt(xx * yy) : 0;
}
