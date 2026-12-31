import { t } from '@/i18n';
import * as React from 'react';
import type { AspectEditorProps } from '@/registry/ToolRegistry';
import type { BookmarkAspectData } from '@syncrohws/shared-types';
import { Input } from '@/ui/components/input';
import { Switch } from '@/ui/components/switch';
import { Button } from '@/ui/components/button';
import { useDraft } from '@/ui/hooks/useDraft';
import { normalizeUrl } from '@/lib/url';
import { openBookmark } from './pageInfo';

export function AspectEditor({ aspect, onChange, onRemove }: AspectEditorProps): React.ReactElement {
  const data = aspect.data as Partial<BookmarkAspectData>;
  // Saved on leaving the field or after a pause, and only if it is a web address.
  const address = useDraft(
    data.url ?? '',
    (text) => {
      const url = normalizeUrl(text);
      // The icon belongs to the old site.
      if (url && url !== data.url) onChange({ url, favicon_hash: null });
    },
    1500,
  );
  const invalid = !!address.value.trim() && !normalizeUrl(address.value);

  return (
    <div className="flex flex-col gap-3 p-4">
      <div>
        <label htmlFor={`url-${aspect.id}`} className="text-xs font-medium text-muted-foreground">{t('URL')}</label>
        <Input
          id={`url-${aspect.id}`}
          inputMode="url"
          value={address.value}
          onChange={(e) => address.change(e.target.value)}
          onFocus={address.focus}
          onBlur={address.blur}
          placeholder="https://…"
          className="h-9"
          aria-invalid={invalid}
        />
        {invalid && <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-400">{t('Enter a web address (http or https).')}</p>}
      </div>

      <div className="flex items-center justify-between">
        <label className="text-sm font-medium">{t('Pinned')}</label>
        <Switch
          checked={data.pinned ?? false}
          onCheckedChange={(v) => onChange({ pinned: v })}
        />
      </div>

      {data.url && (
        <Button variant="outline" size="sm" className="self-start" onClick={() => openBookmark(data.url!)}>
          {t('Open in browser ↗')}
        </Button>
      )}

      <div className="pt-2 border-t border-border">
        <Button variant="destructive" size="sm" onClick={onRemove}>
          {t('Remove bookmark aspect')}
        </Button>
      </div>
    </div>
  );
}
