/**
 * ProjectsView — workspace-wide list of project entities.
 * core.title=name, project aspect holds status/due_date/owner_label/milestones.
 */
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { eventBus } from '@/core/events';
import { useEntityEvents } from '@/ui/hooks/useEntityEvents';
import {
  createEntity,
  listByAspect,
  type AspectWithCore,
} from '@/core/entityStore';
import { Button } from '@/ui/components/button';
import { Input } from '@/ui/components/input';
import { Badge } from '@/ui/components/badge';
import { EntityRowContextMenu } from '@/ui/components/EntityRowContextMenu';
import { ProjectPage } from './ProjectPage';
import { ToolToolbar } from '@/ui/components/ToolToolbar';
import { EmptyState } from '@/ui/components/EmptyState';
import { promptText } from '@/ui/components/ConfirmDialog';
import { run, reportError } from '@/core/feedback';
import { applyFilters, useFilters } from '@/core/filters';
import { useCurrentList } from '@/store/detailStore';
import { useContextStore } from '@/store/contextStore';
import { formatDate } from '@/i18n/format';
import { localDateKey } from '@/lib/date';
import { trackedLogs, type TrackedLog } from '@/core/tracking';
import { budgetUse } from './budget';
import { BudgetBar } from './BudgetBar';
import { t } from '@/i18n';
import type { ProjectAspectData } from '@syncrohws/shared-types';

const statusLabel = (status: ProjectAspectData['status']): string =>
  ({ active: t('Active'), on_hold: t('On hold'), completed: t('Completed'), archived: t('Archived') })[status];

const STATUS_COLOR: Record<ProjectAspectData['status'], string> = {
  active: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  on_hold: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  completed: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  archived: 'bg-muted text-muted-foreground',
};

function dataOf(item: AspectWithCore): Partial<ProjectAspectData> {
  return item.aspect.data as Partial<ProjectAspectData>;
}

export function ProjectsView({ toolInstanceId }: { toolInstanceId?: string }): React.ReactElement {
  const [items, setItems] = useState<AspectWithCore[]>([]);
  const [filters, setFilters] = useFilters(toolInstanceId ?? 'projects');
  const [sort, setSort] = useState('manual');
  const [openId, setOpenId] = useState<string | null>(null);
  const [logs, setLogs] = useState(() => new Map<string, TrackedLog[]>());

  useEffect(() => {
    const onOpen = ({ id, type }: { id: string; type: string }): void => {
      if (type === 'project') setOpenId(id);
    };
    eventBus.on('nav:open-entity', onOpen);
    return () => eventBus.off('nav:open-entity', onOpen);
  }, []);

  const reload = useCallback(async (): Promise<void> => {
    try {
      const found = await listByAspect('project');
      setItems(found);
      setLogs(await trackedLogs(found.map((i) => i.core.id)));
    } catch (err) {
      reportError(t("The projects couldn't be loaded. Please try again."), err);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEntityEvents(reload);

  const filtered = useMemo(() => {
    const found = applyFilters(items, filters, (i) => ({
      text: `${i.core.title} ${i.core.description}`,
      tags: i.core.tags,
      status: dataOf(i).status ?? 'active',
      date: dataOf(i).due_date,
    }));
    return sort === 'title' ? [...found].sort((a, b) => a.core.title.localeCompare(b.core.title)) : found;
  }, [items, filters, sort]);
  useCurrentList(filtered.map((i) => i.core.id));

  async function handleCreate(): Promise<void> {
    const title = (await promptText({ title: t('New project'), confirm: t('Create') }))?.trim();
    if (!title) return;
    await run(
      () =>
        createEntity({
          core: { title, icon: 'project', color: '#4f46e5' },
          aspects: [{ aspect_type: 'project', data: { status: 'active', due_date: null, owner_label: '', milestones: [] } }],
        }),
      { error: t("The project couldn't be created. Please try again.") },
    );
  }

  // “New” on a project page puts the entry into that project.
  const shown = openId && items.some((i) => i.core.id === openId) ? openId : null;
  useEffect(() => {
    useContextStore.setState({ projectId: shown });
    return () => useContextStore.setState({ projectId: null });
  }, [shown]);

  // A deleted project has no page.
  if (openId && items.some((i) => i.core.id === openId)) {
    return (
      <div className="flex min-w-0 flex-1 flex-col">
        <ProjectPage projectId={openId} onBack={() => setOpenId(null)} />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-1 flex-col">
      <ToolToolbar
        instances={{ toolId: 'projects', instanceId: toolInstanceId }}
        filters={{
          value: filters,
          onChange: setFilters,
          text: true,
          tags: items.flatMap((i) => i.core.tags),
          status: (['active', 'on_hold', 'completed', 'archived'] as const).map((id) => ({ id, label: statusLabel(id) })),
          date: true,
        }}
        sort={{ value: sort, onChange: setSort, options: [{ id: 'manual', label: t('Default') }, { id: 'title', label: t('Title') }] }}
        primaryAction={{ label: t('Project'), onClick: () => void handleCreate() }}
      />

      <div className="flex flex-1 flex-col overflow-y-auto p-3">
        {items.length === 0 ? (
          <EmptyState text={t('A project collects tasks, notes, events, files and time in one place.')} action={t('Create a project')} onAction={() => void handleCreate()} />
        ) : filtered.length === 0 ? (
          <EmptyState text={t('No results for these filters.')} />
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((item) => {
              const data = dataOf(item);
              const status: ProjectAspectData['status'] = data.status ?? 'active';
              const milestones = data.milestones ?? [];
              const done = milestones.filter((m) => m.done).length;
              const due = data.due_date ? new Date(data.due_date) : null;
              return (
                <EntityRowContextMenu
                  key={item.core.id}
                  entityId={item.core.id}
                  existingTypes={['project']}
                  openInitialAspectType="project"
                >
                  <button
                    onClick={() => setOpenId(item.core.id)}
                    className="flex flex-col gap-2 rounded-md border border-border bg-card p-3 text-left hover:border-primary/40 hover:bg-accent/40"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div
                        className="flex h-2 w-2 mt-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: item.core.color }}
                      />
                      <div className="flex-1 truncate font-medium">
                        {item.core.title || t('Untitled Project')}
                      </div>
                      <Badge variant="outline" className={`shrink-0 text-xs ${STATUS_COLOR[status]}`}>
                        {statusLabel(status)}
                      </Badge>
                    </div>
                    {item.core.description && (
                      <div className="text-xs text-muted-foreground line-clamp-2">
                        {item.core.description}
                      </div>
                    )}
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      {data.owner_label && <span className="truncate">{data.owner_label}</span>}
                      {due && (
                        <span className={status === 'active' && localDateKey(due) < localDateKey() ? 'font-medium text-red-700 dark:text-red-400' : ''}>
                          · {t('due {{day}}', { day: formatDate(due) })}
                        </span>
                      )}
                      {milestones.length > 0 && (
                        <span>
                          · {t('{{done}}/{{total}} milestones', { done, total: milestones.length })}
                        </span>
                      )}
                    </div>
                    {budgetUse(data, logs.get(item.core.id) ?? []).map((use) => (
                      <BudgetBar key={use.kind} use={use} />
                    ))}
                  </button>
                </EntityRowContextMenu>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
