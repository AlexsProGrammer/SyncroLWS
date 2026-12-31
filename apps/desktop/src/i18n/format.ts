/** Dates, numbers and money in the language and habits the user chose (`Intl`). */
import { usePrefs } from '@/store/prefsStore';

const locale = (): string => {
  const { language } = usePrefs.getState();
  const system = typeof navigator === 'undefined' ? 'en-US' : navigator.language;
  // Keep the region of the system if it speaks the chosen language.
  return system.toLowerCase().startsWith(language) ? system : language === 'de' ? 'de-DE' : 'en-US';
};

const hourCycle = () => ({ hour12: usePrefs.getState().hour12 });
const date = (value: string | number | Date) => new Date(value);

export const formatDate = (value: string | number | Date, options?: Intl.DateTimeFormatOptions): string =>
  date(value).toLocaleDateString(locale(), options);

export const formatTime = (
  value: string | number | Date,
  options: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' },
): string => date(value).toLocaleTimeString(locale(), { ...options, ...hourCycle() });

export const formatDateTime = (value: string | number | Date): string =>
  date(value).toLocaleString(locale(), {
    dateStyle: 'medium',
    timeStyle: 'short',
    ...hourCycle(),
  });

export const formatNumber = (value: number, options?: Intl.NumberFormatOptions): string =>
  value.toLocaleString(locale(), options);

export const formatMoney = (cents: number, currency = usePrefs.getState().currency): string =>
  formatNumber(cents / 100, { style: 'currency', currency });

export const currentLocale = locale;
