/** The labels of a board (name and colour), and which of them a task has. */
import * as React from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { loadLabels, saveLabels } from '@/core/columns';
import { relabelTasks } from '@/core/tasks';
import { run, reportError } from '@/core/feedback';
import { t } from '@/i18n';
import { Input } from '@/ui/components/input';
import { Button } from '@/ui/components/button';
import { IconButton } from '@/ui/components/IconButton';
import type { TaskLabel } from '@syncrohws/shared-types';

const COLORS = ['#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0d9488', '#2563eb', '#4f46e5', '#9333ea', '#db2777', '#475569'];

interface Props {
  instanceId: string | null;
  selected: TaskLabel[];
  onChange: (labels: TaskLabel[]) => void;
}

export function LabelEditor({ instanceId, selected, onChange }: Props): React.ReactElement {
  const [labels, setLabels] = React.useState<TaskLabel[]>([]);
  const [name, setName] = React.useState('');
  const [editing, setEditing] = React.useState(false);

  React.useEffect(() => {
    void loadLabels(instanceId ?? undefined)
      .then(setLabels)
      .catch((err) => reportError(t("The labels couldn't be loaded. Please try again."), err));
  }, [instanceId]);

  // Labels a task brought from another board stay visible here.
  const all = [...labels, ...selected.filter((s) => !labels.some((l) => l.id === s.id))];
  const failed = t("The change couldn't be saved. Please try again.");

  const store = async (next: TaskLabel[]): Promise<void> => {
    setLabels(next);
    if (instanceId) await run(() => saveLabels(instanceId, next), { error: failed });
  };

  const add = (): void => {
    const text = name.trim();
    if (!text) return;
    const label = { id: crypto.randomUUID(), name: text, color: COLORS[all.length % COLORS.length]! };
    setName('');
    void store([...labels, label]).then(() => onChange([...selected, label]));
  };

  const change = (label: TaskLabel, next: TaskLabel | null): void => {
    void store(next ? all.map((l) => (l.id === label.id ? next : l)) : all.filter((l) => l.id !== label.id));
    void run(() => relabelTasks(instanceId, label.id, next), { error: failed });
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1">
        {all.map((label) => {
          const on = selected.some((s) => s.id === label.id);
          return (
            <button
              key={label.id}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? selected.filter((s) => s.id !== label.id) : [...selected, label])}
              className={`rounded-full border-2 px-2 py-0.5 text-xs font-medium ${on ? 'text-white' : 'bg-transparent text-foreground'}`}
              style={{ borderColor: label.color, backgroundColor: on ? label.color : undefined }}
            >
              {label.name}
            </button>
          );
        })}
        {all.length > 0 && (
          <IconButton label={t('Edit labels')} aria-pressed={editing} onClick={() => setEditing(!editing)}>
            <Pencil className="h-3 w-3" aria-hidden />
          </IconButton>
        )}
      </div>
      {editing &&
        all.map((label) => (
          <div key={label.id} className="flex items-center gap-2">
            <input
              type="color"
              aria-label={t('Colour of {{name}}', { name: label.name })}
              defaultValue={label.color}
              onBlur={(e) => e.target.value !== label.color && change(label, { ...label, color: e.target.value })}
              className="h-7 w-7 shrink-0 cursor-pointer rounded border border-border"
            />
            <Input
              aria-label={t('Name of the label')}
              defaultValue={label.name}
              onBlur={(e) => {
                const next = e.target.value.trim();
                if (next && next !== label.name) change(label, { ...label, name: next });
              }}
              className="h-7 text-xs"
            />
            <IconButton label={t('Delete label {{name}}', { name: label.name })} onClick={() => change(label, null)}>
              <Trash2 className="h-3 w-3" aria-hidden />
            </IconButton>
          </div>
        ))}
      <div className="flex gap-2">
        <Input
          aria-label={t('New label')}
          placeholder={t('New label')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && add()}
          className="h-8 text-xs"
        />
        <Button size="sm" variant="outline" onClick={add} disabled={!name.trim()}>
          {t('Add')}
        </Button>
      </div>
    </div>
  );
}
