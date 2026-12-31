/** What an entry links to, and what links to it. */
import { t } from '@/i18n';
import { reportError } from '@/core/feedback';
import * as React from 'react';
import { eventBus } from '@/core/events';
import { addRelation, removeRelation } from '@/core/entityStore';
import { loadLinks, openEntry, type EntryLink } from '@/core/links';
import { getAspectPlugin } from '@/registry/ToolRegistry';
import { Button } from './button';
import { EntityPicker } from './EntityPicker';

export function LinksPanel({ entityId }: { entityId: string }): React.ReactElement {
  const [links, setLinks] = React.useState<{ to: EntryLink[]; from: EntryLink[] }>({ to: [], from: [] });
  const [picking, setPicking] = React.useState(false);

  React.useEffect(() => {
    let stale = false;
    const load = (): void =>
      void loadLinks(entityId)
        .then((next) => !stale && setLinks(next))
        .catch((err) => reportError(t('The links could not be loaded'), err));
    load();
    const events = ['relation:added', 'relation:removed', 'core:updated', 'core:deleted', 'sync:applied'] as const;
    for (const e of events) eventBus.on(e, load);
    return () => {
      stale = true;
      for (const e of events) eventBus.off(e, load);
    };
  }, [entityId]);

  const add = async (otherId: string): Promise<void> => {
    try {
      const { getEntity } = await import('@/core/entityStore');
      const other = await getEntity(otherId);
      const isFile = other?.aspects.some((a) => a.aspect_type === 'file_attachment');
      if (!links.to.some((l) => l.other.core.id === otherId)) {
        await addRelation(entityId, otherId, isFile ? 'attachment' : 'reference');
      }
    } catch (err) {
      eventBus.emit('notification:show', {
        title: t('The link could not be added'),
        body: err instanceof Error ? err.message : String(err),
        type: 'error',
      });
    }
  };

  const list = (title: string, items: EntryLink[]): React.ReactElement => (
    <section>
      <p className="text-xs font-medium text-muted-foreground">{title}</p>
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('Nothing.')}</p>
      ) : (
        <ul className="mt-1 max-h-32 divide-y divide-border overflow-y-auto rounded-md border border-border">
          {items.map(({ relation, other }) => {
            const Icon = getAspectPlugin(other.aspects[0]?.aspect_type ?? '')?.icon;
            return (
              <li key={relation.id} className="flex items-center gap-2 px-2 py-1 text-sm">
                {Icon && <Icon className="h-3.5 w-3.5 text-muted-foreground" />}
                <button type="button" onClick={() => void openEntry(other.core.id)} className="flex-1 truncate text-left hover:text-primary">
                  {other.core.title || t('Untitled')}
                </button>
                {/* A link in a text is removed by editing the text. */}
                {relation.kind === 'wiki_link' ? (
                  <span className="text-xs text-muted-foreground">{t('mentioned')}</span>
                ) : (
                  <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" title={t('Remove link')} onClick={() => void removeRelation(relation.id)}>
                    ×
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );

  return (
    <div className="flex flex-col gap-2">
      {list(t('Linked to'), links.to)}
      {list(t('Linked from'), links.from)}
      <Button variant="outline" size="sm" className="self-start" onClick={() => setPicking(true)}>
        {t('+ Link')}
      </Button>
      <EntityPicker open={picking} onOpenChange={setPicking} onPick={(id) => void add(id)} exclude={entityId} />
    </div>
  );
}
