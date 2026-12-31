/**
 * The start page. It shows what the tools report for today (`todayItems` in
 * their `capabilities.ts`) and knows nothing else about them.
 */
import { t } from '@/i18n';
import { reportError } from '@/core/feedback';
import * as React from 'react';
import { getEntities } from '@/core/entityStore';
import { eventBus } from '@/core/events';
import { localDateKey } from '@/lib/date';
import {
  getActions,
  getQuickCreators,
  getTodayItems,
  runAction,
  type TodayItem,
} from '@/registry/capabilities';
import { useWorkspaceStore } from '@/store/workspaceStore';
import type { HybridEntity } from '@syncrohws/shared-types';
import { useEntityEvents } from './hooks/useEntityEvents';
import { Button } from './components/button';
import { Input } from './components/input';

function fail(title: string, err: unknown): void {
  eventBus.emit('notification:show', {
    title,
    body: err instanceof Error ? err.message : String(err),
    type: 'error',
  });
}

export function TodayView(): React.ReactElement {
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const [items, setItems] = React.useState<TodayItem[] | null>(null);
  const [entities, setEntities] = React.useState<Map<string, HybridEntity>>(new Map());
  const [text, setText] = React.useState('');
  const creators = React.useMemo(() => getQuickCreators(), []);
  const [toolId, setToolId] = React.useState(() => creators.find((c) => c.aspectType === 'task')?.toolId ?? creators[0]?.toolId ?? '');
  const loads = React.useRef(0);

  const load = React.useCallback(async () => {
    const mine = ++loads.current;
    try {
      const next = await getTodayItems(localDateKey(new Date()));
      const found = await getEntities([...new Set(next.flatMap((i) => (i.entityId ? [i.entityId] : [])))]);
      if (mine !== loads.current) return;
      setItems(next);
      setEntities(new Map(found.map((e) => [e.core.id, e])));
    } catch (err) {
      reportError(t('The start page could not be loaded'), err);
    }
  }, []);

  React.useEffect(() => {
    void load();
    // The running time and the day move on.
    const timer = setInterval(() => void load(), 60_000);
    const onTracker = (): void => void load();
    eventBus.on('tracker:start', onTracker);
    eventBus.on('tracker:stop', onTracker);
    return () => {
      clearInterval(timer);
      eventBus.off('tracker:start', onTracker);
      eventBus.off('tracker:stop', onTracker);
    };
  }, [load, workspaceId]);
  useEntityEvents(() => void load());

  const add = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const creator = creators.find((c) => c.toolId === toolId);
    if (!creator || !text.trim()) return;
    try {
      await creator.create(text.trim(), {});
      setText('');
    } catch (err) {
      fail(t('It could not be created'), err);
    }
  };

  const sections = [...new Set((items ?? []).map((i) => i.section))];

  return (
    <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
      <form onSubmit={(e) => void add(e)} className="flex max-w-xl gap-2">
        <Input aria-label={t('Quick input')} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('Add something…')} />
        <select
          aria-label={t('Kind')}
          value={toolId}
          onChange={(e) => setToolId(e.target.value)}
          className="rounded-md border border-border bg-background px-2 text-sm"
        >
          {creators.map((c) => (
            <option key={c.toolId} value={c.toolId}>
              {c.label}
            </option>
          ))}
        </select>
        <Button type="submit" size="sm">
          {t('Add')}
        </Button>
      </form>

      {items?.length === 0 && <p className="text-sm text-muted-foreground">{t('Nothing for today.')}</p>}

      <div className="grid gap-4 md:grid-cols-2">
        {sections.map((section) => (
          <section key={section} aria-label={section} className="rounded-lg border border-border p-3">
            <h2 className="mb-1 text-xs font-semibold text-muted-foreground">{section}</h2>
            <ul>
              {items!
                .filter((i) => i.section === section)
                .map((item) => {
                  const entity = item.entityId ? entities.get(item.entityId) : undefined;
                  const timer = entity ? getActions(entity).find((a) => a.id === 'start-timer') : undefined;
                  return (
                    <li key={item.id} className="flex items-center gap-2 py-1 text-sm">
                      {item.toggle && (
                        <input
                          type="checkbox"
                          aria-label={t('Done: {{title}}', { title: item.title })}
                          checked={!!item.done}
                          onChange={() => void item.toggle!().catch((err) => fail(t('It could not be changed'), err))}
                        />
                      )}
                      {item.entityId ? (
                        <button
                          type="button"
                          onClick={() => eventBus.emit('nav:open-detail-sheet', { id: item.entityId!, initialAspectType: item.aspectType })}
                          className="flex-1 truncate text-left hover:text-primary"
                        >
                          {item.title}
                        </button>
                      ) : (
                        <span className="flex-1">{item.title}</span>
                      )}
                      {item.subtitle && <span className="text-xs text-muted-foreground">{item.subtitle}</span>}
                      {timer && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2"
                          title={t('Start timer')}
                          aria-label={t('Start timer: {{title}}', { title: item.title })}
                          onClick={() => void runAction(timer, entity!)}
                        >
                          <timer.icon className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </li>
                  );
                })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
