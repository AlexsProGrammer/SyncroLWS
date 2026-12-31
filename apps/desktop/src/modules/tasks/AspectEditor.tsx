import { t } from '@/i18n';
import * as React from 'react';
import type { AspectEditorProps } from '@/registry/ToolRegistry';
import type { TaskAspectData } from '@syncrohws/shared-types';
import { Input } from '@/ui/components/input';
import { ChecklistEditor } from './ChecklistEditor';
import { Button } from '@/ui/components/button';
import { toLocalInput } from '@/lib/utils';
import { loadColumns, type KanbanColumn } from '@/core/columns';
import { syncTask } from '@/core/tasks';
import { listByAspect } from '@/core/entityStore';
import { LabelEditor } from './LabelEditor';
import { columnName, priorityName, statusName } from './names';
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

  const [assignees, setAssignees] = React.useState<string[]>([]);
  React.useEffect(() => {
    void listByAspect('task').then((rows) =>
      setAssignees([...new Set(rows.flatMap((r) => (r.aspect.data['assigned_to'] as string | null) || []))].sort()),
    );
  }, []);

  // Status and column always change together.
  const change = (patch: Record<string, unknown>): void => onChange(syncTask(columns, aspect.data, patch));

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex gap-2">
        <div className="flex-1">
          <label className="text-xs font-medium text-muted-foreground">{t('Status')}</label>
          <Select
            value={data.status ?? 'todo'}
            onValueChange={(v) => change({ status: v })}
          >
            <SelectTrigger className="h-9">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  {statusName(s)}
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
                  {priorityName(p)}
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
        <Select value={data.column_id ?? 'todo'} onValueChange={(v) => change({ column_id: v })}>
          <SelectTrigger className="h-9">
            <SelectValue placeholder={t('Without column')} />
          </SelectTrigger>
          <SelectContent>
            {columns.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {columnName(c)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div>
        <label className="text-xs font-medium text-muted-foreground" htmlFor={`assignee-${aspect.id}`}>{t('Assignee')}</label>
        <Input
          id={`assignee-${aspect.id}`}
          list={`assignees-${aspect.id}`}
          value={data.assigned_to ?? ''}
          onChange={(e) => onChange({ assigned_to: e.target.value || null })}
          className="h-9"
        />
        <datalist id={`assignees-${aspect.id}`}>
          {assignees.map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>
      </div>

      <div>
        <p className="mb-1 text-xs font-medium text-muted-foreground">{t('Labels')}</p>
        <LabelEditor instanceId={aspect.tool_instance_id} selected={data.labels ?? []} onChange={(labels) => onChange({ labels })} />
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
