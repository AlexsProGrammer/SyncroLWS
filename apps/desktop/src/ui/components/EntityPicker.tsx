/** One search dialog for choosing an entry, for all tools. */
import { t } from '@/i18n';
import { reportError } from '@/core/feedback';
import * as React from 'react';
import { eventBus } from '@/core/events';
import { searchTargets } from '@/core/links';
import { getAllAspectPlugins } from '@/registry/ToolRegistry';
import { getQuickCreators } from '@/registry/capabilities';
import type { AspectType, HybridEntity } from '@syncrohws/shared-types';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './dialog';
import { Input } from './input';

export function EntityPicker({
  open,
  onOpenChange,
  onPick,
  exclude,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (entityId: string) => void;
  exclude?: string;
}): React.ReactElement {
  const [query, setQuery] = React.useState('');
  const [type, setType] = React.useState<AspectType | ''>('');
  const [items, setItems] = React.useState<HybridEntity[]>([]);
  const title = query.trim();

  React.useEffect(() => {
    if (!open) return;
    let stale = false;
    const timer = setTimeout(() => {
      void searchTargets(query, type || undefined)
        .then((found) => !stale && setItems(found))
        .catch((err) => reportError(t('The search failed'), err));
    }, 100);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [open, query, type]);

  const pick = (id: string): void => {
    onPick(id);
    onOpenChange(false);
    setQuery('');
  };
  const create = async (make: (text: string) => Promise<string>): Promise<void> => {
    try {
      pick(await make(title));
    } catch (err) {
      eventBus.emit('notification:show', {
        title: t('It could not be created'),
        body: err instanceof Error ? err.message : String(err),
        type: 'error',
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('Link to…')}</DialogTitle>
        </DialogHeader>
        <div className="flex gap-2">
          <Input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Search…')} />
          <select
            aria-label={t('Type')}
            value={type}
            onChange={(e) => setType(e.target.value as AspectType | '')}
            className="rounded-md border border-border bg-background px-2 text-xs"
          >
            <option value="">{t('All types')}</option>
            {getAllAspectPlugins().map((p) => (
              <option key={p.type} value={p.type}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
        <p className="text-xs text-muted-foreground">{title ? t('Results') : t('Latest entries')}</p>
        <ul className="max-h-64 overflow-y-auto">
          {items
            .filter((e) => e.core.id !== exclude)
            .map((entity) => (
              <li key={entity.core.id}>
                <button type="button" onClick={() => pick(entity.core.id)} className="flex w-full justify-between gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent">
                  <span className="truncate">{entity.core.title || t('Untitled')}</span>
                  <span className="text-xs text-muted-foreground">{entity.aspects[0]?.aspect_type}</span>
                </button>
              </li>
            ))}
        </ul>
        {title && (
          <div className="flex flex-wrap gap-2 border-t border-border pt-2">
            {getQuickCreators()
              .filter((c) => c.aspectType === 'note' || c.aspectType === 'task')
              .map((c) => (
                <button key={c.toolId} type="button" onClick={() => void create((text) => c.create(text, {}))} className="rounded border border-border px-2 py-1 text-xs hover:bg-accent">
                  {t('Create new')}{' '}{c.label.toLowerCase()} “{title}”
                </button>
              ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
