/**
 * The one toolbar of the tools. Everything is optional; the order is fixed:
 * name and instances, views, filters, sort, ⋯ and the main action on the right.
 */
import * as React from 'react';
import { ArrowUpDown, ChevronDown, Filter, MoreHorizontal, Plus, X } from 'lucide-react';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { useNav } from '@/store/navStore';
import { createToolInstance, renameToolInstance } from '@/core/toolInstances';
import { eventBus } from '@/core/events';
import { run } from '@/core/feedback';
import { isFiltered, NO_FILTERS, type DateFilter, type Filters } from '@/core/filters';
import { useProjects } from '@/ui/hooks/useProjects';
import { toolName } from '@/i18n/labels';
import { t } from '@/i18n';
import { Button } from './button';
import { Input } from './input';
import { IconButton } from './IconButton';
import { promptText } from './ConfirmDialog';
import { Popover, PopoverContent, PopoverTrigger } from './popover';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './dropdown-menu';

export interface Option {
  id: string;
  label: string;
}

export interface FilterConfig {
  value: Filters;
  onChange: (patch: Partial<Filters>) => void;
  /** Only what a tool has is offered. */
  text?: boolean;
  tags?: string[];
  project?: boolean;
  status?: Option[];
  date?: boolean;
  /** Filters of one tool only, shown after the common ones. */
  extra?: { label: string; value: string; options: Option[]; onChange: (id: string) => void }[];
}

export interface ToolToolbarProps {
  /** Name on the left; with an instance it switches between them. */
  instances: { toolId: string; instanceId?: string };
  views?: { value: string; options: Option[]; onChange: (id: string) => void };
  filters?: FilterConfig;
  sort?: { value: string; options: Option[]; onChange: (id: string) => void };
  menu?: { label: string; onSelect: () => void }[];
  primaryAction?: { label: string; onClick: () => void; disabled?: boolean };
  /** Shown between the views and the filters, e.g. moving through a calendar. */
  children?: React.ReactNode;
}

const dateOptions = (): Option[] => [
  { id: 'today', label: t('Today') },
  { id: 'week', label: t('Last 7 days') },
  { id: 'month', label: t('Last 31 days') },
  { id: 'none', label: t('No date') },
];

