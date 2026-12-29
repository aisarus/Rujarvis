/** Голоса урока. Место в списке — номер голоса в модели (`voice.bin`): менять порядок нельзя. */
export const TUTOR_VOICES = [
  { ru: 'Вера', en: 'Vera', female: true, how: { ru: 'ровный', en: 'even' } },
  { ru: 'Ника', en: 'Nika', female: true, how: { ru: 'высокий', en: 'high' } },
  { ru: 'Анна', en: 'Anna', female: true, how: { ru: 'неспешный', en: 'unhurried' } },
  { ru: 'Майя', en: 'Maya', female: true, how: { ru: 'высокий, быстрый', en: 'high, quick' } },
  { ru: 'Соня', en: 'Sonya', female: true, how: { ru: 'пониже', en: 'lower' } },
  { ru: 'Марк', en: 'Mark', female: false, how: { ru: 'повыше', en: 'higher' } },
  { ru: 'Борис', en: 'Boris', female: false, how: { ru: 'самый низкий', en: 'the deepest' } },
  { ru: 'Лев', en: 'Leo', female: false, how: { ru: 'быстрый', en: 'quick' } },
  { ru: 'Илья', en: 'Ilya', female: false, how: { ru: 'ровный', en: 'even' } },
  { ru: 'Давид', en: 'David', female: false, how: { ru: 'низкий, неспешный', en: 'deep, unhurried' } },
] as const;

export const isFemaleVoice = (n: number): boolean => TUTOR_VOICES[n]?.female ?? true;

/** Чем голос представляется, когда его выбирают. */
export const VOICE_SAMPLE = { ru: 'Привет! Давай разберёмся вместе.', en: 'Hi! Let’s work it out together.' } as const;
