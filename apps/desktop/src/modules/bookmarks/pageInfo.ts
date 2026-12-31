/**
 * Opening a bookmark, and asking its website for title, description and icon.
 * The request is made in Rust (`page_info.rs`), with limits; it can be turned off.
 */
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-shell';
import { getCurrentWorkspaceId, openWorkspaceDB } from '@/core/db';
import { getEntity, updateAspect, updateCore } from '@/core/entityStore';
import { importFile } from '@/core/fileStore';
import { reportError } from '@/core/feedback';
import { usePrefs } from '@/store/prefsStore';
import { normalizeUrl } from '@/lib/url';
import { t } from '@/i18n';

export interface PageInfo {
  title: string;
  description: string;
  icon: { mime_type: string; data: string } | null;
}

export const domainOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

/** In the browser of the system. */
export function openBookmark(url: string): void {
  const safe = normalizeUrl(url);
  if (!safe) {
    reportError(t('Only web addresses (http and https) can be opened.'), url);
    return;
  }
  void open(safe).catch((err) => reportError(t("The address couldn't be opened."), err));
}

/** Fill what the user left empty. Without network or if turned off, nothing happens. */
export async function fillFromPage(entityId: string, url: string): Promise<void> {
  if (!usePrefs.getState().bookmarkFetch) return;
  const workspaceId = getCurrentWorkspaceId();
  if (!workspaceId) return;
  try {
    const info = await invoke<PageInfo>('fetch_page_info', { url });
    const ws = await openWorkspaceDB(workspaceId);
    // Read again: the user may have typed or deleted something meanwhile.
    const entity = await getEntity(entityId, ws);
    const bookmark = entity?.aspects.find((a) => a.aspect_type === 'bookmark');
    if (!entity || !bookmark || bookmark.data['url'] !== url) return;
    const patch: { title?: string; description?: string } = {};
    if (info.title && entity.core.title === domainOf(url)) patch.title = info.title;
    if (info.description && !entity.core.description) patch.description = info.description;
    if (Object.keys(patch).length && getCurrentWorkspaceId() === workspaceId) await updateCore(entityId, patch);
    if (info.icon) {
      const bytes = Uint8Array.from(atob(info.icon.data), (c) => c.charCodeAt(0));
      const { hash } = await importFile(ws, new Blob([bytes], { type: info.icon.mime_type }), 'favicon');
      await updateAspect(bookmark.id, { data: { favicon_hash: hash } }, ws);
    }
  } catch (err) {
    // The bookmark is saved; title and icon are extras.
    console.warn('[bookmarks] the page could not be read:', err);
  }
}
