/**
 * Голос и слух урока на этой машине: `pnpm jarvis:tutor-engines`.
 *
 * Чего нет — скачивается туда, откуда берёт урок. Каждая фраза говорится
 * голосом урока и слышится его же слухом; Claude и микрофон не нужны.
 */

import path from 'node:path';

import { app } from 'electron';

import { jarvisPaths } from '../../jarvis/setup/paths';
import { EAR_FRAME, EAR_RATE } from '../../jarvis/tutor/ears';
import { earsInstalled, HEBREW_EARS, LessonHearing, RU_EN_EARS } from '../../jarvis/tutor/hearing';
import { hebrewVoiceInstalled, HebrewVoice, installHebrewVoice } from '../../jarvis/tutor/hebrewVoice';
import type { SpeechLanguage } from '../../jarvis/tutor/types';
import { createDetector, installVad } from '../../jarvis/tutor/vad';
import { installLiveVoice, liveVoiceInstalled, LiveVoice, type Speech } from '../../jarvis/tutor/voice';

/** Столько букв может разойтись: синтез и слух вместе дают до 6%, числа и имена добавляют. */
const LIMIT = 0.25;
const SAID: Array<{ language: SpeechLanguage; voice: number; text: string }> = [
  { language: 'ru', voice: 0, text: 'Медиана стоит посередине ряда, а среднее тянется за самым большим числом.' },
  { language: 'ru', voice: 8, text: 'Смотри на третью строку, там потерян знак минус.' },
  { language: 'en', voice: 3, text: 'The median sits in the middle, while the average follows the largest number.' },
  { language: 'he', voice: 0, text: 'בואו נבדוק את זה עם דוגמה אחרת' },
];

let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ПРОШЛО' : 'НЕ ПРОШЛО'}: ${name}${detail ? ` — ${detail}` : ''}`);
}

const letters = (s: string): string => s.toLowerCase().replace(/ё/gu, 'е').replace(/[^\p{L}\d]+/gu, '');

function apart(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min((next[j - 1] as number) + 1, (row[j] as number) + 1, (row[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return (row[b.length] as number) / Math.max(1, a.length);
}

/** К частоте слуха, с полусекундой тишины по краям. */
function forEars({ samples, sampleRate }: Speech): Float32Array {
  const pad = EAR_RATE / 2;
  const out = new Float32Array(Math.floor((samples.length * EAR_RATE) / sampleRate) + 2 * pad);
  for (let i = 0; i + 2 * pad < out.length; i += 1) {
    const at = (i * sampleRate) / EAR_RATE;
    const low = Math.floor(at);
    const a = samples[low] ?? 0;
    out[pad + i] = a + ((samples[low + 1] ?? a) - a) * (at - low);
  }
  return out;
}

async function run(): Promise<void> {
  const paths = jarvisPaths();
  const ears = path.join(paths.home, 'models', 'ears');
  const vad = path.join(paths.home, 'models', 'vad');
  try {
    if (!liveVoiceInstalled(paths.voiceModels)) await installLiveVoice(paths.voiceModels);
    if (!hebrewVoiceInstalled(paths.voiceModels)) await installHebrewVoice(paths.voiceModels);
    for (const model of [RU_EN_EARS, HEBREW_EARS]) if (!earsInstalled(model, ears)) await model.install(ears);
    await installVad(vad);
  } catch (error) {
    console.log(`НЕЧЕМ МЕРИТЬ: не скачалось — ${error instanceof Error ? error.message : String(error)}`);
    app.exit(2);
    return;
  }

  const log = (line: string): void => console.log(`  · ${line}`);
  const voice = new LiveVoice({ installRoot: paths.voiceModels, hebrew: new HebrewVoice(paths.voiceModels), log });
  const hearing = { ruEn: new LessonHearing({ model: RU_EN_EARS, installRoot: ears, log }), he: new LessonHearing({ model: HEBREW_EARS, installRoot: ears, log }) };
  for (const { language, voice: number, text } of SAID) {
    try {
      const started = Date.now();
      const speech = await voice.say(text, { language, voice: number });
      const spoken = Date.now();
      const samples = forEars(speech);
      const heard = (await (language === 'he' ? hearing.he : hearing.ruEn).hear(samples)).text;
      const off = apart(letters(text), letters(heard));
      const seconds = speech.samples.length / speech.sampleRate;
      check(`сказано и расслышано, ${language}, голос ${number}`, off <= LIMIT, `разошлось ${(off * 100).toFixed(0)}% букв; синтез ${((spoken - started) / 1000).toFixed(1)} с на ${seconds.toFixed(1)} с речи, слух ${((Date.now() - spoken) / 1000).toFixed(1)} с; «${heard}»`);

      const detector = createDetector(vad);
      let speaking = 0;
      for (let at = 0; at + EAR_FRAME <= samples.length; at += EAR_FRAME) if (detector.speech(samples.slice(at, at + EAR_FRAME))) speaking += 1;
      const share = (speaking * EAR_FRAME) / EAR_RATE / seconds;
      check('детектор слышит в ней речь', share > 0.5, `${(share * 100).toFixed(0)}% длительности`);
    } catch (error) {
      check(`сказано и расслышано, ${language}, голос ${number}`, false, error instanceof Error ? error.message : String(error));
    }
  }
  voice.dispose();
  hearing.ruEn.dispose();
  hearing.he.dispose();
  console.log(`Всего: ${failed ? `не прошло ${failed}` : 'всё прошло'}`);
  app.exit(failed ? 1 : 0);
}

void app.whenReady().then(run);
