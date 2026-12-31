/** One project with everything that belongs to it. */
import * as React from 'react';
import { eventBus } from '@/core/events';
import { addFileEntry } from '@/core/files';
import { getActions, getQuickCreators, runAction } from '@/registry/capabilities';
import { Button } from '@/ui/components/button';
import { Input } from '@/ui/components/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/ui/components/tabs';
import { EntityRowContextMenu } from '@/ui/components/EntityRowContextMenu';
import { SharedNotice } from '@/ui/components/ProjectPicker';
import { formatHours } from '@/lib/duration';
import type { AspectType, HybridEntity } from '@syncrohws/shared-types';
import { aspectOf, summarise, useProjectData, type ProjectData } from './useProjectData';

const open = (id: string, initialAspectType?: AspectType): void =>
  eventBus.emit('nav:open-detail-sheet', { id, initialAspectType });

function fail(title: string, err: unknown): void {
  eventBus.emit('notification:show', { title, body: err instanceof Error ? err.message : String(err), type: 'error' });
}

export function ProjectPage({ projectId, onBack }: { projectId: string; onBack: () => void }): React.ReactElement {
  const data = useProjectData(projectId);
  const [tab, setTab] = React.useState('overview');

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border p-3">
        <Button variant="ghost" size="sm" onClick={onBack}>
          ← Projects
        </Button>
        <h2 className="truncate text-sm font-semibold">{data?.project.core.title || 'Untitled Project'}</h2>
        <SharedNotice projectId={projectId} />
        <Button variant="outline" size="sm" className="ml-auto" onClick={() => open(projectId, 'project')}>
          Details
        </Button>
      </div>
      {data && (
        <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
          <TabsList className="m-3 mb-0 justify-start">
            {['overview', 'tasks', 'notes', 'files', 'calendar', 'time'].map((t) => (
              <TabsTrigger key={t} value={t} className="capitalize">
                {t}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="overview" className="min-h-0 flex-1 overflow-y-auto p-3">
            <Overview data={data} />
          </TabsContent>
          <TabsContent value="tasks" className="min-h-0 flex-1 overflow-y-auto p-3">
            <New type="task" projectId={projectId} />
            <Entries entries={data.entries.filter((e) => aspectOf(e, 'task'))} type="task" />
          </TabsContent>
          <TabsContent value="notes" className="min-h-0 flex-1 overflow-y-auto p-3">
            <New type="note" projectId={projectId} />
            <Entries entries={data.entries.filter((e) => aspectOf(e, 'note'))} type="note" />
          </TabsContent>
          <TabsContent value="files" className="min-h-0 flex-1 overflow-y-auto p-3">
            <label className="mb-2 block text-xs text-muted-foreground">
              + New file{' '}
              <input
                type="file"
                multiple
                onChange={(e) => {
                  for (const file of e.target.files ?? []) {
                    void addFileEntry(file, { projectId }).catch((err) => fail('The file could not be added', err));
                  }
                  e.target.value = '';
                }}
              />
            </label>
            <Entries entries={data.entries.filter((e) => aspectOf(e, 'file_attachment'))} type="file_attachment" />
          </TabsContent>
          <TabsContent value="calendar" className="min-h-0 flex-1 overflow-y-auto p-3">
            <New type="calendar_event" projectId={projectId} />
            <ul className="divide-y divide-border rounded-md border border-border">
              {data.calendar.map((item) => (
                <li key={item.id}>
                  <button className="flex w-full gap-3 px-3 py-2 text-left text-sm hover:bg-accent" onClick={() => open(item.entityId, item.aspectType)}>
                    <span className="w-44 shrink-0 text-xs text-muted-foreground">
                      {item.allDay ? new Date(`${item.start.slice(0, 10)}T00:00`).toLocaleDateString() : new Date(item.start).toLocaleString()}
                    </span>
                    <span className="truncate">{item.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          </TabsContent>
          <TabsContent value="time" className="min-h-0 flex-1 overflow-y-auto p-3">
            <p className="mb-2 text-sm">
              Total: <strong>{formatHours(summarise(data).seconds)}</strong>
            </p>
            <ul className="divide-y divide-border rounded-md border border-border">
              {data.logs.map((log) => (
                <li key={log.aspectId}>
                  <button className="flex w-full gap-3 px-3 py-2 text-left text-sm hover:bg-accent" onClick={() => open(log.entityId, 'time_log')}>
                    <span className="w-44 shrink-0 text-xs text-muted-foreground">{new Date(log.start).toLocaleString()}</span>
                    <span className="flex-1 truncate">{log.title || 'Time log'}</span>
                    <span className="font-mono text-xs">{log.seconds ? formatHours(log.seconds) : 'running'}</span>
                  </button>
                </li>
              ))}
            </ul>
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }): React.ReactElement {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-xl font-semibold">{value}</p>
    </div>
  );
}

function Overview({ data }: { data: ProjectData }): React.ReactElement {
  const s = summarise(data);
  const total = s.tasks + s.milestones;
  const progress = total ? Math.round(((s.done + s.milestonesDone) / total) * 100) : 0;
  const actions = getActions(data.project);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-2">
        {actions.map((a) => (
          <Button key={a.id} variant="outline" size="sm" onClick={() => void runAction(a, data.project)}>
            <a.icon className="mr-1 h-4 w-4" />
            {a.label}
          </Button>
        ))}
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <Stat label="Progress" value={`${progress}%`} />
        <Stat label="Tasks done" value={`${s.done}/${s.tasks}`} />
        <Stat label="Milestones done" value={`${s.milestonesDone}/${s.milestones}`} />
        <Stat label="Tracked time" value={formatHours(s.seconds)} />
        <Stat label="Open tasks" value={String(s.open)} />
        <Stat label="Overdue tasks" value={String(s.overdue)} />
      </div>
      <div>
        <p className="mb-1 text-xs font-medium text-muted-foreground">Latest activity</p>
        <Entries entries={s.latest} />
      </div>
    </div>
  );
}

function New({ type, projectId }: { type: AspectType; projectId: string }): React.ReactElement | null {
  const [text, setText] = React.useState('');
  const creator = getQuickCreators().find((c) => c.aspectType === type);
  if (!creator) return null;
  const add = (): void => {
    const title = text.trim();
    if (!title) return;
    setText('');
    void creator.create(title, { projectId }).catch((err) => fail(`${creator.label} could not be created`, err));
  };
  return (
    <div className="mb-2 flex gap-2">
      <Input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder={`New ${creator.label.toLowerCase()}…`} className="h-8" />
      <Button size="sm" onClick={add} disabled={!text.trim()}>
        + New
      </Button>
    </div>
  );
}

function Entries({ entries, type }: { entries: HybridEntity[]; type?: AspectType }): React.ReactElement {
  if (entries.length === 0) return <p className="text-sm text-muted-foreground">Nothing yet.</p>;
  return (
    <ul className="divide-y divide-border rounded-md border border-border">
      {entries.map((entity) => (
        <EntityRowContextMenu key={entity.core.id} entityId={entity.core.id} existingTypes={entity.aspects.map((a) => a.aspect_type)} openInitialAspectType={type}>
          <li>
            <button className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent" onClick={() => open(entity.core.id, type ?? entity.aspects[0]?.aspect_type)}>
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: entity.core.color }} />
              <span className="truncate">{entity.core.title || 'Untitled'}</span>
              <span className="ml-auto text-[10px] text-muted-foreground">{new Date(entity.core.updated_at).toLocaleDateString()}</span>
            </button>
          </li>
        </EntityRowContextMenu>
      ))}
    </ul>
  );
}
