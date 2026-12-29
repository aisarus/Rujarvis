/** Обычные голоса Джарвиса (Piper) — запасные для урока: их тянет любой компьютер. */

import { DEFAULT_VOICE, isVoiceInstalled, Speaker } from '../voice/tts';
import { tidied, type SayOptions, type Speech, type TutorVoice } from './voice';

export class PlainVoice implements TutorVoice {
  private readonly speakers = new Map<string, Speaker>();
  private queue: Promise<unknown> = Promise.resolve();
  private floor = 0;
  private next = 0;

  /** `voices` — выбранные человеком голоса; остальное — голос языка по умолчанию. */
  constructor(
    private readonly installRoot: string,
    private readonly voices: Partial<Record<'ru' | 'en', string>> = {},
  ) {}

  say(text: string, options: SayOptions): Promise<Speech> {
    const id = (this.next += 1);
    const run = this.queue.then(async () => {
      if (id <= this.floor) throw new Error('брошено');
      const language = options.language === 'en' ? 'en' : options.language === 'ru' ? 'ru' : null;
      if (!language) throw new Error('у обычных голосов нет этого языка');
      const { wav, sampleRate } = await this.speaker(language).say(text, options.speed ?? 1);
      const samples = new Float32Array((wav.length - 44) / 2);
      for (let i = 0; i < samples.length; i += 1) samples[i] = wav.readInt16LE(44 + i * 2) / 32768;
      return tidied({ samples, sampleRate });
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private speaker(language: 'ru' | 'en'): Speaker {
    const wanted = this.voices[language];
    const id = wanted && isVoiceInstalled(this.installRoot, wanted) ? wanted : DEFAULT_VOICE[language];
    const speaker = this.speakers.get(id) ?? new Speaker(this.installRoot, id);
    this.speakers.set(id, speaker);
    return speaker;
  }

  drop(): void {
    this.floor = this.next;
  }

  dispose(): void {
    this.drop();
    for (const s of this.speakers.values()) s.dispose();
    this.speakers.clear();
  }
}
