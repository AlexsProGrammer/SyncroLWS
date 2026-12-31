/** What a `syncrohws://` link (as a path, e.g. `/entity/task/<id>`) points to. */
import type { BaseEntity } from '@syncrohws/shared-types';

export type DeepLinkRoute =
  | { kind: 'entry'; type: BaseEntity['type']; id: string }
  | { kind: 'workspace'; id: string }
  | { kind: 'share' };

export function routeDeepLink(path: string): DeepLinkRoute | null {
  const entry = /^\/entity\/([^/]+)\/([^/]+)/.exec(path);
  if (entry) return { kind: 'entry', type: entry[1] as BaseEntity['type'], id: entry[2]! };
  const workspace = /^\/workspace\/([^/]+)/.exec(path);
  if (workspace) return { kind: 'workspace', id: workspace[1]! };
  return /^\/share\/[^/]+/.test(path) ? { kind: 'share' } : null;
}
