/**
 * How this device shows things: language, week start, clock and currency.
 * The first values come from the system.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { setLanguage, type Language } from '@/i18n';

export interface Prefs {
  language: Language;
  /** 0 = Sunday, 1 = Monday, 6 = Saturday. */
  weekStart: number;
  hour12: boolean;
  currency: string;
  /** Reminders of events and habits on this device. */
  reminders: boolean;
  /** Fetch title and icon of new bookmarks from their site. */
  bookmarkFetch: boolean;
}

const REGION_CURRENCY: Record<string, string> = {
  US: 'USD', GB: 'GBP', CH: 'CHF', JP: 'JPY', CN: 'CNY', IN: 'INR', CA: 'CAD', AU: 'AUD',
  SE: 'SEK', NO: 'NOK', DK: 'DKK', PL: 'PLN', CZ: 'CZK', BR: 'BRL',
};

export function systemPrefs(tag = typeof navigator === 'undefined' ? 'en-US' : navigator.language): Prefs {
  const [language, region = ''] = tag.split('-');
  let weekStart = region === 'US' || region === '' ? 0 : 1;
  try {
    const info = new Intl.Locale(tag) as unknown as {
      weekInfo?: { firstDay: number };
      getWeekInfo?: () => { firstDay: number };
    };
    const first = info.getWeekInfo?.().firstDay ?? info.weekInfo?.firstDay;
    if (first) weekStart = first % 7;
  } catch {
    /* keep the guess */
  }
  return {
    language: language === 'de' ? 'de' : 'en',
    weekStart,
    hour12: new Intl.DateTimeFormat(tag, { hour: 'numeric' }).resolvedOptions().hour12 ?? false,
    currency: REGION_CURRENCY[region.toUpperCase()] ?? (language === 'en' && region === '' ? 'USD' : 'EUR'),
    reminders: true,
    bookmarkFetch: true,
  };
}

export const usePrefs = create<Prefs & { set: (next: Partial<Prefs>) => Promise<void> }>()(
  persist(
    (set) => ({
      ...systemPrefs(),
      set: async (next) => {
        // Texts have to be there before the app draws them.
        if (next.language) await setLanguage(next.language);
        set(next);
      },
    }),
    { name: 'syncrolws-prefs' },
  ),
);
