import { t } from '@/i18n';
import * as React from 'react';
import type { AspectEditorProps } from '@/registry/ToolRegistry';
import type { TaskAspectData } from '@syncrohws/shared-types';
import { Input } from '@/ui/components/input';
import { ChecklistEditor } from './ChecklistEditor';
import { Button } from '@/ui/components/button';
import { toLocalInput } from '@/lib/utils';
import { loadColumns, type KanbanColumn } from '@/core/columns';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/ui/components/select';

const STATUSES: TaskAspectData['status'][] = ['todo', 'in_progress', 'done', 'cancelled'];
const PRIORITIES: TaskAspectData['priority'][] = ['low', 'medium', 'high', 'urgent'];

export function AspectEditor({ aspect, onChange, onRemove }: AspectEditorProps): React.ReactElement {
  const data = aspect.data as Partial<TaskAspectData>;
  const [columns, setColumns] = React.useState<KanbanColumn[]>([]);

  React.useEffect(() => {
    void loadColumns(aspect.tool_instance_id ?? undefined).then(setColumns);
  }, [aspect.tool_instance_id]);

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex gap-2">
        <div className="flex-1">
          <label className="text-xs font-medium text-muted-foreground">{t('Status')}</label>
          <Select
            value={data.status ?? 'todo'}
            onValueChange={(v) => onChange({ status: v })}
          >
            <SelectTrigger className="h-9">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  {s.replace('_', ' ')}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex-1">
          <label className="text-xs font-medium text-muted-foreground">{t('Priority')}</label>
          <Select
            value={data.priority ?? 'medium'}
            onValueChange={(v) => onChange({ priority: v })}
          >
            <SelectTrigger className="h-9">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PRIORITIES.map((p) => (
                <SelectItem key={p} value={p}>
                  {p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div>
        <label className="text-xs font-medium text-muted-foreground">{t('Due date')}</label>
        <Input
          type="datetime-local"
          value={data.due_date ? toLocalInput(data.due_date) : ''}
          onChange={(e) => onChange({ due_date: e.target.value ? new Date(e.target.value).toISOString() : null })}
          className="h-9"
        />
      </div>

      <div>
        <label className="text-xs font-medium text-muted-foreground">{t('Column')}</label>
        <Select value={data.column_id ?? 'todo'} onValueChange={(v) => onChange({ column_id: v })}>
          <SelectTrigger className="h-9">
            <SelectValue placeholder={t('Without column')} />
          </SelectTrigger>
          <SelectContent>
            {columns.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div>
        <label className="text-xs font-medium text-muted-foreground">{t('Checklist')}</label>
        <ChecklistEditor
          key={aspect.id}
          items={data.checklist ?? []}
          onChange={(checklist) => onChange({ checklist })}
        />
      </div>

      <div className="pt-2 border-t border-border">
        <Button variant="destructive" size="sm" onClick={onRemove}>
          {t('Remove task aspect')}
        </Button>
      </div>
    </div>
  );
}
