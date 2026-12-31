/**
 * Translations. The English text is the key, so `en.json` only holds the plural
 * forms. German is loaded on demand to keep the start file small.
 */
import i18next from 'i18next';
import en from './en.json';

export type Language = 'en' | 'de';
export const LANGUAGES: { id: Language; name: string }[] = [
  { id: 'en', name: 'English' },
  { id: 'de', name: 'Deutsch' },
];

void i18next.init({
  lng: 'en',
  fallbackLng: 'en',
  keySeparator: false,
  nsSeparator: false,
  initAsync: false,
  interpolation: { escapeValue: false },
  resources: { en: { translation: en } },
});

export function t(key: string, values?: Record<string, unknown>): string {
  return String(i18next.t(key, values ?? {}));
}

export async function setLanguage(language: Language): Promise<void> {
  if (language === 'de' && !i18next.hasResourceBundle('de', 'translation')) {
    const de = (await import('./de.json')).default;
    i18next.addResourceBundle('de', 'translation', de);
  }
  await i18next.changeLanguage(language);
  if (typeof document !== 'undefined') document.documentElement.lang = language;
}
