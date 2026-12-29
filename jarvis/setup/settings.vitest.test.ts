import { describe, expect, it } from 'vitest';

import { normaliseSettings, settingsNotesLanguage } from './settings';

describe('вариант установки', () => {
  it('без записи и с мусором — Джарвис целиком', () => {
    // Старые настройки варианта не знают: до разделения был только полный.
    expect(normaliseSettings({}).edition).toBe('full');
    expect(normaliseSettings({ edition: 'всё' }).edition).toBe('full');
    expect(normaliseSettings({ edition: 1 }).edition).toBe('full');
  });

  it('«только конспекты» переживает чтение с диска', () => {
    expect(normaliseSettings({ edition: 'notes' }).edition).toBe('notes');
    expect(normaliseSettings({ edition: 'full' }).edition).toBe('full');
  });
});

describe('голос репетитора', () => {
  it('выбранный держится, неизвестный — первый', () => {
    expect(normaliseSettings({ tutorVoice: 7 }).tutorVoice).toBe(7);
    for (const tutorVoice of [undefined, 10, -1, 1.5, 'Лев', '__proto__', 'length', null]) expect(normaliseSettings({ tutorVoice }).tutorVoice).toBe(0);
  });
});

describe('язык конспектов', () => {
  it('не выбран — идёт за языком интерфейса', () => {
    // Старые настройки поля не знают: конспект у них писался на языке интерфейса.
    expect(normaliseSettings({ language: 'en' }).notesLanguage).toBe('');
    expect(settingsNotesLanguage(normaliseSettings({ language: 'en' }))).toBe('en');
    expect(settingsNotesLanguage(normaliseSettings({}))).toBe('ru');
  });

  it('выбранный держится, что бы ни стало с интерфейсом', () => {
    expect(settingsNotesLanguage(normaliseSettings({ language: 'en', notesLanguage: 'ru' }))).toBe('ru');
    expect(settingsNotesLanguage(normaliseSettings({ language: 'ru', notesLanguage: 'en' }))).toBe('en');
    expect(settingsNotesLanguage(normaliseSettings({ language: 'en', notesLanguage: 'he' }))).toBe('he');
  });

  it('конспект пишется по-русски, по-английски или на иврите', () => {
    for (const мусор of ['HE', 'iw', 'EN', 'русский', 1, null]) {
      expect(normaliseSettings({ language: 'en', notesLanguage: мусор }).notesLanguage).toBe('');
    }
  });
});
