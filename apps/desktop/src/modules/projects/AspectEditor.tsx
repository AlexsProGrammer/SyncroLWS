import { t } from '@/i18n';
import * as React from 'react';
import type { AspectEditorProps } from '@/registry/ToolRegistry';
import type { ProjectAspectData } from '@syncrohws/shared-types';
import { Input } from '@/ui/components/input';
import { Button } from '@/ui/components/button';
import { Badge } from '@/ui/components/badge';
import { localDateKey } from '@/lib/date';
import { parseAmount } from '@/lib/money';
import { formatNumber } from '@/i18n/format';
import { usePrefs } from '@/store/prefsStore';
import { useDraft } from '@/ui/hooks/useDraft';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/ui/components/select';

type Milestone = ProjectAspectData['milestones'][number];

const STATUS_OPTIONS: ProjectAspectData['status'][] = ['active', 'on_hold', 'completed', 'archived'];

function newId(): string {
  // RFC4122-ish lite — fine for client-side milestone ids.
  return 'm_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

function toDateInputValue(iso: string | null | undefined): string {
  if (!iso) return '';
  try {
    return localDateKey(new Date(iso));
  } catch {
    return '';
  }
}

function fromDateInputValue(v: string): string | null {
  if (!v) return null;
  // The local midnight of the chosen day.
  const d = new Date(v + 'T00:00:00');
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** A number with two decimals, held in hundredths. Empty is none. */
function AmountField({ label, value, onSave }: { label: string; value: number | null; onSave: (hundredths: number | null) => void }): React.ReactElement {
  const id = React.useId();
  const draft = useDraft(value === null ? '' : formatNumber(value / 100, { useGrouping: false }), (text) => {
    if (!text.trim()) onSave(null);
    else {
      const next = parseAmount(text);
      if (next !== null) onSave(next);
    }
  });
  return (
    <div>
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">{label}</label>
      <Input id={id} inputMode="decimal" className="h-9" value={draft.value} onChange={(e) => draft.change(e.target.value)} onFocus={draft.focus} onBlur={draft.blur} />
    </div>
  );
}

export function AspectEditor({ aspect, onChange, onRemove }: AspectEditorProps): React.ReactElement {
  const data = aspect.data as Partial<ProjectAspectData>;
  const milestones: Milestone[] = Array.isArray(data.milestones) ? data.milestones : [];

  function patchMilestones(next: Milestone[]): void {
    onChange({ milestones: next });
  }

  function addMilestone(): void {
    patchMilestones([
      ...milestones,
      { id: newId(), label: t('New milestone'), done: false, due_date: null },
    ]);
  }

  function updateMilestone(id: string, patch: Partial<Milestone>): void {
    patchMilestones(milestones.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  }

  function removeMilestone(id: string): void {
    patchMilestones(milestones.filter((m) => m.id !== id));
  }

  const doneCount = milestones.filter((m) => m.done).length;

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="text-xs font-medium text-muted-foreground">{t('Status')}</label>
          <Select
            value={data.status ?? 'active'}
            onValueChange={(v) => onChange({ status: v as ProjectAspectData['status'] })}
          >
            <SelectTrigger className="h-9">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STATUS_OPTIONS.map((s) => (
                <SelectItem key={s} value={s}>
                  {{ active: t('Active'), on_hold: t('On hold'), completed: t('Completed'), archived: t('Archived') }[s]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div>
          <label className="text-xs font-medium text-muted-foreground">{t('Due date')}</label>
          <Input
            type="date"
            value={toDateInputValue(data.due_date)}
            onChange={(e) => onChange({ due_date: fromDateInputValue(e.target.value) })}
            className="h-9"
          />
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <AmountField
          label={t('Budget (hours)')}
          value={data.budget_hours ? Math.round(data.budget_hours * 100) : null}
          onSave={(cents) => onChange({ budget_hours: cents ? cents / 100 : null })}
        />
        <AmountField
          label={t('Budget ({{currency}})', { currency: usePrefs.getState().currency })}
          value={data.budget_cents ?? null}
          onSave={(cents) => onChange({ budget_cents: cents || null })}
        />
        <AmountField
          label={t('Hourly rate ({{currency}})', { currency: usePrefs.getState().currency })}
          value={data.hourly_rate_cents || null}
          onSave={(cents) => onChange({ hourly_rate_cents: cents ?? 0 })}
        />
      </div>

      <div>
        <label className="text-xs font-medium text-muted-foreground">{t('Owner / responsible')}</label>
        <Input
          value={data.owner_label ?? ''}
          onChange={(e) => onChange({ owner_label: e.target.value })}
          placeholder={t('Name or team')}
          className="h-9"
        />
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <label className="text-xs font-medium text-muted-foreground">{t('Milestones')}</label>
            {milestones.length > 0 && (
              <Badge variant="outline" className="h-4 px-1.5 text-xs">
                {doneCount}/{milestones.length}
              </Badge>
            )}
          </div>
          <Button variant="outline" size="sm" onClick={addMilestone}>
            {t('+ Add')}
          </Button>
        </div>

        {milestones.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('No milestones yet.')}</p>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border">
            {milestones.map((m) => (
              <li key={m.id} className="flex items-center gap-2 px-2 py-1.5">
                <input
                  type="checkbox"
                  checked={m.done}
                  onChange={(e) => updateMilestone(m.id, { done: e.target.checked })}
                  className="h-4 w-4"
                />
                <Input
                  value={m.label}
                  onChange={(e) => updateMilestone(m.id, { label: e.target.value })}
                  className="h-8 flex-1"
                />
                <Input
                  type="date"
                  value={toDateInputValue(m.due_date)}
                  onChange={(e) => updateMilestone(m.id, { due_date: fromDateInputValue(e.target.value) })}
                  className="h-8 w-36"
                />
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
                  onClick={() => removeMilestone(m.id)}
                  title={t('Remove milestone')}
                >
                  ×
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="pt-2 border-t border-border">
        <Button variant="destructive" size="sm" onClick={onRemove}>
          {t('Remove project aspect')}
        </Button>
      </div>
    </div>
  );
}
