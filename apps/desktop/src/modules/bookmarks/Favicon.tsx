import * as React from 'react';
import { Globe } from 'lucide-react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { getCurrentWorkspaceId, openWorkspaceDB } from '@/core/db';
import { getFile } from '@/core/fileStore';

export function Favicon({ hash }: { hash: string | null | undefined }): React.ReactElement {
  const [src, setSrc] = React.useState<string | null>(null);
  React.useEffect(() => {
    let stale = false;
    setSrc(null);
    const workspaceId = getCurrentWorkspaceId();
    if (hash && workspaceId) {
      void openWorkspaceDB(workspaceId)
        .then((ws) => getFile(ws, hash))
        .then((file) => !stale && setSrc(convertFileSrc(file.local_path)))
        // Not on this device yet: the globe stays.
        .catch(() => undefined);
    }
    return () => {
      stale = true;
    };
  }, [hash]);
  return src ? (
    <img src={src} alt="" className="h-4 w-4 shrink-0 object-contain" onError={() => setSrc(null)} />
  ) : (
    <Globe className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
  );
}
