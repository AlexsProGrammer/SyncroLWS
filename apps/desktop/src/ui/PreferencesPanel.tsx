/** Language, first day of the week, clock and currency. */
import * as React from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/ui/components/select';
import { Switch } from '@/ui/components/switch';
import { usePrefs } from '@/store/prefsStore';
import { LANGUAGES, t, type Language } from '@/i18n';

const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'JPY', 'CNY', 'INR', 'CAD', 'AUD', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'BRL'];

function Choice({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: [string, string][];
  onChange: (value: string) => void;
}): React.ReactElement {
  const id = React.useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium text-foreground">
        {label}
      </label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="w-[200px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(([v, text]) => (
            <SelectItem key={v} value={v}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}): React.ReactElement {
  const id = React.useId();
  return (
    <div className="flex items-start gap-3">
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
      <div>
        <label htmlFor={id} className="text-sm font-medium text-foreground">
          {label}
        </label>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
    </div>
  );
}

export function PreferencesPanel(): React.ReactElement {
  const { language, weekStart, hour12, currency, reminders, bookmarkFetch, set } = usePrefs();
  return (
    <div className="space-y-4">
      <Choice
        label={t('Language')}
        value={language}
        options={LANGUAGES.map((l): [string, string] => [l.id, l.name])}
        onChange={(v) => void set({ language: v as Language })}
      />
      <Choice
        label={t('First day of the week')}
        value={String(weekStart)}
        options={[['1', t('Monday')], ['0', t('Sunday')], ['6', t('Saturday')]]}
        onChange={(v) => void set({ weekStart: Number(v) })}
      />
      <Choice
        label={t('Clock')}
        value={hour12 ? '12' : '24'}
        options={[['24', t('24 hours')], ['12', t('12 hours')]]}
        onChange={(v) => void set({ hour12: v === '12' })}
      />
      <Choice
        label={t('Currency')}
        value={currency}
        options={(CURRENCIES.includes(currency) ? CURRENCIES : [currency, ...CURRENCIES]).map((c): [string, string] => [c, c])}
        onChange={(v) => void set({ currency: v })}
      />
      <Toggle
        label={t('Reminders for events and habits')}
        hint={t('Reminders only work while the app is running. This setting applies to this device.')}
        checked={reminders}
        onChange={(v) => void set({ reminders: v })}
      />
      <Toggle
        label={t('Load title and icon of bookmarks')}
        hint={t('When you add a bookmark, this device asks its website for the title and icon.')}
        checked={bookmarkFetch}
        onChange={(v) => void set({ bookmarkFetch: v })}
      />
    </div>
  );
}
