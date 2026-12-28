const language = new URLSearchParams(location.search).get('lang') === 'en' ? 'en' : 'ru';

export const T = (ru: string, en: string): string => (language === 'en' ? en : ru);
