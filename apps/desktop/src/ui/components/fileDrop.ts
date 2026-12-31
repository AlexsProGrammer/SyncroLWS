/** Props that let a file be dropped on an entry: it is stored and linked. */
import { t } from '@/i18n';
import type * as React from 'react';
import { eventBus } from '@/core/events';
import { addFileEntry } from '@/core/files';

const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('Files');

export function dropFiles(entityId: string | null) {
  return {
    onDragOver: (e: React.DragEvent): void => {
      if (!entityId || !hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
    },
    onDrop: (e: React.DragEvent): void => {
      if (!entityId || !hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      for (const file of Array.from(e.dataTransfer.files)) {
        void addFileEntry(file, { attachTo: entityId }).then(
          () => eventBus.emit('notification:show', { title: t('File attached'), body: file.name, type: 'info' }),
          (err: unknown) =>
            eventBus.emit('notification:show', {
              title: t('The file could not be attached'),
              body: err instanceof Error ? err.message : String(err),
              type: 'error',
            }),
        );
      }
    },
  };
}