export function ToolToolbar({ instances, views, filters, sort, menu, primaryAction, children }: ToolToolbarProps): React.ReactElement {
  return (
    <div className="shrink-0 border-b border-border">
      <div className="flex min-h-12 flex-wrap items-center gap-2 px-3 py-2" role="toolbar" aria-label={toolName(instances.toolId)}>
        <Instances {...instances} />
        {views && (
          <div className="flex items-center gap-1" role="group" aria-label={t('View')}>
            {views.options.map((o) => (
              <Button
                key={o.id}
                size="sm"
                variant={views.value === o.id ? 'secondary' : 'ghost'}
                aria-pressed={views.value === o.id}
                className={`h-8 px-3 ${views.value === o.id ? 'font-semibold underline underline-offset-4' : ''}`}
                onClick={() => views.onChange(o.id)}
              >
                {o.label}
              </Button>
            ))}
          </div>
        )}
        {children}
        <span className="flex-1" />
        {filters && <FilterMenu {...filters} />}
        {sort && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="h-8 gap-1">
                <ArrowUpDown className="h-4 w-4" aria-hidden />
                {t('Sort')}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {sort.options.map((o) => (
                <DropdownMenuItem key={o.id} aria-current={o.id === sort.value} onSelect={() => sort.onChange(o.id)}>
                  <span className="mr-2 w-3" aria-hidden>{o.id === sort.value ? '✓' : ''}</span>
                  {o.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {menu && menu.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton label={t('More actions')} className="h-8">
                <MoreHorizontal className="h-4 w-4" aria-hidden />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {menu.map((item) => (
                <DropdownMenuItem key={item.label} onSelect={item.onSelect}>
                  {item.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {primaryAction && (
          <Button size="sm" className="h-8 gap-1" onClick={primaryAction.onClick} disabled={primaryAction.disabled}>
            <Plus className="h-4 w-4" aria-hidden />
            {primaryAction.label}
          </Button>
        )}
      </div>
      {filters && (isFiltered(filters.value) || filters.extra?.some((f) => f.value)) && <Chips {...filters} />}
    </div>
  );
}

/** A new board, calendar, … of this tool, which is then opened. */
export async function addInstance(toolId: string): Promise<void> {
  const next = await promptText({ title: t('New {{kind}}', { kind: toolName(toolId) }), confirm: t('Create') });
  if (!next?.trim()) return;
  await run(
    async () => {
      const id = await createToolInstance({ toolId, name: next.trim() });
      await useWorkspaceStore.getState().loadWorkspaceTools();
      eventBus.emit('workspace:tool-added', {
        workspaceId: useWorkspaceStore.getState().activeWorkspaceId ?? '',
        toolInstanceId: id,
        toolId,
      });
      useNav.getState().go(id);
    },
    { error: t("The change couldn't be saved. Please try again.") },
  );
}

function Instances({ toolId, instanceId }: { toolId: string; instanceId?: string }): React.ReactElement {
  const tools = useWorkspaceStore((s) => s.workspaceTools);
  const own = tools.filter((w) => w.tool_id === toolId);
  const current = own.find((w) => w.id === instanceId);
  const name = current?.name ?? toolName(toolId);
  const failed = t("The change couldn't be saved. Please try again.");

  const reload = async (): Promise<void> => useWorkspaceStore.getState().loadWorkspaceTools();
  const rename = async (): Promise<void> => {
    if (!current) return;
    const next = await promptText({ title: t('Rename'), value: current.name, confirm: t('Save') });
    if (!next?.trim()) return;
    await run(async () => {
      await renameToolInstance(current.id, next.trim());
      await reload();
      eventBus.emit('settings:tools-changed', undefined);
    }, { error: failed });
  };
  const add = (): void => void addInstance(toolId);

  if (!current) return <h2 className="px-1 text-sm font-semibold">{name}</h2>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="h-8 gap-1 px-2 text-sm font-semibold">
          <span className="max-w-[180px] truncate">{name}</span>
          <ChevronDown className="h-3 w-3" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {own.map((w) => (
          <DropdownMenuItem key={w.id} aria-current={w.id === current.id} onSelect={() => useNav.getState().go(w.id)}>
            <span className="mr-2 w-3" aria-hidden>{w.id === current.id ? '✓' : ''}</span>
            {w.name}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void rename()}>{t('Rename')}</DropdownMenuItem>
        <DropdownMenuItem onSelect={add}>{t('New {{kind}}', { kind: toolName(toolId) })}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => useNav.getState().go('settings')}>{t('Settings')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const select = 'h-8 w-full rounded-md border border-border bg-background px-2 text-sm';

function FilterMenu({ value, onChange, text, tags, project, status, date, extra }: FilterConfig): React.ReactElement {
  const projects = useProjects(value.project);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="h-8 gap-1">
          <Filter className="h-4 w-4" aria-hidden />
          {t('Filter')}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="space-y-2">
        {text && (
          <Input aria-label={t('Text')} placeholder={t('Text')} value={value.text} onChange={(e) => onChange({ text: e.target.value })} className="h-8" />
        )}
        {tags && (
          <select aria-label={t('Tag')} className={select} value={value.tag} onChange={(e) => onChange({ tag: e.target.value })}>
            <option value="">{t('All tags')}</option>
            {[...new Set([...tags, ...(value.tag ? [value.tag] : [])])].sort().map((tag) => (
              <option key={tag} value={tag}>#{tag}</option>
            ))}
          </select>
        )}
        {project && (
          <select aria-label={t('Project')} className={select} value={value.project} onChange={(e) => onChange({ project: e.target.value })}>
            <option value="">{t('All projects')}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.title || t('Untitled')}</option>
            ))}
          </select>
        )}
        {status && (
          <select aria-label={t('Status')} className={select} value={value.status} onChange={(e) => onChange({ status: e.target.value })}>
            <option value="">{t('Any status')}</option>
            {status.map((o) => (
              <option key={o.id} value={o.id}>{o.label}</option>
            ))}
          </select>
        )}
        {date && (
          <select aria-label={t('Date')} className={select} value={value.date} onChange={(e) => onChange({ date: e.target.value as DateFilter })}>
            <option value="">{t('Any date')}</option>
            {dateOptions().map((o) => (
              <option key={o.id} value={o.id}>{o.label}</option>
            ))}
          </select>
        )}
        {extra?.map((filter) => (
          <select key={filter.label} aria-label={filter.label} className={select} value={filter.value} onChange={(e) => filter.onChange(e.target.value)}>
            <option value="">{filter.label}</option>
            {filter.options.map((o) => (
              <option key={o.id} value={o.id}>{o.label}</option>
            ))}
          </select>
        ))}
      </PopoverContent>
    </Popover>
  );
}

function Chips({ value, onChange, status, extra }: FilterConfig): React.ReactElement {
  const projects = useProjects(value.project);
  const chips: [keyof Filters, string][] = [];
  if (value.text) chips.push(['text', `“${value.text}”`]);
  if (value.tag) chips.push(['tag', `#${value.tag}`]);
  if (value.project) chips.push(['project', projects.find((p) => p.id === value.project)?.title ?? t('Project')]);
  if (value.status) chips.push(['status', status?.find((s) => s.id === value.status)?.label ?? value.status]);
  if (value.date) chips.push(['date', dateOptions().find((d) => d.id === value.date)!.label]);
  const all: { key: string; label: string; clear: () => void }[] = [
    ...chips.map(([key, label]) => ({ key, label, clear: () => onChange({ [key]: '' }) })),
    ...(extra ?? [])
      .filter((f) => f.value)
      .map((f) => ({ key: f.label, label: f.options.find((o) => o.id === f.value)?.label ?? f.value, clear: () => f.onChange('') })),
  ];
  return (
    <div className="flex flex-wrap items-center gap-1 px-3 pb-2 text-xs">
      {all.map(({ key, label, clear }) => (
        <span key={key} className="flex items-center gap-1 rounded-full bg-muted py-0.5 pl-2 pr-1">
          {label}
          <IconButton label={t('Remove filter {{name}}', { name: label })} className="h-5 min-w-5" onClick={clear}>
            <X className="h-3 w-3" aria-hidden />
          </IconButton>
        </span>
      ))}
      <button type="button" className="ml-1 underline" onClick={() => { onChange(NO_FILTERS); extra?.forEach((f) => f.onChange('')); }}>
        {t('Reset filters')}
      </button>
    </div>
  );
}
