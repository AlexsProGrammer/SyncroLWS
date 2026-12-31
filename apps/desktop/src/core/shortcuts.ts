/** The one list of keyboard shortcuts, for the behaviour and for what is shown. */
import { t } from '@/i18n';

export type ShortcutId = 'palette' | 'create' | 'back' | 'forward' | 'help';

export const SHORTCUTS: { id: ShortcutId; keys: string; label: () => string }[] = [
  { id: 'palette', keys: 'Mod+K', label: () => t('Search or run a command') },
  { id: 'create', keys: 'Mod+N', label: () => t('New entry') },
  { id: 'back', keys: 'Alt+ArrowLeft', label: () => t('Back') },
  { id: 'forward', keys: 'Alt+ArrowRight', label: () => t('Forward') },
  { id: 'help', keys: '?', label: () => t('Show keyboard shortcuts') },
];

export const TOOL_KEYS = /^[0-9]$/;

type KeyLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'target'>;

const typing = (target: EventTarget | null): boolean =>
  !!(target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]');

/** The shortcut a key press means, if any. */
export function shortcutFor(e: KeyLike): ShortcutId | null {
  for (const { id, keys } of SHORTCUTS) {
    const parts = keys.split('+');
    const key = parts.pop()!;
    if (e.key.toLowerCase() !== key.toLowerCase()) continue;
    if (parts.includes('Mod') !== (e.ctrlKey || e.metaKey)) continue;
    if (parts.includes('Alt') !== e.altKey) continue;
    // A plain key belongs to the text field it is typed into.
    if (parts.length === 0 && typing(e.target)) continue;
    return id;
  }
  return null;
}

const MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

export function formatKeys(keys: string): string {
  return keys
    .replace('Mod', MAC ? '⌘' : t('Ctrl'))
    .replace('ArrowLeft', '←')
    .replace('ArrowRight', '→');
}

export const keysOf = (id: ShortcutId): string => formatKeys(SHORTCUTS.find((s) => s.id === id)!.keys);
